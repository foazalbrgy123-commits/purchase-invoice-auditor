// Actionable Smart AI Agent & Full Offline Local Store Engine (v1.7.0)
// Strict JSON protocol: { reply: string, action: null | ActionPayload }
// Accounting safety rule: NEVER mutates IndexedDB sale prices/invoices without explicit user confirmation card.
// Self-learning packSize memory + persistent active context + full offline fallback.
import { runGeminiJsonPrompt } from './ai.js';
import { buildItemCatalog } from './auditor.js';
import {
  getAllItemPacksSync,
  getAllSalePricesSync,
  getCustomItemsSync,
  getCustomSuppliers,
  getInvoicesSync,
  getItemPackSync,
  getSalePriceSync,
  getSalesByDateSync,
  getSalesSync,
  saveItemPack,
  saveSalePrice,
} from './db.js';
import {
  detectSmallUnitQuery,
  normalizeSubUnitLabel,
  parsePackFromName,
  parsePackSizeAnswer,
  parseUpdatePackCommand,
  resolveItemPackInfo,
} from './packUtils.js';
import { buildSupplierGroups, getUnresolvedAlerts } from './suppliers.js';
import {
  arabicSimilarity,
  formatDateArabic,
  formatMoneyPlain,
  normalizeArabic,
  normalizeUnit,
  roundMoney,
  todayISO,
  toNumber,
} from './utils.js';

export const ACTIVE_CONTEXT_KEY = 'pia_ai_active_context';

function emptyActiveContext() {
  return {
    lastItem: null,
    lastCustomer: null,
    lastInvoice: null,
    pendingPackQuestion: null,
    updatedAt: 0,
  };
}

let activeContextCache = null;

export function getActiveContext() {
  if (activeContextCache) return activeContextCache;
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = JSON.parse(localStorage.getItem(ACTIVE_CONTEXT_KEY) || 'null');
      if (raw && typeof raw === 'object') {
        activeContextCache = {
          ...emptyActiveContext(),
          ...raw,
        };
        return activeContextCache;
      }
    }
  } catch {
    // ignore corrupt storage
  }
  activeContextCache = emptyActiveContext();
  return activeContextCache;
}

export function setActiveContext(patch = {}) {
  const prev = getActiveContext();
  activeContextCache = {
    ...prev,
    ...patch,
    updatedAt: Date.now(),
  };
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ACTIVE_CONTEXT_KEY, JSON.stringify(activeContextCache));
    }
  } catch {
    // ignore quota errors
  }
  return activeContextCache;
}

export function clearActiveContext() {
  activeContextCache = emptyActiveContext();
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(ACTIVE_CONTEXT_KEY);
    }
  } catch {
    // ignore
  }
  return activeContextCache;
}

function numStr(val, cur = 'YER') {
  return formatMoneyPlain(roundMoney(Number(val) || 0, 2), cur);
}

function numOnly(val, cur = 'YER') {
  return formatMoneyPlain(roundMoney(Number(val) || 0, 2), cur).replace(/\s+\S+$/, '');
}

const SEARCH_STOP_WORDS = new Set([
  'كم', 'سعر', 'اسعار', 'السعر', 'اذكر', 'اذكرلي', 'اعطني', 'اعطيني', 'عطني', 'هات', 'قول', 'قلي', 'قل',
  'وريني', 'شوف', 'ابحث', 'دور', 'لي', 'لنا', 'لهم', 'له', 'لها', 'عليه', 'عليها', 'علينا', 'عندي', 'مع', 'عند',
  'حبه', 'حبات', 'كرتون', 'كرتونه', 'كراتين', 'شده', 'شدات', 'كيس', 'اكياس', 'علبه', 'علب', 'دبه', 'تنك', 'درزن',
  'باكت', 'باكيت', 'بكت', 'شنطه', 'قطعه', 'قطع', 'قاروره', 'قوارير', 'كيلو', 'كجم', 'كغ', 'مفرد', 'تجزيه', 'فرط',
  'فاتوره', 'فواتير', 'مبيعات', 'مشتريات', 'بكم', 'بكام', 'وبكم', 'كميه', 'الكميه', 'واحده', 'الواحده',
  'اخر', 'من', 'اي', 'مورد', 'اشترينا', 'شراء', 'بيع', 'هل', 'ما', 'هو', 'هي', 'في', 'عن', 'على', 'الي', 'الى',
  'اللي', 'هذا', 'هذه', 'تبع', 'حق', 'مال', 'ممكن', 'لو', 'سمحت', 'كيف', 'وش', 'ايش', 'شو', 'ايه', 'وين', 'مين',
  'اليوم', 'امس', 'مره', 'عميل', 'زبون', 'اجمالي', 'اجل', 'دين', 'ديون', 'صنف', 'اصناف', 'منتج', 'بضاعه',
  'متجر', 'كان', 'حساب', 'رصيد', 'زياده', 'زيادات', 'ارتفع', 'ارتفاع', 'ارخص', 'اغلى', 'اغلي', 'متبقي',
  'فلان', 'كل', 'جميع', 'جهز', 'سجل', 'اعمل', 'عدل', 'غير', 'خلي', 'خليه', 'خليها', 'ارسل', 'ابعت', 'احسب',
  'تذكير', 'واتساب', 'قارن', 'مقارنه', 'نقدي', 'نقد', 'كاش', 'جديد', 'جديده', 'واحد', 'اثنين', 'تفاصيل', 'معلومات',
  'ابغى', 'ابغا', 'اريد', 'بدي', 'معرفه', 'عرض', 'يعرض', 'اطبع', 'نفسه', 'نفسها',
]);

function extractKeywords(question) {
  const rawTokens = normalizeArabic(question || '')
    .replace(/[؟?!.,،:؛"'()[\]{}\/\\-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2);

  const isStop = (w) => {
    if (!w || w.length < 2) return true;
    const candidates = [w];
    if (w.startsWith('و') && w.length > 3) candidates.push(w.slice(1));
    if (w.startsWith('بال') && w.length > 4) candidates.push(w.slice(3));
    if (w.startsWith('لل') && w.length > 4) candidates.push(w.slice(2));
    if (w.startsWith('ب') && w.length > 3) candidates.push(w.slice(1));
    for (const c of candidates) {
      if (SEARCH_STOP_WORDS.has(c)) return true;
      const bare = c.startsWith('ال') && c.length > 3 ? c.slice(2) : c;
      if (SEARCH_STOP_WORDS.has(bare)) return true;
    }
    return false;
  };

  const expanded = new Set();
  for (const w of rawTokens) {
    if (isStop(w)) continue;
    const bare = w.startsWith('ال') && w.length > 3 ? w.slice(2) : w;
    expanded.add(w);
    if (bare !== w && bare.length >= 2) expanded.add(bare);
  }
  return Array.from(expanded);
}

/**
 * Computes exact store snapshot from IndexedDB in-memory caches.
 */
export function buildStoreSnapshot(settings = {}) {
  const cur = settings.defaultCurrency || 'YER';
  const today = todayISO();
  const invoices = getInvoicesSync() || [];
  const sales = getSalesSync() || [];
  const salePrices = getAllSalePricesSync() || [];
  const customItems = getCustomItemsSync() || [];
  const customSuppliers = getCustomSuppliers() || [];
  const catalog = buildItemCatalog(invoices);
  const supplierGroups = buildSupplierGroups(invoices, customSuppliers, cur);
  const unresolvedAlerts = getUnresolvedAlerts(invoices, 'all');
  const priceSpikes = unresolvedAlerts.filter((a) => a.category === 'price_spike');

  // Today's sales (exact)
  const todaySales = getSalesByDateSync(today) || [];
  let todayCash = 0;
  let todayCredit = 0;
  for (const s of todaySales) {
    const t = toNumber(s.total, 0);
    if (s.paymentType === 'credit' || s.paymentType === 'آجل') {
      todayCredit = roundMoney(todayCredit + t, 2);
    } else {
      todayCash = roundMoney(todayCash + t, 2);
    }
  }
  const todayTotal = roundMoney(todayCash + todayCredit, 2);

  // All-time sales & customer credit balances (exact)
  let totalCashSales = 0;
  let totalCreditSales = 0;
  const creditByCustomer = new Map();

  for (const s of sales) {
    const t = toNumber(s.total, 0);
    const isCredit = s.paymentType === 'credit' || s.paymentType === 'آجل';
    if (isCredit) totalCreditSales = roundMoney(totalCreditSales + t, 2);
    else totalCashSales = roundMoney(totalCashSales + t, 2);

    const custName = String(s.customerName || 'عميل نقدي').trim() || 'عميل نقدي';
    const prevBal = Math.max(0, toNumber(s.previousBalance, 0));
    const balDue = prevBal > 0 ? roundMoney(isCredit ? prevBal + t : prevBal, 2) : 0;

    if (isCredit || prevBal > 0) {
      const key = normalizeArabic(custName);
      const existing = creditByCustomer.get(key) || {
        customerName: custName,
        normName: key,
        creditInvoicesCount: 0,
        creditSalesTotal: 0,
        latestPreviousBalance: 0,
        latestBalanceDue: 0,
        latestDate: '',
        latestInvoiceNumber: '',
        latestTimestamp: 0,
      };
      if (isCredit) {
        existing.creditInvoicesCount += 1;
        existing.creditSalesTotal = roundMoney(existing.creditSalesTotal + t, 2);
      }
      const ts = Number(s.updatedAt || s.createdAt || 0);
      if (ts >= existing.latestTimestamp) {
        existing.latestTimestamp = ts;
        existing.latestDate = s.date || existing.latestDate;
        existing.latestInvoiceNumber = s.invoiceNumber || existing.latestInvoiceNumber;
        if (prevBal > 0) {
          existing.latestPreviousBalance = prevBal;
          existing.latestBalanceDue = balDue;
        }
      }
      creditByCustomer.set(key, existing);
    }
  }

  const creditCustomers = Array.from(creditByCustomer.values()).sort(
    (a, b) => Math.max(b.creditSalesTotal, b.latestBalanceDue) - Math.max(a.creditSalesTotal, a.latestBalanceDue)
  );

  // Unified known items index (purchase catalog + salePrices + customItems)
  const itemIndexMap = new Map();
  const upsertKnownItem = (name, unit, patch = {}) => {
    const cleanName = String(name || '').trim();
    const cleanUnit = String(unit || 'حبة').trim() || 'حبة';
    const normName = normalizeArabic(cleanName);
    if (!normName) return;
    const normUnit = normalizeUnit(cleanUnit);
    const key = `${normName}__${normUnit}`;
    const prev = itemIndexMap.get(key) || {
      key,
      name: cleanName,
      normName,
      unit: cleanUnit,
      canonicalUnit: normUnit,
      lastSalePrice: null,
      lastPurchasePrice: null,
      lastSupplierName: '',
      lastPurchaseDate: '',
      lastInvoiceNumber: '',
      currency: cur,
    };
    itemIndexMap.set(key, {
      ...prev,
      ...Object.fromEntries(
        Object.entries(patch).filter(([, v]) => v !== null && v !== undefined && v !== '')
      ),
    });
  };

  for (const entry of catalog) {
    upsertKnownItem(entry.name, entry.unit, {
      lastPurchasePrice: entry.unitPrice > 0 ? entry.unitPrice : null,
      lastSupplierName: entry.supplierName || '',
      lastPurchaseDate: entry.date || '',
      lastInvoiceNumber: entry.invoiceNumber || '',
      currency: entry.currency || cur,
    });
  }
  for (const sp of salePrices) {
    upsertKnownItem(sp.name, sp.unit, {
      lastSalePrice: sp.price > 0 ? sp.price : null,
    });
  }
  for (const ci of customItems) {
    upsertKnownItem(ci.name, ci.defaultUnit || 'حبة');
  }
  const itemPacks = getAllItemPacksSync() || [];
  const knownItems = Array.from(itemIndexMap.values()).map((it) => {
    const savedPack = getItemPackSync(it.name);
    const parsedPack = savedPack ? null : parsePackFromName(it.name);
    const pack = savedPack || parsedPack;
    return {
      ...it,
      packSize: pack?.packSize >= 2 ? Number(pack.packSize) : null,
      subUnit: pack?.subUnit || null,
      packSaved: Boolean(savedPack),
    };
  });

  // Latest purchase invoices
  const recentPurchaseInvoices = [...invoices]
    .sort((a, b) => {
      const d = String(b.date || '').localeCompare(String(a.date || ''));
      if (d !== 0) return d;
      return (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0);
    })
    .slice(0, 15)
    .map((inv) => ({
      invoiceNumber: inv.invoiceNumber || 'بدون رقم',
      supplierName: inv.supplierName || 'مورد غير محدد',
      date: inv.date || '',
      total: roundMoney(toNumber(inv.statedTotal, 0), 2),
      currency: inv.currency || cur,
      itemsCount: Array.isArray(inv.items) ? inv.items.length : 0,
      status: inv.alertsResolved
        ? 'معالجة'
        : inv.audit?.status === 'discrepancy'
          ? 'فرق حسابي'
          : inv.audit?.status === 'warning'
            ? 'تنبيه'
            : 'سليمة',
    }));

  // Latest sales invoices
  const recentSales = [...sales]
    .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0))
    .slice(0, 10)
    .map((s) => ({
      invoiceNumber: s.invoiceNumber || '',
      customerName: s.customerName || 'عميل نقدي',
      date: s.date || '',
      paymentType: s.paymentType === 'credit' || s.paymentType === 'آجل' ? 'آجل' : 'نقدي',
      total: roundMoney(toNumber(s.total, 0), 2),
      previousBalance: roundMoney(toNumber(s.previousBalance, 0), 2),
      currency: s.currency || cur,
    }));

  return {
    currency: cur,
    today,
    storeName: settings.storeName || 'تموينات التعاون',
    purchaseCount: invoices.length,
    salesCount: sales.length,
    todaySalesSummary: {
      date: today,
      count: todaySales.length,
      cashTotal: todayCash,
      creditTotal: todayCredit,
      grandTotal: todayTotal,
      invoices: todaySales.slice(0, 15).map((s) => ({
        invoiceNumber: s.invoiceNumber || '',
        customerName: s.customerName || 'عميل نقدي',
        paymentType: s.paymentType === 'credit' || s.paymentType === 'آجل' ? 'آجل' : 'نقدي',
        total: roundMoney(toNumber(s.total, 0), 2),
      })),
    },
    allTimeSalesSummary: {
      count: sales.length,
      cashTotal: totalCashSales,
      creditTotal: totalCreditSales,
      grandTotal: roundMoney(totalCashSales + totalCreditSales, 2),
    },
    creditCustomers,
    priceSpikes: priceSpikes.slice(0, 20).map((a) => ({
      supplierName: a.supplierName,
      invoiceNumber: a.invoiceNumber,
      date: a.date,
      currency: a.currency,
      message: a.issue?.message || '',
      itemName: a.issue?.itemName || '',
      prevPrice: a.issue?.prevPrice ?? null,
      newPrice: a.issue?.newPrice ?? null,
      diff: a.issue?.diff ?? null,
      pct: a.issue?.pct ?? null,
    })),
    unresolvedAlertsCount: unresolvedAlerts.length,
    suppliersSummary: supplierGroups.slice(0, 20).map((g) => ({
      name: g.name,
      invoiceCount: g.invoiceCount,
      totalSpend: roundMoney(g.totalSpend, 2),
      currency: g.currency,
      latestDate: g.latestDate,
      unresolvedAlerts: g.unresolvedAlerts.length,
    })),
    recentPurchaseInvoices,
    recentSales,
    invoices,
    catalog,
    salePrices,
    itemPacks,
    knownItems,
  };
}

