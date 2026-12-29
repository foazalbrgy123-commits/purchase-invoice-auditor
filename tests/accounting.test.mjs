// Phase 1 Accounting Tests: Double-entry balance rules, multi-currency isolation,
// auto-projection of customers & suppliers, legacy unclassified invoice safety,
// receipt/payment vouchers, simple & compound entries, running statements,
// WhatsApp/CSV formula escaping, and backup v2 round-trip compatibility.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SYSTEM_ACCOUNT_IDS,
  autoCustomerAccountId,
  autoSupplierAccountId,
  buildAccountStatement,
  buildCompoundJournalEntry,
  buildEffectiveLedger,
  buildPaymentEntry,
  buildReceiptEntry,
  buildSimpleJournalEntry,
  buildStatementCsv,
  buildStatementWhatsAppText,
  buildVoucherWhatsAppText,
  computeAccountingOverview,
  computeAllAccountBalances,
  getUnclassifiedInvoices,
  validateAccountForSave,
  validateJournalEntry,
} from '../src/core/accounting.js';
import { computeSha256Hex, validateAndParseBackup } from '../src/core/backupService.js';

test('system accounts and virtual customer/supplier projection work without duplicates', () => {
  const ledger = buildEffectiveLedger({
    accounts: [
      {
        id: 'acc_sup_custom',
        name: 'شركة الروضة',
        type: 'supplier',
        linkedEntityKey: 'شركه الروضه',
        phone: '967770001111',
        openingBalances: { YER: { amount: 50000, side: 'credit' } },
      },
    ],
    sales: [
      { id: 's1', invoiceNumber: '0001', customerName: 'أحمد علي', paymentType: 'credit', total: 12000, currency: 'YER', date: '2026-12-20' },
      { id: 's2', invoiceNumber: '0002', customerName: 'عميل نقدي', paymentType: 'cash', total: 5000, currency: 'YER', date: '2026-12-20' },
    ],
    invoices: [
      { id: 'i1', invoiceNumber: 'P-1', supplierName: 'شركة الروضة', paymentType: 'credit', statedTotal: 20000, currency: 'YER', date: '2026-12-21' },
      { id: 'i2', invoiceNumber: 'P-2', supplierName: 'مورد قديم', statedTotal: 90000, currency: 'YER', date: '2026-12-10' },
    ],
  });

  // System accounts exist
  assert.ok(ledger.accountsMap.has(SYSTEM_ACCOUNT_IDS.CASH_MAIN));
  assert.ok(ledger.accountsMap.has(SYSTEM_ACCOUNT_IDS.SALES_REVENUE));
  assert.ok(ledger.accountsMap.has(SYSTEM_ACCOUNT_IDS.PURCHASES_EXPENSE));
  assert.ok(ledger.accountsMap.has(SYSTEM_ACCOUNT_IDS.CAPITAL));

  // Existing supplier merged with saved account (not duplicated)
  const rawdaMatches = ledger.accounts.filter((a) => a.type === 'supplier' && a.name === 'شركة الروضة');
  assert.equal(rawdaMatches.length, 1);
  assert.equal(rawdaMatches[0].id, 'acc_sup_custom');

  // Cash walk-in customer is not created as a debt customer account
  assert.equal(ledger.accounts.filter((a) => a.type === 'customer' && a.name === 'عميل نقدي').length, 0);

  // Credit sale customer is projected deterministically
  const ahmedId = autoCustomerAccountId('أحمد علي');
  assert.ok(ledger.accountsMap.has(ahmedId));

  // Legacy unclassified purchase invoice does NOT post fake debt or cash outflow
  assert.equal(getUnclassifiedInvoices([
    { id: 'i1', supplierName: 'شركة الروضة', paymentType: 'credit' },
    { id: 'i2', supplierName: 'مورد قديم' },
  ]).length, 1);

  const overview = computeAccountingOverview(ledger);
  // Supplier الروضة: 50,000 opening credit + 20,000 credit invoice = 70,000 owed
  assert.equal(overview.supplierOwedByCurrency.YER, 70000);
  // Customer أحمد علي: 12,000 debit owed
  assert.equal(overview.customerOwedByCurrency.YER, 12000);
  // Main cashbox: 5,000 cash sale only (legacy purchase did not touch cashbox!)
  assert.equal(overview.cashTotalsByCurrency.YER, 5000);
});

