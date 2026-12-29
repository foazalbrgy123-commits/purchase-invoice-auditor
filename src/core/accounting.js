// Pure Accounting Engine (Double-Entry, Multi-Currency, Zero DOM/IndexedDB dependencies)
// Covers Phase 1: Chart of Accounts, Cash/Bank Boxes, Receipt/Payment Vouchers,
// Simple & Compound Journal Entries, Customer & Supplier Debts, and Account Statements.
import {
  CURRENCIES,
  escapeSpreadsheetCell,
  formatMoneyPlain,
  normalizeArabic,
  roundMoney,
  todayISO,
  toNumber,
} from './utils.js';

export const SYSTEM_ACCOUNT_IDS = Object.freeze({
  CASH_MAIN: 'acc_cash_main',
  SALES_REVENUE: 'acc_sales_rev',
  PURCHASES_EXPENSE: 'acc_purchases_exp',
  CAPITAL: 'acc_capital',
  FX_CLEARING: 'acc_fx_clearing',
  TRANSFER_FEES: 'acc_exp_fees',
});

export const ACCOUNT_TYPES = Object.freeze({
  cash: { key: 'cash', label: 'صندوق نقدي', plural: 'الصناديق', normalSide: 'debit', icon: 'cash' },
  bank: { key: 'bank', label: 'بنك / محفظة', plural: 'البنوك والمحافظ', normalSide: 'debit', icon: 'database' },
  customer: { key: 'customer', label: 'عميل', plural: 'العملاء', normalSide: 'debit', icon: 'userPlus' },
  supplier: { key: 'supplier', label: 'مورد', plural: 'الموردون', normalSide: 'credit', icon: 'store' },
  expense: { key: 'expense', label: 'مصروف', plural: 'المصروفات', normalSide: 'debit', icon: 'trendingUp' },
  revenue: { key: 'revenue', label: 'إيراد', plural: 'الإيرادات', normalSide: 'credit', icon: 'chart' },
  equity: { key: 'equity', label: 'رأس مال / حقوق', plural: 'رأس المال', normalSide: 'credit', icon: 'shield' },
  other: { key: 'other', label: 'حساب آخر', plural: 'حسابات أخرى', normalSide: 'debit', icon: 'fileText' },
});

export const DEFAULT_ACCOUNT_GROUPS = Object.freeze([
  { id: 'grp_customers', name: 'العملاء', defaultType: 'customer', icon: 'userPlus', tone: 'blue', sortOrder: 1, isSystem: true },
  { id: 'grp_suppliers', name: 'الموزعون والموردون', defaultType: 'supplier', icon: 'store', tone: 'orange', sortOrder: 2, isSystem: true },
  { id: 'grp_boxes', name: 'الصناديق والبنوك', defaultType: 'cash', icon: 'cash', tone: 'green', sortOrder: 3, isSystem: true },
  { id: 'grp_expenses', name: 'المصروفات', defaultType: 'expense', icon: 'trendingUp', tone: 'red', sortOrder: 4, isSystem: true },
  { id: 'grp_revenue', name: 'الإيرادات ورأس المال', defaultType: 'revenue', icon: 'shield', tone: 'blue', sortOrder: 5, isSystem: true },
  { id: 'grp_other', name: 'حسابات أخرى', defaultType: 'other', icon: 'folder', tone: 'slate', sortOrder: 6, isSystem: true },
]);

export const ENTRY_TYPES = Object.freeze({
  receipt: { key: 'receipt', label: 'سند قبض', prefix: 'RV' },
  payment: { key: 'payment', label: 'سند صرف', prefix: 'PV' },
  remittance: { key: 'remittance', label: 'حوالة', prefix: 'TR' },
  exchange: { key: 'exchange', label: 'صرف عملات', prefix: 'FX' },
  simple: { key: 'simple', label: 'قيد بسيط', prefix: 'JV' },
  compound: { key: 'compound', label: 'قيد مركب', prefix: 'JV' },
  opening: { key: 'opening', label: 'رصيد افتتاحي', prefix: 'OP' },
  purchase: { key: 'purchase', label: 'فاتورة مشتريات', prefix: 'PUR' },
  sale: { key: 'sale', label: 'فاتورة مبيعات', prefix: 'SAL' },
});

export const PAYMENT_METHODS = Object.freeze({
  cash: 'نقداً',
  transfer: 'حوالة / بنك',
  cheque: 'شيك',
});

export const DEFAULT_SYSTEM_ACCOUNTS = Object.freeze([
  {
    id: SYSTEM_ACCOUNT_IDS.CASH_MAIN,
    code: '101',
    name: 'الصندوق الرئيسي',
    type: 'cash',
    groupId: 'grp_boxes',
    isSystem: true,
    phone: '',
    notes: 'صندوق النقدية الافتراضي للمحل',
    linkedEntityKey: '',
    openingBalances: {},
    creditLimit: 0,
  },
  {
    id: SYSTEM_ACCOUNT_IDS.CAPITAL,
    code: '301',
    name: 'رأس المال',
    type: 'equity',
    groupId: 'grp_revenue',
    isSystem: true,
    phone: '',
    notes: 'حساب حقوق الملكية ورأس المال',
    linkedEntityKey: '',
    openingBalances: {},
    creditLimit: 0,
  },
  {
    id: SYSTEM_ACCOUNT_IDS.SALES_REVENUE,
    code: '401',
    name: 'إيرادات المبيعات',
    type: 'revenue',
    groupId: 'grp_revenue',
    isSystem: true,
    phone: '',
    notes: 'تُرحّل إليه فواتير الكاشير تلقائياً',
    linkedEntityKey: '',
    openingBalances: {},
    creditLimit: 0,
  },
  {
    id: SYSTEM_ACCOUNT_IDS.PURCHASES_EXPENSE,
    code: '501',
    name: 'مشتريات البضاعة',
    type: 'expense',
    groupId: 'grp_expenses',
    isSystem: true,
    phone: '',
    notes: 'تُرحّل إليه فواتير المشتريات المصنفة نقداً أو آجلاً',
    linkedEntityKey: '',
    openingBalances: {},
    creditLimit: 0,
  },
  {
    id: SYSTEM_ACCOUNT_IDS.TRANSFER_FEES,
    code: '502',
    name: 'عمولات ورسوم الحوالات',
    type: 'expense',
    groupId: 'grp_expenses',
    isSystem: true,
    phone: '',
    notes: 'رسوم وعمولات الحوالات المالية والبنكية',
    linkedEntityKey: '',
    openingBalances: {},
    creditLimit: 0,
  },
  {
    id: SYSTEM_ACCOUNT_IDS.FX_CLEARING,
    code: '901',
    name: 'وسيط صرف العملات',
    type: 'other',
    groupId: 'grp_other',
    isSystem: true,
    phone: '',
    notes: 'حساب وسيط لموازنة قيود صرف العملات بكل عملة على حدة',
    linkedEntityKey: '',
    openingBalances: {},
    creditLimit: 0,
  },
]);

const BALANCE_EPS = 0.005;