/**
 * Smart Arabic item matcher (ignores hamza variants, ة/ه, ى/ي, diacritics, spaces).
 * Returns { status: 'exact'|'single'|'ambiguous'|'none', item, candidates }
 */
export function matchKnownItem(rawName, rawUnit, knownItems = []) {
  const normQuery = normalizeArabic(rawName || '');
  const normUnit = rawUnit ? normalizeUnit(rawUnit) : '';
  if (!normQuery) return { status: 'none', item: null, candidates: [] };

  // 1. Exact normalized name match
  const exactName = knownItems.filter((it) => it.normName === normQuery);
  if (exactName.length > 0) {
    if (normUnit) {
      const exactBoth = exactName.find((it) => it.canonicalUnit === normUnit);
      if (exactBoth) return { status: 'exact', item: exactBoth, candidates: [exactBoth] };
    }
    if (exactName.length === 1) {
      return { status: 'exact', item: exactName[0], candidates: exactName };
    }
    return { status: 'ambiguous', item: null, candidates: exactName.slice(0, 5) };
  }

  // 2. Fuzzy / substring scoring
  const scored = [];
  for (const it of knownItems) {
    const sim = arabicSimilarity(normQuery, it.normName);
    const contains = it.normName.includes(normQuery) || normQuery.includes(it.normName);
    let score = sim;
    if (contains) score = Math.max(score, 0.72);
    if (normUnit && it.canonicalUnit === normUnit && score >= 0.45) score += 0.08;
    if (score >= 0.5) {
      scored.push({ it, score });
    }
  }
  scored.sort((a, b) => b.score - a.score);

  if (scored.length === 0) return { status: 'none', item: null, candidates: [] };

  // Group by distinct normalized name+unit
  const top = scored.slice(0, 5).map((s) => s.it);
  if (scored.length === 1 || (scored[0].score >= 0.88 && scored[0].score - scored[1].score >= 0.14)) {
    return { status: 'single', item: scored[0].it, candidates: top };
  }

  // Multiple genuinely close matches -> ask user to disambiguate (never guess!)
  const distinctNames = new Set(top.map((t) => `${t.normName}|${t.canonicalUnit}`));
  if (distinctNames.size > 1 && scored[1].score >= 0.55) {
    return { status: 'ambiguous', item: null, candidates: top };
  }

  return { status: 'single', item: scored[0].it, candidates: top };
}

/**
 * Smart Arabic customer matcher for credit/debt reminders.
 */
export function matchCreditCustomer(rawName, creditCustomers = []) {
  const normQuery = normalizeArabic(rawName || '');
  if (!normQuery) {
    if (creditCustomers.length === 1) return { status: 'single', customer: creditCustomers[0], candidates: creditCustomers };
    if (creditCustomers.length > 1) return { status: 'ambiguous', customer: null, candidates: creditCustomers.slice(0, 5) };
    return { status: 'none', customer: null, candidates: [] };
  }

  const exact = creditCustomers.find((c) => c.normName === normQuery);
  if (exact) return { status: 'exact', customer: exact, candidates: [exact] };

  const scored = [];
  for (const c of creditCustomers) {
    const sim = arabicSimilarity(normQuery, c.normName);
    const contains = c.normName.includes(normQuery) || normQuery.includes(c.normName);
    const score = contains ? Math.max(sim, 0.74) : sim;
    if (score >= 0.48) scored.push({ c, score });
  }
  scored.sort((a, b) => b.score - a.score);

  if (scored.length === 0) return { status: 'none', customer: null, candidates: [] };
  if (scored.length === 1 || (scored[0].score >= 0.88 && scored[0].score - scored[1].score >= 0.14)) {
    return { status: 'single', customer: scored[0].c, candidates: scored.slice(0, 5).map((s) => s.c) };
  }
  return { status: 'ambiguous', customer: null, candidates: scored.slice(0, 5).map((s) => s.c) };
}

/**
 * Collects full purchase price history for a given item across all stored purchase invoices.
 */
function getItemPurchaseHistory(itemName, unit, invoices = []) {
  const nName = normalizeArabic(itemName || '');
  const nUnit = unit ? normalizeUnit(unit) : '';
  const history = [];

  for (const inv of invoices) {
    for (const it of inv.items || []) {
      const itNorm = normalizeArabic(it.name || '');
      if (!itNorm) continue;
      const matchesName = itNorm === nName || itNorm.includes(nName) || nName.includes(itNorm);
      if (!matchesName) continue;
      const itUnit = String(it.unit || 'حبة').trim() || 'حبة';
      if (nUnit && normalizeUnit(itUnit) !== nUnit && history.length > 0) continue;
      const price = toNumber(it.unitPrice, 0);
      if (price <= 0) continue;
      history.push({
        name: it.name,
        unit: itUnit,
        unitPrice: price,
        supplierName: inv.supplierName || 'مورد غير محدد',
        invoiceNumber: inv.invoiceNumber || '',
        date: inv.date || '',
        currency: inv.currency || 'YER',
        ts: Number(inv.updatedAt || inv.createdAt || 0),
      });
    }
  }

  return history.sort((a, b) => {
    const d = String(b.date || '').localeCompare(String(a.date || ''));
    if (d !== 0) return d;
    return b.ts - a.ts;
  });
}

function roundSuggestedSalePrice(val) {
  if (!Number.isFinite(val) || val <= 0) return 0;
  if (val >= 1000) return Math.ceil(val / 50) * 50;
  if (val >= 100) return Math.ceil(val / 10) * 10;
  return Math.ceil(val);
}

/**
 * Resolves a raw Gemini action into a verified, safe preview object (or a disambiguation prompt).
 * NEVER mutates IndexedDB.
 */
