// Smart Accountant Pro workflow tests (v2.7.0):
// Custom account groups, dashboard rollups, group detail filters/sorting/credit-limit,
// period date range helpers, remittances with fee, FX exchange pairs, and CSV escaping.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SYSTEM_ACCOUNT_IDS,
  buildEffectiveLedger,
  buildExchangeEntryPair,
  buildGroupCsv,
  buildGroupSummary,
  buildRemittanceEntry,
  computeDashboardGroups,
  computePeriodDateRange,
  shiftDateRange,
  validateJournalEntry,
} from '../src/core/accounting.js';

test('custom account groups roll up debit/credit/net per currency without mixing', () => {
  const customGroups = [{ id: 'grp_monthly', name: 'زبائن الشهر', defaultType: 'customer', tone: 'blue' }];
  const ledger = buildEffectiveLedger({
    accounts: [
      { id: 'c1', name: 'عميل أ', type: 'customer', groupId: 'grp_monthly', creditLimit: 5000, openingBalances: { YER: { amount: 8000, side: 'debit' } } },
      { id: 'c2', name: 'عميل ب', type: 'customer', groupId: 'grp_monthly', openingBalances: { YER: { amount: 2000, side: 'credit' }, SAR: { amount: 100, side: 'debit' } } },
    ],
  });

  const cards = computeDashboardGroups({ ledger, customGroups, currency: 'YER' });
  const monthly = cards.find((g) => g.id === 'grp_monthly');
  assert.ok(monthly);
  assert.equal(monthly.accountCount, 2);
  assert.equal(monthly.debitTotal, 8000);
  assert.equal(monthly.creditTotal, 2000);
  assert.equal(monthly.netDebit, 6000);
  assert.equal(monthly.otherCurrencies.length, 1);
  assert.equal(monthly.otherCurrencies[0].currency, 'SAR');
  assert.equal(monthly.otherCurrencies[0].netDebit, 100);
});

test('group summary supports period filters, credit-limit warning, sorting, and safe CSV export', () => {
  const customGroups = [{ id: 'grp_test', name: 'مجموعة تجربة', defaultType: 'customer' }];
  const ledger = buildEffectiveLedger({
    accounts: [
      { id: 'a1', name: '=عميل متجاوز', type: 'customer', groupId: 'grp_test', accountCode: '201', creditLimit: 4000 },
      { id: 'a2', name: 'عميل دائن', type: 'customer', groupId: 'grp_test', accountCode: '202', creditLimit: 0 },
    ],
    journalEntries: [
      {
        id: 'j1',
        entryType: 'simple',
        date: '2026-12-10',
        currency: 'YER',
        memo: 'حركة 1',
        lines: [
          { accountId: 'a1', debit: 6000, credit: 0 },
          { accountId: SYSTEM_ACCOUNT_IDS.SALES_REVENUE, debit: 0, credit: 6000 },
        ],
      },
      {
        id: 'j2',
        entryType: 'receipt',
        date: '2026-12-15',
        currency: 'YER',
        memo: 'دفعة',
        lines: [
          { accountId: SYSTEM_ACCOUNT_IDS.CASH_MAIN, debit: 1500, credit: 0 },
          { accountId: 'a2', debit: 0, credit: 1500 },
        ],
      },
    ],
  });

  const decRange = computePeriodDateRange('monthly', '2026-12-29');
  assert.deepEqual(decRange, { fromDate: '2026-12-01', toDate: '2026-12-31' });
  const novRange = shiftDateRange('monthly', decRange.fromDate, decRange.toDate, -1);
  assert.deepEqual(novRange, { fromDate: '2026-11-01', toDate: '2026-11-30' });

  const sum = buildGroupSummary({
    ledger,
    customGroups,
    groupId: 'grp_test',
    currency: 'YER',
    fromDate: decRange.fromDate,
    toDate: decRange.toDate,
    sortBy: 'balance',
    sortDir: 'desc',
  });
  assert.equal(sum.rows.length, 2);
  assert.equal(sum.rows[0].id, 'a1');
  assert.equal(sum.rows[0].overLimit, true);
  assert.equal(sum.rows[0].txCount, 1);
  assert.equal(sum.totalDebitSide, 6000);
  assert.equal(sum.totalCreditSide, 1500);
  assert.equal(sum.netDebit, 4500);
  assert.equal(sum.netLabel, 'عليه');

  const csv = buildGroupCsv(sum);
  assert.match(csv, /"'=عميل متجاوز"/);
});

test('remittance with fee and FX currency exchange pair remain strictly balanced per currency', () => {
  const accountsMap = new Map([
    [SYSTEM_ACCOUNT_IDS.CASH_MAIN, { id: SYSTEM_ACCOUNT_IDS.CASH_MAIN, name: 'الصندوق الرئيسي', type: 'cash' }],
    [SYSTEM_ACCOUNT_IDS.TRANSFER_FEES, { id: SYSTEM_ACCOUNT_IDS.TRANSFER_FEES, name: 'رسوم الحوالات', type: 'expense' }],
    [SYSTEM_ACCOUNT_IDS.FX_CLEARING, { id: SYSTEM_ACCOUNT_IDS.FX_CLEARING, name: 'وسيط صرف العملات', type: 'other' }],
    ['sup1', { id: 'sup1', name: 'مورد', type: 'supplier' }],
  ]);

  const remit = buildRemittanceEntry({
    seq: 1,
    date: '2026-12-29',
    currency: 'YER',
    amount: 50000,
    feeAmount: 500,
    fromAccountId: SYSTEM_ACCOUNT_IDS.CASH_MAIN,
    toAccountId: 'sup1',
    memo: 'حوالة سداد مورد',
  });
  assert.equal(remit.refNumber, 'TR-0001');
  assert.equal(remit.lines.length, 3);
  assert.deepEqual(validateJournalEntry(remit, accountsMap), []);

  const fx = buildExchangeEntryPair({
    seq: 1,
    date: '2026-12-29',
    fromCurrency: 'SAR',
    fromAmount: 100,
    fromAccountId: SYSTEM_ACCOUNT_IDS.CASH_MAIN,
    toCurrency: 'YER',
    toAmount: 14000,
    toAccountId: SYSTEM_ACCOUNT_IDS.CASH_MAIN,
    exchangeRate: 140,
  });
  assert.equal(fx.outLeg.currency, 'SAR');
  assert.equal(fx.inLeg.currency, 'YER');
  assert.equal(fx.outLeg.fxGroupId, fx.inLeg.fxGroupId);
  assert.deepEqual(validateJournalEntry(fx.outLeg, accountsMap), []);
  assert.deepEqual(validateJournalEntry(fx.inLeg, accountsMap), []);
});