function fnv1aHex(str) {
  let hash = 0x811c9dc5;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    hash ^= s.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function autoCustomerAccountId(name) {
  const norm = normalizeArabic(name || '') || 'عميل';
  return `acc_cust_${fnv1aHex(norm)}`;
}

export function autoSupplierAccountId(name) {
  const norm = normalizeArabic(name || '') || 'مورد';
  return `acc_sup_${fnv1aHex(norm)}`;
}

export function makeVoucherRef(entryType, seq) {
  const prefix = ENTRY_TYPES[entryType]?.prefix || 'JV';
  const n = Math.max(1, Math.floor(Number(seq) || 1));
  return `${prefix}-${String(n).padStart(4, '0')}`;
}

export function getCurrencyList() {
  return Object.values(CURRENCIES);
}

export function isBoxAccount(account) {
  return account?.type === 'cash' || account?.type === 'bank';
}

export function getEffectiveAccounts({
  accounts = [],
  invoices = [],
  sales = [],
  customSuppliers = [],
} = {}) {
  const byId = new Map();
  const customerByKey = new Map();
  const supplierByKey = new Map();

  // 1. Seed system accounts first so missing defaults always exist
  for (const sys of DEFAULT_SYSTEM_ACCOUNTS) {
    byId.set(sys.id, { ...sys, openingBalances: { ...(sys.openingBalances || {}) } });
  }

  // 2. Load saved accounts (override defaults with user edits like openingBalances)
  for (const raw of Array.isArray(accounts) ? accounts : []) {
    if (!raw?.id || !raw?.name) continue;
    const type = ACCOUNT_TYPES[raw.type] ? raw.type : 'other';
    const linkedEntityKey =
      String(raw.linkedEntityKey || '').trim() ||
      (type === 'customer' || type === 'supplier' ? normalizeArabic(raw.name) : '');
    const acc = {
      ...raw,
      type,
      linkedEntityKey,
      phone: String(raw.phone || '').trim(),
      notes: String(raw.notes || '').trim(),
      openingBalances:
        raw.openingBalances && typeof raw.openingBalances === 'object' ? { ...raw.openingBalances } : {},
    };
    byId.set(acc.id, acc);
    if (type === 'customer' && linkedEntityKey && !customerByKey.has(linkedEntityKey)) {
      customerByKey.set(linkedEntityKey, acc.id);
    }
    if (type === 'supplier' && linkedEntityKey && !supplierByKey.has(linkedEntityKey)) {
      supplierByKey.set(linkedEntityKey, acc.id);
    }
  }

  const ensureVirtualCustomer = (rawName) => {
    const clean = String(rawName || '').trim();
    if (!clean || normalizeArabic(clean) === normalizeArabic('عميل نقدي')) return null;
    const norm = normalizeArabic(clean);
    if (!norm) return null;
    if (customerByKey.has(norm)) return byId.get(customerByKey.get(norm));
    const id = autoCustomerAccountId(clean);
    if (!byId.has(id)) {
      const virtual = {
        id,
        code: '',
        name: clean,
        type: 'customer',
        isSystem: false,
        isVirtual: true,
        phone: '',
        notes: '',
        linkedEntityKey: norm,
        openingBalances: {},
      };
      byId.set(id, virtual);
      customerByKey.set(norm, id);
    }
    return byId.get(id);
  };

  const ensureVirtualSupplier = (rawName, phone = '') => {
    const clean = String(rawName || '').trim();
    if (!clean) return null;
    const norm = normalizeArabic(clean);
    if (!norm) return null;
    if (supplierByKey.has(norm)) {
      const existing = byId.get(supplierByKey.get(norm));
      if (existing && !existing.phone && phone) {
        return { ...existing, phone: String(phone).trim() };
      }
      return existing;
    }
    const id = autoSupplierAccountId(clean);
    if (!byId.has(id)) {
      const virtual = {
        id,
        code: '',
        name: clean,
        type: 'supplier',
        isSystem: false,
        isVirtual: true,
        phone: String(phone || '').trim(),
        notes: '',
        linkedEntityKey: norm,
        openingBalances: {},
      };
      byId.set(id, virtual);
      supplierByKey.set(norm, id);
    }
    return byId.get(id);
  };

  // 3. Project existing customSuppliers and suppliers from purchase invoices
  for (const sup of Array.isArray(customSuppliers) ? customSuppliers : []) {
    if (sup?.name) ensureVirtualSupplier(sup.name, sup.phone || '');
  }
  for (const inv of Array.isArray(invoices) ? invoices : []) {
    if (inv?.supplierName) ensureVirtualSupplier(inv.supplierName);
  }

  // 4. Project existing credit-sale customers (and named customers with debt)
  for (const s of Array.isArray(sales) ? sales : []) {
    const isCredit = s?.paymentType === 'credit' || s?.paymentType === 'آجل';
    const hasName = String(s?.customerName || '').trim();
    if (isCredit && hasName) {
      ensureVirtualCustomer(hasName);
    } else if (isCredit && !hasName) {
      ensureVirtualCustomer('عميل آجل');
    }
  }

  return {
    accounts: Array.from(byId.values()),
    accountsMap: byId,
    customerByKey,
    supplierByKey,
  };
}

function resolvePurchaseAmount(inv) {
  const computed = toNumber(inv?.audit?.computedTotal, NaN);
  if (Number.isFinite(computed) && computed > 0) return roundMoney(computed, 2);
  const stated = toNumber(inv?.statedTotal, NaN);
  if (Number.isFinite(stated) && stated > 0) return roundMoney(stated, 2);
  return 0;
}

/**
 * Combines saved double-entry journalEntries + account opening balances +
 * auto-linked Cashier sales + explicitly classified purchase invoices (cash/credit).
 * Legacy purchase invoices without paymentType are deliberately NOT auto-posted
 * so no phantom debts or cashbox outflows are fabricated.
 */
export function buildEffectiveLedger({
  accounts = [],
  journalEntries = [],
  invoices = [],
  sales = [],
  customSuppliers = [],
  defaultCurrency = 'YER',
} = {}) {
  const ctx = getEffectiveAccounts({ accounts, invoices, sales, customSuppliers });
  const { accountsMap, customerByKey, supplierByKey } = ctx;
  const entries = [];

  // 1. Account opening balances
  for (const acc of ctx.accounts) {
    const obs = acc.openingBalances || {};
    for (const [currency, raw] of Object.entries(obs)) {
      if (!CURRENCIES[currency]) continue;
      const amount = roundMoney(Math.max(0, toNumber(raw?.amount, 0)), 2);
      if (amount <= 0) continue;
      const normalSide = ACCOUNT_TYPES[acc.type]?.normalSide || 'debit';
      const side = raw?.side === 'credit' || raw?.side === 'debit' ? raw.side : normalSide;
      entries.push({
        id: `op_${acc.id}_${currency}`,
        entryType: 'opening',
        refNumber: 'OP',
        date: String(raw?.date || acc.openingDate || '').slice(0, 10) || '',
        currency,
        memo: `رصيد افتتاحي — ${acc.name}`,
        createdAt: 0,
        seq: 0,
        isSynthetic: true,
        isOpening: true,
        lines: [
          {
            accountId: acc.id,
            debit: side === 'debit' ? amount : 0,
            credit: side === 'credit' ? amount : 0,
            memo: 'رصيد افتتاحي',
          },
        ],
      });
    }
  }

  // 2. Manual journal entries & vouchers (receipt, payment, simple, compound, opening)
  for (const entry of Array.isArray(journalEntries) ? journalEntries : []) {
    if (!entry?.id || !Array.isArray(entry.lines) || entry.lines.length === 0) continue;
    entries.push({
      ...entry,
      currency: CURRENCIES[entry.currency] ? entry.currency : defaultCurrency,
      isSynthetic: false,
    });
  }

  // 3. Auto-linked Cashier sales
  for (const sale of Array.isArray(sales) ? sales : []) {
    if (!sale?.id) continue;
    const total = roundMoney(toNumber(sale.total, 0), 2);
    if (total <= 0) continue;
    const currency = CURRENCIES[sale.currency] ? sale.currency : defaultCurrency;
    const isCredit = sale.paymentType === 'credit' || sale.paymentType === 'آجل';
    const invLabel = sale.invoiceNumber ? `#${sale.invoiceNumber}` : sale.id;
    const custName = String(sale.customerName || '').trim();

    if (isCredit) {
      const targetName = custName || 'عميل آجل';
      const norm = normalizeArabic(targetName);
      const custId = customerByKey.get(norm) || autoCustomerAccountId(targetName);
      entries.push({
        id: `sal_${sale.id}`,
        entryType: 'sale',
        sourceType: 'sale',
        sourceId: sale.id,
        refNumber: invLabel,
        date: String(sale.date || '').slice(0, 10) || todayISO(),
        currency,
        memo: `مبيعات آجلة — ${targetName} (${invLabel})`,
        createdAt: Number(sale.createdAt || sale.updatedAt || 0),
        seq: Number(sale.seq || 0),
        isSynthetic: true,
        lines: [
          { accountId: custId, debit: total, credit: 0, memo: `فاتورة بيع آجلة ${invLabel}` },
          { accountId: SYSTEM_ACCOUNT_IDS.SALES_REVENUE, debit: 0, credit: total, memo: targetName },
        ],
      });
    } else {
      const boxId =
        sale.cashAccountId && accountsMap.has(sale.cashAccountId)
          ? sale.cashAccountId
          : SYSTEM_ACCOUNT_IDS.CASH_MAIN;
      entries.push({
        id: `sal_${sale.id}`,
        entryType: 'sale',
        sourceType: 'sale',
        sourceId: sale.id,
        refNumber: invLabel,
        date: String(sale.date || '').slice(0, 10) || todayISO(),
        currency,
        memo: `مبيعات نقدية${custName && custName !== 'عميل نقدي' ? ` — ${custName}` : ''} (${invLabel})`,
        createdAt: Number(sale.createdAt || sale.updatedAt || 0),
        seq: Number(sale.seq || 0),
        isSynthetic: true,
        lines: [
          { accountId: boxId, debit: total, credit: 0, memo: `فاتورة بيع نقدية ${invLabel}` },
          {
            accountId: SYSTEM_ACCOUNT_IDS.SALES_REVENUE,
            debit: 0,
            credit: total,
            memo: custName || 'عميل نقدي',
          },
        ],
      });
    }
  }

  // 4. Auto-linked Purchase invoices (ONLY when explicitly marked 'credit' or 'cash')
  for (const inv of Array.isArray(invoices) ? invoices : []) {
    if (!inv?.id) continue;
    const payType = inv.paymentType;
    if (payType !== 'credit' && payType !== 'cash') continue;
    const amount = resolvePurchaseAmount(inv);
    if (amount <= 0) continue;
    const currency = CURRENCIES[inv.currency] ? inv.currency : defaultCurrency;
    const supName = String(inv.supplierName || 'مورد غير محدد').trim() || 'مورد غير محدد';
    const invLabel = inv.invoiceNumber ? `#${inv.invoiceNumber}` : 'بدون رقم';

    if (payType === 'credit') {
      const norm = normalizeArabic(supName);
      const supId = supplierByKey.get(norm) || autoSupplierAccountId(supName);
      entries.push({
        id: `pur_${inv.id}`,
        entryType: 'purchase',
        sourceType: 'purchase',
        sourceId: inv.id,
        refNumber: invLabel,
        date: String(inv.date || '').slice(0, 10) || todayISO(),
        currency,
        memo: `مشتريات آجلة — ${supName} (${invLabel})`,
        createdAt: Number(inv.createdAt || inv.updatedAt || 0),
        seq: 0,
        isSynthetic: true,
        lines: [
          {
            accountId: SYSTEM_ACCOUNT_IDS.PURCHASES_EXPENSE,
            debit: amount,
            credit: 0,
            memo: supName,
          },
          {
            accountId: supId,
            debit: 0,
            credit: amount,
            memo: `فاتورة مشتريات آجلة ${invLabel}`,
          },
        ],
      });
    } else {
      const boxId =
        inv.cashAccountId && accountsMap.has(inv.cashAccountId)
          ? inv.cashAccountId
          : SYSTEM_ACCOUNT_IDS.CASH_MAIN;
      entries.push({
        id: `pur_${inv.id}`,
        entryType: 'purchase',
        sourceType: 'purchase',
        sourceId: inv.id,
        refNumber: invLabel,
        date: String(inv.date || '').slice(0, 10) || todayISO(),
        currency,
        memo: `مشتريات نقدية — ${supName} (${invLabel})`,
        createdAt: Number(inv.createdAt || inv.updatedAt || 0),
        seq: 0,
        isSynthetic: true,
        lines: [
          {
            accountId: SYSTEM_ACCOUNT_IDS.PURCHASES_EXPENSE,
            debit: amount,
            credit: 0,
            memo: supName,
          },
          {
            accountId: boxId,
            debit: 0,
            credit: amount,
            memo: `سداد نقدي لمشتريات ${supName} (${invLabel})`,
          },
        ],
      });
    }
  }

  return {
    ...ctx,
    entries,
  };
}

export function describeAccountBalance(accountType, netDebit) {
  const rounded = roundMoney(netDebit, 2);
  if (Math.abs(rounded) < BALANCE_EPS) {
    return { amount: 0, netDebit: 0, side: 'zero', shortLabel: 'متزن', detailLabel: 'متزن (0)' };
  }
  const abs = Math.abs(rounded);
  const isDebit = rounded > 0;

  if (accountType === 'customer') {
    return isDebit
      ? { amount: abs, netDebit: rounded, side: 'debit', shortLabel: 'عليه', detailLabel: 'عليه لنا (مدين)' }
      : { amount: abs, netDebit: rounded, side: 'credit', shortLabel: 'له', detailLabel: 'له رصيد دائن' };
  }
  if (accountType === 'supplier') {
    return isDebit
      ? { amount: abs, netDebit: rounded, side: 'debit', shortLabel: 'عليه', detailLabel: 'لنا عنده (مدين)' }
      : { amount: abs, netDebit: rounded, side: 'credit', shortLabel: 'له', detailLabel: 'له علينا (دائن)' };
  }
  if (accountType === 'cash' || accountType === 'bank') {
    return isDebit
      ? { amount: abs, netDebit: rounded, side: 'debit', shortLabel: 'متاح', detailLabel: 'رصيد متاح' }
      : { amount: abs, netDebit: rounded, side: 'credit', shortLabel: 'عجز', detailLabel: 'رصيد سالب / عجز' };
  }
  return isDebit
    ? { amount: abs, netDebit: rounded, side: 'debit', shortLabel: 'مدين', detailLabel: 'مدين' }
    : { amount: abs, netDebit: rounded, side: 'credit', shortLabel: 'دائن', detailLabel: 'دائن' };
}

/**
 * Computes balances for every account strictly separated by currency.
 * Never sums YER + SAR + USD into one number.
 */
export function computeAllAccountBalances(ledger) {
  const accountsMap = ledger?.accountsMap || new Map();
  const entries = Array.isArray(ledger?.entries) ? ledger.entries : [];
  const balances = new Map();

  for (const acc of accountsMap.values()) {
    balances.set(acc.id, {});
  }

  for (const entry of entries) {
    const cur = entry?.currency || 'YER';
    for (const line of entry.lines || []) {
      const accId = line?.accountId;
      if (!accId) continue;
      if (!balances.has(accId)) balances.set(accId, {});
      const perCur = balances.get(accId);
      if (!perCur[cur]) {
        perCur[cur] = { currency: cur, debit: 0, credit: 0, txCount: 0 };
      }
      perCur[cur].debit = roundMoney(perCur[cur].debit + Math.max(0, toNumber(line.debit, 0)), 2);
      perCur[cur].credit = roundMoney(perCur[cur].credit + Math.max(0, toNumber(line.credit, 0)), 2);
      if (!entry.isOpening) perCur[cur].txCount += 1;
    }
  }

  // Finalize descriptive labels per currency
  const out = new Map();
  for (const [accId, perCur] of balances.entries()) {
    const accType = accountsMap.get(accId)?.type || 'other';
    const finalized = {};
    for (const [cur, row] of Object.entries(perCur)) {
      const netDebit = roundMoney(row.debit - row.credit, 2);
      const desc = describeAccountBalance(accType, netDebit);
      finalized[cur] = {
        currency: cur,
        debit: row.debit,
        credit: row.credit,
        txCount: row.txCount,
        ...desc,
      };
    }
    out.set(accId, finalized);
  }
  return out;
}

export function getAccountBalancesList(balanceMap, accountId, { hideZero = false } = {}) {
  const perCur = balanceMap?.get(accountId) || {};
  return Object.values(perCur)
    .filter((b) => !hideZero || b.amount >= BALANCE_EPS)
    .sort((a, b) => a.currency.localeCompare(b.currency));
}

function addCurrencyTotal(target, currency, amount) {
  if (amount <= BALANCE_EPS) return;
  target[currency] = roundMoney((target[currency] || 0) + amount, 2);
}

/**
 * Summarizes cash/bank boxes, customer debts, and supplier debts strictly per currency.
 */
export function computeAccountingOverview(ledger) {
  const balanceMap = computeAllAccountBalances(ledger);
  const cashTotalsByCurrency = {};
  const customerOwedByCurrency = {}; // مدين — لنا عند العملاء
  const customerAdvanceByCurrency = {}; // دائن — للعملاء
  const supplierOwedByCurrency = {}; // دائن — علينا للموردين
  const supplierAdvanceByCurrency = {}; // مدين — لنا عند الموردين

  const boxes = [];
  const customers = [];
  const suppliers = [];

  for (const acc of ledger.accounts || []) {
    const perCur = getAccountBalancesList(balanceMap, acc.id);
    const enriched = { ...acc, balances: perCur };

    if (acc.type === 'cash' || acc.type === 'bank') {
      boxes.push(enriched);
      for (const b of perCur) {
        cashTotalsByCurrency[b.currency] = roundMoney(
          (cashTotalsByCurrency[b.currency] || 0) + b.netDebit,
          2
        );
      }
    } else if (acc.type === 'customer') {
      customers.push(enriched);
      for (const b of perCur) {
        if (b.side === 'debit') addCurrencyTotal(customerOwedByCurrency, b.currency, b.amount);
        if (b.side === 'credit') addCurrencyTotal(customerAdvanceByCurrency, b.currency, b.amount);
      }
    } else if (acc.type === 'supplier') {
      suppliers.push(enriched);
      for (const b of perCur) {
        if (b.side === 'credit') addCurrencyTotal(supplierOwedByCurrency, b.currency, b.amount);
        if (b.side === 'debit') addCurrencyTotal(supplierAdvanceByCurrency, b.currency, b.amount);
      }
    }
  }

  const maxMagnitude = (acc) =>
    acc.balances.reduce((max, b) => Math.max(max, Math.abs(b.amount || 0)), 0);

  customers.sort((a, b) => maxMagnitude(b) - maxMagnitude(a) || a.name.localeCompare(b.name, 'ar'));
  suppliers.sort((a, b) => maxMagnitude(b) - maxMagnitude(a) || a.name.localeCompare(b.name, 'ar'));
  boxes.sort((a, b) => (b.isSystem ? 1 : 0) - (a.isSystem ? 1 : 0) || a.name.localeCompare(b.name, 'ar'));

  return {
    balanceMap,
    boxes,
    customers,
    suppliers,
    cashTotalsByCurrency,
    customerOwedByCurrency,
    customerAdvanceByCurrency,
    supplierOwedByCurrency,
    supplierAdvanceByCurrency,
  };
}

/**
 * Finds unclassified legacy purchase invoices (no paymentType 'cash' | 'credit').
 */
export function getUnclassifiedInvoices(invoices = [], supplierKey = '') {
  const normFilter = supplierKey ? normalizeArabic(supplierKey) : '';
  return (Array.isArray(invoices) ? invoices : []).filter((inv) => {
    if (!inv?.id) return false;
    if (inv.paymentType === 'cash' || inv.paymentType === 'credit') return false;
    if (normFilter) {
      return normalizeArabic(inv.supplierName || 'مورد غير محدد') === normFilter;
    }
    return true;
  });
}

function compareEntriesChrono(a, b) {
  if (Boolean(a.isOpening) !== Boolean(b.isOpening)) return a.isOpening ? -1 : 1;
  const dateDiff = String(a.date || '').localeCompare(String(b.date || ''));
  if (dateDiff !== 0) return dateDiff;
  const seqDiff = (Number(a.seq) || 0) - (Number(b.seq) || 0);
  if (seqDiff !== 0) return seqDiff;
  return (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0);
}

/**
 * Builds a complete chronological account statement for one account & currency,
 * with opening balance carryover before `fromDate`, running balance per row,
 * and period totals.
 */
export function buildAccountStatement({
  ledger,
  accountId,
  currency = 'YER',
  fromDate = '',
  toDate = '',
} = {}) {
  const account = ledger?.accountsMap?.get(accountId) || null;
  const accType = account?.type || 'other';
  const cleanFrom = String(fromDate || '').slice(0, 10);
  const cleanTo = String(toDate || '').slice(0, 10);

  const relevant = [];
  for (const entry of ledger?.entries || []) {
    if ((entry.currency || 'YER') !== currency) continue;
    for (const line of entry.lines || []) {
      if (line.accountId !== accountId) continue;
      const otherNames = (entry.lines || [])
        .filter((l) => l.accountId !== accountId)
        .map((l) => ledger.accountsMap?.get(l.accountId)?.name || 'حساب')
        .filter((v, i, arr) => arr.indexOf(v) === i);
      relevant.push({
        entryId: entry.id,
        entryType: entry.entryType,
        typeLabel: ENTRY_TYPES[entry.entryType]?.label || entry.entryType,
        refNumber: entry.refNumber || '',
        date: String(entry.date || '').slice(0, 10),
        memo: line.memo || entry.memo || '',
        entryMemo: entry.memo || '',
        counterparty: otherNames.join('، '),
        debit: roundMoney(Math.max(0, toNumber(line.debit, 0)), 2),
        credit: roundMoney(Math.max(0, toNumber(line.credit, 0)), 2),
        isOpening: Boolean(entry.isOpening),
        isSynthetic: Boolean(entry.isSynthetic),
        sourceType: entry.sourceType || '',
        sourceId: entry.sourceId || '',
        seq: Number(entry.seq || 0),
        createdAt: Number(entry.createdAt || 0),
      });
    }
  }

  relevant.sort(compareEntriesChrono);

  let openingNetDebit = 0;
  let periodDebit = 0;
  let periodCredit = 0;
  const rows = [];

  for (const row of relevant) {
    const beforeFrom =
      row.isOpening && cleanFrom
        ? !row.date || row.date <= cleanFrom
        : Boolean(cleanFrom && row.date && row.date < cleanFrom);
    if (beforeFrom || (row.isOpening && !cleanFrom)) {
      openingNetDebit = roundMoney(openingNetDebit + row.debit - row.credit, 2);
      continue;
    }
    if (cleanTo && row.date && row.date > cleanTo) continue;

    periodDebit = roundMoney(periodDebit + row.debit, 2);
    periodCredit = roundMoney(periodCredit + row.credit, 2);
    const prevRunning = rows.length ? rows[rows.length - 1].runningNetDebit : openingNetDebit;
    const runningNetDebit = roundMoney(prevRunning + row.debit - row.credit, 2);
    const desc = describeAccountBalance(accType, runningNetDebit);
    rows.push({
      ...row,
      runningNetDebit,
      runningAmount: desc.amount,
      runningSide: desc.side,
      runningLabel: desc.shortLabel,
    });
  }

  const opening = describeAccountBalance(accType, openingNetDebit);
  const closingNetDebit = roundMoney(openingNetDebit + periodDebit - periodCredit, 2);
  const closing = describeAccountBalance(accType, closingNetDebit);

  return {
    accountId,
    accountName: account?.name || 'حساب غير معروف',
    accountType: accType,
    currency,
    fromDate: cleanFrom,
    toDate: cleanTo,
    opening,
    rows,
    periodDebit,
    periodCredit,
    closing,
  };
}

// ============================================================================
// Validation & Entry Builders
// ============================================================================

export function validateAccountForSave(account, existingAccounts = []) {
  const errors = [];
  const name = String(account?.name || '').trim();
  if (!name) errors.push('يرجى إدخال اسم الحساب.');
  if (!ACCOUNT_TYPES[account?.type]) errors.push('يرجى اختيار نوع الحساب.');

  const norm = normalizeArabic(name);
  const duplicate = (existingAccounts || []).find(
    (a) =>
      a &&
      a.id !== account?.id &&
      !a.isVirtual &&
      a.type === account?.type &&
      normalizeArabic(a.name) === norm
  );
  if (duplicate) {
    errors.push(`يوجد حساب آخر بنفس الاسم (${duplicate.name}) ضمن نفس التصنيف.`);
  }

  const obs = account?.openingBalances || {};
  for (const [cur, row] of Object.entries(obs)) {
    if (!CURRENCIES[cur]) continue;
    const raw = row?.amount;
    if (raw === '' || raw === null || raw === undefined) continue;
    const num = toNumber(raw, NaN);
    if (!Number.isFinite(num) || num < 0) {
      errors.push(`الرصيد الافتتاحي للعملة ${cur} يجب أن يكون رقماً موجباً أو صفراً.`);
    }
  }
  return errors;
}

export function validateJournalEntry(entry, accountsMap = new Map()) {
  const errors = [];
  if (!entry || typeof entry !== 'object') return ['بيانات القيد غير صالحة.'];
  if (!CURRENCIES[entry.currency]) errors.push('العملة المختارة غير مدعومة.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(entry.date || ''))) {
    errors.push('يرجى تحديد تاريخ صحيح.');
  }

  const lines = Array.isArray(entry.lines) ? entry.lines : [];
  if (lines.length < 2) {
    errors.push('القيد المحاسبي يجب أن يحتوي على طرفين (سطرين) على الأقل.');
    return errors;
  }

  let totalDebit = 0;
  let totalCredit = 0;
  let debitLines = 0;
  let creditLines = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const rowNum = i + 1;
    if (!line?.accountId || (accountsMap.size > 0 && !accountsMap.has(line.accountId))) {
      errors.push(`السطر ${rowNum}: يرجى اختيار حساب صالح.`);
    }
    const dRaw = line?.debit === '' || line?.debit === null || line?.debit === undefined ? 0 : toNumber(line.debit, NaN);
    const cRaw = line?.credit === '' || line?.credit === null || line?.credit === undefined ? 0 : toNumber(line.credit, NaN);
    if (!Number.isFinite(dRaw) || dRaw < 0 || !Number.isFinite(cRaw) || cRaw < 0) {
      errors.push(`السطر ${rowNum}: المبالغ يجب أن تكون أرقاماً غير سالبة.`);
      continue;
    }
    if (dRaw > 0 && cRaw > 0) {
      errors.push(`السطر ${rowNum}: لا يمكن وضع مبلغ في المدين والدائن معاً في نفس السطر.`);
      continue;
    }
    if (dRaw === 0 && cRaw === 0) {
      errors.push(`السطر ${rowNum}: يرجى إدخال مبلغ أكبر من الصفر.`);
      continue;
    }
    if (dRaw > 0) debitLines += 1;
    if (cRaw > 0) creditLines += 1;
    totalDebit = roundMoney(totalDebit + dRaw, 2);
    totalCredit = roundMoney(totalCredit + cRaw, 2);
  }

  if (debitLines === 0 || creditLines === 0) {
    errors.push('يجب أن يحتوي القيد على طرف مدين وطرف دائن على الأقل.');
  }

  if (
    entry.entryType !== 'compound' &&
    lines.length === 2 &&
    lines[0]?.accountId &&
    lines[0].accountId === lines[1]?.accountId
  ) {
    errors.push('لا يمكن أن يكون الطرف المدين والدائن نفس الحساب.');
  }

  const diff = roundMoney(totalDebit - totalCredit, 2);
  if (totalDebit <= 0 || Math.abs(diff) > BALANCE_EPS) {
    errors.push(
      `القيد غير متزن: إجمالي المدين (${totalDebit}) لا يساوي إجمالي الدائن (${totalCredit}) — الفرق ${Math.abs(diff)}.`
    );
  }

  return errors;
}

