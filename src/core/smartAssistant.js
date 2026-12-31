// Actionable Smart AI Agent — Online-First Gemini Function Calling + Full Offline Local Engine (v1.9.0)
// Accounting safety rule: NEVER mutates IndexedDB sale prices/invoices without explicit user confirmation card.
// Self-learning packSize memory + persistent active context + full offline fallback.
import { runGeminiAgentWithTools } from './ai.js';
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
  loadAllInvoicesBackground,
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
  buildStoreSearchIndex,
  clearStoreSearchIndexCache,
  detectConversationalIntent,
  parseNaturalDateRange,
  parseSearchQueryFilters,
  runUnifiedStoreSearch,
} from './assistantSearch.js';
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
    lastSearch: null,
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
  clearStoreSearchIndexCache();
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(ACTIVE_CONTEXT_KEY);
    }
  } catch {
    // ignore
  }
  return activeContextCache;
}

function buildSearchIndexFromSnap(snap, settings = {}) {
  const invoices = snap.invoices || getInvoicesSync() || [];
  const sales = getSalesSync() || [];
  const salePrices = snap.salePrices || getAllSalePricesSync() || [];
  const customItems = getCustomItemsSync() || [];
  const customSuppliers = getCustomSuppliers() || [];
  const itemPacks = snap.itemPacks || getAllItemPacksSync() || [];
  const supplierGroups = buildSupplierGroups(invoices, customSuppliers, snap.currency);
  const unresolvedAlerts = getUnresolvedAlerts(invoices, 'all');
  return buildStoreSearchIndex({
    invoices,
    sales,
    salePrices,
    customItems,
    customSuppliers,
    itemPacks,
    supplierGroups,
    unresolvedAlerts,
    knownItems: snap.knownItems || [],
    settings,
    currency: snap.currency,
  });
}

/**
 * Pre-warms the normalized in-memory search index when the assistant sheet opens
 * so queries return almost instantaneously.
 */
