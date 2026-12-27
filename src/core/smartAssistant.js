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
    'كم', 'سعر', 'اخر', 'آخر', 'من', 'اي', 'أي', 'مورد', 'اشترينا', 'شراء', 'بيع',
    'هل', 'ما', 'هو', 'هي', 'في', 'عن', 'على', 'الي', 'إلى', 'الى', 'مع', 'عند',
    'اليوم', 'امس', 'أمس', 'مره', 'مرة', 'فاتوره', 'فاتورة', 'فواتير', 'مبيعات',
    'العميل', 'عميل', 'اجمالي', 'إجمالي', 'الاجل', 'الآجل', 'اجل', 'آجل', 'دين', 'ديون',
    'الصنف', 'صنف', 'المنتج', 'منتج', 'المتجر', 'اعطني', 'أعطني', 'هات', 'قول', 'قلي',
    'كان', 'بكم', 'وبكم', 'حساب', 'رصيد', 'زياده', 'زيادة', 'زيادات', 'اسعار', 'أسعار',
    'الاسعار', 'الأسعار', 'ارتفع', 'ارتفاع', 'ارخص', 'أرخص', 'اغلى', 'أغلى', 'المتبقي',
    'فلان', 'لنا', 'علينا', 'له', 'عليه', 'كل', 'الكل', 'جميع', 'كمية', 'كميه',
    'جهز', 'سجل', 'اعمل', 'عدل', 'غير', 'خلي', 'خليه', 'ارسل', 'ابعت', 'تذكير', 'واتساب',
    'قارن', 'مقارنه', 'مقارنة', 'نقدي', 'نقد', 'كاش', 'جديد', 'جديده',
  ]);

  const cleaned = normalizeArabic(question || '')
    .replace(/[؟?!.,،:؛"'()[\]{}\/\\-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !stopWords.has(w));

  const expanded = new Set(cleaned);
  for (const w of cleaned) {
    if (w.startsWith('ال') && w.length > 3) expanded.add(w.slice(2));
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

function findRelevantRecords(question, snap) {
  const kws = extractKeywords(question);
  if (kws.length === 0) {
    return {
      matchedPurchaseItems: snap.catalog.slice(0, 20),
      matchedSalePrices: snap.salePrices.slice(0, 20),
      matchedSuppliers: snap.suppliersSummary.slice(0, 12),
      matchedCreditCustomers: snap.creditCustomers.slice(0, 15),
    };
  }

  const hits = (text) => {
    const norm = normalizeArabic(text || '');
    return kws.some((kw) => norm.includes(kw));
  };

  const matchedPurchaseItems = snap.catalog
    .filter((it) => hits(it.name) || hits(it.supplierName))
    .slice(0, 25);

  const matchedSalePrices = snap.salePrices
    .filter((sp) => hits(sp.name))
    .slice(0, 20);

  const matchedSuppliers = snap.suppliersSummary
    .filter((s) => hits(s.name))
    .slice(0, 12);

  const matchedCreditCustomers = snap.creditCustomers
    .filter((c) => hits(c.customerName))
    .slice(0, 15);

  return {
    matchedPurchaseItems: matchedPurchaseItems.length ? matchedPurchaseItems : snap.catalog.slice(0, 15),
    matchedSalePrices: matchedSalePrices.length ? matchedSalePrices : snap.salePrices.slice(0, 15),
    matchedSuppliers: matchedSuppliers.length ? matchedSuppliers : snap.suppliersSummary.slice(0, 10),
    matchedCreditCustomers: matchedCreditCustomers.length ? matchedCreditCustomers : snap.creditCustomers.slice(0, 12),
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
 */
export async function askSmartAssistant({ question, history = [], settings = {} }) {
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

  const relevant = findRelevantRecords(q, snap);
  const contextPayload = {
    today: snap.today,
    currency: snap.currency,
    totals: {
      purchaseInvoicesCount: snap.purchaseCount,
      salesInvoicesCount: snap.salesCount,
      unresolvedAlertsCount: snap.unresolvedAlertsCount,
      todaySales: snap.todaySalesSummary,
      allTimeSales: snap.allTimeSalesSummary,
    },
    knownItems: snap.knownItems.slice(0, 40).map((it) => ({
      name: it.name,
      unit: it.unit,
      lastSalePrice: it.lastSalePrice,
      lastPurchasePrice: it.lastPurchasePrice,
      supplier: it.lastSupplierName,
    })),
    matchedPurchaseItems: relevant.matchedPurchaseItems.map((it) => ({
      name: it.name,
      unit: it.unit,
      unitPrice: it.unitPrice,
      currency: it.currency || snap.currency,
      supplierName: it.supplierName,
      invoiceNumber: it.invoiceNumber,
      date: it.date,
    })),
    matchedSalePrices: relevant.matchedSalePrices.map((sp) => ({
      name: sp.name,
      unit: sp.unit,
      lastSalePrice: sp.price,
    })),
    suppliers: relevant.matchedSuppliers,
    creditCustomers: relevant.matchedCreditCustomers.map((c) => ({
      customerName: c.customerName,
      creditSalesTotal: c.creditSalesTotal,
      creditInvoicesCount: c.creditInvoicesCount,
      latestBalanceDue: c.latestBalanceDue,
    })),
    unresolvedPriceSpikes: snap.priceSpikes.slice(0, 10),
    recentPurchaseInvoices: snap.recentPurchaseInvoices.slice(0, 6),
    recentSales: snap.recentSales.slice(0, 6),
  };

  const prompt = `أنت «مساعد تموينات التعاون» التنفيذي الذكي (Actionable AI Agent) مع ذاكرة محادثة متصلة.
يجب أن ترد دائماً بصيغة JSON صارمة فقط بهذا الهيكل بالضبط:
{
  "reply": "رد عربي مختصر ومباشر جداً",
  "action": null
}

استخدم سجل المحادثة السابقة لفهم أي متابعة مثل:
- «اكتب المطابقة والباقي نزلها كما هي»
- «عدّل الكمية إلى 5» أو «خلّيها آجل»
- «جهزها فاتورة حرة» أو «بتسعيرة الشراء»
دون أن تطلب من المستخدم إعادة كتابة الأصناف السابقة!

الأوامر التنفيذية المدعومة في الحقل "action":
1) تجهيز أو إنشاء فاتورة كاشير:
   {
     "type": "CREATE_CASHIER_INVOICE",
     "customerName": "اسم العميل أو عميل نقدي",
     "paymentType": "cash" أو "credit",
     "priceMode": "sale" أو "purchase" أو "free",
     "items": [{ "name": "اسم الصنف", "unit": "حبة/كرتون/...", "qty": 1, "unitPrice": 0 }]
   }
   قواعد مرنة إلزامية لـ CREATE_CASHIER_INVOICE:
   - يُمنع منعاً باتاً رفض تجهيز الفاتورة لمجرد وجود أصناف غير موجودة في قاعدة البيانات!
   - "priceMode": اجعله "sale" افتراضياً (يسحب سعر البيع)، أو "purchase" إذا طلب المستخدم «بتسعيرة الشراء / بسعر الشراء / بالتكلفة»، أو "free" إذا طلب «فاتورة حرة».
   - الأصناف المطابقة في قاعدة البيانات: يُترك unitPrice صفراً (أو القيمة التي طلبها المستخدم إن ذكر سعراً) ليملأه النظام بدقة حسب priceMode.
   - الأصناف غير المسجلة في قاعدة البيانات أو في الفاتورة الحرة: أدرجها في items كما ذكرها المستخدم بالضبط (الاسم والكمية والوحدة) مع "unitPrice": 0، وأضف ملاحظة لطيفة في "reply" أن الأصناف التي سعرها 0 جاهزة لتعديل سعرها يدوياً في الكاشير.

2) تعديل سعر بيع صنف:
   { "type": "UPDATE_ITEM_PRICE", "itemName": "اسم الصنف", "unit": "الوحدة إن ذُكرت", "newPrice": 500 }

3) إرسال/تجهيز تذكير واتساب لعميل آجل:
   { "type": "OPEN_WHATSAPP_REMINDER", "customerName": "اسم العميل" }

4) مقارنة سعر مورد جديد بتاريخ المشتريات واقتراح سعر بيع:
   { "type": "PRICE_COMPARISON", "itemName": "اسم الصنف", "unit": "الوحدة إن ذُكرت", "newPrice": 1500, "supplierName": "اسم المورد إن ذُكر" }

قواعد صارمة:
- إذا كان السؤال مجرد استفسار (مثل: كم سعر السكر؟ كم مبيعات اليوم؟) اجعل "action": null.
- اعتمد حصرياً على الأرقام الحقيقية في بيانات المتجر (JSON) ولا تخترع أي رقم أو سعر أو رصيد.
- لا ترجع أي نص خارج كائن JSON.`;

  const res = await runGeminiJsonPrompt({
    prompt,
    rawText: `بيانات المتجر الدقيقة من IndexedDB:\n${JSON.stringify(contextPayload)}\n\nطلب المستخدم الحالي:\n${q}`,
    history,
    settings: { ...settings, aiMode: 'direct' },
  });

  if (!res.ok) {
    const localHits = formatLocalFallbackMatches(q, snap);
    return {
      ok: false,
      offline: Boolean(res.offline),
      title: 'تعذر الاتصال بالذكاء الاصطناعي',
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