export function buildReceiptEntry({
  id = '',
  seq = 1,
  refNumber = '',
  date = todayISO(),
  currency = 'YER',
  amount,
  boxAccountId = SYSTEM_ACCOUNT_IDS.CASH_MAIN,
  counterpartyAccountId,
  paymentMethod = 'cash',
  referenceNumber = '',
  memo = '',
}) {
  const amt = roundMoney(toNumber(amount, NaN), 2);
  return {
    id: id || `je_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    entryType: 'receipt',
    seq,
    refNumber: refNumber || makeVoucherRef('receipt', seq),
    date: String(date || todayISO()).slice(0, 10),
    currency,
    paymentMethod: PAYMENT_METHODS[paymentMethod] ? paymentMethod : 'cash',
    referenceNumber: String(referenceNumber || '').trim(),
    memo: String(memo || '').trim() || 'سند قبض',
    lines: [
      { accountId: boxAccountId, debit: amt, credit: 0, memo: String(memo || '').trim() || 'قبض إلى الصندوق' },
      { accountId: counterpartyAccountId, debit: 0, credit: amt, memo: String(memo || '').trim() || 'دفعة مستلمة' },
    ],
  };
}

export function buildPaymentEntry({
  id = '',
  seq = 1,
  refNumber = '',
  date = todayISO(),
  currency = 'YER',
  amount,
  boxAccountId = SYSTEM_ACCOUNT_IDS.CASH_MAIN,
  counterpartyAccountId,
  paymentMethod = 'cash',
  referenceNumber = '',
  memo = '',
}) {
  const amt = roundMoney(toNumber(amount, NaN), 2);
  return {
    id: id || `je_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    entryType: 'payment',
    seq,
    refNumber: refNumber || makeVoucherRef('payment', seq),
    date: String(date || todayISO()).slice(0, 10),
    currency,
    paymentMethod: PAYMENT_METHODS[paymentMethod] ? paymentMethod : 'cash',
    referenceNumber: String(referenceNumber || '').trim(),
    memo: String(memo || '').trim() || 'سند صرف',
    lines: [
      { accountId: counterpartyAccountId, debit: amt, credit: 0, memo: String(memo || '').trim() || 'دفعة مصروفة' },
      { accountId: boxAccountId, debit: 0, credit: amt, memo: String(memo || '').trim() || 'صرف من الصندوق' },
    ],
  };
}