export function warmAssistantIndex(settings = {}) {
  try {
    const snap = buildStoreSnapshot(settings);
    return buildSearchIndexFromSnap(snap, settings);
  } catch {
    return null;
  }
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
    if (typeof onOpenCashierDraft === 'function') {
      // حارس المغادرة قد يرفض استبدال مسودة كاشير غير محفوظة.
      if ((await onOpenCashierDraft(draftPayload)) === false) {
        return { ok: false, message: 'أُلغي النقل حفاظاً على مسودة الكاشير الحالية غير المحفوظة.' };
      }
    }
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

  // Exclude lookup/filter queries ("كم فواتير اليوم؟", "فاتورة دحان الصايدي", "هي فاتورة من أمس", "فاتورة مبيعات نقدية")
  if (/^(?:كم|اخر|آخر|احدث|أحدث|عرض|اعرض|اذكر|هات|قائمه|سجل|ابحث|وين|هي|هو|هل)(?=$|[^\p{L}\p{N}])/u.test(norm) && !norm.includes(':')) {
    return null;
  }

  const hasCreateVerb = /(?:^|\s)(?:جهز|اعمل|سجل|انشئ|اصدر|اكتب|سوي|سولي|اعملي)\s+(?:لي\s+)?فاتوره(?=$|[^\p{L}\p{N}])/u.test(norm);
  const hasColon = clean.includes(':');
  const isInvoiceWord = /(?:^|\s)فاتوره(?=$|[^\p{L}\p{N}])/u.test(norm);
  if (!hasCreateVerb && !hasColon && !isInvoiceWord) return null;

  // Bare "فاتورة ..." WITHOUT verb or colon is ONLY a creation command if it contains real qty/unit tokens
  if (!hasCreateVerb && !hasColon) {
    const looksLikeLookup = /(?:^|\s)(?:امس|أمس|البارحه|البارحة|مبارح|اليوم|قبل|اسبوع|الشهر|مبيعات|مشتريات|نقديه|نقدي|كاش|مورد|عميل|تفاصيل|بنود|رقم|#)(?=$|\s)/.test(norm);
    const hasQtyOrUnit = /\d+(?:\.\d+)?|(?:^|\s)(?:كرتون|كرتونه|كراتين|كرتونين|شده|شدات|شدتين|كيس|اكياس|كيسين|شوال|جوال|علبه|علب|علبتين|قاروره|قوارير|حبه|حبات|حبتين|درزن|باكت|باكيت|بكت|دبه|تنك|كيلو)(?=$|\s)/.test(norm);
    if (looksLikeLookup || !hasQtyOrUnit) {
      return null;
    }
  }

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
function buildConversationalReply(kind, storeName = 'تموينات التعاون') {
  if (kind === 'thanks') {
    return {
      title: 'حياك الله',
      text: 'عفواً! أنا جاهز لأي استفسار عن الفواتير أو الأصناف أو المبيعات والديون.',
    };
  }
  if (kind === 'help') {
    return {
      title: 'كيف أساعدك؟',
      text: [
        'يمكنك أن تطلب مني مباشرة:',
        '• البحث الشامل: «فاتورة [اسم عميل أو مورد]» أو برقم الفاتورة',
        '• متابعة السياق: «هي فاتورة من أمس» / «نقدية» / «آجل»',
        '• التقارير الفورية: «مبيعات اليوم» / «كم دين [اسم عميل]» / «زيادات الأسعار» / «آخر الفواتير»',
        '• الأسعار: «آخر سعر شراء [صنف]» / «كم سعر الحبة؟»',
        '• تنفيذ بتأكيدك فقط: «فاتورة [عميل]: 2 كرتون ماء» / «عدّل سعر [صنف] إلى 500»',
      ].join('\n'),
    };
  }
  return {
    title: 'أهلاً بك',
    text: [
      `أهلاً وسهلاً بك في مساعد ${storeName} الذكي.`,
      'كيف أساعدك اليوم؟ يمكنك السؤال عن:',
      '• أي فاتورة مبيعات أو مشتريات (بالاسم أو الرقم أو التاريخ مثل «أمس»)',
      '• «مبيعات اليوم» أو «كم دين [اسم عميل]» أو «الآجل والديون»',
      '• «آخر سعر شراء [صنف]» أو «زيادات الأسعار» أو «الإعدادات»',
    ].join('\n'),
  };
}

export async function runOfflineLocalAgent({ question, settings = {}, fallbackReason = '' } = {}) {
  const rawInput = String(question || '').trim();
  const snap = buildStoreSnapshot(settings);
  const cur = snap.currency;
  const badge = 'الوضع المحلي (أوفلاين)';
  const fallbackPrefix = fallbackReason ? `تم التحويل للوضع المحلي مؤقتاً.\n` : '';

  // 0. Greetings / thanks / help — NEVER run any invoice search!
  const conv = detectConversationalIntent(rawInput);
  if (conv.kind === 'greeting' || conv.kind === 'thanks' || conv.kind === 'help') {
    const reply = buildConversationalReply(conv.kind, snap.storeName);
    return {
      ok: true,
      offline: true,
      localEngine: true,
      modeBadge: badge,
      title: reply.title,
      text: `${fallbackPrefix}${reply.text}`,
      invoiceCards: [],
    };
  }
  const q = conv.strippedQuery || rawInput;
  const normQ = normalizeArabic(q);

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
  if (/اجمالي\s*(?:ال)?اجل|(?:ال)?ديون|(?:^|\s)دين(?=$|\s)|(?:ال)?اجل|الذمم|من\s*عليه|كم\s*عليه|عليه\s*كم|ارصده|حساب\s*العميل/.test(normQ)) {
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
      // Customer name was explicitly asked for debt — say clearly not found instead of dumping all debts!
      return {
        ok: true,
        offline: true,
        localEngine: true,
        modeBadge: badge,
        title: 'لا يوجد دين مسجل',
        text: `${fallbackPrefix}لا توجد فواتير آجلة أو أرصدة مسجلة باسم «${kws.join(' ')}» في السجل المحلي.`,
        invoiceCards: [],
      };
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

  // 8. Unified Multi-Source Search across ALL store data (sales, purchases, customers, suppliers, items, debts, settings)
  const ctx = getActiveContext();
  const parsedFilters = parseSearchQueryFilters(q, ctx.lastSearch, snap.today);
  const searchIndex = buildSearchIndexFromSnap(snap, settings);

  if (parsedFilters.isSettingsQuery) {
    const st = searchIndex.settingsSummary;
    return {
      ok: true,
      offline: true,
      localEngine: true,
      modeBadge: badge,
      title: 'إعدادات المتجر',
      text: [
        `${fallbackPrefix}إعدادات المنشأة الحالية:`,
        `• اسم المنشأة: ${st.storeName}`,
        `• العملة الافتراضية: ${st.defaultCurrency}`,
        `• الضريبة الافتراضية: ${st.defaultTaxRate}% (${st.taxInclusive ? 'شاملة' : 'غير شاملة'})`,
        `• هامش التقريب المسموح: ${st.roundingTolerance}`,
        `• حد تنبيه ارتفاع السعر: ${st.priceSpikePct}%`,
        `• وضع الذكاء الاصطناعي: ${st.aiMode === 'local' ? 'محلي فقط (أوفلاين)' : 'تلقائي (متصل + أوفلاين)'}`,
      ].join('\n'),
    };
  }

  const unifiedRes = runUnifiedStoreSearch(searchIndex, parsedFilters);
  const hasExplicitSearchSignal =
    parsedFilters.isInvoiceLookupIntent ||
    parsedFilters.mergedFromContext ||
    Boolean(parsedFilters.dateRange) ||
    Boolean(parsedFilters.paymentType) ||
    Boolean(parsedFilters.invoiceNumberRef) ||
    parsedFilters.scope !== 'all';

  const shouldReturnUnified =
    unifiedRes.totalFound > 0 ||
    unifiedRes.alternateDateMatches.length > 0 ||
    unifiedRes.suggestions.length > 0 ||
    hasExplicitSearchSignal;

  if (shouldReturnUnified) {
    const formatted = formatUnifiedSearchReply(unifiedRes, cur, { fallbackPrefix });
    saveContextFromUnifiedSearch(unifiedRes);
    return {
      ok: true,
      offline: true,
      localEngine: true,
      modeBadge: badge,
      title: formatted.title,
      text: formatted.text,
      invoiceCards: formatted.invoiceCards,
    };
  }

  return {
    ok: true,
    offline: true,
    localEngine: true,
    modeBadge: badge,
    title: 'وضح طلبك من فضلك',
    text:
      `${fallbackPrefix}لم أفهم طلبك بدقة، ولا أريد أن أخمن نتيجة غير مرتبطة.\n` +
      `هل تبحث عن فاتورة، عميل، مورد، أو صنف معيّن؟\n` +
      `أمثلة: «فاتورة [اسم]»، «كم دين [عميل]»، «آخر سعر شراء [صنف]»، أو «مبيعات اليوم».`,
    invoiceCards: [],
  };
}

function saveContextFromUnifiedSearch(searchRes) {
  const { filters, invoiceCards, matchedCustomers, matchedSuppliers, matchedItems } = searchRes;
  const patch = {
    lastSearch: {
      rawQuery: filters.rawQuestion || '',
      entityQuery: filters.entityQuery || '',
      invoiceNumberRef: filters.invoiceNumberRef || '',
      scope: filters.scope || 'all',
      paymentType: filters.paymentType || '',
      dateRange: filters.dateRange || null,
      matchedCount: searchRes.totalFound || 0,
      updatedAt: Date.now(),
    },
  };
  if (invoiceCards.length === 1) {
    const card = invoiceCards[0];
    patch.lastInvoice = {
      id: card.id,
      type: card.kind,
      invoiceNumber: card.invoiceNumber,
      partyName: card.partyName,
      supplierName: card.kind === 'purchase' ? card.partyName : '',
      customerName: card.kind === 'sale' ? card.partyName : '',
      paymentType: card.paymentType,
      date: card.date,
      total: card.total,
      itemsCount: card.itemsTotalCount,
    };
    if (card.kind === 'sale' && card.partyName && card.partyName !== 'عميل نقدي') {
      patch.lastCustomer = {
        customerName: card.partyName,
        normName: normalizeArabic(card.partyName),
      };
    }
  } else if (matchedCustomers.length === 1 && matchedCustomers[0].customerName !== 'عميل نقدي') {
    patch.lastCustomer = {
      customerName: matchedCustomers[0].customerName,
      normName: matchedCustomers[0].normName,
      creditSalesTotal: matchedCustomers[0].creditTotal || 0,
    };
  }
  if (matchedItems.length > 0) {
    const top = matchedItems[0];
    patch.lastItem = {
      name: top.name,
      normName: top.normName,
      unit: top.unit,
      lastSalePrice: top.lastSalePrice || null,
      lastPurchasePrice: top.lastPurchasePrice || null,
      packSize: top.packSize || null,
      subUnit: top.subUnit || null,
    };
  }
  setActiveContext(patch);
}

function formatUnifiedSearchReply(searchRes, cur, { fallbackPrefix = '' } = {}) {
  const {
    filters,
    matchedSales,
    matchedPurchases,
    matchedCustomers,
    matchedSuppliers,
    matchedItems,
    invoiceCards,
    alternateDateMatches,
    suggestions,
  } = searchRes;

  const filterDescParts = [];
  if (filters.entityQuery) filterDescParts.push(`«${filters.entityQuery}»`);
  if (filters.invoiceNumberRef) filterDescParts.push(`#${filters.invoiceNumberRef}`);
  if (filters.scope === 'sales') filterDescParts.push('المبيعات');
  if (filters.scope === 'purchases') filterDescParts.push('المشتريات');
  if (filters.paymentType === 'cash') filterDescParts.push('نقدي');
  if (filters.paymentType === 'credit') filterDescParts.push('آجل');
  if (filters.dateRange?.label) filterDescParts.push(filters.dateRange.label);
  const filterLabel = filterDescParts.join(' • ') || `«${filters.rawQuestion}»`;

  const lines = [];
  const prefix = fallbackPrefix || '';

  // Direct invoice matches (show concise summary above rich Invoice Cards with items & open button!)
  if (invoiceCards.length > 0) {
    if (matchedSales.length > 0 && matchedPurchases.length > 0) {
      lines.push(`وجدت نتائج مطابقة لـ ${filterLabel} في المبيعات (${matchedSales.length}) والمشتريات (${matchedPurchases.length}):`);
    } else if (invoiceCards.length === 1) {
      const c = invoiceCards[0];
      const kindLbl = c.kind === 'sale' ? `فاتورة مبيعات (${c.paymentLabel})` : `فاتورة مشتريات (${c.status})`;
      lines.push(`تم العثور على ${kindLbl} لـ «${c.partyName}» — رقم #${c.invoiceNumber} بتاريخ ${formatDateArabic(c.date)} بإجمالي ${numStr(c.total, c.currency)}.`);
    } else {
      const groupTitle = matchedSales.length > 0 ? 'فواتير المبيعات' : 'فواتير المشتريات';
      const totalAll = matchedSales.length + matchedPurchases.length;
      lines.push(`تم العثور على ${totalAll} من ${groupTitle} المطابقة لـ ${filterLabel}:`);
    }

    if (matchedCustomers.length > 0 && !invoiceCards.every((c) => c.kind === 'sale' && c.partyName === matchedCustomers[0].customerName)) {
      lines.push('', 'ملخص العملاء المطابقين:');
      for (const c of matchedCustomers.slice(0, 3)) {
        lines.push(`• ${c.customerName}: ${c.invoicesCount} فاتورة (نقدي: ${numStr(c.cashTotal, c.currency)} | آجل: ${numStr(c.creditTotal, c.currency)})`);
      }
    }
    if (matchedSuppliers.length > 0 && matchedPurchases.length === 0) {
      lines.push('', 'الموردون المطابقون:');
      for (const s of matchedSuppliers.slice(0, 3)) {
        lines.push(`• ${s.name}: ${s.invoiceCount} فاتورة — إجمالي ${numStr(s.totalSpend, s.currency)}`);
      }
    }
    if (matchedItems.length > 0 && filters.scope === 'all' && matchedSales.length === 0 && matchedPurchases.length === 0) {
      lines.push('', 'الأصناف المطابقة:');
      for (const it of matchedItems.slice(0, 4)) {
        const p = [];
        if (it.lastSalePrice > 0) p.push(`بيع: ${numStr(it.lastSalePrice, cur)}`);
        if (it.lastPurchasePrice > 0) p.push(`شراء: ${numStr(it.lastPurchasePrice, it.currency || cur)}`);
        lines.push(`• ${it.name} (${it.unit})${p.length ? ` — ${p.join(' | ')}` : ''}`);
      }
    }

    const totalAll = matchedSales.length + matchedPurchases.length;
    if (totalAll > invoiceCards.length) {
      lines.push(`(تُعرض أحدث ${invoiceCards.length} بطاقات فواتير من أصل ${totalAll} نتيجة)`);
    }

    return {
      title: invoiceCards.length === 1 ? 'تفاصيل الفاتورة' : 'نتائج البحث الشامل',
      text: `${prefix}${lines.join('\n')}`,
      invoiceCards,
    };
  }

  // No invoice matched, but customers / suppliers / items matched
  if (matchedCustomers.length > 0 || matchedSuppliers.length > 0 || matchedItems.length > 0) {
    lines.push(`نتائج البحث الشامل عن ${filterLabel}:`);
    if (matchedCustomers.length > 0) {
      lines.push('', 'العملاء:');
      for (const c of matchedCustomers.slice(0, 4)) {
        const parts = [`${c.invoicesCount} فاتورة`];
        if (c.cashTotal > 0) parts.push(`نقدي: ${numStr(c.cashTotal, c.currency)}`);
        if (c.creditTotal > 0) parts.push(`آجل: ${numStr(c.creditTotal, c.currency)}`);
        if (c.latestBalanceDue > 0) parts.push(`رصيد: ${numStr(c.latestBalanceDue, c.currency)}`);
        lines.push(`• ${c.customerName} — ${parts.join(' | ')}`);
      }
    }
    if (matchedSuppliers.length > 0) {
      lines.push('', 'الموردون:');
      for (const s of matchedSuppliers.slice(0, 4)) {
        lines.push(`• ${s.name}: ${s.invoiceCount} فاتورة — إجمالي ${numStr(s.totalSpend, s.currency)}`);
      }
    }
    if (matchedItems.length > 0) {
      lines.push('', 'الأصناف والأسعار:');
      for (const it of matchedItems.slice(0, 5)) {
        const parts = [];
        if (it.lastSalePrice > 0) parts.push(`البيع: ${numStr(it.lastSalePrice, cur)}`);
        if (it.lastPurchasePrice > 0) {
          parts.push(`آخر شراء: ${numStr(it.lastPurchasePrice, it.currency || cur)}${it.lastSupplierName ? ` (${it.lastSupplierName})` : ''}`);
        }
        lines.push(`• ${it.name} [${it.unit}]${parts.length ? ` — ${parts.join(' | ')}` : ' — مسجل بدون سعر'}`);
      }
    }
    return {
      title: 'نتائج البحث الشامل',
      text: `${prefix}${lines.join('\n')}`,
      invoiceCards: [],
    };
  }

  // Date/payment filter returned 0 invoices, but same entity DOES have invoices on another date/type!
  if (alternateDateMatches.length > 0) {
    const cards = alternateDateMatches.map((doc) => ({
      kind: doc.kind,
      id: doc.id,
      invoiceNumber: doc.invoiceNumber || 'بدون رقم',
      partyName: doc.partyName,
      date: doc.date || '',
      paymentType: doc.paymentType,
      paymentLabel: doc.paymentLabel,
      status: doc.status,
      currency: doc.currency,
      subtotal: doc.subtotal,
      discount: doc.discount,
      total: doc.total,
      previousBalance: doc.previousBalance || 0,
      items: (doc.items || []).slice(0, 25),
      itemsTotalCount: (doc.items || []).length,
    }));
    lines.push(`لم أجد فاتورة مطابقة لـ ${filterLabel}، لكن وجدت فواتير أخرى لنفس الاسم بتاريخ/نوع مختلف:`);
    return {
      title: 'فواتير بتاريخ أو نوع مختلف',
      text: `${prefix}${lines.join('\n')}`,
      invoiceCards: cards,
    };
  }

  // Zero matches across ALL sources — show ONLY genuinely close suggestions
  lines.push(`بحثت في جميع المصادر (المبيعات، المشتريات، العملاء، الموردين، الأصناف) ولم أجد نتيجة لـ ${filterLabel}.`);
  if (suggestions.length > 0) {
    lines.push('', 'هل تقصد أحد هذه الأسماء القريبة؟');
    for (const sug of suggestions) {
      lines.push(`• ${sug.label} (${sug.kind})`);
    }
  }
  return {
    title: 'لا توجد نتائج مطابقة',
    text: `${prefix}${lines.join('\n')}`,
    invoiceCards: [],
  };
}

// ============================================================================
// Gemini Function Calling / Tools Engine (Online-First, v1.9.0)
// ============================================================================

const TOOL_MAX_ITEMS_RESULT = 25;

function invoiceSortTimestamp(inv) {
  return Number(inv?.createdAt || inv?.updatedAt || 0);
}

function comparePurchaseInvoicesAsc(a, b) {
  const d = String(a?.date || '').localeCompare(String(b?.date || ''));
  if (d !== 0) return d;
  const t = invoiceSortTimestamp(a) - invoiceSortTimestamp(b);
  if (t !== 0) return t;
  const numCmp = String(a?.invoiceNumber || '').localeCompare(String(b?.invoiceNumber || ''), undefined, {
    numeric: true,
    sensitivity: 'base',
  });
  if (numCmp !== 0) return numCmp;
  return String(a?.id || '').localeCompare(String(b?.id || ''));
}

function comparePurchaseInvoicesDesc(a, b) {
  return comparePurchaseInvoicesAsc(b, a);
}

function normalizeInvoiceRef(raw) {
  return parseOfflineDigits(String(raw || ''))
    .replace(/^[#\s]+/, '')
    .trim()
    .toLowerCase();
}

function stripLeadingAl(text) {
  return String(text || '')
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => (tok.startsWith('ال') && tok.length > 3 ? tok.slice(2) : tok))
    .join(' ');
}

function parseExclusionClauses(excludeQuery) {
  const raw = String(excludeQuery || '').trim();
  if (!raw) return [];
  return raw
    .split(/[،,;؛\/\|]+/u)
    .map((part) => stripLeadingAl(normalizeArabic(part)))
    .map((part) => part.trim())
    .filter((part) => part.length >= 2);
}

function matchesAnyExclusion(item, clauses = []) {
  if (!clauses.length) return false;
  const itemBare = stripLeadingAl(item.normName || normalizeArabic(item.name || ''));
  const supBare = stripLeadingAl(normalizeArabic(item.lastSupplierName || ''));
  const itemWords = itemBare.split(/\s+/).filter(Boolean);
  for (const clause of clauses) {
    if (itemBare.includes(clause) || (supBare && supBare.includes(clause))) return true;
    const cTokens = clause.split(/\s+/).filter((t) => t.length >= 2);
    if (cTokens.length > 1 && cTokens.every((t) => itemBare.includes(t))) return true;
    if (cTokens.length === 1 && clause.length >= 4) {
      if (itemWords.some((w) => w.length >= 4 && arabicSimilarity(w, clause) >= 0.88)) {
        return true;
      }
    }
  }
  return false;
}

function formatCompactPurchaseInvoice(inv, defaultCur) {
  const cur = inv.currency || defaultCur || 'YER';
  const items = Array.isArray(inv.items)
    ? inv.items.map((it) => {
        const entry = {
          n: String(it.name || '').trim(),
          q: roundMoney(toNumber(it.qty, 0), 3),
          u: String(it.unit || 'حبة').trim() || 'حبة',
          p: roundMoney(toNumber(it.unitPrice, 0), 2),
        };
        const lt = roundMoney(toNumber(it.lineTotal, entry.q * entry.p), 2);
        if (lt > 0) entry.lt = lt;
        return entry;
      })
    : [];
  const status = inv.alertsResolved
    ? 'معالجة'
    : inv.audit?.status === 'discrepancy'
      ? 'فرق حسابي'
      : inv.audit?.status === 'warning'
        ? 'تنبيه'
        : 'سليمة';
  return {
    no: inv.invoiceNumber || 'بدون رقم',
    sup: inv.supplierName || 'مورد غير محدد',
    d: inv.date || '',
    cur,
    tot: roundMoney(toNumber(inv.statedTotal, 0), 2),
    st: status,
    itemsCount: items.length,
    items,
  };
}

function findMatchingPurchaseInvoicesByNumber(invoicesAsc, rawNo) {
  const targetRef = normalizeInvoiceRef(rawNo);
  if (!targetRef) return [];
  const exact = invoicesAsc.filter((inv) => normalizeInvoiceRef(inv.invoiceNumber) === targetRef);
  if (exact.length > 0) return exact;
  return invoicesAsc.filter((inv) => normalizeInvoiceRef(inv.invoiceNumber).includes(targetRef));
}

function buildCustomerStatementData(customerQuery, snap) {
  const sales = getSalesSync() || [];
  const cur = snap.currency;
  const groups = new Map();

  for (const s of sales) {
    const rawName = String(s.customerName || 'عميل نقدي').trim() || 'عميل نقدي';
    const normName = normalizeArabic(rawName);
    if (!normName) continue;
    const isCredit = s.paymentType === 'credit' || s.paymentType === 'آجل';
    const t = toNumber(s.total, 0);
    const prevBal = Math.max(0, toNumber(s.previousBalance, 0));
    const ts = Number(s.updatedAt || s.createdAt || 0);

    const g = groups.get(normName) || {
      customerName: rawName,
      normName,
      invoicesCount: 0,
      cashTotal: 0,
      creditTotal: 0,
      latestBalanceDue: 0,
      latestTimestamp: 0,
      invoices: [],
    };
    g.invoicesCount += 1;
    if (isCredit) g.creditTotal = roundMoney(g.creditTotal + t, 2);
    else g.cashTotal = roundMoney(g.cashTotal + t, 2);
    if (ts >= g.latestTimestamp) {
      g.latestTimestamp = ts;
      if (prevBal > 0) {
        g.latestBalanceDue = roundMoney(isCredit ? prevBal + t : prevBal, 2);
      }
    }
    g.invoices.push({
      no: s.invoiceNumber || '—',
      d: s.date || '',
      pt: isCredit ? 'آجل' : 'نقدي',
      tot: roundMoney(t, 2),
      prevBal: prevBal > 0 ? roundMoney(prevBal, 2) : 0,
      ts,
    });
    groups.set(normName, g);
  }

  const nq = stripLeadingAl(normalizeArabic(customerQuery || ''));
  if (!nq) {
    return {
      ok: false,
      needsClarification: true,
      message: 'اذكر اسم العميل المطلوب عرض كشف حسابه.',
      sampleCustomers: snap.creditCustomers.slice(0, 8).map((c) => c.customerName),
    };
  }

  const scored = [];
  for (const g of groups.values()) {
    const gBare = stripLeadingAl(g.normName);
    let score = 0;
    if (g.normName === normalizeArabic(customerQuery) || gBare === nq) score = 1.0;
    else if (gBare.includes(nq) || nq.includes(gBare)) score = 0.88;
    else {
      const sim = arabicSimilarity(nq, gBare);
      if (sim >= 0.65) score = sim;
    }
    if (score >= 0.65) {
      scored.push({ g, score });
    }
  }
  scored.sort((a, b) => b.score - a.score || b.g.creditTotal - a.g.creditTotal);

  if (scored.length === 0) {
    return {
      ok: true,
      found: false,
      message: `لا توجد مبيعات أو فواتير مسجلة لعميل باسم «${customerQuery}».`,
    };
  }

  const isClearMatch =
    scored.length === 1 ||
    scored[0].score === 1.0 ||
    (scored[0].score >= 0.88 && scored[0].score - scored[1].score >= 0.14);

  if (!isClearMatch) {
    return {
      ok: true,
      ambiguous: true,
      message: 'يوجد أكثر من عميل متشابه، اطلب من المستخدم تحديد العميل المقصود.',
      candidates: scored.slice(0, 5).map(({ g }) => ({
        c: g.customerName,
        cnt: g.invoicesCount,
        credit: g.creditTotal,
        cash: g.cashTotal,
        bal: g.latestBalanceDue,
      })),
    };
  }

  const target = scored[0].g;
  const recent = target.invoices
    .sort((a, b) => String(b.d).localeCompare(String(a.d)) || b.ts - a.ts)
    .slice(0, 15)
    .map(({ ts, ...rest }) => rest);

  setActiveContext({
    lastCustomer: {
      customerName: target.customerName,
      normName: target.normName,
      creditSalesTotal: target.creditTotal,
    },
  });

  return {
    ok: true,
    found: true,
    type: 'customer_statement',
    cur,
    c: target.customerName,
    cnt: target.invoicesCount,
    cash: target.cashTotal,
    credit: target.creditTotal,
    bal: target.latestBalanceDue,
    invoices: recent,
  };
}

function resolveUniqueItemForPack(rawQuery, snap) {
  const normQ = normalizeArabic(rawQuery || '');
  if (!normQ) return { status: 'none', item: null, candidates: [] };

  const exactByName = new Map();
  for (const it of snap.knownItems) {
    if (it.normName === normQ && !exactByName.has(it.normName)) {
      exactByName.set(it.normName, it);
    }
  }
  if (exactByName.size === 1) {
    return { status: 'single', item: Array.from(exactByName.values())[0], candidates: [] };
  }

  const kws = extractKeywords(rawQuery);
  const effectiveKws = kws.length > 0 ? kws : normQ.split(/\s+/).filter((t) => t.length >= 2);
  const hits = findBestItemsByKeywords(effectiveKws, snap);
  if (hits.length === 0) return { status: 'none', item: null, candidates: [] };

  const top = hits[0];
  const second = hits[1];
  const clearlySingle =
    hits.length === 1 ||
    top.item.normName === normQ ||
    (second && top.score - second.score >= 18);

  if (clearlySingle) {
    return { status: 'single', item: top.item, candidates: [] };
  }
  return {
    status: 'ambiguous',
    item: null,
    candidates: hits.slice(0, 5).map(({ item }) => {
      const { container } = pickContainerAndSubEntries(item.name, item.subUnit || 'حبة', snap);
      return {
        n: item.name,
        u: container?.unit || item.unit,
        sp: container?.lastSalePrice || null,
        pp: container?.lastPurchasePrice || null,
        ps: item.packSize || null,
      };
    }),
  };
}

export const GEMINI_TOOL_DECLARATIONS = [
  {
    name: 'search_all_store',
    description:
      'الأداة الأساسية للبحث الشامل الفوري في كل النظام معاً: فواتير المبيعات (نقدي وآجل بكامل بنودها)، فواتير المشتريات (بكامل بنودها)، العملاء، الموردين، الأصناف وأسعارها، الديون، والإعدادات. استخدمها أولاً دائماً عند ذكر أي اسم أو فاتورة أو تاريخ أو رقم فاتورة أو توضيح مثل «من أمس» أو «نقدية»، ولا تفترض أن الاسم لمورد فقط.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: {
          type: 'STRING',
          description: 'اسم الشخص/العميل/المورد/الصنف أو رقم الفاتورة أو سؤال البحث. يمكن تركه فارغاً للتصفية بالتاريخ أو نوع الدفع فقط أو متابعة البحث السابق.',
        },
        scope: {
          type: 'STRING',
          enum: ['all', 'sales', 'purchases', 'customers', 'suppliers', 'items', 'debts', 'settings'],
          description: 'نطاق البحث (الافتراضي all — لا تقصر البحث على المشتريات إلا إذا طلب المستخدم ذلك صراحة).',
        },
        paymentType: {
          type: 'STRING',
          enum: ['', 'cash', 'credit'],
          description: 'تصفية طريقة الدفع للمبيعات: cash للنقدي أو credit للآجل (اختياري).',
        },
        dateText: {
          type: 'STRING',
          description: 'تعبير تاريخ طبيعي مثل: اليوم، أمس، أول أمس، قبل أسبوع، هذا الأسبوع، بداية الشهر، الشهر الماضي، أو YYYY-MM-DD (اختياري).',
        },
        dateFrom: {
          type: 'STRING',
          description: 'تاريخ بداية YYYY-MM-DD (اختياري).',
        },
        dateTo: {
          type: 'STRING',
          description: 'تاريخ نهاية YYYY-MM-DD (اختياري).',
        },
      },
    },
  },
  {
    name: 'get_purchase_invoices',
    description:
      'جلب فواتير المشتريات/التدقيق من IndexedDB مع كامل بنودها (items: الاسم، الكمية، الوحدة، السعر، الإجمالي). استخدمها عند السؤال عن تفاصيل أو أصناف فاتورة مشتريات أو فواتير مورد معين.',
    parameters: {
      type: 'OBJECT',
      properties: {
        limit: {
          type: 'INTEGER',
          description: 'عدد الفواتير المطلوب إرجاعها (1 إلى 15، الافتراضي 5).',
        },
        supplierName: {
          type: 'STRING',
          description: 'اسم المورد للتصفية (اختياري).',
        },
        invoiceNumber: {
          type: 'STRING',
          description: 'رقم الفاتورة المحدد للتصفية (اختياري، بدون رمز #).',
        },
      },
    },
  },
  {
    name: 'get_new_items_in_invoice',
    description:
      'مقارنة بنود آخر فاتورة مشتريات (أو فاتورة محددة برقمها) بجميع فواتير المشتريات السابقة فقط لإرجاع الأصناف الجديدة فعلياً دون الخلط مع الأصناف اليدوية أو أسعار البيع.',
    parameters: {
      type: 'OBJECT',
      properties: {
        invoiceNumber: {
          type: 'STRING',
          description: 'رقم الفاتورة المطلوب فحصها (اختياري؛ إذا تُرك فارغاً يفحص آخر فاتورة مشتريات).',
        },
      },
    },
  },
  {
    name: 'search_items_and_prices',
    description:
      'البحث المرن في الأصناف وأسعار البيع والشراء والموردين في IndexedDB مع دعم استبعاد أي أصناف أو كلمات عبر excludeQuery.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: {
          type: 'STRING',
          description: 'اسم الصنف أو كلمة البحث. اتركه فارغاً أو "الكل" لعرض جميع الأصناف (مع الاستبعاد إن وُجد).',
        },
        excludeQuery: {
          type: 'STRING',
          description: 'كلمات أو أصناف مطلوب استبعادها، مفصولة بفاصلة عند تعددها (مثال: "ماء، سكر").',
        },
      },
    },
  },
  {
    name: 'get_sales_and_debts_report',
    description:
      'جلب تقارير المبيعات والديون من IndexedDB: مبيعات اليوم (نقدي وآجل)، إجمالي الديون، كشف حساب عميل، زيادات الأسعار غير المعالجة، أو آخر فواتير المبيعات.',
    parameters: {
      type: 'OBJECT',
      properties: {
        type: {
          type: 'STRING',
          enum: ['today_sales', 'debts', 'customer_statement', 'price_spikes', 'recent_sales'],
          description: 'نوع التقرير المطلوب.',
        },
        customerName: {
          type: 'STRING',
          description: 'اسم العميل عند طلب type="customer_statement".',
        },
      },
      required: ['type'],
    },
  },
  {
    name: 'calculate_unit_price',
    description:
      'حساب سعر وتكلفة الوحدة الصغرى (حبة/علبة/قارورة/كيلو) من ذاكرة العبوات itemPacks أو اسم الصنف، وحفظ packSize الجديد دائماً في IndexedDB إذا زوّده المستخدم به.',
    parameters: {
      type: 'OBJECT',
      properties: {
        itemName: {
          type: 'STRING',
          description: 'اسم الصنف المطلوب حساب سعر وحدته الصغيرة (اختياري إذا كان المقصود آخر صنف في السياق).',
        },
        packSize: {
          type: 'INTEGER',
          description: 'عدد الوحدات الصغيرة داخل العبوة الكبيرة (يمرر فقط عندما يحدد المستخدم الرقم أو يطلب تعديله لحفظه دائماً، مثل 24).',
        },
        subUnit: {
          type: 'STRING',
          description: 'نوع الوحدة الصغرى مثل: حبة، علبة، قارورة، كيس، كيلو (اختياري).',
        },
      },
    },
  },
  {
    name: 'propose_action',
    description:
      'اقتراح إجراء تنفيذي وعرض بطاقة تأكيد (Action Preview Card) للمستخدم قبل التنفيذ الفعلي. لا ينفّذ أي تعديل في IndexedDB تلقائياً.',
    parameters: {
      type: 'OBJECT',
      properties: {
        actionType: {
          type: 'STRING',
          enum: ['CREATE_CASHIER_INVOICE', 'UPDATE_ITEM_PRICE', 'OPEN_WHATSAPP_REMINDER', 'PRICE_COMPARISON'],
          description: 'نوع الإجراء المطلوب تجهيزه.',
        },
        payload: {
          type: 'OBJECT',
          description: 'بيانات الإجراء حسب نوعه.',
          properties: {
            customerName: { type: 'STRING', description: 'اسم العميل (لفاتورة الكاشير أو تذكير واتساب).' },
            paymentType: { type: 'STRING', enum: ['cash', 'credit'], description: 'cash للنقدي أو credit للآجل.' },
            priceMode: { type: 'STRING', enum: ['sale', 'purchase', 'free'], description: 'sale افتراضياً، purchase بسعر الشراء، free فاتورة حرة.' },
            items: {
              type: 'ARRAY',
              description: 'بنود فاتورة الكاشير.',
              items: {
                type: 'OBJECT',
                properties: {
                  name: { type: 'STRING' },
                  unit: { type: 'STRING' },
                  qty: { type: 'NUMBER' },
                  unitPrice: { type: 'NUMBER' },
                },
              },
            },
            itemName: { type: 'STRING', description: 'اسم الصنف (لتعديل السعر أو مقارنة السعر).' },
            unit: { type: 'STRING', description: 'الوحدة (لتعديل السعر أو مقارنة السعر).' },
            newPrice: { type: 'NUMBER', description: 'السعر الجديد (لتعديل السعر أو مقارنة عرض المورد).' },
            supplierName: { type: 'STRING', description: 'اسم المورد (لمقارنة السعر).' },
          },
        },
      },
      required: ['actionType', 'payload'],
    },
  },
];

