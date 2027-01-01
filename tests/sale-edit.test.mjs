import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildEditableSaleDraft,
  isCashierDirty,
  isSaleSavedAndClean,
  snapshotSale,
} from '../src/core/leaveGuard.js';
import { buildCustomersAndDebts, saleBalanceDue } from '../src/core/backupService.js';

test('buildEditableSaleDraft preserves full credit sale with Arabic paymentType and all items', () => {
  const sale = {
    id: 'sale_101',
    seq: 12,
    invoiceNumber: '0012',
    date: '2027-01-01',
    customerName: 'مؤسسة الوفاء',
    paymentType: 'آجل',
    previousBalance: 5000,
    currency: 'YER',
    discount: 250,
    createdAt: 1700000000000,
    items: [
      { name: 'أرز بسمتي', unit: 'كيس', qty: '2', unitPrice: '8500', lineTotal: 17000 },
      { name: 'زيت طبخ', unit: 'كرتون', qty: 1, price: 4200, lineTotal: 4200 },
      { name: 'ملح ناعم', unit: 'حبة', qty: 3, unitPrice: 0, lineTotal: 0 },
    ],
  };

  const draft = buildEditableSaleDraft(sale, { fallbackCurrency: 'SAR', fallbackDate: '2026-12-30' });

  assert.equal(draft.id, 'sale_101');
  assert.equal(draft.seq, 12);
  assert.equal(draft.invoiceNumber, '0012');
  assert.equal(draft.isEditing, true);
  assert.equal(draft.date, '2027-01-01');
  assert.equal(draft.currency, 'YER');
  assert.equal(draft.paymentType, 'credit');
  assert.equal(draft.customerName, 'مؤسسة الوفاء');
  assert.equal(draft.previousBalance, 5000);
  assert.equal(draft.discount, 250);
  assert.equal(draft.createdAt, 1700000000000);
  assert.equal(draft.items.length, 3);
  assert.deepEqual(
    draft.items.map((it) => ({ name: it.name, unit: it.unit, qty: it.qty, unitPrice: it.unitPrice })),
    [
      { name: 'أرز بسمتي', unit: 'كيس', qty: 2, unitPrice: 8500 },
      { name: 'زيت طبخ', unit: 'كرتون', qty: 1, unitPrice: 4200 },
      { name: 'ملح ناعم', unit: 'حبة', qty: 3, unitPrice: 0 },
    ]
  );
  // Immediately after loading for edit, draft matches baseline and is not dirty.
  assert.equal(isCashierDirty(draft), false);
  // Mutating an item marks draft dirty.
  draft.items[0].qty = 3;
  assert.equal(isCashierDirty(draft), true);
  // Original sale was not mutated.
  assert.equal(sale.items[0].qty, '2');
});

test('buildEditableSaleDraft normalizes cash walk-in customer and missing unit/items safely', () => {
  const cashSale = {
    id: 'sale_202',
    seq: 20,
    invoiceNumber: '0020',
    date: '2027-01-01',
    customerName: 'عميل نقدي',
    paymentType: 'cash',
    previousBalance: 0,
    discount: 0,
    items: [{ name: 'ماء معدني', qty: 4, unitPrice: 150 }],
  };

  const draft = buildEditableSaleDraft(cashSale, { fallbackCurrency: 'YER' });
  assert.equal(draft.paymentType, 'cash');
  assert.equal(draft.customerName, '');
  assert.equal(draft.previousBalance, '');
  assert.equal(draft.items[0].unit, 'حبة');
  assert.equal(draft._baseline, snapshotSale(draft));

  const emptyItemsSale = { id: 'sale_empty', invoiceNumber: '0021', paymentType: 'cash', items: [] };
  const emptyDraft = buildEditableSaleDraft(emptyItemsSale, { fallbackCurrency: 'YER', fallbackDate: '2027-01-01' });
  assert.equal(emptyDraft.items.length, 1);
  assert.equal(emptyDraft.date, '2027-01-01');
});