export function buildSimpleJournalEntry({
  id = '',
  seq = 1,
  refNumber = '',
  date = todayISO(),
  currency = 'YER',
  amount,
  debitAccountId,
  creditAccountId,
  referenceNumber = '',
  memo = '',
}) {
  const amt = roundMoney(toNumber(amount, NaN), 2);
  return {
    id: id || `je_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    entryType: 'simple',
    seq,
    refNumber: refNumber || makeVoucherRef('simple', seq),
    date: String(date || todayISO()).slice(0, 10),
    currency,
    paymentMethod: 'cash',
    referenceNumber: String(referenceNumber || '').trim(),
    memo: String(memo || '').trim() || 'قيد بسيط',
    lines: [
      { accountId: debitAccountId, debit: amt, credit: 0, memo: String(memo || '').trim() },
      { accountId: creditAccountId, debit: 0, credit: amt, memo: String(memo || '').trim() },
    ],
  };
}

export function buildCompoundJournalEntry({
  id = '',
  seq = 1,
  refNumber = '',
  date = todayISO(),
  currency = 'YER',
  lines = [],
  referenceNumber = '',
  memo = '',
}) {
  const cleanLines = (Array.isArray(lines) ? lines : []).map((l) => ({
    accountId: String(l?.accountId || '').trim(),
    debit:
      l?.debit === '' || l?.debit === null || l?.debit === undefined
        ? 0
        : roundMoney(toNumber(l.debit, NaN), 2),
    credit:
      l?.credit === '' || l?.credit === null || l?.credit === undefined
        ? 0
        : roundMoney(toNumber(l.credit, NaN), 2),
    memo: String(l?.memo || '').trim(),
  }));
  return {
    id: id || `je_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    entryType: 'compound',
    seq,
    refNumber: refNumber || makeVoucherRef('compound', seq),
    date: String(date || todayISO()).slice(0, 10),
    currency,
    paymentMethod: 'cash',
    referenceNumber: String(referenceNumber || '').trim(),
    memo: String(memo || '').trim() || 'قيد مركب',
    lines: cleanLines,
  };
}