async function executeAssistantTool(name, args = {}, settings = {}, turnState = {}) {
  const safeArgs = args && typeof args === 'object' ? args : {};

  if (name === 'search_all_store') {
    await loadAllInvoicesBackground();
    const snap = buildStoreSnapshot(settings);
    const searchIndex = buildSearchIndexFromSnap(snap, settings);
    const ctx = getActiveContext();

    const rawQ = String(safeArgs.query || '').trim();
    const parsedFromText = parseSearchQueryFilters(rawQ, ctx.lastSearch, snap.today);
    const explicitScope = String(safeArgs.scope || '').trim().toLowerCase();
    const explicitPay = String(safeArgs.paymentType || '').trim().toLowerCase();

    let dateRange = parsedFromText.dateRange;
    if (safeArgs.dateFrom && safeArgs.dateTo) {
      const df = String(safeArgs.dateFrom).slice(0, 10);
      const dt = String(safeArgs.dateTo).slice(0, 10);
      dateRange = { from: df, to: dt, label: df === dt ? df : `${df} إلى ${dt}` };
    } else if (safeArgs.dateText) {
      const parsedDate = parseNaturalDateRange(safeArgs.dateText, snap.today);
      if (parsedDate) dateRange = parsedDate;
    }

    const effectiveFilters = {
      ...parsedFromText,
      scope: ['sales', 'purchases', 'customers', 'suppliers', 'items', 'debts', 'settings'].includes(explicitScope)
        ? explicitScope
        : parsedFromText.scope,
      paymentType: explicitPay === 'cash' || explicitPay === 'credit'
        ? explicitPay
        : parsedFromText.paymentType,
      dateRange: dateRange || null,
    };

    if (effectiveFilters.scope === 'settings') {
      return {
        ok: true,
        type: 'settings_summary',
        settings: searchIndex.settingsSummary,
      };
    }

    const searchRes = runUnifiedStoreSearch(searchIndex, effectiveFilters);
    saveContextFromUnifiedSearch(searchRes);

    const cardsToAttach =
      searchRes.invoiceCards.length > 0
        ? searchRes.invoiceCards
        : searchRes.alternateDateMatches.map((doc) => ({
            kind: doc.kind,
            id: doc.id,
            invoiceNumber: doc.invoiceNumber || 'بدون رقم',
            partyName: doc.partyName,
            date: doc.date || '',
            paymentType: doc.paymentType,
            paymentLabel: doc.paymentLabel,
            status: doc.status,
            currency: doc.currency,
            subtotal: doc.subtotal,
            discount: doc.discount,
            total: doc.total,
            previousBalance: doc.previousBalance || 0,
            items: (doc.items || []).slice(0, 25),
            itemsTotalCount: (doc.items || []).length,
          }));
    if (cardsToAttach.length > 0) {
      turnState.invoiceCards = cardsToAttach.slice(0, 5);
    }

    return {
      ok: true,
      searchedAllSources: ['sales', 'purchases', 'customers', 'suppliers', 'items', 'debts', 'settings'],
      effectiveFilters: {
        entityQuery: effectiveFilters.entityQuery || '',
        invoiceNumberRef: effectiveFilters.invoiceNumberRef || '',
        scope: effectiveFilters.scope,
        paymentType: effectiveFilters.paymentType || '',
        dateRange: effectiveFilters.dateRange || null,
      },
      salesCount: searchRes.matchedSales.length,
      sales: searchRes.matchedSales.slice(0, 6).map((s) => ({
        no: s.invoiceNumber || 'بدون رقم',
        c: s.partyName,
        d: s.date,
        pay: s.paymentLabel,
        tot: s.total,
        cur: s.currency,
        items: s.items.slice(0, 25).map((it) => ({
          n: it.name,
          q: it.qty,
          u: it.unit,
          p: it.unitPrice,
          lt: it.lineTotal,
        })),
      })),
      purchasesCount: searchRes.matchedPurchases.length,
      purchases: searchRes.matchedPurchases.slice(0, 6).map((p) => ({
        no: p.invoiceNumber || 'بدون رقم',
        sup: p.partyName,
        d: p.date,
        st: p.status,
        tot: p.total,
        cur: p.currency,
        items: p.items.slice(0, 25).map((it) => ({
          n: it.name,
          q: it.qty,
          u: it.unit,
          p: it.unitPrice,
          lt: it.lineTotal,
        })),
      })),
      customers: searchRes.matchedCustomers.slice(0, 5).map((c) => ({
        c: c.customerName,
        cnt: c.invoicesCount,
        cash: c.cashTotal,
        credit: c.creditTotal,
        bal: c.latestBalanceDue,
      })),
      suppliers: searchRes.matchedSuppliers.slice(0, 5).map((s) => ({
        n: s.name,
        cnt: s.invoiceCount,
        tot: s.totalSpend,
      })),
      items: searchRes.matchedItems.slice(0, 8).map((it) => ({
        n: it.name,
        u: it.unit,
        sp: it.lastSalePrice,
        pp: it.lastPurchasePrice,
        sup: it.lastSupplierName || undefined,
      })),
      alternateDateMatches: searchRes.alternateDateMatches.map((doc) => ({
        kind: doc.kind,
        no: doc.invoiceNumber || 'بدون رقم',
        party: doc.partyName,
        d: doc.date,
        pay: doc.paymentLabel,
        tot: doc.total,
      })),
      suggestions: searchRes.suggestions,
      cardsAttachedCount: cardsToAttach.length,
      note: 'البطاقات الكاملة مع بنود الفواتير وزر فتح الفاتورة ستظهر تلقائياً أسفل ردك. اكتب ملخصاً عربياً نظيفاً بدون رموز ** خام وبدون سؤال هل ترغب في التفاصيل.',
    };
  }

  if (name === 'get_purchase_invoices') {
    await loadAllInvoicesBackground();
    const invoices = getInvoicesSync() || [];
    const cur = settings.defaultCurrency || 'YER';
    const supQuery = stripLeadingAl(normalizeArabic(safeArgs.supplierName || ''));
    const invNoQuery = normalizeInvoiceRef(safeArgs.invoiceNumber || '');
    const limit = Math.min(15, Math.max(1, Math.round(toNumber(safeArgs.limit, 5) || 5)));

    let filtered = [...invoices].sort(comparePurchaseInvoicesDesc);
    if (invNoQuery) {
      const exact = filtered.filter((inv) => normalizeInvoiceRef(inv.invoiceNumber) === invNoQuery);
      filtered = exact.length > 0
        ? exact
        : filtered.filter((inv) => normalizeInvoiceRef(inv.invoiceNumber).includes(invNoQuery));
    }
    if (supQuery) {
      filtered = filtered.filter((inv) => {
        const sBare = stripLeadingAl(normalizeArabic(inv.supplierName || ''));
        return sBare.includes(supQuery) || supQuery.includes(sBare) || arabicSimilarity(sBare, supQuery) >= 0.72;
      });
    }

    const slicedRaw = filtered.slice(0, limit);
    const sliced = slicedRaw.map((inv) => formatCompactPurchaseInvoice(inv, cur));
    if (slicedRaw.length > 0 && slicedRaw.length <= 5) {
      turnState.invoiceCards = slicedRaw.map((inv) => ({
        kind: 'purchase',
        id: inv.id || '',
        invoiceNumber: inv.invoiceNumber || 'بدون رقم',
        partyName: inv.supplierName || 'مورد غير محدد',
        date: String(inv.date || '').slice(0, 10),
        paymentType: 'purchase',
        paymentLabel: 'مشتريات',
        status: inv.alertsResolved
          ? 'معالجة'
          : inv.audit?.status === 'discrepancy'
            ? 'فرق حسابي'
            : inv.audit?.status === 'warning'
              ? 'تنبيه'
              : 'سليمة',
        currency: inv.currency || cur,
        subtotal: roundMoney(toNumber(inv.audit?.computedSubtotal, toNumber(inv.statedTotal, 0)), 2),
        discount: roundMoney(toNumber(inv.discount, 0), 2),
        total: roundMoney(inv.audit?.correctedTotal ?? toNumber(inv.statedTotal, 0), 2),
        previousBalance: 0,
        items: (Array.isArray(inv.items) ? inv.items : []).slice(0, 25).map((it) => {
          const qty = roundMoney(toNumber(it.qty, 0), 3);
          const unitPrice = roundMoney(toNumber(it.unitPrice, 0), 2);
          return {
            name: String(it.name || '').trim(),
            unit: String(it.unit || 'حبة').trim() || 'حبة',
            qty,
            unitPrice,
            lineTotal: roundMoney(toNumber(it.lineTotal, qty * unitPrice), 2),
          };
        }),
        itemsTotalCount: Array.isArray(inv.items) ? inv.items.length : 0,
      }));
    }
    if (sliced.length === 1) {
      setActiveContext({
        lastInvoice: {
          id: slicedRaw[0].id || '',
          type: 'purchase',
          invoiceNumber: sliced[0].no,
          supplierName: sliced[0].sup,
          date: sliced[0].d,
          itemsCount: sliced[0].itemsCount,
        },
      });
    }
    return {
      ok: true,
      count: sliced.length,
      matchedTotal: filtered.length,
      totalStoredInvoices: invoices.length,
      invoices: sliced,
    };
  }

  if (name === 'get_new_items_in_invoice') {
    await loadAllInvoicesBackground();
    const invoicesAsc = [...(getInvoicesSync() || [])].sort(comparePurchaseInvoicesAsc);
    if (invoicesAsc.length === 0) {
      return {
        ok: true,
        found: false,
        message: 'لا توجد أي فواتير مشتريات مسجلة في التطبيق بعد.',
      };
    }

    const cur = settings.defaultCurrency || 'YER';
    const rawInvNo = String(safeArgs.invoiceNumber || '').trim();
    let targetIdx = invoicesAsc.length - 1;

    if (rawInvNo) {
      const matches = findMatchingPurchaseInvoicesByNumber(invoicesAsc, rawInvNo);
      if (matches.length === 0) {
        return {
          ok: true,
          found: false,
          message: `لم أجد فاتورة مشتريات برقم «${rawInvNo}».`,
          recentNumbers: invoicesAsc.slice(-5).reverse().map((inv) => ({
            no: inv.invoiceNumber || 'بدون رقم',
            sup: inv.supplierName || 'مورد غير محدد',
            d: inv.date || '',
          })),
        };
      }
      if (matches.length > 1) {
        return {
          ok: true,
          ambiguous: true,
          message: `يوجد أكثر من فاتورة تحمل الرقم «${rawInvNo}»، اطلب من المستخدم تحديد المورد.`,
          candidates: matches.slice(-5).map((inv) => ({
            no: inv.invoiceNumber || 'بدون رقم',
            sup: inv.supplierName || 'مورد غير محدد',
            d: inv.date || '',
            tot: roundMoney(toNumber(inv.statedTotal, 0), 2),
          })),
        };
      }
      targetIdx = invoicesAsc.indexOf(matches[0]);
    }

    const targetInv = invoicesAsc[targetIdx];
    const priorInvoices = invoicesAsc.slice(0, targetIdx);

    // Strictly compare against earlier purchase invoices ONLY (never customItems or salePrices)
    const priorNormNames = new Set();
    const priorByNorm = new Map();
    for (const inv of priorInvoices) {
      for (const it of inv.items || []) {
        const itName = String(it.name || '').trim();
        const norm = normalizeArabic(itName);
        if (!norm) continue;
        priorNormNames.add(norm);
        priorByNorm.set(norm, {
          n: itName,
          norm,
          sup: inv.supplierName || 'مورد غير محدد',
          p: roundMoney(toNumber(it.unitPrice, 0), 2),
        });
      }
    }
    const priorList = Array.from(priorByNorm.values());

    const seenInTarget = new Set();
    const newItems = [];
    for (const it of targetInv.items || []) {
      const itName = String(it.name || '').trim();
      const norm = normalizeArabic(itName);
      if (!norm || seenInTarget.has(norm)) continue;
      seenInTarget.add(norm);

      if (!priorNormNames.has(norm)) {
        let bestSimilar = null;
        let bestScore = 0;
        for (const prev of priorList) {
          const sim = arabicSimilarity(norm, prev.norm);
          if (sim >= 0.82 && sim > bestScore) {
            bestScore = sim;
            bestSimilar = { n: prev.n, sup: prev.sup, p: prev.p };
          }
        }
        const row = {
          n: itName,
          q: roundMoney(toNumber(it.qty, 0), 3),
          u: String(it.unit || 'حبة').trim() || 'حبة',
          p: roundMoney(toNumber(it.unitPrice, 0), 2),
        };
        if (bestSimilar) row.similarPrev = bestSimilar;
        newItems.push(row);
      }
    }

    setActiveContext({
      lastInvoice: {
        type: 'purchase',
        invoiceNumber: targetInv.invoiceNumber || 'بدون رقم',
        supplierName: targetInv.supplierName || 'مورد غير محدد',
        date: targetInv.date || '',
        itemsCount: Array.isArray(targetInv.items) ? targetInv.items.length : 0,
      },
    });

    return {
      ok: true,
      found: true,
      invoice: {
        no: targetInv.invoiceNumber || 'بدون رقم',
        sup: targetInv.supplierName || 'مورد غير محدد',
        d: targetInv.date || '',
        cur: targetInv.currency || cur,
        tot: roundMoney(toNumber(targetInv.statedTotal, 0), 2),
        itemsCount: Array.isArray(targetInv.items) ? targetInv.items.length : 0,
      },
      comparedWithInvoicesCount: priorInvoices.length,
      ...(priorInvoices.length === 0
        ? { note: 'هذه أول/أقدم فاتورة مشتريات مسجلة، لا توجد فواتير أقدم للمقارنة.' }
        : {}),
      newItemsCount: newItems.length,
      newItems,
    };
  }

  if (name === 'search_items_and_prices') {
    await loadAllInvoicesBackground();
    const snap = buildStoreSnapshot(settings);
    const rawQuery = String(safeArgs.query || '').trim();
    const excludeClauses = parseExclusionClauses(safeArgs.excludeQuery || '');
    const qNorm = stripLeadingAl(normalizeArabic(rawQuery));
    const isBroadQuery =
      !qNorm ||
      qNorm === '*' ||
      /^(?:الكل|كل|جميع|كل اصناف|جميع اصناف|كل اسعار|جميع اسعار|اصناف|اسعار)$/.test(qNorm);

    let candidates = [];
    if (isBroadQuery) {
      candidates = snap.knownItems.map((it) => ({ item: it, score: 10 }));
    } else {
      const kws = extractKeywords(rawQuery);
      const effectiveKws = kws.length > 0 ? kws : qNorm.split(/\s+/).filter((t) => t.length >= 2);
      for (const it of snap.knownItems) {
        const itBare = stripLeadingAl(it.normName);
        let score = 0;
        if (it.normName === normalizeArabic(rawQuery) || itBare === qNorm) score += 100;
        else if (itBare.includes(qNorm) && qNorm.length >= 2) score += 50;
        else if (qNorm.includes(itBare) && itBare.length >= 3) score += 35;

        let hitCount = 0;
        for (const kw of effectiveKws) {
          const kwBare = stripLeadingAl(kw);
          if (itBare.includes(kwBare) || it.normName.includes(kw)) {
            hitCount += 1;
            score += kwBare.length >= 3 ? 12 : 6;
          } else if (arabicSimilarity(kwBare, itBare) >= 0.72) {
            score += 5;
          }
        }
        if (effectiveKws.length > 1 && hitCount === effectiveKws.length) score += 20;
        if (it.lastSupplierName) {
          const supBare = stripLeadingAl(normalizeArabic(it.lastSupplierName));
          if (effectiveKws.some((kw) => supBare.includes(stripLeadingAl(kw)))) score += 4;
        }
        if (score >= 6) candidates.push({ item: it, score });
      }
      candidates.sort(
        (a, b) =>
          b.score - a.score ||
          (b.item.lastSalePrice || 0) - (a.item.lastSalePrice || 0) ||
          (b.item.lastPurchasePrice || 0) - (a.item.lastPurchasePrice || 0)
      );
    }

    const beforeExclude = candidates.length;
    const filtered = excludeClauses.length
      ? candidates.filter(({ item }) => !matchesAnyExclusion(item, excludeClauses))
      : candidates;
    const excludedCount = beforeExclude - filtered.length;

    const results = filtered.slice(0, TOOL_MAX_ITEMS_RESULT).map(({ item }) => {
      const row = {
        n: item.name,
        u: item.unit,
        sp: item.lastSalePrice ? roundMoney(item.lastSalePrice, 2) : null,
        pp: item.lastPurchasePrice ? roundMoney(item.lastPurchasePrice, 2) : null,
      };
      if (item.lastSupplierName) row.sup = item.lastSupplierName;
      if (item.lastPurchaseDate) row.d = item.lastPurchaseDate;
      if (item.packSize >= 2) {
        row.ps = item.packSize;
        row.su = item.subUnit || 'حبة';
      }
      return row;
    });

    const uniqueNames = new Set(results.map((r) => normalizeArabic(r.n)));
    if (uniqueNames.size === 1 && filtered[0]?.item) {
      const only = filtered[0].item;
      setActiveContext({
        lastItem: {
          name: only.name,
          normName: only.normName,
          unit: only.unit,
          lastSalePrice: only.lastSalePrice || null,
          lastPurchasePrice: only.lastPurchasePrice || null,
          packSize: only.packSize || null,
          subUnit: only.subUnit || null,
        },
      });
    }

    return {
      ok: true,
      cur: snap.currency,
      totalMatched: filtered.length,
      excludedCount,
      truncated: filtered.length > TOOL_MAX_ITEMS_RESULT,
      items: results,
    };
  }

  if (name === 'get_sales_and_debts_report') {
    const type = String(safeArgs.type || '').trim();
    if (type === 'price_spikes') {
      await loadAllInvoicesBackground();
    }
    const snap = buildStoreSnapshot(settings);
    const cur = snap.currency;

    if (type === 'today_sales') {
      const t = snap.todaySalesSummary;
      return {
        ok: true,
        type: 'today_sales',
        d: t.date,
        cur,
        count: t.count,
        cash: t.cashTotal,
        credit: t.creditTotal,
        tot: t.grandTotal,
        invoices: t.invoices.slice(0, 15).map((s) => ({
          no: s.invoiceNumber || '—',
          c: s.customerName,
          pt: s.paymentType,
          tot: s.total,
        })),
      };
    }

    if (type === 'debts') {
      return {
        ok: true,
        type: 'debts',
        cur,
        allTimeCreditTotal: snap.allTimeSalesSummary.creditTotal,
        customersCount: snap.creditCustomers.length,
        customers: snap.creditCustomers.slice(0, 20).map((c) => ({
          c: c.customerName,
          cnt: c.creditInvoicesCount,
          tot: c.creditSalesTotal,
          bal: c.latestBalanceDue,
          d: c.latestDate,
          no: c.latestInvoiceNumber,
        })),
      };
    }

    if (type === 'customer_statement') {
      return buildCustomerStatementData(safeArgs.customerName || '', snap);
    }

    if (type === 'price_spikes') {
      return {
        ok: true,
        type: 'price_spikes',
        count: snap.priceSpikes.length,
        spikes: snap.priceSpikes.slice(0, 20).map((sp) => ({
          sup: sp.supplierName,
          no: sp.invoiceNumber,
          d: sp.date,
          cur: sp.currency,
          n: sp.itemName,
          prev: sp.prevPrice,
          curr: sp.newPrice,
          diff: sp.diff,
          pct: sp.pct,
          msg: sp.message,
        })),
      };
    }

    if (type === 'recent_sales') {
      return {
        ok: true,
        type: 'recent_sales',
        cur,
        salesCount: snap.salesCount,
        sales: snap.recentSales.slice(0, 15).map((s) => ({
          no: s.invoiceNumber || '—',
          c: s.customerName,
          d: s.date,
          pt: s.paymentType,
          tot: s.total,
          prevBal: s.previousBalance,
        })),
      };
    }

    return {
      ok: false,
      error: `نوع التقرير غير مدعوم: ${type}`,
    };
  }

  if (name === 'calculate_unit_price') {
    await loadAllInvoicesBackground();
    const snap = buildStoreSnapshot(settings);
    const cur = snap.currency;
    const ctx = getActiveContext();
    const rawItemName = String(safeArgs.itemName || ctx.lastItem?.name || '').trim();

    if (!rawItemName) {
      return {
        ok: false,
        needsClarification: true,
        message: 'ما اسم الصنف الذي تريد حساب سعر وحدته الصغيرة؟',
      };
    }

    const match = resolveUniqueItemForPack(rawItemName, snap);
    if (match.status === 'ambiguous') {
      return {
        ok: true,
        ambiguous: true,
        message: `وجدت أكثر من صنف مطابق لـ «${rawItemName}»، اطلب من المستخدم تحديد الصنف المقصود قبل الحساب أو الحفظ.`,
        candidates: match.candidates,
      };
    }
    if (match.status === 'none' || !match.item) {
      return {
        ok: true,
        found: false,
        message: `لم أجد صنفاً باسم «${rawItemName}» في بيانات المتجر.`,
      };
    }

    const chosen = match.item;
    const existingPack = getItemPackSync(chosen.name);
    const hasProvidedPack = safeArgs.packSize !== undefined && safeArgs.packSize !== null && safeArgs.packSize !== '';
    const requestedSubUnit = safeArgs.subUnit ? normalizeSubUnitLabel(safeArgs.subUnit) : '';

    let packSize = null;
    let effectiveSubUnit = requestedSubUnit || existingPack?.subUnit || 'حبة';
    let savedPackNow = false;
    let packSource = '';

    if (hasProvidedPack) {
      const parsedNum = Math.round(toNumber(safeArgs.packSize, 0));
      if (!Number.isFinite(parsedNum) || parsedNum < 2) {
        return {
          ok: false,
          invalidPackSize: true,
          message: 'يجب أن يكون عدد الوحدات داخل العبوة 2 أو أكثر.',
        };
      }
      packSize = parsedNum;
      const { container } = pickContainerAndSubEntries(chosen.name, effectiveSubUnit, snap);
      await saveItemPack(chosen.name, packSize, effectiveSubUnit, {
        parentUnit: container?.unit || chosen.unit || '',
        source: 'learned',
      });
      savedPackNow = true;
      packSource = 'learned';
    } else {
      let packInfo = resolveItemPackInfo(chosen.name, getItemPackSync);
      if (packInfo && packInfo.packSize >= 2) {
        packSize = packInfo.packSize;
        effectiveSubUnit = requestedSubUnit || packInfo.subUnit || 'حبة';
        packSource = packInfo.saved ? 'saved' : 'parsed';
        if (!packInfo.saved) {
          const { container } = pickContainerAndSubEntries(chosen.name, effectiveSubUnit, snap);
          await saveItemPack(chosen.name, packSize, effectiveSubUnit, {
            parentUnit: container?.unit || chosen.unit || '',
            source: 'parsed',
          });
          savedPackNow = true;
        }
      }
    }

    const { container, subEntry } = pickContainerAndSubEntries(chosen.name, effectiveSubUnit, snap);
    const containerUnit = container?.unit || chosen.unit || 'العبوة';
    const largeSalePrice = container?.lastSalePrice || 0;
    const largePurchasePrice = container?.lastPurchasePrice || 0;
    const savedSmallSalePrice = subEntry?.lastSalePrice || 0;

    if (!packSize || packSize < 2) {
      setActiveContext({
        lastItem: {
          name: chosen.name,
          normName: normalizeArabic(chosen.name),
          unit: containerUnit,
          lastSalePrice: largeSalePrice || null,
          lastPurchasePrice: largePurchasePrice || null,
        },
        pendingPackQuestion: {
          itemName: chosen.name,
          normName: normalizeArabic(chosen.name),
          unit: containerUnit,
          largeSalePrice,
          largePurchasePrice,
          subUnit: effectiveSubUnit,
          askedAt: Date.now(),
        },
      });
      return {
        ok: true,
        needsPackSize: true,
        itemName: chosen.name,
        containerUnit,
        subUnit: effectiveSubUnit,
        largeSalePrice: largeSalePrice > 0 ? roundMoney(largeSalePrice, 2) : null,
        largePurchasePrice: largePurchasePrice > 0 ? roundMoney(largePurchasePrice, 2) : null,
        savedSmallSalePrice: savedSmallSalePrice > 0 ? roundMoney(savedSmallSalePrice, 2) : null,
        cur,
      };
    }

    setActiveContext({
      pendingPackQuestion: null,
      lastItem: {
        name: chosen.name,
        normName: normalizeArabic(chosen.name),
        unit: containerUnit,
        lastSalePrice: largeSalePrice || null,
        lastPurchasePrice: largePurchasePrice || null,
        packSize,
        subUnit: effectiveSubUnit,
      },
    });

    return {
      ok: true,
      needsPackSize: false,
      savedPackNow,
      packSource,
      itemName: chosen.name,
      containerUnit,
      packSize,
      subUnit: effectiveSubUnit,
      largeSalePrice: largeSalePrice > 0 ? roundMoney(largeSalePrice, 2) : null,
      largePurchasePrice: largePurchasePrice > 0 ? roundMoney(largePurchasePrice, 2) : null,
      unitSalePrice: largeSalePrice > 0 ? roundMoney(largeSalePrice / packSize, 2) : null,
      unitPurchaseCost: largePurchasePrice > 0 ? roundMoney(largePurchasePrice / packSize, 2) : null,
      savedSmallSalePrice: savedSmallSalePrice > 0 ? roundMoney(savedSmallSalePrice, 2) : null,
      cur,
    };
  }

  if (name === 'propose_action') {
    await loadAllInvoicesBackground();
    const actionType = String(safeArgs.actionType || '').trim().toUpperCase();
    const payload = safeArgs.payload && typeof safeArgs.payload === 'object' ? safeArgs.payload : {};
    const rawAction = { ...payload, type: actionType };
    const preview = resolveAgentAction(rawAction, settings);

    if (!preview) {
      return {
        ok: false,
        needsClarification: true,
        message: 'بيانات الإجراء غير مكتملة أو غير صالحة. اطلب توضيحاً واحداً قصيراً من المستخدم.',
      };
    }

    if (preview.kind === 'info_error') {
      return {
        ok: false,
        error: preview.text || 'تعذر تجهيز الإجراء بالبيانات الحالية.',
      };
    }

    if (preview.kind === 'disambiguation') {
      turnState.actionPreview = preview;
      return {
        ok: true,
        status: 'disambiguation_shown',
        prompt: preview.prompt,
        candidates: (preview.candidates || []).map((c) => c.label),
      };
    }

    turnState.actionPreview = preview;
    recordContextFromPreview(preview);

    return {
      ok: true,
      status: 'preview_ready',
      type: preview.type,
      title: preview.title,
      customerName: preview.customerName || undefined,
      itemName: preview.itemName || undefined,
      unit: preview.unit || undefined,
      newPrice: preview.newPrice || undefined,
      itemsCount: Array.isArray(preview.items) ? preview.items.length : undefined,
      missingPricesCount: preview.missingPricesCount || 0,
      note: 'تم تجهيز بطاقة التأكيد للمستخدم؛ لم يُنفَّذ أي تعديل بعد.',
    };
  }

  return { ok: false, error: `أداة غير معروفة: ${name}` };
}

