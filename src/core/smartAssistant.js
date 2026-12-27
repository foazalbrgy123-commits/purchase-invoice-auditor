// Actionable Smart AI Agent & Local Store Search Engine (v1.4.0)
// Strict JSON protocol: { reply: string, action: null | ActionPayload }
// Accounting safety rule: NEVER mutates IndexedDB without explicit user confirmation card.
// Pre-computes exact totals & performs smart Arabic matching/disambiguation before any action.
import { runGeminiJsonPrompt } from './ai.js';
import { buildItemCatalog } from './auditor.js';
import {
  getAllSalePricesSync,
  getCustomItemsSync,
  getCustomSuppliers,
  getInvoicesSync,
  getSalePriceSync,
  getSalesByDateSync,
  getSalesSync,
  saveSalePrice,
} from './db.js';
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

function numStr(val, cur = 'YER') {
  return formatMoneyPlain(roundMoney(Number(val) || 0, 2), cur);
}

function numOnly(val, cur = 'YER') {
  return formatMoneyPlain(roundMoney(Number(val) || 0, 2), cur).replace(/\s+\S+$/, '');
}

function extractKeywords(question) {
  const stopWords = new Set([
    'كم', 'سعر', 'اسعار', 'اذكر', 'اذكرلي', 'اعطني', 'اعطيني', 'عطني', 'هات', 'قول', 'قلي', 'قل',
    'وريني', 'شوف', 'ابحث', 'دور', 'لي', 'لنا', 'لهم', 'له', 'عليه', 'علينا', 'عندي', 'مع', 'عند',
    'حبه', 'كرتون', 'كرتونه', 'شده', 'كيس', 'علبه', 'دبه', 'تنك', 'درزن', 'باكت', 'شنطه', 'قطعه',
    'فاتوره', 'فواتير', 'مبيعات', 'مشتريات', 'بكم', 'بكام', 'وبكم', 'كميه', 'الكميه',
    'اخر', 'من', 'اي', 'مورد', 'اشترينا', 'شراء', 'بيع', 'هل', 'ما', 'هو', 'هي', 'في', 'عن', 'على',
    'الي', 'اللي', 'هذا', 'هذه', 'تبع', 'حق', 'مال', 'ممكن', 'لو', 'سمحت', 'كيف', 'وش', 'ايش', 'شو',
    'اليوم', 'امس', 'مره', 'عميل', 'زبون', 'اجمالي', 'اجل', 'دين', 'ديون', 'صنف', 'اصناف', 'منتج',
    'متجر', 'كان', 'حساب', 'رصيد', 'زياده', 'زيادات', 'ارتفع', 'ارتفاع', 'ارخص', 'اغلى', 'متبقي',
    'فلان', 'كل', 'جميع', 'جهز', 'سجل', 'اعمل', 'عدل', 'غير', 'خلي', 'خليه', 'ارسل', 'ابعت',
    'تذكير', 'واتساب', 'قارن', 'مقارنه', 'نقدي', 'نقد', 'كاش', 'جديد', 'جديده', 'واحد', 'اثنين',
  ]);

  const rawTokens = normalizeArabic(question || '')
    .replace(/[؟?!.,،:؛"'()[\]{}\/\\-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2);

  const expanded = new Set();
  for (const w of rawTokens) {
    const noWaw = w.startsWith('و') && w.length > 3 ? w.slice(1) : w;
    const bare = w.startsWith('ال') && w.length > 3 ? w.slice(2) : w;
    const bareNoWaw = noWaw.startsWith('ال') && noWaw.length > 3 ? noWaw.slice(2) : noWaw;
    if (
      stopWords.has(w) ||
      stopWords.has(bare) ||
      stopWords.has(noWaw) ||
      stopWords.has(bareNoWaw)
    ) {
      continue;
    }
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
  const knownItems = Array.from(itemIndexMap.values());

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
const MAX_CHAT_HISTORY = 4;

function buildPrunedContext(question, snap) {
  const normQ = normalizeArabic(question || '');
  const kws = extractKeywords(question);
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

  // 1) Unified known items (last sale + last purchase combined to avoid duplicate rows!)
  for (const it of snap.knownItems) {
    const score = scoreText(it.name) + scoreText(it.lastSupplierName);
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
        },
      });
    }
  }

  // 2) Credit customers
  for (const c of snap.creditCustomers) {
    const score = scoreText(c.customerName) + (asksCredit ? 2 : 0);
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

  // 4) Unresolved price spikes (only if relevant or keyword hits)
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

  // 5) Recent purchase/sales invoices (only if relevant or keyword hits)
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

  // If no keyword matches (broad question), send only a tiny recent overview (<= 15 entries)
  if (records.length === 0) {
    records = [
      ...snap.knownItems.slice(0, 8).map((it) => ({
        t: 'item',
        n: it.name,
        u: it.unit,
        sp: it.lastSalePrice,
        pp: it.lastPurchasePrice,
        sup: it.lastSupplierName || undefined,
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
    records,
  };
}

function formatLocalFallbackMatches(question, snap) {
  const cur = snap.currency;
  const kws = extractKeywords(question);
  if (!kws.length) return '';

  const hits = (text) => {
    const norm = normalizeArabic(text || '');
    return kws.some((kw) => norm.includes(kw));
  };

  const pMatches = snap.catalog.filter((it) => hits(it.name) || hits(it.supplierName)).slice(0, 5);
  const sMatches = snap.salePrices.filter((sp) => hits(sp.name)).slice(0, 5);
  const cMatches = snap.creditCustomers.filter((c) => hits(c.customerName)).slice(0, 5);

  const lines = [];
  if (pMatches.length) {
    lines.push('مطابقات أسعار الشراء المسجّلة:');
    for (const m of pMatches) {
      lines.push(`• ${m.name} (${m.unit}): ${numStr(m.unitPrice, m.currency || cur)} — ${m.supplierName || 'مورد'}${m.date ? ` (${m.date})` : ''}`);
    }
  }
  if (sMatches.length) {
    lines.push('مطابقات آخر سعر بيع:');
    for (const m of sMatches) {
      lines.push(`• ${m.name} (${m.unit}): ${numStr(m.price, cur)}`);
    }
  }
  if (cMatches.length) {
    lines.push('مطابقات الآجل للعملاء:');
    for (const c of cMatches) {
      lines.push(`• ${c.customerName}: آجل ${numStr(c.creditSalesTotal, cur)} (${c.creditInvoicesCount} فاتورة)`);
    }
  }
  return lines.join('\n');
}

/**
 * Answers a natural Arabic query OR proposes a structured executable action (STRICT JSON).
 * Never mutates IndexedDB — returns `{ reply, actionPreview }` for user confirmation.
 * Uses pruned context (<= 30 records + totals), last 4 turns, 15s strict timeout, fast flash default, and 1 fallback.
 */
export async function askSmartAssistant({ question, history = [], settings = {}, signal = null }) {
  const q = String(question || '').trim();
  if (!q) {
    return { ok: false, text: 'اكتب سؤالك أو أمرك أولاً، مثل: «جهز فاتورة كاشير لبقالة الأمل: 2 كرتون ماء».' };
  }

  const snap = buildStoreSnapshot(settings);

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const localHits = formatLocalFallbackMatches(q, snap);
    return {
      ok: false,
      offline: true,
      title: 'وضع عدم الاتصال',
      text: localHits
        ? `المساعد التنفيذي الذكي عبر Gemini يحتاج اتصالاً بالإنترنت (التطبيق يعمل أوفلاين كالمعتاد).\n\nنتائج محلية فورية:\n${localHits}`
        : 'المساعد التنفيذي الذكي عبر Gemini يحتاج اتصالاً بالإنترنت، بينما يعمل التطبيق وجميع الأزرار السريعة أعلاه أوفلاين كالمعتاد.',
    };
  }

  const apiKey = String(settings.geminiApiKey || '').trim();
  if (apiKey.length <= 10) {
    const localHits = formatLocalFallbackMatches(q, snap);
    return {
      ok: false,
      needsKey: true,
      title: 'مفتاح Gemini API مطلوب',
      text: localHits
        ? `لتشغيل الأوامر التنفيذية الذكية، أضف مفتاح Gemini API في «الإعدادات».\n\nنتائج محلية فورية:\n${localHits}`
        : 'لتشغيل المساعد التنفيذي، أضف مفتاح Gemini API في صفحة «الإعدادات». يمكنك الآن استخدام أزرار البحث السريعة في الأعلى مباشرة.',
    };
  }

  const contextPayload = buildPrunedContext(q, snap);
  const prunedHistory = Array.isArray(history) ? history.slice(-MAX_CHAT_HISTORY) : [];

  const prompt = `أنت «مساعد تموينات التعاون» التنفيذي السريع. رد دائماً بصيغة JSON صارمة فقط:
{"reply":"رد عربي مختصر ومباشر","action":null}
رموز البيانات المضغوطة: t=النوع (item/credit/sup/spike/buy_inv/sale_inv)، n=اسم الصنف/المورد، u=الوحدة، sp=سعر البيع، pp=سعر الشراء، sup=المورد، c=العميل، tot=الإجمالي، bal=الرصيد، d=التاريخ، no=رقم الفاتورة.
استخدم آخر 4 رسائل فقط لفهم المتابعات (مثل: عدّل الكمية، خلّيها آجل، فاتورة حرة، بتسعيرة الشراء).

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
    const localHits = formatLocalFallbackMatches(q, snap);
    return {
      ok: false,
      offline: Boolean(res.offline),
      timedOut: Boolean(res.timedOut),
      title: res.timedOut ? 'انتهت المهلة الزمنية (20 ثانية)' : 'تعذر الاتصال بالذكاء الاصطناعي',
      text: localHits
        ? `${res.error}\n\nنتائج محلية فورية:\n${localHits}`
        : res.error || 'تعذر الحصول على إجابة الآن.',
    };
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

  // Add a friendly note if any invoice items have price 0 and Gemini didn't mention it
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