test('buildEditableSaleDraft throws clear Arabic error on invalid or missing id', () => {
  assert.throws(() => buildEditableSaleDraft(null), /بيانات الفاتورة/);
  assert.throws(() => buildEditableSaleDraft({ invoiceNumber: '0099' }), /معرّف الفاتورة/);
});

test('updating a credit sale keeps same record and recalculates debt without duplication', () => {
  const original = {
    id: 'sale_debt_1',
    seq: 5,
    invoiceNumber: '0005',
    date: '2027-01-01',
    customerName: 'سالم العتيبي',
    paymentType: 'credit',
    previousBalance: 2000,
    total: 5000,
    currency: 'YER',
    createdAt: 1700000010000,
    items: [{ name: 'دقيق', unit: 'كيس', qty: 1, unitPrice: 5000, lineTotal: 5000 }],
  };

  const before = buildCustomersAndDebts([original]);
  assert.equal(before.length, 1);
  assert.equal(before[0].creditInvoicesCount, 1);
  assert.equal(before[0].creditSalesTotal, 5000);
  assert.equal(before[0].latestBalanceDue, 7000);

  const edited = { ...original, total: 8000, balanceDue: saleBalanceDue({ ...original, total: 8000 }) };
  const after = buildCustomersAndDebts([edited]);
  assert.equal(after.length, 1);
  assert.equal(after[0].creditInvoicesCount, 1);
  assert.equal(after[0].creditSalesTotal, 8000);
  assert.equal(after[0].latestBalanceDue, 10000);
});

test('isSaleSavedAndClean detects saved vs unsaved and modified drafts accurately', () => {
  assert.equal(isSaleSavedAndClean(null), false);
  assert.equal(
    isSaleSavedAndClean({
      id: 'sale_new',
      isEditing: false,
      invoiceNumber: '',
      items: [{ name: 'ماء', unit: 'كرتون', qty: 1, unitPrice: 1200 }],
    }),
    false
  );

  const saved = buildEditableSaleDraft({
    id: 'sale_saved_1',
    seq: 30,
    invoiceNumber: '0030',
    date: '2027-01-01',
    paymentType: 'cash',
    items: [{ name: 'ماء', unit: 'كرتون', qty: 2, unitPrice: 1200 }],
  });
  assert.equal(isSaleSavedAndClean(saved), true);

  saved.items[0].qty = 3;
  assert.equal(isSaleSavedAndClean(saved), false);
});

test('regression guard: cashier exposes three separate save, print, and save-print buttons', () => {
  const cashierSrc = fs.readFileSync(new URL('../src/ui/cashier.js', import.meta.url), 'utf8');
  assert.ok(cashierSrc.includes('id="btn-cashier-save"'));
  assert.ok(cashierSrc.includes('id="btn-cashier-print"'));
  assert.ok(cashierSrc.includes('id="btn-cashier-save-print"'));
  assert.ok(cashierSrc.includes('id="btn-cashier-preview"'));
  assert.ok(cashierSrc.includes('id="btn-cashier-share-wa"'));
});

test('regression guard: openSaleDetailModal uses onMount (not onBind) and main.js imports snapshotSale', () => {
  const mainSrc = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(mainSrc, /import\s*\{[\s\S]*\bsnapshotSale\b[\s\S]*\}\s*from\s*'\.\/core\/leaveGuard\.js'/);
  assert.match(mainSrc, /import\s*\{[\s\S]*\bbuildEditableSaleDraft\b[\s\S]*\}\s*from\s*'\.\/core\/leaveGuard\.js'/);

  const modalStart = mainSrc.indexOf('function openSaleDetailModal');
  const modalEnd = mainSrc.indexOf('function openInvoiceById');
  assert.ok(modalStart !== -1 && modalEnd > modalStart);
  const modalSlice = mainSrc.slice(modalStart, modalEnd);
  assert.ok(!modalSlice.includes('onBind('), 'openSaleDetailModal must not pass onBind to openModal');
  assert.ok(modalSlice.includes('onMount('), 'openSaleDetailModal must pass onMount to openModal');
  assert.ok(modalSlice.includes('closeAssistantSheet()'), 'openSaleDetailModal edit must close assistant sheet');
});
