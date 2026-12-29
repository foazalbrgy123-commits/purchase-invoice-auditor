import assert from 'node:assert/strict';
import test from 'node:test';

import {
  auditInvoice,
  normalizeInvoiceNumber,
  parseStatedAmount,
  validateInvoiceForSave,
} from '../src/core/auditor.js';

const base = (patch = {}) => ({
  id: 'inv_new',
  supplierName: 'مورد',
  invoiceNumber: '100',
  date: '2026-12-01',
  currency: 'YER',
  discount: 0,
  taxRate: 0,
  statedSubtotal: null,
  statedTax: null,
  statedTotal: null,
  items: [{ name: 'سكر', qty: 2, unit: 'كيس', unitPrice: 1000, discount: 0, lineTotal: '' }],
  ...patch,
});
const settings = { roundingTolerance: 5, priceSpikeThreshold: 10 };
const historyWithPrice = (price, patch = {}) => [
  {
    id: 'inv_old',
    supplierName: 'مورد آخر',
    invoiceNumber: '99',
    date: '2026-11-01',
    currency: 'YER',
    statedTotal: price,
    items: [{ name: 'سكر', qty: 1, unit: 'كيس', unitPrice: price, discount: 0, lineTotal: price }],
    ...patch,
  },
];

test('null stated values are unknown: no fabricated match, no mismatch', () => {
  const audit = auditInvoice(base(), [], settings);
  assert.equal(audit.statedTotal, null);
  assert.equal(audit.statedSubtotal, null);
  assert.equal(audit.statedTax, null);
  assert.equal(audit.totalDiff, null);
  assert.equal(audit.computedTotal, 2000);
  assert.equal(audit.issues.filter((i) => i.type === 'grand_total').length, 0);
  assert.equal(audit.status, 'verified');
});

test('empty-string stated total stays null; non-numeric warns', () => {
  assert.equal(auditInvoice(base({ statedTotal: '' }), [], settings).statedTotal, null);
  const bad = auditInvoice(base({ statedTotal: 'abc' }), [], settings);
  assert.equal(bad.statedTotal, null);
  assert.equal(bad.totalDiff, null);
  assert.ok(bad.issues.some((i) => i.type === 'invalid_stated_total' && i.severity === 'warn'));
  assert.deepEqual(parseStatedAmount('  '), { value: null, invalid: false });
  assert.deepEqual(parseStatedAmount('xyz'), { value: null, invalid: true });
});

test('price spike threshold: below = info/warn, at/above = danger, scaled score', () => {
  const small = auditInvoice(
    base({ items: [{ name: 'سكر', qty: 1, unit: 'كيس', unitPrice: 1020, lineTotal: '' }] }),
    historyWithPrice(1000),
    settings
  );
  const smallIssue = small.issues.find((i) => i.type === 'price_spike');
  assert.equal(smallIssue.severity, 'info'); // +2% < 10% threshold
  assert.equal(small.status, 'verified');
  assert.ok(small.score >= 98);

  const mid = auditInvoice(
    base({ items: [{ name: 'سكر', qty: 1, unit: 'كيس', unitPrice: 1070, lineTotal: '' }] }),
    historyWithPrice(1000),
    settings
  );
  assert.equal(mid.issues.find((i) => i.type === 'price_spike').severity, 'warn'); // +7%

  const big = auditInvoice(
    base({ items: [{ name: 'سكر', qty: 1, unit: 'كيس', unitPrice: 1300, lineTotal: '' }] }),
    historyWithPrice(1000),
    settings
  );
  const bigIssue = big.issues.find((i) => i.type === 'price_spike');
  assert.equal(bigIssue.severity, 'danger'); // +30%
  assert.ok(big.score < mid.score && mid.score < small.score);
});