test('multi-currency balances stay strictly isolated', () => {
  const custId = autoCustomerAccountId('خالد');
  const ledger = buildEffectiveLedger({
    accounts: [
      { id: SYSTEM_ACCOUNT_IDS.CASH_MAIN, name: 'الصندوق الرئيسي', type: 'cash', isSystem: true, openingBalances: { SAR: { amount: 1000, side: 'debit' } } },
      { id: custId, name: 'خالد', type: 'customer', openingBalances: {} },
    ],
    sales: [
      { id: 's1', customerName: 'خالد', paymentType: 'credit', total: 10000, currency: 'YER', date: '2026-12-01' },
      { id: 's2', customerName: 'خالد', paymentType: 'credit', total: 200, currency: 'SAR', date: '2026-12-02' },
    ],
    journalEntries: [
      buildReceiptEntry({
        seq: 1,
        date: '2026-12-03',
        currency: 'SAR',
        amount: 50,
        boxAccountId: SYSTEM_ACCOUNT_IDS.CASH_MAIN,
        counterpartyAccountId: custId,
        memo: 'دفعة بالريال السعودي',
      }),
    ],
  });

  const balances = computeAllAccountBalances(ledger);
  const khaled = balances.get(custId);
  assert.equal(khaled.YER.amount, 10000);
  assert.equal(khaled.YER.shortLabel, 'عليه');
  assert.equal(khaled.SAR.amount, 150);
  assert.equal(khaled.SAR.shortLabel, 'عليه');

  const box = balances.get(SYSTEM_ACCOUNT_IDS.CASH_MAIN);
  assert.equal(box.SAR.amount, 1050);
  assert.equal(box.YER, undefined);
});

