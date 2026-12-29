// Phase 4: Excel debts (latest balance), per-currency totals, corrected
// purchase total, statedTotal null, and BLE write-method selection.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildCustomersAndDebts,
  computeTotalsByCurrency,
  correctedPurchaseTotal,
  groupTotalsByCurrency,
  saleBalanceDue,
  statedPurchaseTotal,
} from '../src/core/backupService.js';
import { chooseBleWriteMethod } from '../src/core/bluetoothPrinter.js';

const sale = (over = {}) => ({
  customerName: 'أحمد',
  currency: 'YER',
  paymentType: 'credit',
  total: 1000,
  previousBalance: 0,
  date: '2026-12-01',
  createdAt: 1000,
  ...over,
});

test('debt comes from the latest balance, not cumulative credit history', () => {
  const debts = buildCustomersAndDebts([
    sale({ total: 1000, previousBalance: 0, createdAt: 1000 }),
    sale({ total: 500, previousBalance: 1000, createdAt: 2000 }),
    // Later cash sale recording a settled (zero) balance.
    sale({ paymentType: 'cash', total: 200, previousBalance: 0, createdAt: 3000 }),
  ]);
  assert.equal(debts.length, 1);
  assert.equal(debts[0].latestBalanceDue, 0);
  assert.equal(debts[0].creditSalesTotal, 1500); // historical info only
});

test('latest credit balance includes previous balance once', () => {
  const debts = buildCustomersAndDebts([
    sale({ total: 1000, previousBalance: 0, createdAt: 1000 }),
    sale({ total: 500, previousBalance: 1000, createdAt: 2000 }),
  ]);
  assert.equal(debts[0].latestBalanceDue, 1500);
  assert.equal(saleBalanceDue(sale({ total: 500, previousBalance: 1000 })), 1500);
  assert.equal(
    saleBalanceDue(sale({ paymentType: 'cash', total: 500, previousBalance: 700 })),
    700
  );
});

test('debts are grouped per customer AND currency', () => {
  const debts = buildCustomersAndDebts([
    sale({ currency: 'YER', total: 1000, createdAt: 1000 }),
    sale({ currency: 'SAR', total: 50, createdAt: 1000 }),
  ]);
  assert.equal(debts.length, 2);
  const totals = computeTotalsByCurrency({ debts });
  assert.deepEqual(totals.debts, [
    { currency: 'SAR', total: 50, count: 1 },
    { currency: 'YER', total: 1000, count: 1 },
  ]);
});

test('purchase totals use corrected total and group per currency', () => {
  const invoices = [
    { currency: 'YER', statedTotal: 1200, audit: { computedTotal: 1000 } },
    { currency: 'YER', statedTotal: null, audit: { computedTotal: 300 } },
    { currency: 'USD', statedTotal: 40, audit: { computedTotal: 40 } },
  ];
  const totals = computeTotalsByCurrency({ invoices });
  assert.deepEqual(totals.purchases, [
    { currency: 'USD', total: 40, count: 1 },
    { currency: 'YER', total: 1300, count: 2 },
  ]);
});

test('statedTotal null stays null (excluded, never zero)', () => {
  assert.equal(statedPurchaseTotal({ statedTotal: null }), null);
  assert.equal(statedPurchaseTotal({ statedTotal: '' }), null);
  assert.equal(statedPurchaseTotal({}), null);
  assert.equal(statedPurchaseTotal({ statedTotal: 0 }), 0);
  // No corrected and no stated total: excluded from currency totals.
  assert.equal(correctedPurchaseTotal({ statedTotal: null }), null);
  const groups = groupTotalsByCurrency(
    [{ currency: 'YER', statedTotal: null }],
    (i) => i.currency,
    (i) => correctedPurchaseTotal(i)
  );
  assert.deepEqual(groups, []);
});

test('BLE write method follows characteristic properties', () => {
  const ack = {
    properties: { write: true, writeWithoutResponse: true },
    writeValueWithResponse() {},
    writeValueWithoutResponse() {},
  };
  assert.equal(chooseBleWriteMethod(ack), 'writeValueWithResponse');

  const noResponseOnly = {
    properties: { write: false, writeWithoutResponse: true },
    writeValueWithResponse() {},
    writeValueWithoutResponse() {},
  };
  assert.equal(chooseBleWriteMethod(noResponseOnly), 'writeValueWithoutResponse');

  const none = { properties: { write: false, writeWithoutResponse: false } };
  assert.equal(chooseBleWriteMethod(none), null);
});