// ============================================================================
// WhatsApp & Excel/CSV Exporters
// ============================================================================

export function buildStatementWhatsAppText(statement, account, storeName = 'تموينات التعاون') {
  const cur = statement.currency || 'YER';
  const lines = [];
  lines.push(`السلام عليكم ورحمة الله وبركاته،`);
  lines.push(`كشف حساب: *${account?.name || statement.accountName}*`);
  lines.push(`من: ${storeName}`);
  lines.push(`العملة: ${CURRENCIES[cur]?.name || cur} (${cur})`);
  if (statement.fromDate || statement.toDate) {
    lines.push(`الفترة: ${statement.fromDate || 'البداية'} إلى ${statement.toDate || todayISO()}`);
  }
  lines.push(`────────────────`);
  if (statement.opening.amount > 0) {
    lines.push(
      `الرصيد السابق: ${formatMoneyPlain(statement.opening.amount, cur)} (${statement.opening.shortLabel})`
    );
  }
  const shownRows = statement.rows.slice(-20);
  if (statement.rows.length > shownRows.length) {
    lines.push(`(عرض آخر ${shownRows.length} حركة من أصل ${statement.rows.length})`);
  }
  for (const r of shownRows) {
    const move =
      r.debit > 0
        ? `مدين ${formatMoneyPlain(r.debit, cur)}`
        : `دائن ${formatMoneyPlain(r.credit, cur)}`;
    const ref = r.refNumber ? ` [${r.refNumber}]` : '';
    lines.push(`• ${r.date}${ref}: ${r.memo || r.typeLabel} — ${move} ← الرصيد: ${formatMoneyPlain(r.runningAmount, cur)} (${r.runningLabel})`);
  }
  lines.push(`────────────────`);
  lines.push(`إجمالي المدين: ${formatMoneyPlain(statement.periodDebit, cur)}`);
  lines.push(`إجمالي الدائن: ${formatMoneyPlain(statement.periodCredit, cur)}`);
  lines.push(
    `*الرصيد النهائي: ${formatMoneyPlain(statement.closing.amount, cur)} (${statement.closing.detailLabel})*`
  );
  return lines.join('\n');
}