export const DEFAULT_IMAGE_ANALYSIS_PROMPT =
  'اقرأ هذه الصورة، لخّص محتواها باختصار، واسألني إن كنت أريد تدقيقها/مقارنة أسعارها أو تجهيز فاتورة بها';

export const OFFLINE_IMAGE_ANALYSIS_MESSAGE =
  'تحليل الصور يتطلب اتصالاً بالإنترنت — يمكنك فحص الفاتورة لاحقاً أو الإدخال يدوياً';

function buildAssistantSystemInstruction(snap, { hasImages = false } = {}) {
  const ctx = getActiveContext();
  const ctxLines = [];
  if (ctx.lastItem?.name) {
    ctxLines.push(
      `آخر صنف: ${ctx.lastItem.name} (${ctx.lastItem.unit || '—'}${ctx.lastItem.packSize ? `, عبوة ${ctx.lastItem.packSize} ${ctx.lastItem.subUnit || 'حبة'}` : ''})`
    );
  }
  if (ctx.lastCustomer?.customerName) {
    ctxLines.push(`آخر عميل: ${ctx.lastCustomer.customerName}`);
  }
  if (ctx.lastInvoice?.invoiceNumber) {
    ctxLines.push(`آخر فاتورة: #${ctx.lastInvoice.invoiceNumber} (${ctx.lastInvoice.supplierName || ctx.lastInvoice.customerName || ''})`);
  } else if (ctx.lastInvoice?.items?.length) {
    ctxLines.push(
      `آخر مسودة كاشير: ${ctx.lastInvoice.customerName || 'عميل نقدي'} (${ctx.lastInvoice.paymentType === 'credit' ? 'آجل' : 'نقدي'}) — ${ctx.lastInvoice.items.map((it) => `${it.qty} ${it.unit} ${it.name}`).join('، ')}`
    );
  }
  if (ctx.lastSearch?.entityQuery || ctx.lastSearch?.dateRange || ctx.lastSearch?.paymentType) {
    const parts = [];
    if (ctx.lastSearch.entityQuery) parts.push(`الاسم: ${ctx.lastSearch.entityQuery}`);
    if (ctx.lastSearch.scope && ctx.lastSearch.scope !== 'all') parts.push(`النطاق: ${ctx.lastSearch.scope}`);
    if (ctx.lastSearch.paymentType) parts.push(`الدفع: ${ctx.lastSearch.paymentType === 'cash' ? 'نقدي' : 'آجل'}`);
    if (ctx.lastSearch.dateRange?.label) parts.push(`التاريخ: ${ctx.lastSearch.dateRange.label}`);
    ctxLines.push(`آخر بحث: ${parts.join(' | ')}`);
  }
  if (ctx.pendingPackQuestion?.itemName) {
    ctxLines.push(`سؤال معلّق عن عدد الوحدات داخل عبوة: «${ctx.pendingPackQuestion.itemName}» (${ctx.pendingPackQuestion.subUnit || 'حبة'})`);
  }

  const imageRules = hasImages
    ? [
        ``,
        `قواعد خاصة بقراءة الصور المرفقة:`,
        `- اقرأ البيانات بدقة من الصورة: الأصناف، الكميات، الوحدات، الأسعار، الإجمالي، واسم المورد أو العميل.`,
        `- قاعدة صارمة لمنع الهلوسة: أي رقم أو صنف أو حرف غير مقروء بوضوح يُكتب بجانبه [غير واضح] ويُطلب من المستخدم تأكيده — يُمنع التخمين تماماً.`,
        `- إذا كانت الصورة فاتورة مشتريات أو فاتورة مورد واضحة: اعرض ملخصاً سريعاً ونفّذ مقارنة تلقائية عبر أدوات IndexedDB (search_all_store أو search_items_and_prices أو get_purchase_invoices) لكشف فروق الأسعار أو الأصناف الجديدة.`,
        `- إذا كانت الصورة طلب عميل أو قائمة أغراض: جهّز معاينة فاتورة كاشير (propose_action بنوع CREATE_CASHIER_INVOICE) للتأكيد قبل الحفظ.`,
      ]
    : [];

  return [
    `أنت المساعد الذكي العملي لـ «${snap.storeName}» (متجر مواد غذائية وبهارات في اليمن).`,
    `تاريخ اليوم: ${snap.today} | العملة الافتراضية: ${snap.currency}.`,
    `تفهم اللهجة اليمنية والطلبات المختصرة والتوضيحات اللاحقة وسياق آخر 15 رسالة من المحادثة (مثل: «من أمس»، «هي فاتورة من أمس»، «نقدية»، «آجل»، «كم سعر الحبة؟»، «عدّل سعره»، «أضف عليه 2 سكر»، أو الرد برقم فقط كـ «24»).`,
    ``,
    `قواعد إلزامية:`,
    `1) التحيات والكلمات العامة: إذا كتب المستخدم تحية أو كلمة عامة مثل «الو»، «السلام عليكم»، «مرحبا»، «هلا»، «شكرا»، «تمام»، رد بترحيب أو رد قصير لطيف مع تذكير مختصر بما يمكنك فعله، ويُمنع تماماً استدعاء أي أداة بحث أو عرض أي فاتورة!`,
    `2) البحث الشامل أولاً: عند ذكر أي اسم شخص أو فاتورة أو رقم أو تاريخ أو توضيح مثل «من أمس» أو «نقدية»، استدعِ search_all_store أولاً دائماً (يبحث في المبيعات النقدية والآجلة والمشتريات والعملاء والموردين والأصناف والديون والإعدادات معاً). يُمنع افتراض أن الاسم لمورد فقط أو قول «لم أجد» قبل استدعاء search_all_store.`,
    `3) الإجابة الكاملة مباشرة: عند العثور على فاتورة أو عدة فواتير، اعرض ملخصاً واضحاً مباشرة (الرقم، التاريخ، النوع، الإجمالي، والبنود إن لزم). ستُعرض بطاقة الفاتورة الكاملة وبنودها وزر فتح الفاتورة تلقائياً أسفل ردك، لذلك لا تسأل «هل ترغب في التفاصيل؟».`,
    `4) السياق والتوضيح: اربط التوضيحات القصيرة مثل «من أمس» أو «نقدية» بآخر بحث في السياق النشط. إذا وُجدت نتائج في أكثر من مصدر صنّفها بوضوح (مبيعات / مشتريات). وإذا لم تفهم الطلب أو كان غامضاً اطرح سؤالاً استيضاحياً واحداً قصيراً بدل جلب أقرب فاتورة أو نتيجة افتراضية.`,
    `5) منع الاختراع نهائياً: لا تخترع أي رقم أو سعر أو صنف أو فاتورة أو تقترح أسماء لا علاقة لها.`,
    `6) استخدام الأدوات بدقة:`,
    `   - أي بحث عن فاتورة أو شخص أو تاريخ أو رقم أو إعدادات أو توضيح متابع -> search_all_store (الأداة الأساسية!)`,
    `   - تفاصيل أو بنود فاتورة مشتريات/مورد تحديداً -> get_purchase_invoices`,
    `   - الأصناف الجديدة فقط في آخر فاتورة أو فاتورة محددة -> get_new_items_in_invoice`,
    `   - البحث عن أصناف وأسعار أو قائمة مع استبعاد أصناف/كلمات -> search_items_and_prices (مرر excludeQuery)`,
    `   - مبيعات اليوم، الديون، كشف حساب عميل، زيادات الأسعار، آخر المبيعات -> get_sales_and_debts_report`,
    `   - سعر/تكلفة الحبة/العلبة/الوحدة الصغيرة أو حفظ/تعديل عدد وحدات العبوة -> calculate_unit_price`,
    `   - إنشاء فاتورة كاشير أو تعديل سعر صنف أو تذكير واتساب أو مقارنة سعر مورد -> propose_action (يعرض بطاقة تأكيد للمستخدم قبل أي تعديل)`,
    `7) أسلوب الرد: عربي واضح ومختصر ومباشر. استخدم جملاً نظيفة وقوائم بسيطة وتجنب علامات ** المزدوجة الخام أو الرموز البرمجية.`,
    ...imageRules,
    ...(ctxLines.length ? [``, `السياق النشط حالياً:`, ...ctxLines.map((l) => `- ${l}`)] : []),
  ].join('\n');
}