export function resolveAgentAction(rawAction, settings = {}, overrides = {}) {
  if (!rawAction || !rawAction.type) return null;
  const snap = buildStoreSnapshot(settings);
  const cur = snap.currency;
  const type = String(rawAction.type).trim().toUpperCase();

  // ===== 1. CREATE_CASHIER_INVOICE =====
  if (type === 'CREATE_CASHIER_INVOICE') {
    const rawItems = Array.isArray(rawAction.items) ? rawAction.items : [];
    if (!rawItems.length) return null;

    const rawPriceMode = String(rawAction.priceMode || 'sale').trim().toLowerCase();
    const priceMode =
      rawPriceMode === 'free' || rawPriceMode.includes('حر')
        ? 'free'
        : rawPriceMode === 'purchase' || rawPriceMode.includes('شراء') || rawPriceMode.includes('تكلف')
          ? 'purchase'
          : 'sale';
    const priceModeLabel =
      priceMode === 'free'
        ? 'فاتورة حرة'
        : priceMode === 'purchase'
          ? 'تسعيرة شراء'
          : 'تسعيرة بيع';

    const paymentType =
      String(rawAction.paymentType || '').toLowerCase().includes('credit') ||
      String(rawAction.paymentType || '').includes('آجل') ||
      String(rawAction.paymentType || '').includes('اجل')
        ? 'credit'
        : 'cash';
    const customerName = String(rawAction.customerName || '').trim() || 'عميل نقدي';

    const resolvedItems = [];
    for (let i = 0; i < rawItems.length; i++) {
      const raw = rawItems[i];
      const overrideKey = overrides.itemOverrides?.[i];
      const qty = Math.max(0.01, toNumber(raw.qty, 1) || 1);
      const rawItemName = String(raw.name || '').trim();
      const rawItemUnit = String(raw.unit || 'حبة').trim() || 'حبة';
      const explicitPrice = toNumber(raw.unitPrice, 0);

      let chosen = null;
      let keepLiteral = priceMode === 'free' || overrideKey === '__KEEP_LITERAL__';

      if (!keepLiteral && overrideKey) {
        chosen = snap.knownItems.find((k) => k.key === overrideKey) || null;
      }

      if (!keepLiteral && !chosen) {
        const match = matchKnownItem(rawItemName, rawItemUnit, snap.knownItems);
        if (match.status === 'ambiguous') {
          return {
            kind: 'disambiguation',
            entityType: 'invoice_item',
            itemIndex: i,
            originalAction: rawAction,
            prompt: `وجدت أكثر من صنف متشابه لـ «${rawItemName}» — اختر الصنف المقصود أو أبقه كما ذكرته:`,
            candidates: [
              ...match.candidates.map((c) => ({
                key: c.key,
                label: `${c.name} (${c.unit})`,
                hint:
                  priceMode === 'purchase'
                    ? c.lastPurchasePrice
                      ? `شراء: ${numOnly(c.lastPurchasePrice, cur)}`
                      : 'شراء غير مسجل'
                    : c.lastSalePrice
                      ? `بيع: ${numOnly(c.lastSalePrice, cur)}`
                      : c.lastPurchasePrice
                        ? `شراء: ${numOnly(c.lastPurchasePrice, cur)}`
                        : '',
              })),
              {
                key: '__KEEP_LITERAL__',
                label: `أبقِ «${rawItemName}» كما ذكرته`,
                hint: 'سعر 0 (تعديل يدوي)',
              },
            ],
          };
        }
        chosen = match.item;
        // If no match found in DB, keep the item literally with price 0 (NEVER refuse the invoice!)
        if (!chosen) keepLiteral = true;
      }

      const finalName = !keepLiteral && chosen?.name ? chosen.name : rawItemName;
      const finalUnit = !keepLiteral && chosen?.unit ? chosen.unit : rawItemUnit;

      let unitPrice = 0;
      let priceSource = 'missing';

      if (explicitPrice > 0) {
        unitPrice = explicitPrice;
        priceSource = 'explicit';
      } else if (priceMode === 'free' || keepLiteral || !chosen) {
        unitPrice = 0;
        priceSource = 'missing';
      } else if (priceMode === 'purchase') {
        if (chosen.lastPurchasePrice > 0) {
          unitPrice = chosen.lastPurchasePrice;
          priceSource = 'purchase';
        }
      } else {
        const savedSale = getSalePriceSync(finalName, finalUnit);
        if (savedSale?.price > 0) {
          unitPrice = savedSale.price;
          priceSource = 'saved';
        } else if (chosen.lastSalePrice > 0) {
          unitPrice = chosen.lastSalePrice;
          priceSource = 'saved';
        }
      }

      const lineTotal = roundMoney(qty * unitPrice, 2);

      resolvedItems.push({
        name: finalName,
        unit: finalUnit,
        qty,
        unitPrice,
        lineTotal,
        priceSource,
        freeEntry: priceMode === 'free' || keepLiteral || !chosen,
        lastPurchaseHint: chosen?.lastPurchasePrice || null,
      });
    }

    const subtotal = roundMoney(resolvedItems.reduce((s, it) => s + it.lineTotal, 0), 2);
    const totalQty = roundMoney(resolvedItems.reduce((s, it) => s + it.qty, 0), 3);
    const missingPricesCount = resolvedItems.filter((it) => it.unitPrice <= 0).length;

    return {
      kind: 'preview',
      type: 'CREATE_CASHIER_INVOICE',
      title: 'معاينة فاتورة كاشير جاهزة',
      currency: cur,
      customerName,
      paymentType,
      paymentLabel: paymentType === 'credit' ? 'آجل' : 'نقدي',
      priceMode,
      priceModeLabel,
      freeEntryMode: priceMode === 'free',
      items: resolvedItems,
      totalQty,
      subtotal,
      total: subtotal,
      missingPricesCount,
      confirmLabel: 'تأكيد ونقل للكاشير',
    };
  }

  // ===== 2. UPDATE_ITEM_PRICE =====
  if (type === 'UPDATE_ITEM_PRICE') {
    const newPrice = toNumber(rawAction.newPrice, 0);
    if (newPrice <= 0) return null;

    let chosen = null;
    if (overrides.itemKey) {
      chosen = snap.knownItems.find((k) => k.key === overrides.itemKey) || null;
    }
    if (!chosen) {
      const match = matchKnownItem(rawAction.itemName || rawAction.name, rawAction.unit, snap.knownItems);
      if (match.status === 'ambiguous') {
        return {
          kind: 'disambiguation',
          entityType: 'price_item',
          originalAction: rawAction,
          prompt: `وجدت أكثر من صنف متشابه لـ «${rawAction.itemName || rawAction.name}» — أي صنف تريد تعديل سعره؟`,
          candidates: match.candidates.map((c) => ({
            key: c.key,
            label: `${c.name} (${c.unit})`,
            hint: c.lastSalePrice
              ? `السعر الحالي: ${numOnly(c.lastSalePrice, cur)}`
              : c.lastPurchasePrice
                ? `شراء: ${numOnly(c.lastPurchasePrice, cur)}`
                : 'سعر بيع غير مسجل',
          })),
        };
      }
      chosen = match.item;
    }

    const finalName = chosen?.name || String(rawAction.itemName || rawAction.name || '').trim();
    const finalUnit = chosen?.unit || String(rawAction.unit || 'حبة').trim() || 'حبة';
    const saved = getSalePriceSync(finalName, finalUnit);
    const oldPrice = saved?.price > 0 ? saved.price : chosen?.lastSalePrice || null;
    const diff = oldPrice !== null ? roundMoney(newPrice - oldPrice, 2) : null;
    const pct = oldPrice && oldPrice > 0 ? roundMoney(((newPrice - oldPrice) / oldPrice) * 100, 1) : null;

    return {
      kind: 'preview',
      type: 'UPDATE_ITEM_PRICE',
      title: 'تأكيد تعديل سعر البيع',
      currency: cur,
      itemName: finalName,
      unit: finalUnit,
      oldPrice,
      newPrice,
      diff,
      pct,
      lastPurchasePrice: chosen?.lastPurchasePrice || null,
      isNewItem: !chosen,
      confirmLabel: 'تأكيد التعديل',
    };
  }

  // ===== 3. OPEN_WHATSAPP_REMINDER =====
  if (type === 'OPEN_WHATSAPP_REMINDER') {
    let customer = null;
    if (overrides.customerKey) {
      customer = snap.creditCustomers.find((c) => c.normName === overrides.customerKey) || null;
    }
    if (!customer) {
      const match = matchCreditCustomer(rawAction.customerName, snap.creditCustomers);
      if (match.status === 'ambiguous') {
        return {
          kind: 'disambiguation',
          entityType: 'credit_customer',
          originalAction: rawAction,
          prompt: `وجدت أكثر من عميل متشابه — اختر العميل المطلوب لإرسال التذكير:`,
          candidates: match.candidates.map((c) => ({
            key: c.normName,
            label: c.customerName,
            hint: `آجل: ${numOnly(c.creditSalesTotal, cur)}`,
          })),
        };
      }
      if (match.status === 'none') {
        return {
          kind: 'info_error',
          title: 'لا يوجد رصيد آجل مسجل',
          text: `لم أجد فواتير آجلة مسجّلة للعميل «${rawAction.customerName || 'المطلوب'}» في السجل المحلي.`,
        };
      }
      customer = match.customer;
    }

    const realAmount =
      customer.latestBalanceDue > 0 ? customer.latestBalanceDue : customer.creditSalesTotal;
    const message = [
      `السلام عليكم ورحمة الله وبركاته،`,
      `الأخ العزيز / ${customer.customerName} المحترم،`,
      `تحية طيبة من ${snap.storeName}.`,
      `نودّ تذكيركم بلطف بالرصيد الآجل المسجّل في حسابكم بمبلغ: ${numStr(realAmount, cur)}${customer.creditInvoicesCount > 0 ? ` (عدد ${customer.creditInvoicesCount} ${customer.creditInvoicesCount === 1 ? 'فاتورة' : 'فواتير'})` : ''}.`,
      `شاكرين لكم حسن تعاونكم معنا.`,
    ].join('\n');

    return {
      kind: 'preview',
      type: 'OPEN_WHATSAPP_REMINDER',
      title: 'معاينة رسالة تذكير آجل (واتساب)',
      currency: cur,
      customerName: customer.customerName,
      creditSalesTotal: customer.creditSalesTotal,
      creditInvoicesCount: customer.creditInvoicesCount,
      latestBalanceDue: customer.latestBalanceDue,
      realAmount,
      message,
      waUrl: `https://wa.me/?text=${encodeURIComponent(message)}`,
      confirmLabel: 'فتح واتساب للإرسال',
    };
  }

  // ===== 4. PRICE_COMPARISON =====
  if (type === 'PRICE_COMPARISON') {
    const newPrice = toNumber(rawAction.newPrice, 0);
    if (newPrice <= 0) return null;

    let chosen = null;
    if (overrides.itemKey) {
      chosen = snap.knownItems.find((k) => k.key === overrides.itemKey) || null;
    }
    if (!chosen) {
      const match = matchKnownItem(rawAction.itemName || rawAction.name, rawAction.unit, snap.knownItems);
      if (match.status === 'ambiguous') {
        return {
          kind: 'disambiguation',
          entityType: 'compare_item',
          originalAction: rawAction,
          prompt: `وجدت أكثر من صنف متشابه لـ «${rawAction.itemName || rawAction.name}» — اختر الصنف للمقارنة:`,
          candidates: match.candidates.map((c) => ({
            key: c.key,
            label: `${c.name} (${c.unit})`,
            hint: c.lastPurchasePrice ? `آخر شراء: ${numOnly(c.lastPurchasePrice, cur)}` : '',
          })),
        };
      }
      chosen = match.item;
    }

    const finalName = chosen?.name || String(rawAction.itemName || rawAction.name || '').trim();
    const finalUnit = chosen?.unit || String(rawAction.unit || 'حبة').trim() || 'حبة';
    const history = getItemPurchaseHistory(finalName, finalUnit, snap.invoices);
    const latest = history[0] || null;
    const oldPrice = latest?.unitPrice || chosen?.lastPurchasePrice || null;
    const diff = oldPrice ? roundMoney(newPrice - oldPrice, 2) : null;
    const pct = oldPrice && oldPrice > 0 ? roundMoney(((newPrice - oldPrice) / oldPrice) * 100, 1) : null;

    const currentSale = getSalePriceSync(finalName, finalUnit)?.price || chosen?.lastSalePrice || null;
    const targetMarginPct = 15;
    const suggestedSalePrice = roundSuggestedSalePrice(newPrice * (1 + targetMarginPct / 100));
    const profit = roundMoney(suggestedSalePrice - newPrice, 2);
    const actualMarginPct = suggestedSalePrice > 0 ? roundMoney((profit / newPrice) * 100, 1) : targetMarginPct;

    return {
      kind: 'preview',
      type: 'PRICE_COMPARISON',
      title: 'مقارنة سعر المورد واقتراح البيع',
      currency: cur,
      itemName: finalName,
      unit: finalUnit,
      supplierName: String(rawAction.supplierName || '').trim() || 'المورد الجديد',
      newPrice,
      oldPrice,
      oldSupplier: latest?.supplierName || chosen?.lastSupplierName || '',
      oldDate: latest?.date || chosen?.lastPurchaseDate || '',
      historyCount: history.length,
      diff,
      pct,
      currentSalePrice: currentSale,
      suggestedSalePrice,
      suggestedProfit: profit,
      suggestedMarginPct: actualMarginPct,
      confirmLabel: `اعتماد سعر البيع (${numOnly(suggestedSalePrice, cur)})`,
    };
  }

  return null;
}

/**
 * Executes a CONFIRMED preview action (never called automatically!).
 */
export async function executeConfirmedAction(preview, { onOpenCashierDraft } = {}) {
  if (!preview || preview.kind !== 'preview') {
    throw new Error('لا توجد عملية صالحة للتنفيذ.');
  }

  if (preview.type === 'CREATE_CASHIER_INVOICE') {
    const draftPayload = {
      customerName: preview.customerName === 'عميل نقدي' ? '' : preview.customerName,
      paymentType: preview.paymentType,
      freeEntryMode: Boolean(preview.freeEntryMode),
      items: preview.items.map((it) => ({
        name: it.name,
        unit: it.unit,
        qty: it.qty,
        unitPrice: it.unitPrice > 0 ? it.unitPrice : '',
        ...(it.freeEntry ? { freeEntry: true } : {}),
      })),
    };
    onOpenCashierDraft?.(draftPayload);
    return {
      ok: true,
      message: preview.freeEntryMode
        ? 'تم نقل الفاتورة الحرة إلى الكاشير السريع — جاهزة لإدخال الأسعار والطباعة!'
        : 'تم نقل الفاتورة إلى شاشة الكاشير السريع — جاهزة للمراجعة والطباعة!',
    };
  }

  if (preview.type === 'UPDATE_ITEM_PRICE') {
    await saveSalePrice(preview.itemName, preview.unit, preview.newPrice);
    return {
      ok: true,
      message: `تم تحديث سعر بيع «${preview.itemName}» (${preview.unit}) إلى ${numStr(preview.newPrice, preview.currency)}`,
    };
  }

  if (preview.type === 'OPEN_WHATSAPP_REMINDER') {
    window.open(preview.waUrl, '_blank', 'noopener,noreferrer');
    return { ok: true, message: `تم تجهيز رسالة التذكير للعميل «${preview.customerName}» في واتساب` };
  }

  if (preview.type === 'PRICE_COMPARISON') {
    await saveSalePrice(preview.itemName, preview.unit, preview.suggestedSalePrice);
    return {
      ok: true,
      message: `تم اعتماد سعر بيع «${preview.itemName}» (${preview.unit}) = ${numStr(preview.suggestedSalePrice, preview.currency)}`,
    };
  }

  throw new Error('نوع العملية غير مدعوم.');
}

/**
 * 4 Instant Quick-Search Handlers (100% accurate, instant, work completely offline!)
 */