export function buildVoucherWhatsAppText(entry, accountsMap = new Map(), storeName = 'تموينات التعاون') {
  const cur = entry.currency || 'YER';
  const typeLabel = ENTRY_TYPES[entry.entryType]?.label || 'سند محاسبي';
  const amount = roundMoney(
    (entry.lines || []).reduce((s, l) => s + Math.max(0, toNumber(l.debit, 0)), 0),
    2
  );
  const lines = [
    `*${typeLabel}* — ${storeName}`,
    `رقم السند: ${entry.refNumber || entry.id}`,
    `التاريخ: ${entry.date || todayISO()}`,
    `المبلغ: *${formatMoneyPlain(amount, cur)}*`,
  ];
  if (entry.entryType === 'receipt' || entry.entryType === 'payment') {
    const boxLine = entry.lines.find((l) => (entry.entryType === 'receipt' ? l.debit > 0 : l.credit > 0));
    const partyLine = entry.lines.find((l) => (entry.entryType === 'receipt' ? l.credit > 0 : l.debit > 0));
    const boxName = accountsMap.get(boxLine?.accountId)?.name || 'الصندوق';
    const partyName = accountsMap.get(partyLine?.accountId)?.name || 'الحساب';
    lines.push(entry.entryType === 'receipt' ? `استلمنا من: ${partyName}` : `صُرف إلى: ${partyName}`);
    lines.push(`الصندوق/البنك: ${boxName}`);
    if (entry.paymentMethod && PAYMENT_METHODS[entry.paymentMethod]) {
      lines.push(`طريقة الدفع: ${PAYMENT_METHODS[entry.paymentMethod]}`);
    }
    if (entry.referenceNumber) {
      lines.push(`المرجع/الحوالة: ${entry.referenceNumber}`);
    }
  }
  if (entry.memo) lines.push(`البيان: ${entry.memo}`);
  return lines.join('\n');
}

export function buildStatementCsv(statement, account) {
  const headers = [
    'التاريخ',
    'النوع',
    'المرجع',
    'البيان',
    'الحساب المقابل',
    'مدين (عليه)',
    'دائن (له)',
    'الرصيد',
    'الحالة',
    'العملة',
  ];
  const csvEsc = (v) =>
    `"${String(typeof v === 'string' ? escapeSpreadsheetCell(v) : (v ?? '')).replaceAll('"', '""')}"`;

  const outRows = [];
  outRows.push(
    [
      statement.fromDate || '',
      'رصيد افتتاحي',
      'OP',
      `رصيد افتتاحي — ${account?.name || statement.accountName}`,
      '',
      statement.opening.side === 'debit' ? statement.opening.amount : 0,
      statement.opening.side === 'credit' ? statement.opening.amount : 0,
      statement.opening.amount,
      statement.opening.shortLabel,
      statement.currency,
    ]
      .map(csvEsc)
      .join(',')
  );

  for (const r of statement.rows || []) {
    outRows.push(
      [
        r.date,
        r.typeLabel,
        r.refNumber,
        r.memo,
        r.counterparty,
        r.debit,
        r.credit,
        r.runningAmount,
        r.runningLabel,
        statement.currency,
      ]
        .map(csvEsc)
        .join(',')
    );
  }

  outRows.push(
    [
      statement.toDate || todayISO(),
      'الإجمالي / النهائي',
      '',
      '',
      '',
      statement.periodDebit,
      statement.periodCredit,
      statement.closing.amount,
      statement.closing.detailLabel,
      statement.currency,
    ]
      .map(csvEsc)
      .join(',')
  );

  return '\uFEFF' + [headers.map(csvEsc).join(','), ...outRows].join('\r\n');
}

// ============================================================================
// Custom Account Groups, Smart Period Filters, Remittances & Currency Exchange
// (Matches the fast daily workflow of Smart Accountant Pro)
// ============================================================================

export function defaultGroupIdForType(type) {
  switch (type) {
    case 'customer': return 'grp_customers';
    case 'supplier': return 'grp_suppliers';
    case 'cash':
    case 'bank': return 'grp_boxes';
    case 'expense': return 'grp_expenses';
    case 'revenue':
    case 'equity': return 'grp_revenue';
    default: return 'grp_other';
  }
}

export function getEffectiveAccountGroups(customGroups = []) {
  const byId = new Map();
  for (const g of DEFAULT_ACCOUNT_GROUPS) {
    byId.set(g.id, { ...g });
  }
  let maxOrder = DEFAULT_ACCOUNT_GROUPS.length;
  for (const raw of Array.isArray(customGroups) ? customGroups : []) {
    if (!raw?.id || !String(raw.name || '').trim()) continue;
    const prev = byId.get(raw.id);
    maxOrder += 1;
    byId.set(raw.id, {
      id: String(raw.id),
      name: String(raw.name).trim(),
      defaultType: ACCOUNT_TYPES[raw.defaultType] ? raw.defaultType : prev?.defaultType || 'customer',
      icon: String(raw.icon || prev?.icon || 'folder'),
      tone: String(raw.tone || prev?.tone || 'blue'),
      sortOrder: Number.isFinite(Number(raw.sortOrder)) ? Number(raw.sortOrder) : prev?.sortOrder || maxOrder,
      isSystem: Boolean(prev?.isSystem || raw.isSystem),
    });
  }
  return Array.from(byId.values()).sort(
    (a, b) => (a.sortOrder || 999) - (b.sortOrder || 999) || a.name.localeCompare(b.name, 'ar')
  );
}

export function resolveAccountGroupId(account, groups = DEFAULT_ACCOUNT_GROUPS) {
  const rawId = String(account?.groupId || '').trim();
  if (rawId && groups.some((g) => g.id === rawId)) return rawId;
  return defaultGroupIdForType(account?.type);
}

function pad2Iso(n) {
  return String(Math.max(0, Math.floor(Number(n) || 0))).padStart(2, '0');
}

function formatDateLocal(d) {
  return `${d.getFullYear()}-${pad2Iso(d.getMonth() + 1)}-${pad2Iso(d.getDate())}`;
}

export function computePeriodDateRange(period = 'all', anchorISO = todayISO()) {
  if (!period || period === 'all') return { fromDate: '', toDate: '' };
  const clean = /^\d{4}-\d{2}-\d{2}$/.test(String(anchorISO || '')) ? anchorISO : todayISO();
  const [y, m, d] = clean.split('-').map((x) => parseInt(x, 10));
  if (period === 'daily') {
    return { fromDate: clean, toDate: clean };
  }
  if (period === 'monthly') {
    const start = new Date(y, m - 1, 1);
    const end = new Date(y, m, 0);
    return { fromDate: formatDateLocal(start), toDate: formatDateLocal(end) };
  }
  if (period === 'yearly') {
    return { fromDate: `${y}-01-01`, toDate: `${y}-12-31` };
  }
  return { fromDate: '', toDate: '' };
}