test('vouchers and simple/compound entries validate double-entry rules strictly', () => {
  const boxId = SYSTEM_ACCOUNT_IDS.CASH_MAIN;
  const expId = 'acc_exp_rent';
  const supId = autoSupplierAccountId('مخازن النخيل');
  const bankId = 'acc_bank_kuraimi';

  const accountsMap = new Map([
    [boxId, { id: boxId, name: 'الصندوق الرئيسي', type: 'cash' }],
    [bankId, { id: bankId, name: 'بنك الكريمي', type: 'bank' }],
    [expId, { id: expId, name: 'إيجار المحل', type: 'expense' }],
    [supId, { id: supId, name: 'مخازن النخيل', type: 'supplier' }],
  ]);

  // Valid receipt voucher
  const rv = buildReceiptEntry({ seq: 1, date: '2026-12-10', currency: 'YER', amount: 5000, boxAccountId: boxId, counterpartyAccountId: supId });
  assert.deepEqual(validateJournalEntry(rv, accountsMap), []);
  assert.equal(rv.refNumber, 'RV-0001');

  // Valid payment voucher
  const pv = buildPaymentEntry({ seq: 2, date: '2026-12-11', currency: 'YER', amount: 3000, boxAccountId: boxId, counterpartyAccountId: expId });
  assert.deepEqual(validateJournalEntry(pv, accountsMap), []);
  assert.equal(pv.refNumber, 'PV-0002');

  // Same account on both sides of simple entry rejected
  const sameAcc = buildSimpleJournalEntry({ seq: 1, date: '2026-12-12', currency: 'YER', amount: 1000, debitAccountId: boxId, creditAccountId: boxId });
  assert.match(validateJournalEntry(sameAcc, accountsMap).join(' '), /نفس الحساب/);

  // Valid compound entry (split rent + supplier payment from cash + bank)
  const validCompound = buildCompoundJournalEntry({
    seq: 3,
    date: '2026-12-12',
    currency: 'YER',
    memo: 'سداد إيجار ومورد',
    lines: [
      { accountId: expId, debit: 40000, credit: 0, memo: 'إيجار' },
      { accountId: supId, debit: 60000, credit: 0, memo: 'سداد مورد' },
      { accountId: boxId, debit: 0, credit: 30000, memo: 'نقد' },
      { accountId: bankId, debit: 0, credit: 70000, memo: 'حوالة كريمي' },
    ],
  });
  assert.deepEqual(validateJournalEntry(validCompound, accountsMap), []);

  // Unbalanced compound entry rejected
  const unbalanced = buildCompoundJournalEntry({
    seq: 4,
    date: '2026-12-12',
    currency: 'YER',
    lines: [
      { accountId: expId, debit: 40000, credit: 0 },
      { accountId: supId, debit: 60000, credit: 0 },
      { accountId: boxId, debit: 0, credit: 90000 },
    ],
  });
  assert.match(validateJournalEntry(unbalanced, accountsMap).join(' '), /غير متزن/);

  // Both debit & credit on same line rejected
  const bothSides = buildCompoundJournalEntry({
    seq: 5,
    date: '2026-12-12',
    currency: 'YER',
    lines: [
      { accountId: expId, debit: 100, credit: 100 },
      { accountId: boxId, debit: 0, credit: 100 },
    ],
  });
  assert.match(validateJournalEntry(bothSides, accountsMap).join(' '), /المدين والدائن معاً/);

  // Account validation catches duplicate name in same type & negative opening balance
  const dupErrors = validateAccountForSave(
    { name: 'إيجار المحل', type: 'expense', openingBalances: { YER: { amount: -10, side: 'debit' } } },
    Array.from(accountsMap.values())
  );
  assert.ok(dupErrors.length >= 2);
});