export function runQuickStoreQuery(key, settings = {}) {
  const snap = buildStoreSnapshot(settings);
  const cur = snap.currency;

  if (key === 'today_sales') {
    const t = snap.todaySalesSummary;
    if (t.count === 0) {
      return {
        title: 'مبيعات اليوم',
        text: `لا توجد مبيعات مسجّلة ليوم ${formatDateArabic(t.date)} حتى الآن.`,
      };
    }
    const lines = [
      `مبيعات اليوم (${formatDateArabic(t.date)}):`,
      `• عدد الفواتير: ${t.count}`,
      `• النقدي: ${numStr(t.cashTotal, cur)}`,
      `• الآجل: ${numStr(t.creditTotal, cur)}`,
      `• الإجمالي الكلي: ${numStr(t.grandTotal, cur)}`,
    ];
    if (t.invoices.length > 0) {
      lines.push('', 'آخر فواتير اليوم:');
      for (const s of t.invoices.slice(0, 6)) {
        lines.push(`- #${s.invoiceNumber || '—'} | ${s.customerName} (${s.paymentType}): ${numStr(s.total, cur)}`);
      }
    }
    return { title: 'مبيعات اليوم', text: lines.join('\n') };
  }

  if (key === 'price_spikes') {
    if (snap.priceSpikes.length === 0) {
      return {
        title: 'زيادات الأسعار',
        text: 'لا توجد زيادات أسعار غير معالجة حالياً.',
      };
    }
    const lines = [`زيادات الأسعار غير المعالجة (${snap.priceSpikes.length}):`];
    for (const sp of snap.priceSpikes.slice(0, 10)) {
      const detail = sp.message || `${sp.itemName || 'صنف'}: ${sp.prevPrice ?? '?'} ← ${sp.newPrice ?? '?'}`;
      lines.push(`• ${sp.supplierName}${sp.invoiceNumber ? ` (#${sp.invoiceNumber})` : ''}: ${detail}`);
    }
    return { title: 'زيادات الأسعار', text: lines.join('\n') };
  }

  if (key === 'credit_debts') {
    if (snap.creditCustomers.length === 0) {
      return {
        title: 'الآجل والديون',
        text: 'لا توجد فواتير آجلة أو أرصدة سابقة مسجلة حالياً.',
      };
    }
    const totalCredit = snap.allTimeSalesSummary.creditTotal;
    const lines = [
      `الآجل والديون (إجمالي المبيعات الآجلة: ${numStr(totalCredit, cur)}):`,
    ];
    for (const c of snap.creditCustomers.slice(0, 12)) {
      const parts = [];
      if (c.creditSalesTotal > 0) parts.push(`آجل: ${numStr(c.creditSalesTotal, cur)} (${c.creditInvoicesCount} فاتورة)`);
      if (c.latestBalanceDue > 0) parts.push(`آخر رصيد مدخل: ${numStr(c.latestBalanceDue, cur)}`);
      lines.push(`• ${c.customerName} — ${parts.join(' | ')}`);
    }
    return { title: 'الآجل والديون', text: lines.join('\n') };
  }

  if (key === 'recent_invoices') {
    const lines = [];
    if (snap.recentPurchaseInvoices.length > 0) {
      lines.push(`آخر فواتير المشتريات (${snap.purchaseCount} إجمالي):`);
      for (const inv of snap.recentPurchaseInvoices.slice(0, 6)) {
        lines.push(`• ${inv.supplierName} #${inv.invoiceNumber} (${inv.date}) — ${numStr(inv.total, inv.currency)} [${inv.status}]`);
      }
    } else {
      lines.push('لا توجد فواتير مشتريات مسجلة بعد.');
    }
    if (snap.recentSales.length > 0) {
      lines.push('', `آخر فواتير المبيعات (${snap.salesCount} إجمالي):`);
      for (const s of snap.recentSales.slice(0, 5)) {
        lines.push(`• #${s.invoiceNumber || '—'} ${s.customerName} (${s.paymentType}) — ${numStr(s.total, s.currency)}`);
      }
    }
    return { title: 'آخر الفواتير', text: lines.join('\n') };
  }

  return { title: 'نتيجة البحث', text: 'اختر أحد الأزرار السريعة أو اكتب سؤالك.' };
}

const MAX_CONTEXT_RECORDS = 30;
export const MAX_CHAT_HISTORY = 15;

export function recordContextFromPreview(preview) {
  if (!preview || preview.kind !== 'preview') return;
  if (preview.type === 'CREATE_CASHIER_INVOICE') {
    const patch = {
      lastInvoice: {
        type: 'cashier',
        customerName: preview.customerName || 'عميل نقدي',
        paymentType: preview.paymentType || 'cash',
        priceMode: preview.priceMode || 'sale',
        items: (preview.items || []).map((it) => ({
          name: it.name,
          unit: it.unit,
          qty: it.qty,
          unitPrice: it.unitPrice || 0,
        })),
      },
    };
    if (preview.customerName && preview.customerName !== 'عميل نقدي') {
      patch.lastCustomer = { customerName: preview.customerName, normName: normalizeArabic(preview.customerName) };
    }
    if (preview.items?.length === 1) {
      const only = preview.items[0];
      patch.lastItem = {
        name: only.name,
        normName: normalizeArabic(only.name),
        unit: only.unit,
        lastSalePrice: only.unitPrice > 0 ? only.unitPrice : null,
      };
    }
    setActiveContext(patch);
  } else if (preview.type === 'UPDATE_ITEM_PRICE') {
    setActiveContext({
      lastItem: {
        name: preview.itemName,
        normName: normalizeArabic(preview.itemName),
        unit: preview.unit,
        lastSalePrice: preview.newPrice,
        lastPurchasePrice: preview.lastPurchasePrice || null,
      },
    });
  } else if (preview.type === 'OPEN_WHATSAPP_REMINDER') {
    setActiveContext({
      lastCustomer: {
        customerName: preview.customerName,
        normName: normalizeArabic(preview.customerName),
        creditSalesTotal: preview.creditSalesTotal || 0,
      },
    });
  } else if (preview.type === 'PRICE_COMPARISON') {
    setActiveContext({
      lastItem: {
        name: preview.itemName,
        normName: normalizeArabic(preview.itemName),
        unit: preview.unit,
        lastSalePrice: preview.currentSalePrice || null,
        lastPurchasePrice: preview.newPrice || null,
      },
    });
  }
}

function buildPrunedContext(question, snap) {
  const normQ = normalizeArabic(question || '');
  const kws = extractKeywords(question);
  const ctx = getActiveContext();
  const asksCredit = /اجل|آجل|دين|ديون|رصيد|حساب|ذمه|ذمة|عميل|زبون|تذكير|واتساب/.test(normQ);
  const asksRecent = /اخر|آخر|احدث|أحدث|اليوم|امس|أمس|جديد|سجل|كل/.test(normQ);
  const asksSpikes = /زياد|ارتف|ارتفاع|غال|اغلى|أغلى|تنبيه|فرق/.test(normQ);
  const asksSuppliers = /مورد|تاجر|شركه|شركة|جهه|جهة/.test(normQ);

  const scoreText = (text) => {
    if (!kws.length || !text) return 0;
    const norm = normalizeArabic(text);
    let score = 0;
    for (const kw of kws) {
      if (norm === kw) score += 10;
      else if (norm.includes(kw)) score += 3;
    }
    return score;
  };

  const candidates = [];

  // 1) Unified known items (include saved/parsed packSize & subUnit + active lastItem!)
  for (const it of snap.knownItems) {
    const isLastItem = ctx.lastItem?.normName && it.normName === ctx.lastItem.normName;
    const score = scoreText(it.name) + scoreText(it.lastSupplierName) + (isLastItem ? 5 : 0);
    if (score > 0) {
      candidates.push({
        score: score + 2,
        bucket: 'item',
        row: {
          t: 'item',
          n: it.name,
          u: it.unit,
          sp: it.lastSalePrice,
          pp: it.lastPurchasePrice,
          sup: it.lastSupplierName || undefined,
          d: it.lastPurchaseDate || undefined,
          ps: it.packSize || undefined,
          su: it.subUnit || undefined,
        },
      });
    }
  }

  // 2) Credit customers
  for (const c of snap.creditCustomers) {
    const isLastCust = ctx.lastCustomer?.normName && c.normName === ctx.lastCustomer.normName;
    const score = scoreText(c.customerName) + (asksCredit ? 2 : 0) + (isLastCust ? 5 : 0);
    if (score > 0) {
      candidates.push({
        score: score + (asksCredit ? 4 : 0),
        bucket: 'credit',
        row: {
          t: 'credit',
          c: c.customerName,
          tot: c.creditSalesTotal,
          cnt: c.creditInvoicesCount,
          bal: c.latestBalanceDue || undefined,
        },
      });
    }
  }

  // 3) Suppliers
  for (const s of snap.suppliersSummary) {
    const score = scoreText(s.name) + (asksSuppliers ? 1 : 0);
    if (score > 0) {
      candidates.push({
        score,
        bucket: 'supplier',
        row: {
          t: 'sup',
          n: s.name,
          cnt: s.invoiceCount,
          tot: s.totalSpend,
        },
      });
    }
  }

  // 4) Unresolved price spikes
  for (const sp of snap.priceSpikes) {
    const score = scoreText(sp.itemName) + scoreText(sp.supplierName) + (asksSpikes ? 3 : 0);
    if (score > 0) {
      candidates.push({
        score,
        bucket: 'spike',
        row: {
          t: 'spike',
          n: sp.itemName,
          old: sp.prevPrice,
          now: sp.newPrice,
          sup: sp.supplierName,
          d: sp.date,
        },
      });
    }
  }

  // 5) Recent purchase/sales invoices
  for (const inv of snap.recentPurchaseInvoices) {
    const score = scoreText(inv.supplierName) + scoreText(inv.invoiceNumber) + (asksRecent ? 2 : 0);
    if (score > 0) {
      candidates.push({
        score,
        bucket: 'pinv',
        row: {
          t: 'buy_inv',
          no: inv.invoiceNumber,
          sup: inv.supplierName,
          tot: inv.total,
          d: inv.date,
          st: inv.status,
        },
      });
    }
  }
  for (const s of snap.recentSales) {
    const score = scoreText(s.customerName) + scoreText(s.invoiceNumber) + (asksRecent ? 2 : 0);
    if (score > 0) {
      candidates.push({
        score,
        bucket: 'sinv',
        row: {
          t: 'sale_inv',
          no: s.invoiceNumber,
          c: s.customerName,
          pay: s.paymentType,
          tot: s.total,
          d: s.date,
        },
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  let records = candidates.slice(0, MAX_CONTEXT_RECORDS).map((c) => c.row);

  if (records.length === 0) {
    records = [
      ...snap.knownItems.slice(0, 8).map((it) => ({
        t: 'item',
        n: it.name,
        u: it.unit,
        sp: it.lastSalePrice,
        pp: it.lastPurchasePrice,
        sup: it.lastSupplierName || undefined,
        ps: it.packSize || undefined,
        su: it.subUnit || undefined,
      })),
      ...snap.creditCustomers.slice(0, 4).map((c) => ({
        t: 'credit',
        c: c.customerName,
        tot: c.creditSalesTotal,
        bal: c.latestBalanceDue || undefined,
      })),
      ...snap.recentPurchaseInvoices.slice(0, 3).map((inv) => ({
        t: 'buy_inv',
        no: inv.invoiceNumber,
        sup: inv.supplierName,
        tot: inv.total,
        d: inv.date,
      })),
    ].slice(0, MAX_CONTEXT_RECORDS);
  }

  const activeSummary = {};
  if (ctx.lastItem?.name) activeSummary.lastItem = ctx.lastItem;
  if (ctx.lastCustomer?.customerName) activeSummary.lastCustomer = ctx.lastCustomer.customerName;
  if (ctx.lastInvoice?.items?.length) activeSummary.lastInvoice = ctx.lastInvoice;

  return {
    today: snap.today,
    cur: snap.currency,
    totals: {
      buyCount: snap.purchaseCount,
      saleCount: snap.salesCount,
      alerts: snap.unresolvedAlertsCount,
      todaySales: snap.todaySalesSummary,
      allSales: snap.allTimeSalesSummary,
    },
    ...(Object.keys(activeSummary).length ? { ctx: activeSummary } : {}),
    records,
  };
}

// ============================================================================
// Self-Learning Pack Memory Calculator (works 100% deterministically online & offline)
// ============================================================================

const LARGE_UNIT_PRIORITY = new Set([
  'كرتون', 'شده', 'كيس', 'شوال', 'جوال', 'درزن', 'تنك', 'دبه', 'باكت', 'شنطه',
]);

function pickContainerAndSubEntries(itemName, subUnit, snap) {
  const norm = normalizeArabic(itemName);
  const subNorm = normalizeUnit(subUnit || 'حبة');
  const related = snap.knownItems.filter((it) => it.normName === norm);
  if (!related.length) return { container: null, subEntry: null };

  const subEntry = related.find((it) => it.canonicalUnit === subNorm) || null;
  const nonSub = related.filter((it) => it.canonicalUnit !== subNorm);

  const scoreContainer = (it) => {
    let sc = 0;
    if (LARGE_UNIT_PRIORITY.has(it.canonicalUnit)) sc += 20;
    if (it.lastSalePrice > 0) sc += 10;
    if (it.lastPurchasePrice > 0) sc += 6;
    return sc;
  };
  nonSub.sort((a, b) => scoreContainer(b) - scoreContainer(a));
  const container = nonSub[0] || related[0];
  return { container, subEntry };
}

function formatPackCalculationReply({
  itemName,
  containerUnit,
  largeSalePrice,
  largePurchasePrice,
  savedSmallSalePrice,
  packSize,
  subUnit,
  currency,
  introLine = '',
}) {
  const lines = [];
  if (introLine) lines.push(introLine, '');
  lines.push(`الصنف: ${itemName}`);
  lines.push(`• العبوة الكبيرة (${containerUnit || 'العبوة'}):`);
  if (largeSalePrice > 0) {
    lines.push(`  - سعر البيع: ${numStr(largeSalePrice, currency)}`);
  }
  if (largePurchasePrice > 0) {
    lines.push(`  - آخر سعر شراء: ${numStr(largePurchasePrice, currency)}`);
  }
  lines.push(`• عدد الوحدات داخل العبوة: ${packSize} ${subUnit}`);
  if (largeSalePrice > 0) {
    const unitSale = roundMoney(largeSalePrice / packSize, 2);
    lines.push(`• سعر بيع ال${subUnit} المحسوب: ${numStr(unitSale, currency)}`);
  }
  if (largePurchasePrice > 0) {
    const unitCost = roundMoney(largePurchasePrice / packSize, 2);
    lines.push(`• تكلفة شراء ال${subUnit}: ${numStr(unitCost, currency)}`);
  }
  if (savedSmallSalePrice > 0) {
    lines.push(`• سعر بيع ال${subUnit} المحفوظ في الكاشير: ${numStr(savedSmallSalePrice, currency)}`);
  }
  if (!(largeSalePrice > 0) && !(largePurchasePrice > 0)) {
    lines.push(`(لا يوجد سعر بيع أو شراء مسجل للعبوة الكبيرة بعد)`);
  }
  return lines.join('\n');
}

function findBestItemsByKeywords(kws, snap) {
  if (!kws.length) return [];
  const normJoined = normalizeArabic(kws.join(' '));

  // Deduplicate by normName keeping best price info
  const byName = new Map();
  for (const it of snap.knownItems) {
    let score = 0;
    if (it.normName === normJoined) score += 100;
    else if (it.normName.includes(normJoined) && normJoined.length >= 2) score += 50;
    else if (normJoined.includes(it.normName) && it.normName.length >= 3) score += 35;

    let hitCount = 0;
    for (const kw of kws) {
      if (it.normName.includes(kw)) {
        hitCount += 1;
        score += kw.length >= 3 ? 12 : 6;
      } else if (arabicSimilarity(kw, it.normName) >= 0.72) {
        score += 5;
      }
    }
    if (kws.length > 1 && hitCount === kws.length) score += 20;
    if (it.lastSupplierName && kws.some((kw) => normalizeArabic(it.lastSupplierName).includes(kw))) {
      score += 4;
    }

    if (score >= 6) {
      const prev = byName.get(it.normName);
      if (!prev || score > prev.score || (score === prev.score && (it.lastSalePrice || 0) > (prev.item.lastSalePrice || 0))) {
        byName.set(it.normName, { item: it, score });
      }
    }
  }

  return Array.from(byName.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);
}

async function handlePendingPackAnswer(rawQuestion, snap) {
  const ctx = getActiveContext();
  const pending = ctx.pendingPackQuestion;
  if (!pending || !pending.itemName) return null;

  const ans = parsePackSizeAnswer(rawQuestion);
  if (!ans) return null;

  if (ans.packSize < 2) {
    return {
      ok: true,
      localEngine: true,
      title: 'عدد غير صالح',
      text: `يرجى إدخال عدد أكبر من 1 (مثل 6 أو 12 أو 24) لحساب سعر الوحدة الصغيرة لصنف «${pending.itemName}».`,
    };
  }

  const effectiveSubUnit = ans.subUnit || pending.subUnit || 'حبة';
  await saveItemPack(pending.itemName, ans.packSize, effectiveSubUnit, {
    parentUnit: pending.unit || '',
    source: 'learned',
  });

  // Refresh from live snapshot
  const cur = snap.currency;
  const { container, subEntry } = pickContainerAndSubEntries(pending.itemName, effectiveSubUnit, snap);
  const largeSalePrice = container?.lastSalePrice || pending.largeSalePrice || 0;
  const largePurchasePrice = container?.lastPurchasePrice || pending.largePurchasePrice || 0;
  const containerUnit = container?.unit || pending.unit || 'العبوة';
  const savedSmallSalePrice = subEntry?.lastSalePrice || 0;

  setActiveContext({
    pendingPackQuestion: null,
    lastItem: {
      name: pending.itemName,
      normName: normalizeArabic(pending.itemName),
      unit: containerUnit,
      lastSalePrice: largeSalePrice || null,
      lastPurchasePrice: largePurchasePrice || null,
      packSize: ans.packSize,
      subUnit: effectiveSubUnit,
    },
  });

  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
  return {
    ok: true,
    offline: !isOnline,
    localEngine: true,
    modeBadge: isOnline ? '' : 'الوضع المحلي (أوفلاين)',
    title: 'تم الحساب والحفظ الدائم',
    text: formatPackCalculationReply({
      itemName: pending.itemName,
      containerUnit,
      largeSalePrice,
      largePurchasePrice,
      savedSmallSalePrice,
      packSize: ans.packSize,
      subUnit: effectiveSubUnit,
      currency: cur,
      introLine: `تم الحساب وحفظ أن العبوة تحتوي ${ans.packSize} ${effectiveSubUnit} للمرات القادمة.`,
    }),
  };
}

async function handleUpdatePackCommand(rawQuestion, snap) {
  const cmd = parseUpdatePackCommand(rawQuestion);
  if (!cmd) return null;

  const ctx = getActiveContext();
  let targetName = cmd.itemName;
  let targetUnit = '';

  if (!targetName && cmd.hasPronoun && ctx.lastItem?.name) {
    targetName = ctx.lastItem.name;
    targetUnit = ctx.lastItem.unit || '';
  }

  if (!targetName) {
    return {
      ok: true,
      localEngine: true,
      title: 'تحديد الصنف مطلوب',
      text: 'اذكر اسم الصنف المطلوب تعديل عدد حباته، مثل: «عدّل عدد حبات ماء شملان إلى 24».',
    };
  }

  if (cmd.packSize < 2) {
    return {
      ok: true,
      localEngine: true,
      title: 'عدد غير صالح',
      text: 'يجب أن يكون عدد الوحدات داخل العبوة 2 أو أكثر.',
    };
  }

  // Match against known items so canonical name & container unit are used
  const match = matchKnownItem(targetName, '', snap.knownItems);
  const existingPack = getItemPackSync(match.item?.name || targetName);
  const finalName = match.item?.name || existingPack?.name || targetName;
  const subUnit = cmd.subUnit || existingPack?.subUnit || 'حبة';
  const { container, subEntry } = pickContainerAndSubEntries(finalName, subUnit, snap);
  const parentUnit = container?.unit || targetUnit || existingPack?.parentUnit || '';

  await saveItemPack(finalName, cmd.packSize, subUnit, {
    parentUnit,
    source: 'manual',
  });

  setActiveContext({
    pendingPackQuestion: null,
    lastItem: {
      name: finalName,
      normName: normalizeArabic(finalName),
      unit: parentUnit || 'العبوة',
      lastSalePrice: container?.lastSalePrice || null,
      lastPurchasePrice: container?.lastPurchasePrice || null,
      packSize: cmd.packSize,
      subUnit,
    },
  });

  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
  return {
    ok: true,
    offline: !isOnline,
    localEngine: true,
    modeBadge: isOnline ? '' : 'الوضع المحلي (أوفلاين)',
    title: 'تم تحديث عدد الوحدات',
    text: formatPackCalculationReply({
      itemName: finalName,
      containerUnit: parentUnit || 'العبوة',
      largeSalePrice: container?.lastSalePrice || 0,
      largePurchasePrice: container?.lastPurchasePrice || 0,
      savedSmallSalePrice: subEntry?.lastSalePrice || 0,
      packSize: cmd.packSize,
      subUnit,
      currency: snap.currency,
      introLine: `تم تحديث وحفظ أن عبوة «${finalName}» تحتوي ${cmd.packSize} ${subUnit}.`,
    }),
  };
}

async function handleSmallUnitCalculation(rawQuestion, snap, { forceOfflineBadge = false } = {}) {
  const detection = detectSmallUnitQuery(rawQuestion);
  if (!detection.isSmallUnitQuery) return null;

  const ctx = getActiveContext();
  const kws = extractKeywords(rawQuestion);
  const cur = snap.currency;

  let chosenItem = null;
  if (kws.length > 0) {
    const matches = findBestItemsByKeywords(kws, snap);
    if (matches.length > 0) {
      chosenItem = matches[0].item;
    } else {
      return {
        ok: true,
        offline: forceOfflineBadge,
        localEngine: true,
        modeBadge: forceOfflineBadge ? 'الوضع المحلي (أوفلاين)' : '',
        title: 'لم أجد الصنف',
        text: `لم أجد صنفاً مطابقاً لـ «${kws.join(' ')}» في السجل المحلي.\nتحقق من الاسم أو جرّب البحث باسم جزء من الصنف.`,
      };
    }
  } else if (ctx.lastItem?.name) {
    const normLast = normalizeArabic(ctx.lastItem.name);
    chosenItem = snap.knownItems.find((it) => it.normName === normLast) || {
      name: ctx.lastItem.name,
      normName: normLast,
      unit: ctx.lastItem.unit || 'كرتون',
      lastSalePrice: ctx.lastItem.lastSalePrice || null,
      lastPurchasePrice: ctx.lastItem.lastPurchasePrice || null,
    };
  } else {
    return null;
  }

  // Step 1: Check saved IndexedDB itemPacks first
  let packInfo = resolveItemPackInfo(chosenItem.name, getItemPackSync);
  let introLine = '';

  // Step 2: If parsed from name (not saved yet), auto-save permanently to IndexedDB!
  if (packInfo && !packInfo.saved && packInfo.packSize >= 2) {
    const { container } = pickContainerAndSubEntries(chosenItem.name, packInfo.subUnit, snap);
    await saveItemPack(chosenItem.name, packInfo.packSize, packInfo.subUnit, {
      parentUnit: container?.unit || chosenItem.unit || '',
      source: 'parsed',
    });
    packInfo = { ...packInfo, saved: true };
    introLine = `تم استخراج العدد من اسم الصنف وحفظه تلقائياً (${packInfo.packSize} ${packInfo.subUnit}).`;
  }

  const subUnit = packInfo?.subUnit || detection.requestedSubUnit || 'حبة';
  const { container, subEntry } = pickContainerAndSubEntries(chosenItem.name, subUnit, snap);
  const largeSalePrice = container?.lastSalePrice || 0;
  const largePurchasePrice = container?.lastPurchasePrice || 0;
  const savedSmallSalePrice = subEntry?.lastSalePrice || 0;
  const containerUnit = container?.unit || chosenItem.unit || 'العبوة';

  if (packInfo && packInfo.packSize >= 2) {
    setActiveContext({
      pendingPackQuestion: null,
      lastItem: {
        name: chosenItem.name,
        normName: normalizeArabic(chosenItem.name),
        unit: containerUnit,
        lastSalePrice: largeSalePrice || null,
        lastPurchasePrice: largePurchasePrice || null,
        packSize: packInfo.packSize,
        subUnit,
      },
    });
    return {
      ok: true,
      offline: forceOfflineBadge,
      localEngine: true,
      modeBadge: forceOfflineBadge ? 'الوضع المحلي (أوفلاين)' : '',
      title: `حاسبة ال${subUnit}`,
      text: formatPackCalculationReply({
        itemName: chosenItem.name,
        containerUnit,
        largeSalePrice,
        largePurchasePrice,
        savedSmallSalePrice,
        packSize: packInfo.packSize,
        subUnit,
        currency: cur,
        introLine,
      }),
    };
  }

  // Step 3: Not saved & not found in name -> show large price & ask user to teach!
  const askSub = detection.requestedSubUnit && detection.explicitSubUnit ? detection.requestedSubUnit : 'حبة';
  const lines = [`الصنف: ${chosenItem.name}`];
  if (largeSalePrice > 0) {
    lines.push(`• سعر بيع العبوة (${containerUnit}): ${numStr(largeSalePrice, cur)}`);
  }
  if (largePurchasePrice > 0) {
    lines.push(`• آخر سعر شراء (${containerUnit}): ${numStr(largePurchasePrice, cur)}`);
  }
  if (savedSmallSalePrice > 0) {
    lines.push(`• سعر بيع ال${askSub} المسجل: ${numStr(savedSmallSalePrice, cur)}`);
  }
  lines.push('');
  if (askSub === 'حبة') {
    lines.push('لم أجد عدد الحبات في اسم الصنف، كم حبة فيه لأحسب لك وأحفظه للمستقبل؟');
  } else {
    lines.push(`لم أجد عدد الوحدات (${askSub}) في اسم الصنف، كم ${askSub} فيه لأحسب لك وأحفظه للمستقبل؟`);
  }

  setActiveContext({
    lastItem: {
      name: chosenItem.name,
      normName: normalizeArabic(chosenItem.name),
      unit: containerUnit,
      lastSalePrice: largeSalePrice || null,
      lastPurchasePrice: largePurchasePrice || null,
    },
    pendingPackQuestion: {
      itemName: chosenItem.name,
      normName: normalizeArabic(chosenItem.name),
      unit: containerUnit,
      largeSalePrice,
      largePurchasePrice,
      subUnit: askSub,
      askedAt: Date.now(),
    },
  });

  return {
    ok: true,
    offline: forceOfflineBadge,
    localEngine: true,
    modeBadge: forceOfflineBadge ? 'الوضع المحلي (أوفلاين)' : '',
    title: 'تعليم عدد الوحدات',
    text: lines.join('\n'),
  };
}

// ============================================================================
// Offline Command Parsers (price edit, invoice draft, follow-up, whatsapp, compare)
// ============================================================================

const OFFLINE_UNIT_WORDS = [
  ['كرتون', 'كرتون'], ['كرتونه', 'كرتون'], ['كراتين', 'كرتون'], ['كرتونين', 'كرتون'],
  ['شده', 'شدة'], ['شدات', 'شدة'], ['شدتين', 'شدة'], ['ربطه', 'شدة'],
  ['كيس', 'كيس'], ['اكياس', 'كيس'], ['كيسين', 'كيس'],
  ['شوال', 'شوال'], ['جوال', 'شوال'],
  ['علبه', 'علبة'], ['علب', 'علبة'], ['علبتين', 'علبة'],
  ['قاروره', 'قارورة'], ['قوارير', 'قارورة'],
  ['حبه', 'حبة'], ['حبات', 'حبة'], ['حبتين', 'حبة'], ['قطعه', 'حبة'], ['قطع', 'حبة'],
  ['درزن', 'درزن'], ['دسته', 'درزن'],
  ['باكت', 'باكت'], ['باكيت', 'باكت'], ['بكت', 'باكت'],
  ['دبه', 'دبة'], ['جالون', 'دبة'], ['غالون', 'دبة'],
  ['تنك', 'تنك'], ['تنكه', 'تنك'],
  ['كيلو', 'كيلو'], ['كجم', 'كيلو'], ['كغ', 'كيلو'],
  ['رول', 'رول'], ['شنطه', 'شنطة'],
];

const ARABIC_WORD_QTY = {
  واحد: 1, واحده: 1, نص: 0.5, نصف: 0.5, ربع: 0.25,
  اثنين: 2, اثنان: 2, اثنينه: 2, حبتين: 2, كرتونين: 2, شدتين: 2, كيسين: 2, علبتين: 2,
  ثلاثه: 3, ثلاث: 3, اربعه: 4, اربع: 4, خمسه: 5, خمس: 5,
  سته: 6, ست: 6, سبعه: 7, سبع: 7, ثمانيه: 8, ثمان: 8, تسعه: 9, تسع: 9, عشره: 10, عشر: 10,
};

function parseOfflineDigits(str) {
  return String(str || '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/٫/g, '.');
}

function parseOfflinePriceToken(raw) {
  const s = parseOfflineDigits(raw).replace(/[\s,،]+/g, (m) => (m.includes(',') ? '' : ''));
  return toNumber(s, 0);
}

function matchUnitWord(word) {
  const n = normalizeArabic(word || '');
  const found = OFFLINE_UNIT_WORDS.find(([alias]) => alias === n);
  return found ? found[1] : '';
}

function parseOfflineItemSegment(rawSeg) {
  let seg = parseOfflineDigits(rawSeg).replace(/^[\-\*•\s]+/, '').trim();
  if (!seg) return null;

  let unitPrice = 0;
  const priceMatch = seg.match(/(?:بسعر|سعر|بـ|ب)\s*(\d[\d.,]*)/);
  if (priceMatch) {
    unitPrice = parseOfflinePriceToken(priceMatch[1]);
    seg = seg.replace(priceMatch[0], ' ').trim();
  }

  let qty = 1;
  let unit = '';
  let tokens = seg.split(/\s+/).filter(Boolean);
  if (!tokens.length) return null;

  // Dual unit shortcut at start: "كرتونين ماء" / "حبتين تونة"
  const firstNorm = normalizeArabic(tokens[0]);
  if (/^(?:كرتونين|شدتين|كيسين|علبتين|حبتين)$/.test(firstNorm)) {
    qty = 2;
    unit = matchUnitWord(firstNorm) || 'حبة';
    tokens = tokens.slice(1);
  } else if (/^\d+(?:\.\d+)?$/.test(tokens[0])) {
    qty = Math.max(0.01, parseFloat(tokens[0]) || 1);
    tokens = tokens.slice(1);
  } else if (ARABIC_WORD_QTY[firstNorm] !== undefined) {
    qty = ARABIC_WORD_QTY[firstNorm];
    tokens = tokens.slice(1);
  } else {
    // Check trailing qty: "ماء شملان 2 كرتون"
    const tailNumIdx = tokens.findIndex((t, idx) => idx > 0 && /^\d+(?:\.\d+)?$/.test(t));
    if (tailNumIdx > 0 && tailNumIdx >= tokens.length - 2) {
      qty = Math.max(0.01, parseFloat(tokens[tailNumIdx]) || 1);
      const after = tokens[tailNumIdx + 1];
      const uAfter = after ? matchUnitWord(after) : '';
      if (uAfter) {
        unit = uAfter;
        tokens.splice(tailNumIdx, 2);
      } else {
        tokens.splice(tailNumIdx, 1);
      }
    }
  }

  if (!unit && tokens.length >= 2) {
    const u0 = matchUnitWord(tokens[0]);
    if (u0) {
      unit = u0;
      tokens = tokens.slice(1);
    }
  }
  if (!unit && tokens.length >= 2) {
    const uLast = matchUnitWord(tokens[tokens.length - 1]);
    if (uLast) {
      unit = uLast;
      tokens = tokens.slice(0, -1);
    }
  }

  // Strip stray leading "من" after unit ("2 كرتون من ماء")
  if (tokens.length > 1 && normalizeArabic(tokens[0]) === 'من') {
    tokens = tokens.slice(1);
  }

  const name = tokens.join(' ').trim();
  if (!name) return null;

  return { name, unit: unit || 'حبة', qty, unitPrice };
}

function splitOfflineItemList(rawList) {
  const cleaned = parseOfflineDigits(rawList).trim();
  if (!cleaned) return [];
  // Split on Arabic/English commas, semicolons, newlines, or " و " followed by qty/unit/word
  const chunks = cleaned
    .split(/(?:[\n،,;؛]+|\s+و(?=\s*(?:\d|نص|نصف|ربع|واحد|اثنين|ثلاث|اربع|خمس|ست|سبع|ثمان|تسع|عشر|كرتون|شد|كيس|شوال|جوال|علب|قارور|حب|درزن|باكت|بكت|دب|تنك|كيلو))|\s+\+\s*)/)
    .map((c) => c.trim())
    .filter(Boolean);
  return chunks.map(parseOfflineItemSegment).filter(Boolean);
}

function parseOfflinePriceUpdate(rawQuestion) {
  const clean = parseOfflineDigits(rawQuestion).trim();
  const norm = normalizeArabic(clean);

  const match = norm.match(
    /(?:عدل|غير|تعديل|تغيير|خلي|خليه|خليها|اضبط|حدث)\s*(?:سعر\s*(?:البيع\s*|بيع\s*)?)?(?:ال)?(.*?)\s*(?:الي|الى|ل|=|:|بي|ب|يكون)?\s*(\d[\d.,]*)\s*(?:ريال|ر\.?ي|yer|sar|usd)?$/
  );
  if (!match) return null;
  if (/عدد\s*(?:حبات|علب|قوارير|اكياس|كيلو|وحدات)/.test(norm)) return null;
  // Require explicit price verb OR "سعر"
  if (!/(?:عدل|غير|تعديل|تغيير|خلي|خليه|خليها|اضبط|حدث)/.test(norm)) return null;

  const newPrice = parseOfflinePriceToken(match[2]);
  if (!(newPrice > 0)) return null;

  let rawItem = String(match[1] || '').trim();
  rawItem = rawItem.replace(/^(?:سعر|السعر|سعره|سعرها|بيع|البيع|صنف|الصنف)\s*/g, '').trim();
  rawItem = rawItem.replace(/\s*(?:الي|الى|ل|=|:|بي|ب|يكون)$/g, '').trim();

  let unit = '';
  const itemTokens = rawItem.split(/\s+/).filter(Boolean);
  if (itemTokens.length >= 2) {
    const firstU = matchUnitWord(itemTokens[0]);
    const lastU = matchUnitWord(itemTokens[itemTokens.length - 1]);
    if (firstU) {
      unit = firstU;
      itemTokens.shift();
      rawItem = itemTokens.join(' ');
    } else if (lastU) {
      unit = lastU;
      itemTokens.pop();
      rawItem = itemTokens.join(' ');
    }
  }

  const isPronoun =
    !rawItem ||
    /^(?:ه|ها|سعره|سعرها|هذا|هذه|نفسه|نفسها|الصنف|المنتج|الحبه|الكرتون|العلبه|الكيس)$/.test(rawItem);

  const ctx = getActiveContext();
  if (isPronoun) {
    if (!ctx.lastItem?.name) return { missingContext: true, newPrice, unit };
    return {
      itemName: ctx.lastItem.name,
      unit: unit || (rawItem === 'الحبه' ? ctx.lastItem.subUnit || 'حبة' : ctx.lastItem.unit || ''),
      newPrice,
    };
  }

  // Also grab original Arabic spelling from clean text if possible
  return { itemName: rawItem, unit, newPrice };
}

function parseOfflineInvoiceCommand(rawQuestion) {
  const clean = parseOfflineDigits(rawQuestion).trim();
  const norm = normalizeArabic(clean);

  // Exclude queries asking about invoices ("كم فواتير اليوم؟", "آخر الفواتير")
  if (/^(?:كم|اخر|آخر|احدث|أحدث|عرض|اعرض|اذكر|هات|قائمه|سجل)(?=$|[^\p{L}\p{N}])/u.test(norm) && !norm.includes(':')) {
    return null;
  }

  const isInvoiceCmd = /(?:^|\s)(?:جهز|اعمل|سجل|انشئ|اصدر|افتح|اكتب)?\s*فاتوره(?=$|[^\p{L}\p{N}])/u.test(norm);
  if (!isInvoiceCmd) return null;

  let paymentType = 'cash';
  if (/(?:اجل|آجل|دين|على\s*الحساب)/.test(norm)) paymentType = 'credit';

  let priceMode = 'sale';
  if (/(?:فاتوره\s*حره|حره|حر)/.test(norm)) priceMode = 'free';
  else if (/(?:بسعر\s*الشراء|بتسعيره\s*الشراء|سعر\s*الشراء|التكلفه|تكلفه)/.test(norm)) priceMode = 'purchase';

  // Prefer colon split: "فاتورة [عميل]: [items...]"
  let customerName = 'عميل نقدي';
  let itemsText = '';
  const colonIdx = clean.indexOf(':');
  if (colonIdx !== -1) {
    let head = clean.slice(0, colonIdx).trim();
    itemsText = clean.slice(colonIdx + 1).trim();

    head = head
      .replace(/^(?:جهز|اعمل|سجل|انشئ|اصدر|افتح|اكتب)\s+/g, '')
      .replace(/(?<=^|[^\p{L}\p{N}])(?:فاتورة|فاتوره|كاشير|جديدة|جديده|آجل|اجل|نقدي|نقد|كاش|حرة|حره|بتسعيرة|بتسعيره|بسعر|تسعيرة|الشراء|شراء|تكلفة|للعميل|لعميل|لـ)(?=$|[^\p{L}\p{N}])/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (head.startsWith('ل') && head.length > 2 && !head.startsWith('لبن')) {
      head = head.slice(1).trim();
    }
    if (head) customerName = head;
  } else {
    // No colon: strip leading command keywords
    let body = clean
      .replace(/^(?:جهز|اعمل|سجل|انشئ|اصدر|افتح|اكتب)\s+/g, '')
      .replace(/^(?:فاتورة|فاتوره)\s+/g, '')
      .replace(/(?<=^|[^\p{L}\p{N}])(?:كاشير|آجل|اجل|نقدي|نقد|كاش|حرة|حره|بتسعيرة الشراء|بسعر الشراء|بالتكلفة)(?=$|[^\p{L}\p{N}])/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const firstNumIdx = body.search(/\d/);
    if (firstNumIdx > 0) {
      let maybeCust = body.slice(0, firstNumIdx).replace(/^(?:للعميل|لعميل|لـ|ل\s+)/, '').trim();
      if (maybeCust.startsWith('ل') && maybeCust.length > 2 && !maybeCust.startsWith('لبن')) {
        maybeCust = maybeCust.slice(1).trim();
      }
      if (maybeCust) customerName = maybeCust;
      itemsText = body.slice(firstNumIdx).trim();
    } else {
      itemsText = body;
    }
  }

  // Context pronoun customer ("له" / "لنفس العميل")
  const ctx = getActiveContext();
  if (/^(?:له|لها|نفس\s*العميل|نفسه)$/.test(normalizeArabic(customerName)) && ctx.lastCustomer?.customerName) {
    customerName = ctx.lastCustomer.customerName;
  }

  const items = splitOfflineItemList(itemsText);
  if (!items.length) return null;

  return {
    type: 'CREATE_CASHIER_INVOICE',
    customerName: customerName || 'عميل نقدي',
    paymentType,
    priceMode,
    items,
  };
}

function parseOfflineFollowupInvoice(rawQuestion) {
  const ctx = getActiveContext();
  if (!ctx.lastInvoice || !Array.isArray(ctx.lastInvoice.items) || !ctx.lastInvoice.items.length) {
    return null;
  }
  const clean = parseOfflineDigits(rawQuestion).trim();
  const norm = normalizeArabic(clean);

  // Add item(s) to last invoice: "أضف عليه 2 سكر", "اضف عليها 3 كرتون ماء", "زيد 2 زيت", "كمان 1 حليب"
  const addMatch = norm.match(
    /^(?:اضف|ضيف|زود|زيد|وكمان|كمان|حط)(?:\s+(?:عليه|عليها|للفاتوره|في\s*الفاتوره|معاه|معها|له|لها))?\s+(.+)$/
  );
  if (addMatch) {
    const newItems = splitOfflineItemList(addMatch[1]);
    if (newItems.length > 0) {
      return {
        type: 'CREATE_CASHIER_INVOICE',
        customerName: ctx.lastInvoice.customerName || 'عميل نقدي',
        paymentType: ctx.lastInvoice.paymentType || 'cash',
        priceMode: ctx.lastInvoice.priceMode || 'sale',
        items: [...ctx.lastInvoice.items, ...newItems],
      };
    }
  }

  // Toggle payment type / price mode on last invoice: "خليها آجل", "خليها نقدي", "بتسعيرة الشراء", "فاتورة حرة"
  if (/^(?:خليها|خلها|خليه|حولها|اعملها|غيرها)?\s*(?:اجل|آجل|دين)$/.test(norm)) {
    return { ...ctx.lastInvoice, type: 'CREATE_CASHIER_INVOICE', paymentType: 'credit' };
  }
  if (/^(?:خليها|خلها|خليه|حولها|اعملها|غيرها)?\s*(?:نقد|نقدي|كاش)$/.test(norm)) {
    return { ...ctx.lastInvoice, type: 'CREATE_CASHIER_INVOICE', paymentType: 'cash' };
  }
  if (/^(?:خليها|خلها|خليه|اعملها)?\s*(?:بتسعيره\s*الشراء|بسعر\s*الشراء|بالتكلفه)$/.test(norm)) {
    return { ...ctx.lastInvoice, type: 'CREATE_CASHIER_INVOICE', priceMode: 'purchase' };
  }
  if (/^(?:خليها|خلها|خليه|اعملها)?\s*(?:فاتوره\s*حره|حره|حر)$/.test(norm)) {
    return { ...ctx.lastInvoice, type: 'CREATE_CASHIER_INVOICE', priceMode: 'free' };
  }

  return null;
}

function parseOfflineWhatsappCommand(rawQuestion) {
  const norm = normalizeArabic(rawQuestion || '');
  const m = norm.match(/(?:تذكير|واتساب|ذكر)\s*(?:واتساب\s*)?(?:للعميل|لعميل|العميل|ل|عن)?\s*(.*)$/);
  if (!m) return null;
  if (!/(?:تذكير|واتساب|ذكر)/.test(norm)) return null;
  let cust = String(m[1] || '').replace(/^(?:اجل|آجل|دين|رصيد)\s*/, '').trim();
  const ctx = getActiveContext();
  if ((!cust || /^(?:له|لها|نفسه|نفس\s*العميل)$/.test(cust)) && ctx.lastCustomer?.customerName) {
    cust = ctx.lastCustomer.customerName;
  }
  return { type: 'OPEN_WHATSAPP_REMINDER', customerName: cust };
}

function parseOfflinePriceComparison(rawQuestion) {
  const clean = parseOfflineDigits(rawQuestion).trim();
  const norm = normalizeArabic(clean);
  const m = norm.match(/^قارن\s*(?:سعر\s*)?(.+?)\s*(?:بـ|ب|مع|ضد|=)\s*(\d[\d.,]*)/);
  if (!m) return null;
  const newPrice = parseOfflinePriceToken(m[2]);
  if (!(newPrice > 0)) return null;
  const itemName = String(m[1] || '').trim();
  return { type: 'PRICE_COMPARISON', itemName, newPrice };
}

/**
 * Full Offline Local Agent: executes reports, smart Arabic search, pack calculations,
 * and preview-card commands directly from IndexedDB with zero internet required.
 */
export async function runOfflineLocalAgent({ question, settings = {}, fallbackReason = '' } = {}) {
  const q = String(question || '').trim();
  const snap = buildStoreSnapshot(settings);
  const cur = snap.currency;
  const normQ = normalizeArabic(q);
  const badge = 'الوضع المحلي (أوفلاين)';
  const fallbackPrefix = fallbackReason ? `تعذر الاتصال بـ Gemini — تم التحويل تلقائياً إلى الوضع المحلي.\n\n` : '';

  // 1. Follow-up invoice edit ("أضف عليه 2 سكر", "خليها آجل", ...)
  const followupInv = parseOfflineFollowupInvoice(q);
  if (followupInv) {
    const preview = resolveAgentAction(followupInv, settings);
    if (preview) {
      recordContextFromPreview(preview);
      return {
        ok: true,
        offline: true,
        localEngine: true,
        modeBadge: badge,
        title: 'الوضع المحلي — تعديل فاتورة',
        text: `${fallbackPrefix}تم تحديث الفاتورة الأخيرة محلياً — راجع بطاقة التأكيد قبل النقل للكاشير.`,
        actionPreview: preview,
      };
    }
  }

  // 2. Invoice creation ("فاتورة بقالة الأمل: 2 كرتون ماء، 1 سكر")
  const invCmd = parseOfflineInvoiceCommand(q);
  if (invCmd) {
    const preview = resolveAgentAction(invCmd, settings);
    if (preview) {
      recordContextFromPreview(preview);
      return {
        ok: true,
        offline: true,
        localEngine: true,
        modeBadge: badge,
        title: 'الوضع المحلي — مسودة فاتورة',
        text: `${fallbackPrefix}تم تجهيز مسودة الفاتورة محلياً — راجع التفاصيل واضغط تأكيد لنقلها للكاشير.`,
        actionPreview: preview,
      };
    }
  }

  // 3. Price update ("عدّل سعر [صنف] إلى [رقم]", "عدّل سعره إلى 500")
  const priceCmd = parseOfflinePriceUpdate(q);
  if (priceCmd) {
    if (priceCmd.missingContext) {
      return {
        ok: true,
        offline: true,
        localEngine: true,
        modeBadge: badge,
        title: 'تحديد الصنف مطلوب',
        text: 'اذكر اسم الصنف المراد تعديل سعره، مثل: «عدّل سعر ماء شملان إلى 1500».',
      };
    }
    const preview = resolveAgentAction(
      {
        type: 'UPDATE_ITEM_PRICE',
        itemName: priceCmd.itemName,
        unit: priceCmd.unit,
        newPrice: priceCmd.newPrice,
      },
      settings
    );
    if (preview) {
      recordContextFromPreview(preview);
      return {
        ok: true,
        offline: true,
        localEngine: true,
        modeBadge: badge,
        title: 'الوضع المحلي — تعديل سعر',
        text: `${fallbackPrefix}تحقق من بطاقة المعاينة واضغط تأكيد لحفظ السعر الجديد.`,
        actionPreview: preview,
      };
    }
  }

  // 4. WhatsApp reminder command
  const waCmd = parseOfflineWhatsappCommand(q);
  if (waCmd) {
    const preview = resolveAgentAction(waCmd, settings);
    if (preview) {
      recordContextFromPreview(preview);
      return {
        ok: true,
        offline: true,
        localEngine: true,
        modeBadge: badge,
        title: 'الوضع المحلي — تذكير آجل',
        text: `${fallbackPrefix}تم تجهيز رسالة التذكير من السجل المحلي.`,
        actionPreview: preview,
      };
    }
  }

  // 5. Price comparison command
  const cmpCmd = parseOfflinePriceComparison(q);
  if (cmpCmd) {
    const preview = resolveAgentAction(cmpCmd, settings);
    if (preview) {
      recordContextFromPreview(preview);
      return {
        ok: true,
        offline: true,
        localEngine: true,
        modeBadge: badge,
        title: 'الوضع المحلي — مقارنة سعر',
        text: `${fallbackPrefix}تمت المقارنة مع سجل المشتريات المحلي.`,
        actionPreview: preview,
      };
    }
  }

  // 6. Instant Store Reports (zero internet)
  if (/مبيعات\s*اليوم|كم\s*بعنا|مبيعاتنا|دخل\s*اليوم|صندوق\s*اليوم|تقرير\s*اليوم/.test(normQ)) {
    const rep = runQuickStoreQuery('today_sales', settings);
    return {
      ok: true,
      offline: true,
      localEngine: true,
      modeBadge: badge,
      title: rep.title,
      text: `${fallbackPrefix}${rep.text}`,
    };
  }
  if (/زياد(?:ه|ات)\s*(?:ال)?اسعار|ارتف(?:ع|اع)|تنبيه(?:ات)?\s*(?:ال)?اسعار|فروقات\s*(?:ال)?اسعار/.test(normQ)) {
    const rep = runQuickStoreQuery('price_spikes', settings);
    return {
      ok: true,
      offline: true,
      localEngine: true,
      modeBadge: badge,
      title: rep.title,
      text: `${fallbackPrefix}${rep.text}`,
    };
  }
  if (/اخر\s*(?:ال)?فواتير|احدث\s*(?:ال)?فواتير|فواتير\s*اليوم|كل\s*(?:ال)?فواتير|سجل\s*(?:ال)?فواتير|اخر\s*فاتوره/.test(normQ)) {
    const rep = runQuickStoreQuery('recent_invoices', settings);
    return {
      ok: true,
      offline: true,
      localEngine: true,
      modeBadge: badge,
      title: rep.title,
      text: `${fallbackPrefix}${rep.text}`,
    };
  }
  if (/اجمالي\s*(?:ال)?اجل|(?:ال)?ديون|(?:ال)?اجل|الذمم|من\s*عليه|ارصده|حساب\s*العميل/.test(normQ)) {
    const kws = extractKeywords(q);
    if (kws.length > 0) {
      const custMatch = matchCreditCustomer(kws.join(' '), snap.creditCustomers);
      if (custMatch.customer) {
        const c = custMatch.customer;
        setActiveContext({
          lastCustomer: {
            customerName: c.customerName,
            normName: c.normName,
            creditSalesTotal: c.creditSalesTotal,
          },
        });
        const amt = c.latestBalanceDue > 0 ? c.latestBalanceDue : c.creditSalesTotal;
        return {
          ok: true,
          offline: true,
          localEngine: true,
          modeBadge: badge,
          title: `رصيد ${c.customerName}`,
          text: `${fallbackPrefix}العميل: ${c.customerName}\n• إجمالي المبيعات الآجلة: ${numStr(c.creditSalesTotal, cur)} (${c.creditInvoicesCount} فاتورة)${c.latestBalanceDue > 0 ? `\n• آخر رصيد مستحق مسجل: ${numStr(c.latestBalanceDue, cur)}` : ''}\n• الإجمالي المعتمد: ${numStr(amt, cur)}`,
        };
      }
    }
    const rep = runQuickStoreQuery('credit_debts', settings);
    return {
      ok: true,
      offline: true,
      localEngine: true,
      modeBadge: badge,
      title: rep.title,
      text: `${fallbackPrefix}${rep.text}`,
    };
  }

  // 7. Small-unit pack calculator (if not already handled)
  const packRes = await handleSmallUnitCalculation(q, snap, { forceOfflineBadge: true });
  if (packRes) {
    if (fallbackPrefix) packRes.text = `${fallbackPrefix}${packRes.text}`;
    return packRes;
  }

  // 8. Smart Local Item Search (ignores hamzas, ة/ه, ى/ي, common stop-words)
  const kws = extractKeywords(q);
  if (kws.length > 0) {
    const bestMatches = findBestItemsByKeywords(kws, snap);
    if (bestMatches.length > 0) {
      const top = bestMatches[0].item;
      const topPack = resolveItemPackInfo(top.name, getItemPackSync);
      setActiveContext({
        lastItem: {
          name: top.name,
          normName: top.normName,
          unit: top.unit,
          lastSalePrice: top.lastSalePrice || null,
          lastPurchasePrice: top.lastPurchasePrice || null,
          packSize: topPack?.packSize || null,
          subUnit: topPack?.subUnit || null,
        },
      });

      const lines = [`نتائج البحث المحلي (${bestMatches.length}):`];
      for (const { item } of bestMatches.slice(0, 5)) {
        const sameNameEntries = snap.knownItems.filter((x) => x.normName === item.normName);
        const pack = resolveItemPackInfo(item.name, getItemPackSync);
        lines.push(`\n• ${item.name}`);
        for (const entry of sameNameEntries.slice(0, 3)) {
          const parts = [];
          if (entry.lastSalePrice > 0) parts.push(`البيع: ${numStr(entry.lastSalePrice, cur)}`);
          if (entry.lastPurchasePrice > 0) {
            parts.push(
              `آخر شراء: ${numStr(entry.lastPurchasePrice, entry.currency || cur)}${entry.lastSupplierName ? ` (${entry.lastSupplierName})` : ''}`
            );
          }
          if (parts.length) {
            lines.push(`  - [${entry.unit}] ${parts.join(' | ')}`);
          } else {
            lines.push(`  - [${entry.unit}] مسجل بدون سعر`);
          }
        }
        if (pack && pack.packSize >= 2) {
          const { container } = pickContainerAndSubEntries(item.name, pack.subUnit, snap);
          const refSale = container?.lastSalePrice || 0;
          const refBuy = container?.lastPurchasePrice || 0;
          const hintParts = [`${pack.packSize} ${pack.subUnit}`];
          if (refSale > 0) hintParts.push(`بيع ال${pack.subUnit} ≈ ${numStr(roundMoney(refSale / pack.packSize, 2), cur)}`);
          else if (refBuy > 0) hintParts.push(`شراء ال${pack.subUnit} ≈ ${numStr(roundMoney(refBuy / pack.packSize, 2), cur)}`);
          lines.push(`  - التجزئة المحفوظة: ${hintParts.join(' — ')}`);
        }
      }
      return {
        ok: true,
        offline: true,
        localEngine: true,
        modeBadge: badge,
        title: 'نتائج البحث المحلي',
        text: `${fallbackPrefix}${lines.join('\n')}`,
      };
    }

    // Try credit customers / suppliers if no items matched
    const custMatch = matchCreditCustomer(kws.join(' '), snap.creditCustomers);
    if (custMatch.customer) {
      const c = custMatch.customer;
      setActiveContext({
        lastCustomer: {
          customerName: c.customerName,
          normName: c.normName,
          creditSalesTotal: c.creditSalesTotal,
        },
      });
      return {
        ok: true,
        offline: true,
        localEngine: true,
        modeBadge: badge,
        title: 'حساب عميل آجل',
        text: `${fallbackPrefix}• ${c.customerName}: آجل ${numStr(c.creditSalesTotal, cur)} (${c.creditInvoicesCount} فاتورة)${c.latestBalanceDue > 0 ? ` — آخر رصيد: ${numStr(c.latestBalanceDue, cur)}` : ''}`,
      };
    }

    const supHits = snap.suppliersSummary
      .filter((s) => kws.some((kw) => normalizeArabic(s.name).includes(kw)))
      .slice(0, 4);
    if (supHits.length > 0) {
      return {
        ok: true,
        offline: true,
        localEngine: true,
        modeBadge: badge,
        title: 'نتائج الموردين',
        text: `${fallbackPrefix}${supHits.map((s) => `• ${s.name}: ${s.invoiceCount} فاتورة — إجمالي ${numStr(s.totalSpend, s.currency)}`).join('\n')}`,
      };
    }
  }

  return {
    ok: true,
    offline: true,
    localEngine: true,
    modeBadge: badge,
    title: 'الوضع المحلي (أوفلاين)',
    text:
      `${fallbackPrefix}لم أجد نتيجة مطابقة لـ «${q}» في البيانات المحلية.\n\n` +
      `يمكنك أوفلاين:\n` +
      `• البحث عن أي صنف: «كم سعر ماء شملان؟»\n` +
      `• حاسبة التجزئة: «كم سعر الحبة؟» أو «عدّل عدد حبات [صنف] إلى 24»\n` +
      `• التقارير الفورية: «مبيعات اليوم» / «إجمالي الآجل» / «زيادات الأسعار» / «آخر الفواتير»\n` +
      `• الأوامر التنفيذية: «عدّل سعر [صنف] إلى 500» / «فاتورة [عميل]: 2 كرتون ماء»`,
  };
}

/**
 * Answers a natural Arabic query OR proposes a structured executable action (STRICT JSON).
 * - Always handles self-learning pack memory deterministically (both online & offline).
 * - Falls back seamlessly to the full local offline engine when offline or Gemini is unreachable.
 * - Sends last 15 text-only messages + pruned context + active context state to Gemini.
 */
export async function askSmartAssistant({ question, history = [], settings = {}, signal = null }) {
  const q = String(question || '').trim();
  if (!q) {
    return { ok: false, text: 'اكتب سؤالك أو أمرك أولاً، مثل: «فاتورة بقالة الأمل: 2 كرتون ماء».' };
  }

  const snap = buildStoreSnapshot(settings);

  // 1) Self-learning pack memory reply (bare number answer like "24") — works 0ms online & offline!
  const packAnswerRes = await handlePendingPackAnswer(q, snap);
  if (packAnswerRes) return packAnswerRes;

  // 2) Explicit pack update command ("عدّل عدد حبات [صنف] إلى [رقم]") — works 0ms online & offline!
  const updatePackRes = await handleUpdatePackCommand(q, snap);
  if (updatePackRes) return updatePackRes;

  // 3) Small-unit calculation ("كم سعر الحبة؟", "كم سعر علبة ...؟") — 100% accurate & self-learning!
  const isOfflineNow = typeof navigator !== 'undefined' && !navigator.onLine;
  const smallUnitRes = await handleSmallUnitCalculation(q, snap, { forceOfflineBadge: isOfflineNow });
  if (smallUnitRes) return smallUnitRes;

  // 4) Offline mode / local mode / missing API key -> full Offline Local Agent!
  if (isOfflineNow) {
    return runOfflineLocalAgent({ question: q, settings });
  }
  const apiKey = String(settings.geminiApiKey || '').trim();
  if (settings.aiMode === 'local' || apiKey.length <= 10) {
    return runOfflineLocalAgent({
      question: q,
      settings,
    });
  }

  const contextPayload = buildPrunedContext(q, snap);
  const prunedHistory = Array.isArray(history) ? history.slice(-MAX_CHAT_HISTORY) : [];

  const prompt = `أنت «مساعد تموينات التعاون» التنفيذي السريع. رد دائماً بصيغة JSON صارمة فقط:
{"reply":"رد عربي مختصر ومباشر","action":null}
رموز البيانات المضغوطة: t=النوع (item/credit/sup/spike/buy_inv/sale_inv)، n=اسم الصنف/المورد، u=الوحدة، sp=سعر البيع، pp=سعر الشراء، sup=المورد، c=العميل، tot=الإجمالي، bal=الرصيد، d=التاريخ، no=رقم الفاتورة، ps=عدد الوحدات الصغيرة بالعبوة (packSize)، su=الوحدة الصغيرة (subUnit).
السياق النشط "ctx" يحتوي آخر صنف (lastItem)، آخر عميل (lastCustomer)، وآخر فاتورة (lastInvoice).
استخدم آخر 15 رسالة وسياق "ctx" لفهم المتابعات بدون تكرار الاسم (مثل: «كم سعر الحبة؟»، «عدّل سعره إلى 500»، «أضف عليه 2 سكر»، «خلّيها آجل»، «فاتورة حرة»، «بتسعيرة الشراء»).

الأوامر المدعومة في "action":
1) CREATE_CASHIER_INVOICE: {"type":"CREATE_CASHIER_INVOICE","customerName":"عميل نقدي","paymentType":"cash|credit","priceMode":"sale|purchase|free","items":[{"name":"...","unit":"...","qty":1,"unitPrice":0}]}
   - لا ترفض أي فاتورة بسبب أصناف غير مسجلة؛ أدرج غير المسجلة كما ذكرها المستخدم بـ unitPrice:0 وأضف ملاحظة لطيفة لتعديل سعرها في الكاشير.
   - priceMode: "sale" افتراضياً، "purchase" لطلب سعر الشراء/التكلفة، "free" لطلب فاتورة حرة.
2) UPDATE_ITEM_PRICE: {"type":"UPDATE_ITEM_PRICE","itemName":"...","unit":"...","newPrice":0}
3) OPEN_WHATSAPP_REMINDER: {"type":"OPEN_WHATSAPP_REMINDER","customerName":"..."}
4) PRICE_COMPARISON: {"type":"PRICE_COMPARISON","itemName":"...","unit":"...","newPrice":0,"supplierName":"..."}

قواعد: للاستفسارات اجعل "action":null. اعتمد على أرقام JSON فقط ولا تخترع أي رقم. لا تكتب أي نص خارج JSON.`;

  const res = await runGeminiJsonPrompt({
    prompt,
    rawText: `بيانات:${JSON.stringify(contextPayload)}\nالطلب:${q}`,
    history: prunedHistory,
    settings: { ...settings, aiMode: 'direct', aiModelPreference: 'flash' },
    fastChat: true,
    maxAttempts: 2,
    timeoutMs: 20000,
    signal,
  });

  if (!res.ok) {
    if (res.aborted) {
      return {
        ok: false,
        aborted: true,
        title: 'تم الإلغاء',
        text: 'تم إلغاء الطلب بناءً على رغبتك.',
      };
    }
    // Automatic seamless fallback to full Offline Local Agent when Gemini is unreachable / times out!
    return runOfflineLocalAgent({
      question: q,
      settings,
      fallbackReason: res.error || 'تعذر الاتصال',
    });
  }

  const payload = res.data && typeof res.data === 'object' ? res.data : {};
  let reply =
    typeof payload.reply === 'string' && payload.reply.trim()
      ? payload.reply.trim()
      : typeof payload.answer === 'string' && payload.answer.trim()
        ? payload.answer.trim()
        : typeof res.data === 'string'
          ? res.data.trim()
          : 'تمت معالجة طلبك.';

  const actionPreview = payload.action ? resolveAgentAction(payload.action, settings) : null;
  if (actionPreview?.kind === 'preview') {
    recordContextFromPreview(actionPreview);
  } else {
    // Update active context subtly when reply refers to a single matched item/customer from query
    const kws = extractKeywords(q);
    if (kws.length > 0) {
      const topItem = findBestItemsByKeywords(kws, snap)[0]?.item;
      if (topItem) {
        setActiveContext({
          lastItem: {
            name: topItem.name,
            normName: topItem.normName,
            unit: topItem.unit,
            lastSalePrice: topItem.lastSalePrice || null,
            lastPurchasePrice: topItem.lastPurchasePrice || null,
            packSize: topItem.packSize || null,
            subUnit: topItem.subUnit || null,
          },
        });
      }
      const custHit = matchCreditCustomer(kws.join(' '), snap.creditCustomers);
      if (custHit.customer) {
        setActiveContext({
          lastCustomer: {
            customerName: custHit.customer.customerName,
            normName: custHit.customer.normName,
            creditSalesTotal: custHit.customer.creditSalesTotal,
          },
        });
      }
    }
  }

  if (
    actionPreview?.kind === 'preview' &&
    actionPreview.type === 'CREATE_CASHIER_INVOICE' &&
    actionPreview.missingPricesCount > 0 &&
    !reply.includes('تعديل سعر') &&
    !reply.includes('0')
  ) {
    reply += `\n\nملاحظة: الأصناف التي سعرها 0 (${actionPreview.missingPricesCount}) جاهزة لتعديل سعرها يدوياً في الكاشير.`;
  }

  return {
    ok: true,
    model: res.model,
    title: actionPreview ? 'مساعد تنفيذي — بانتظار التأكيد' : 'إجابة المساعد الذكي',
    text: reply,
    actionPreview,
  };
}