export function shiftDateRange(period = 'monthly', fromDate = '', toDate = '', direction = 1) {
  const step = direction < 0 ? -1 : 1;
  const baseStr = /^\d{4}-\d{2}-\d{2}$/.test(String(fromDate || ''))
    ? fromDate
    : /^\d{4}-\d{2}-\d{2}$/.test(String(toDate || ''))
      ? toDate
      : todayISO();
  const [y, m, d] = baseStr.split('-').map((x) => parseInt(x, 10));
  if (period === 'daily') {
    const dt = new Date(y, m - 1, d + step);
    const iso = formatDateLocal(dt);
    return { fromDate: iso, toDate: iso };
  }
  if (period === 'yearly') {
    return { fromDate: `${y + step}-01-01`, toDate: `${y + step}-12-31` };
  }
  // default: monthly step
  const dt = new Date(y, m - 1 + step, 1);
  return computePeriodDateRange('monthly', formatDateLocal(dt));
}

/**
 * Computes dashboard group cards with exact per-currency debit/credit/net totals
 * (never mixing currencies into a single number).
 */
export function computeDashboardGroups({ ledger, customGroups = [], currency = 'YER' } = {}) {
  const groups = getEffectiveAccountGroups(customGroups);
  const balanceMap = computeAllAccountBalances(ledger);
  const activeCur = CURRENCIES[currency] ? currency : 'YER';

  return groups.map((group) => {
    const members = (ledger?.accounts || []).filter(
      (acc) => resolveAccountGroupId(acc, groups) === group.id
    );
    let debitTotal = 0; // عليه / مدين (positive netDebit)
    let creditTotal = 0; // له / دائن (negative netDebit)
    let txCount = 0;
    const perCurrencyNet = {};

    for (const acc of members) {
      const list = getAccountBalancesList(balanceMap, acc.id);
      for (const b of list) {
        if (b.amount >= BALANCE_EPS) {
          perCurrencyNet[b.currency] = roundMoney((perCurrencyNet[b.currency] || 0) + b.netDebit, 2);
        }
        if (b.currency === activeCur) {
          txCount += b.txCount || 0;
          if (b.netDebit > BALANCE_EPS) debitTotal = roundMoney(debitTotal + b.netDebit, 2);
          else if (b.netDebit < -BALANCE_EPS) creditTotal = roundMoney(creditTotal + Math.abs(b.netDebit), 2);
        }
      }
    }

    const netDebit = roundMoney(debitTotal - creditTotal, 2);
    const otherCurrencies = Object.entries(perCurrencyNet)
      .filter(([cur, val]) => cur !== activeCur && Math.abs(val) >= BALANCE_EPS)
      .map(([cur, val]) => ({ currency: cur, netDebit: val }));

    return {
      ...group,
      accountCount: members.length,
      currency: activeCur,
      debitTotal,
      creditTotal,
      netDebit,
      txCount,
      otherCurrencies,
    };
  });
}

/**
 * Computes the Smart-Accountant-style Group Detail view:
 * per-account rows filtered by date range & currency, transaction count badge,
 * credit limit warning, flexible sorting, and sticky bottom summary bar.
 */
export function buildGroupSummary({
  ledger,
  customGroups = [],
  groupId,
  currency = 'YER',
  filterByCurrency = true,
  fromDate = '',
  toDate = '',
  sortBy = 'date', // 'date' | 'name' | 'balance' | 'txCount'
  sortDir = 'desc', // 'asc' | 'desc'
  searchQuery = '',
} = {}) {
  const groups = getEffectiveAccountGroups(customGroups);
  const group = groups.find((g) => g.id === groupId) || groups[0];
  const activeCur = CURRENCIES[currency] ? currency : 'YER';
  const cleanFrom = String(fromDate || '').slice(0, 10);
  const cleanTo = String(toDate || '').slice(0, 10);
  const q = normalizeArabic(searchQuery);

  const memberIds = new Set();
  const members = (ledger?.accounts || []).filter((acc) => {
    const match = resolveAccountGroupId(acc, groups) === group.id;
    if (!match) return false;
    if (q && !normalizeArabic(`${acc.name} ${acc.code || ''} ${acc.accountCode || ''} ${acc.phone || ''}`).includes(q)) {
      return false;
    }
    memberIds.add(acc.id);
    return true;
  });

  // Aggregate movements per account respecting date range & currency filter
  const statsByAcc = new Map();
  for (const acc of members) {
    statsByAcc.set(acc.id, {
      debit: 0,
      credit: 0,
      txCount: 0,
      latestDate: '',
      latestTs: 0,
      byCurrency: {},
    });
  }

  for (const entry of ledger?.entries || []) {
    const eCur = entry?.currency || 'YER';
    const eDate = String(entry?.date || '').slice(0, 10);
    if (!entry.isOpening) {
      if (cleanFrom && eDate && eDate < cleanFrom) continue;
      if (cleanTo && eDate && eDate > cleanTo) continue;
    } else if (cleanTo && eDate && eDate > cleanTo) {
      continue;
    }

    for (const line of entry.lines || []) {
      const st = statsByAcc.get(line?.accountId);
      if (!st) continue;
      const d = Math.max(0, toNumber(line.debit, 0));
      const c = Math.max(0, toNumber(line.credit, 0));
      if (!st.byCurrency[eCur]) st.byCurrency[eCur] = { debit: 0, credit: 0, txCount: 0 };
      st.byCurrency[eCur].debit = roundMoney(st.byCurrency[eCur].debit + d, 2);
      st.byCurrency[eCur].credit = roundMoney(st.byCurrency[eCur].credit + c, 2);
      if (!entry.isOpening) st.byCurrency[eCur].txCount += 1;

      if (!filterByCurrency || eCur === activeCur) {
        if (eCur === activeCur || !filterByCurrency) {
          // Bottom summary strictly tracks activeCur so currencies are NEVER summed together!
          if (eCur === activeCur) {
            st.debit = roundMoney(st.debit + d, 2);
            st.credit = roundMoney(st.credit + c, 2);
            if (!entry.isOpening) st.txCount += 1;
          }
          if (!entry.isOpening && eDate) {
            if (eDate > st.latestDate) st.latestDate = eDate;
            const ts = Number(entry.createdAt || entry.updatedAt || 0);
            if (ts > st.latestTs) st.latestTs = ts;
          }
        }
      }
    }
  }

  const rows = members.map((acc) => {
    const st = statsByAcc.get(acc.id);
    const netDebit = roundMoney(st.debit - st.credit, 2);
    const desc = describeAccountBalance(acc.type, netDebit);
    const creditLimit = Math.max(0, toNumber(acc.creditLimit, 0));
    const overLimit =
      creditLimit > 0 &&
      ((acc.type === 'supplier' && netDebit < -creditLimit) ||
        (acc.type !== 'supplier' && netDebit > creditLimit));
    const otherBalances = Object.entries(st.byCurrency)
      .filter(([cur, v]) => cur !== activeCur && Math.abs(v.debit - v.credit) >= BALANCE_EPS)
      .map(([cur, v]) => {
        const net = roundMoney(v.debit - v.credit, 2);
        return { currency: cur, ...describeAccountBalance(acc.type, net) };
      });
    const totalTxAll = filterByCurrency
      ? st.txCount
      : Object.values(st.byCurrency).reduce((s, v) => s + v.txCount, 0);

    return {
      ...acc,
      displayCode: acc.accountCode || acc.code || '',
      creditLimit,
      overLimit,
      currency: activeCur,
      debit: st.debit,
      credit: st.credit,
      netDebit,
      balanceAmount: desc.amount,
      balanceSide: desc.side,
      balanceLabel: desc.shortLabel,
      txCount: totalTxAll,
      latestDate: st.latestDate,
      latestTs: st.latestTs,
      otherBalances,
    };
  });

  const dir = sortDir === 'asc' ? 1 : -1;
  rows.sort((a, b) => {
    if (sortBy === 'name') return dir * a.name.localeCompare(b.name, 'ar');
    if (sortBy === 'balance') {
      const diff = Math.abs(a.netDebit) - Math.abs(b.netDebit);
      if (Math.abs(diff) > BALANCE_EPS) return dir * diff;
    } else if (sortBy === 'txCount') {
      const diff = a.txCount - b.txCount;
      if (diff !== 0) return dir * diff;
    } else {
      // 'date'
      const d = String(a.latestDate || '').localeCompare(String(b.latestDate || ''));
      if (d !== 0) return dir * d;
      const t = (a.latestTs || 0) - (b.latestTs || 0);
      if (t !== 0) return dir * t;
    }
    return a.name.localeCompare(b.name, 'ar');
  });

  // Sticky bottom summary totals (strictly in activeCur!)
  let totalDebitSide = 0; // مجموع الأرصدة «عليه»
  let totalCreditSide = 0; // مجموع الأرصدة «له»
  for (const r of rows) {
    if (r.netDebit > BALANCE_EPS) totalDebitSide = roundMoney(totalDebitSide + r.netDebit, 2);
    else if (r.netDebit < -BALANCE_EPS) totalCreditSide = roundMoney(totalCreditSide + Math.abs(r.netDebit), 2);
  }
  const netDebit = roundMoney(totalDebitSide - totalCreditSide, 2);

  return {
    group,
    currency: activeCur,
    rows,
    totalDebitSide,
    totalCreditSide,
    netDebit,
    netAmount: Math.abs(netDebit),
    netSide: Math.abs(netDebit) < BALANCE_EPS ? 'zero' : netDebit > 0 ? 'debit' : 'credit',
    netLabel: Math.abs(netDebit) < BALANCE_EPS ? 'متزن' : netDebit > 0 ? 'عليه' : 'له',
  };
}