async function runLocalFallbackFlow(q, snap, settings, { forceOfflineBadge = false, fallbackReason = '' } = {}) {
  // 0) Greetings / thanks / help MUST NEVER hit pack calculator, pending question, or invoice search!
  const conv = detectConversationalIntent(q);
  if (conv.kind === 'greeting' || conv.kind === 'thanks' || conv.kind === 'help') {
    return runOfflineLocalAgent({ question: q, settings, fallbackReason });
  }
  const effectiveQ = conv.strippedQuery || q;

  // 1) Self-learning pack memory reply (bare number answer like "24")
  const packAnswerRes = await handlePendingPackAnswer(effectiveQ, snap);
  if (packAnswerRes) return packAnswerRes;

  // 2) Explicit pack update command ("عدّل عدد حبات [صنف] إلى [رقم]")
  const updatePackRes = await handleUpdatePackCommand(effectiveQ, snap);
  if (updatePackRes) return updatePackRes;

  // 3) Small-unit calculation ("كم سعر الحبة؟", "كم سعر علبة ...؟")
  const smallUnitRes = await handleSmallUnitCalculation(effectiveQ, snap, { forceOfflineBadge });
  if (smallUnitRes) return smallUnitRes;

  // 4) Full Offline Local Agent
  return runOfflineLocalAgent({ question: effectiveQ, settings, fallbackReason });
}