test('account statement carries opening balance across date range and escapes CSV/WhatsApp safely', () => {
  const supId = 'acc_sup_1';
  const ledger = buildEffectiveLedger({
    accounts: [
      {
        id: supId,
        name: '=مورد الإختبار',
        type: 'supplier',
        openingBalances: { YER: { amount: 10000, side: 'credit' } },
      },
    ],
    invoices: [
      { id: 'inv1', invoiceNumber: '101', supplierName: '=مورد الإختبار', paymentType: 'credit', statedTotal: 5000, currency: 'YER', date: '2026-12-01' },
      { id: 'inv2', invoiceNumber: '102', supplierName: '=مورد الإختبار', paymentType: 'credit', statedTotal: 8000, currency: 'YER', date: '2026-12-10' },
    ],
    journalEntries: [
      buildPaymentEntry({
        seq: 1,
        date: '2026-12-15',
        currency: 'YER',
        amount: 6000,
        boxAccountId: SYSTEM_ACCOUNT_IDS.CASH_MAIN,
        counterpartyAccountId: supId,
        memo: '+دفعة نقدية',
      }),
    ],
  });

  const stmt = buildAccountStatement({
    ledger,
    accountId: supId,
    currency: 'YER',
    fromDate: '2026-12-05',
    toDate: '2026-12-31',
  });

  // Opening balance = 10,000 + 5,000 (inv1 before fromDate) = 15,000 credit (له)
  assert.equal(stmt.opening.amount, 15000);
  assert.equal(stmt.opening.side, 'credit');
  assert.equal(stmt.rows.length, 2);
  // Row 1: inv2 credit 8,000 -> running 23,000 له
  assert.equal(stmt.rows[0].runningAmount, 23000);
  // Row 2: payment debit 6,000 -> running 17,000 له
  assert.equal(stmt.rows[1].runningAmount, 17000);
  assert.equal(stmt.closing.amount, 17000);
  assert.equal(stmt.closing.side, 'credit');

  const csv = buildStatementCsv(stmt, ledger.accountsMap.get(supId));
  assert.match(csv, /"'\+دفعة/);

  const boxStmt = buildAccountStatement({
    ledger,
    accountId: SYSTEM_ACCOUNT_IDS.CASH_MAIN,
    currency: 'YER',
  });
  const boxCsv = buildStatementCsv(boxStmt, ledger.accountsMap.get(SYSTEM_ACCOUNT_IDS.CASH_MAIN));
  assert.match(boxCsv, /"'=مورد/);

  const waStmt = buildStatementWhatsAppText(stmt, ledger.accountsMap.get(supId), 'تموينات التعاون');
  assert.match(waStmt, /17,000/);
  assert.match(waStmt, /له علينا/);

  const waVoucher = buildVoucherWhatsAppText(
    ledger.entries.find((e) => e.entryType === 'payment'),
    ledger.accountsMap,
    'تموينات التعاون'
  );
  assert.match(waVoucher, /سند صرف/);
  assert.match(waVoucher, /6,000/);
});

test('backup v2 preserves accounting tables and accepts older v2 backups without them', async () => {
  const data = {
    invoices: [],
    sales: [],
    salePrices: [],
    customItems: [],
    itemPacks: [],
    accounts: [{ id: 'acc_bank_1', name: 'محفظة جوالي', type: 'bank', openingBalances: {} }],
    journalEntries: [
      buildReceiptEntry({
        id: 'je_1',
        seq: 1,
        date: '2026-12-20',
        currency: 'YER',
        amount: 2500,
        boxAccountId: 'acc_bank_1',
        counterpartyAccountId: SYSTEM_ACCOUNT_IDS.CAPITAL,
      }),
    ],
    settings: [{ key: 'lastReceiptSeq', value: 1 }],
    customersAndDebts: [],
    localStorage: {},
  };
  const payload = {
    meta: {
      schemaVersion: 2,
      appName: 'تموينات التعاون',
      appId: 'altaawon-invoice-auditor',
      appVersion: '2.6.0',
      createdAtISO: '2026-12-29T00:00:00.000Z',
      includesApiKey: false,
    },
    data,
    integrity: { algorithm: 'sha256', sha256: await computeSha256Hex(JSON.stringify(data)) },
  };
  const res = await validateAndParseBackup(JSON.stringify(payload));
  assert.equal(res.ok, true);
  assert.equal(res.meta.counts.accounts, 1);
  assert.equal(res.meta.counts.journalEntries, 1);
  assert.equal(res.payload.data.accounts[0].name, 'محفظة جوالي');
  assert.equal(res.payload.data.settings[0].key, 'lastReceiptSeq');

  // Older v2 backup without accounts / journalEntries still restores cleanly
  const oldData = {
    invoices: [{ id: 'inv_1', supplierName: 'مورد', date: '2026-12-01', statedTotal: 100, items: [] }],
    sales: [],
    salePrices: [],
    customItems: [],
    itemPacks: [],
    settings: [],
    customersAndDebts: [],
    localStorage: {},
  };
  const oldPayload = {
    meta: {
      schemaVersion: 2,
      appName: 'تموينات التعاون',
      appId: 'altaawon-invoice-auditor',
      appVersion: '2.5.1',
      createdAtISO: '2026-12-28T00:00:00.000Z',
      includesApiKey: false,
    },
    data: oldData,
    integrity: { algorithm: 'sha256', sha256: await computeSha256Hex(JSON.stringify(oldData)) },
  };
  const oldRes = await validateAndParseBackup(JSON.stringify(oldPayload));
  assert.equal(oldRes.ok, true);
  assert.deepEqual(oldRes.payload.data.accounts, []);
  assert.deepEqual(oldRes.payload.data.journalEntries, []);
});