/**
 * Remittance / Transfer voucher («حوالة جديدة»):
 * Optional transfer fee produces a balanced 3-line compound entry.
 */
export function buildRemittanceEntry({
  id = '',
  seq = 1,
  refNumber = '',
  date = todayISO(),
  currency = 'YER',
  amount,
  feeAmount = 0,
  fromAccountId,
  toAccountId,
  feeAccountId = SYSTEM_ACCOUNT_IDS.TRANSFER_FEES,
  referenceNumber = '',
  memo = '',
}) {
  const amt = roundMoney(toNumber(amount, NaN), 2);
  const fee = roundMoney(Math.max(0, toNumber(feeAmount, 0)), 2);
  const totalOut = roundMoney(amt + fee, 2);
  const baseMemo = String(memo || '').trim() || 'حوالة مالية';
  const lines = [
    { accountId: toAccountId, debit: amt, credit: 0, memo: baseMemo },
  ];
  if (fee > 0) {
    lines.push({
      accountId: feeAccountId || SYSTEM_ACCOUNT_IDS.TRANSFER_FEES,
      debit: fee,
      credit: 0,
      memo: `عمولة حوالة — ${baseMemo}`,
    });
  }
  lines.push({ accountId: fromAccountId, debit: 0, credit: totalOut, memo: baseMemo });

  return {
    id: id || `je_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    entryType: 'remittance',
    seq,
    refNumber: refNumber || makeVoucherRef('remittance', seq),
    date: String(date || todayISO()).slice(0, 10),
    currency,
    paymentMethod: 'transfer',
    feeAmount: fee,
    referenceNumber: String(referenceNumber || '').trim(),
    memo: baseMemo,
    lines,
  };
}

/**
 * Multi-currency Exchange («صرف عملات»):
 * Produces TWO single-currency balanced journal entries sharing `fxGroupId`,
 * routed through FX_CLEARING so no currency ledger is ever unbalanced or mixed!
 */
export function buildExchangeEntryPair({
  seq = 1,
  date = todayISO(),
  fromCurrency = 'SAR',
  fromAmount,
  fromAccountId = SYSTEM_ACCOUNT_IDS.CASH_MAIN,
  toCurrency = 'YER',
  toAmount,
  toAccountId = SYSTEM_ACCOUNT_IDS.CASH_MAIN,
  exchangeRate = 0,
  referenceNumber = '',
  memo = '',
}) {
  const outAmt = roundMoney(toNumber(fromAmount, NaN), 2);
  const inAmt = roundMoney(toNumber(toAmount, NaN), 2);
  const rate =
    Number.isFinite(toNumber(exchangeRate, NaN)) && toNumber(exchangeRate, 0) > 0
      ? roundMoney(toNumber(exchangeRate, 0), 4)
      : outAmt > 0 && inAmt > 0
        ? roundMoney(inAmt / outAmt, 4)
        : 0;
  const fxGroupId = `fx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const ref = makeVoucherRef('exchange', seq);
  const cleanDate = String(date || todayISO()).slice(0, 10);
  const note = String(memo || '').trim() || `صرف عملات: ${outAmt} ${fromCurrency} ← ${inAmt} ${toCurrency}${rate ? ` (السعر ${rate})` : ''}`;

  const outLeg = {
    id: `${fxGroupId}_out`,
    fxGroupId,
    fxRole: 'out',
    fxRate: rate,
    fxPair: `${fromCurrency}->${toCurrency}`,
    entryType: 'exchange',
    seq,
    refNumber: ref,
    date: cleanDate,
    currency: fromCurrency,
    paymentMethod: 'cash',
    referenceNumber: String(referenceNumber || '').trim(),
    memo: note,
    lines: [
      { accountId: SYSTEM_ACCOUNT_IDS.FX_CLEARING, debit: outAmt, credit: 0, memo: `بيع ${fromCurrency}` },
      { accountId: fromAccountId, debit: 0, credit: outAmt, memo: note },
    ],
  };

  const inLeg = {
    id: `${fxGroupId}_in`,
    fxGroupId,
    fxRole: 'in',
    fxRate: rate,
    fxPair: `${fromCurrency}->${toCurrency}`,
    entryType: 'exchange',
    seq,
    refNumber: ref,
    date: cleanDate,
    currency: toCurrency,
    paymentMethod: 'cash',
    referenceNumber: String(referenceNumber || '').trim(),
    memo: note,
    lines: [
      { accountId: toAccountId, debit: inAmt, credit: 0, memo: note },
      { accountId: SYSTEM_ACCOUNT_IDS.FX_CLEARING, debit: 0, credit: inAmt, memo: `شراء ${toCurrency}` },
    ],
  };

  return { fxGroupId, rate, outLeg, inLeg };
}

export function buildGroupCsv(groupSummary) {
  const headers = [
    'رقم الحساب',
    'الاسم',
    'الهاتف',
    'سقف المديونية',
    'عدد الحركات',
    'مدين (عليه)',
    'دائن (له)',
    'صافي الرصيد',
    'الحالة',
    'العملة',
    'آخر حركة',
  ];
  const csvEsc = (v) =>
    `"${String(typeof v === 'string' ? escapeSpreadsheetCell(v) : (v ?? '')).replaceAll('"', '""')}"`;
  const rows = (groupSummary?.rows || []).map((r) =>
    [
      r.displayCode || '',
      r.name,
      r.phone || '',
      r.creditLimit || 0,
      r.txCount || 0,
      r.debit || 0,
      r.credit || 0,
      r.balanceAmount || 0,
      r.balanceLabel || 'متزن',
      groupSummary.currency,
      r.latestDate || '',
    ]
      .map(csvEsc)
      .join(',')
  );
  rows.push(
    [
      '',
      `إجمالي ${groupSummary?.group?.name || ''}`,
      '',
      '',
      '',
      groupSummary?.totalDebitSide || 0,
      groupSummary?.totalCreditSide || 0,
      groupSummary?.netAmount || 0,
      groupSummary?.netLabel || 'متزن',
      groupSummary?.currency || 'YER',
      '',
    ]
      .map(csvEsc)
      .join(',')
  );
  return '\uFEFF' + [headers.map(csvEsc).join(','), ...rows].join('\r\n');
}