/**
 * Online-First Smart Assistant powered by Gemini Function Calling (v1.9.3).
 * - Supports text + up to 4 inlineData JPEG images across all Function Calling rounds.
 * - When online with API key: sends directly to Gemini + last 15 messages + 7 IndexedDB tools (incl. search_all_store).
 * - Falls back seamlessly to the local offline engine for text-only queries when offline/local/no-key/error.
 */
export async function askSmartAssistant(options = {}) {
  const safeOpts = options && typeof options === 'object' ? options : {};
  const {
    question,
    history = [],
    images = [],
    settings = {},
    signal = null,
    onStatus = null,
    setStatus = null,
  } = safeOpts;
  const safeSettings = settings && typeof settings === 'object' ? settings : {};
  const safeImages = Array.isArray(images)
    ? images
        .filter((img) => img && typeof img.data === 'string' && img.data.trim().length > 0)
        .slice(0, 4)
        .map((img) => ({
          mimeType: typeof img.mimeType === 'string' && img.mimeType.trim() ? img.mimeType.trim() : 'image/jpeg',
          data: img.data.trim(),
        }))
    : [];
  const hasImages = safeImages.length > 0;
  const rawQ = String(question || '').trim();
  const q = rawQ || (hasImages ? DEFAULT_IMAGE_ANALYSIS_PROMPT : '');
  if (!q && !hasImages) {
    return { ok: false, text: 'اكتب سؤالك أو أمرك أولاً، مثل: «فاتورة بقالة الأمل: 2 كرتون ماء».' };
  }

  const notifyStatus = (msg) => {
    const fn =
      typeof onStatus === 'function'
        ? onStatus
        : typeof setStatus === 'function'
          ? setStatus
          : null;
    if (!fn) return;
    try {
      fn(msg);
    } catch {
      // ignore status callback errors so chat flow never crashes
    }
  };

  const snap = buildStoreSnapshot(safeSettings);
  const isOfflineNow = typeof navigator !== 'undefined' && navigator.onLine === false;
  const apiKey = String(safeSettings.geminiApiKey || '').trim();
  const isLocalMode = safeSettings.aiMode === 'local';

  // Images ALWAYS require online Gemini connection (preserve user draft on failure!)
  if (hasImages && (isOfflineNow || isLocalMode || apiKey.length <= 10)) {
    return {
      ok: false,
      offline: isOfflineNow,
      imageOffline: true,
      networkError: isOfflineNow,
      title: 'مطلوب إنترنت لتحليل الصور',
      text: OFFLINE_IMAGE_ANALYSIS_MESSAGE,
    };
  }

  // Offline / local mode / missing key (text-only) -> local fallback engine directly
  if (isOfflineNow || isLocalMode || apiKey.length <= 10) {
    return runLocalFallbackFlow(q, snap, safeSettings, {
      forceOfflineBadge: isOfflineNow,
    });
  }

  // Online-First: go STRAIGHT to Gemini with 15-message history, optional images, & Function Calling tools
  const prunedHistory = Array.isArray(history) ? history.slice(-MAX_CHAT_HISTORY) : [];
  const turnState = { actionPreview: null, invoiceCards: [] };

  const res = await runGeminiAgentWithTools({
    systemInstruction: buildAssistantSystemInstruction(snap, { hasImages }),
    history: prunedHistory,
    userMessage: q,
    images: safeImages,
    tools: GEMINI_TOOL_DECLARATIONS,
    executeTool: async (toolName, toolArgs) => {
      try {
        return await executeAssistantTool(toolName, toolArgs, safeSettings, turnState);
      } catch (toolErr) {
        return {
          ok: false,
          error: toolErr?.message || 'حدث خطأ أثناء قراءة البيانات المحلية.',
        };
      }
    },
    settings: { ...safeSettings, aiMode: 'direct', aiModelPreference: 'flash' },
    fastChat: true,
    timeoutMs: hasImages ? 35000 : 25000,
    maxAttempts: 2,
    maxToolSteps: 2,
    onStatus: notifyStatus,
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
    if (hasImages) {
      return {
        ok: false,
        offline: Boolean(res.offline),
        imageOffline: true,
        networkError: Boolean(res.networkError || res.timedOut || res.offline),
        title: 'تعذر تحليل الصورة',
        text: OFFLINE_IMAGE_ANALYSIS_MESSAGE,
      };
    }
    // Seamless fallback to local offline engine when Gemini is unreachable / times out / errors (text-only)
    return runLocalFallbackFlow(q, snap, safeSettings, {
      forceOfflineBadge: true,
      fallbackReason: res.error || 'تعذر الاتصال',
    });
  }

  let reply = String(res.text || '').trim();
  const actionPreview = turnState.actionPreview;
  const invoiceCards = Array.isArray(turnState.invoiceCards) ? turnState.invoiceCards : [];

  if (!reply) {
    reply = actionPreview?.kind === 'preview'
      ? 'تم تجهيز بطاقة التأكيد — راجع التفاصيل واضغط تأكيد للتنفيذ.'
      : actionPreview?.kind === 'disambiguation'
        ? actionPreview.prompt || 'اختر الخيار المقصود من القائمة أدناه.'
        : invoiceCards.length > 0
          ? 'تم العثور على الفواتير المطابقة التالية:'
          : 'تمت معالجة طلبك.';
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
    title: actionPreview?.kind === 'preview' ? 'مساعد تنفيذي — بانتظار التأكيد' : invoiceCards.length > 0 ? 'نتائج البحث في النظام' : 'إجابة المساعد الذكي',
    text: reply,
    actionPreview,
    invoiceCards,
    toolsUsed: res.toolsUsed || 0,
  };
}