test('discount greater than value: danger issue and clamped totals', () => {
  const line = auditInvoice(
    base({ items: [{ name: 'سكر', qty: 1, unit: 'كيس', unitPrice: 100, discount: 150, lineTotal: '' }] }),
    [],
    settings
  );
  assert.ok(line.issues.some((i) => i.type === 'discount_exceeds_value' && i.severity === 'danger'));
  assert.equal(line.lineResults[0].expectedLine, 0);
  assert.equal(line.computedTotal, 0);

  const global = auditInvoice(base({ discount: 5000 }), [], settings);
  assert.ok(global.issues.some((i) => i.type === 'discount_exceeds_value'));
  assert.equal(global.computedTotal, 0);
});

test('tax rate sanity: >100% flagged and clamped in computation', () => {
  const audit = auditInvoice(base({ taxRate: 500 }), [], settings);
  assert.ok(audit.issues.some((i) => i.type === 'invalid_tax_rate' && i.severity === 'danger'));
  assert.equal(audit.computedTotal, 4000); // clamped to 100% of 2000
});

test('duplicate detection: normalized number + same currency + date window', () => {
  assert.equal(normalizeInvoiceNumber('INV-00123'), 'INV123');
  assert.equal(normalizeInvoiceNumber('٠٠١٢٣'), '123');
  assert.equal(normalizeInvoiceNumber(' 12 / 34 '), '1234');

  const existing = [
    { id: 'old', supplierName: 'مورد', invoiceNumber: '00100', date: '2026-06-01', currency: 'YER', statedTotal: 2000, items: [] },
  ];
  const dup = auditInvoice(base(), existing, settings);
  assert.ok(dup.issues.some((i) => i.type === 'duplicate' && i.severity === 'danger'));

  const otherCurrency = auditInvoice(base(), [{ ...existing[0], currency: 'SAR' }], settings);
  assert.equal(otherCurrency.issues.filter((i) => i.type === 'duplicate').length, 0);

  const outsideWindow = auditInvoice(base(), [{ ...existing[0], date: '2024-01-01' }], settings);
  assert.equal(outsideWindow.issues.filter((i) => i.type === 'duplicate').length, 0);
});

test('rounding tolerance scaled by currency: 5 SAR diff is not hidden', () => {
  const sar = auditInvoice(
    base({
      currency: 'SAR',
      items: [{ name: 'سكر', qty: 1, unit: 'كيس', unitPrice: 100, lineTotal: '' }],
      statedTotal: 104,
    }),
    [],
    settings
  );
  assert.ok(sar.issues.some((i) => i.type === 'grand_total'));
  const yer = auditInvoice(base({ statedTotal: 2004 }), [], settings);
  assert.equal(yer.issues.filter((i) => i.type === 'grand_total').length, 0); // within 5 YER
});

test('validateInvoiceForSave: Arabic errors for every rule', () => {
  const errors = validateInvoiceForSave({
    supplierName: '',
    items: [{ name: '', qty: 0, unitPrice: -5, discount: 0, lineTotal: '' }],
    discount: 999999,
    taxRate: 500,
    statedTotal: 'abc',
  });
  const fields = errors.map((e) => e.field);
  assert.ok(fields.includes('supplierName'));
  assert.ok(fields.includes('itemName'));
  assert.ok(fields.includes('itemQty'));
  assert.ok(fields.includes('itemPrice'));
  assert.ok(fields.includes('taxRate'));
  assert.ok(fields.includes('statedTotal'));
  assert.ok(errors.every((e) => /[\u0600-\u06FF]/.test(e.message)));

  assert.ok(
    validateInvoiceForSave({ supplierName: 'مورد', items: [{ name: '', qty: 1, unitPrice: '' }] })
      .some((e) => e.field === 'items')
  );
  assert.ok(
    validateInvoiceForSave({
      supplierName: 'مورد',
      items: [{ name: 'سكر', qty: 1, unitPrice: 100 }],
      discount: 101,
      taxRate: 0,
    }).some((e) => e.field === 'discount')
  );
  assert.deepEqual(
    validateInvoiceForSave({
      supplierName: 'مورد',
      items: [{ name: 'سكر', qty: 2, unitPrice: 1000, lineTotal: '' }],
      discount: 0,
      taxRate: 0,
      statedTotal: '',
      statedSubtotal: null,
      statedTax: null,
    }),
    []
  );
});
