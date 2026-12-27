// Floating Smart Assistant & Local Store Search Engine
// Strictly computes exact numbers from IndexedDB caches before querying Gemini API.
// Quick actions work 100% locally even offline; free-form AI answers require internet + Gemini API key.
import { runGeminiJsonPrompt } from './ai.js';
import { buildItemCatalog } from './auditor.js';
import {
  getAllSalePricesSync,
  getCustomSuppliers,
  getInvoicesSync,
  getSalesByDateSync,
  getSalesSync,
} from './db.js';
import { buildSupplierGroups, getUnresolvedAlerts } from './suppliers.js';
import {
  formatDateArabic,
  formatMoneyPlain,
  normalizeArabic,
  roundMoney,
  todayISO,
  toNumber,
} from './utils.js';

function numStr(val, cur = 'YER') {
  return formatMoneyPlain(roundMoney(Number(val) || 0, 2), cur);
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
    catalog,
    salePrices,
  };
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
 * Answers a natural Arabic question strictly using pre-computed IndexedDB facts + Gemini API.
 */
export async function askSmartAssistant({ question, settings = {} }) {
  const q = String(question || '').trim();
  if (!q) {
    return { ok: false, text: 'اكتب سؤالك أولاً أو اضغط أحد أزرار البحث السريعة.' };
  }

  const snap = buildStoreSnapshot(settings);

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const localHits = formatLocalFallbackMatches(q, snap);
    return {
      ok: false,
      offline: true,
      title: 'وضع عدم الاتصال',
      text: localHits
        ? `البحث الذكي عبر Gemini يحتاج اتصالاً بالإنترنت (بينما التطبيق يعمل أوفلاين كالمعتاد).\n\nنتائج محلية فورية من قاعدة البيانات:\n${localHits}`
        : 'البحث الذكي عبر Gemini يحتاج اتصالاً بالإنترنت، بينما يعمل التطبيق وجميع الأزرار السريعة أعلاه أوفلاين كالمعتاد.',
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
        ? `للحصول على إجابات ذكية شاملة، أضف مفتاح Gemini API في «الإعدادات».\n\nنتائج محلية فورية:\n${localHits}`
        : 'للسؤال بالذكاء الاصطناعي، أضف مفتاح Gemini API في صفحة «الإعدادات». يمكنك الآن استخدام أزرار البحث السريعة في الأعلى مباشرة.',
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
    creditCustomers: relevant.matchedCreditCustomers,
    unresolvedPriceSpikes: snap.priceSpikes.slice(0, 12),
    recentPurchaseInvoices: snap.recentPurchaseInvoices.slice(0, 8),
    recentSales: snap.recentSales.slice(0, 8),
  };

  const prompt = `أنت «مساعد تموينات التعاون» الذكي للبحث السريع داخل بيانات المتجر فقط.
قواعد صارمة:
1. أجب باللغة العربية الواضحة وبإجابة مختصرة ومباشرة جداً (سطر إلى 5 أسطر غالباً).
2. اعتمد حصرياً على الأرقام والأسماء الموجودة في بيانات المتجر (JSON) المرفقة أدناه، ولا تخترع أو تخمّن أي سعر أو مورد أو إجمالي غير موجود.
3. إذا لم تجد المعلومة المطلوبة في البيانات، قل بوضوح: "لا توجد بيانات مسجّلة لهذا الطلب في السجل المحلي."
4. فرّق بوضوح بين «سعر الشراء» من الموردين و«آخر سعر بيع» للعملاء عند ذكر الأسعار.
5. أرجِع JSON فقط بالشكل التالي: { "answer": "نص الإجابة المختصرة" }`;

  const res = await runGeminiJsonPrompt({
    prompt,
    rawText: `بيانات المتجر المحسوبة بدقة من IndexedDB:\n${JSON.stringify(contextPayload)}\n\nسؤال المستخدم:\n${q}`,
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

  const answer =
    typeof res.data?.answer === 'string' && res.data.answer.trim()
      ? res.data.answer.trim()
      : typeof res.data === 'string'
        ? res.data.trim()
        : JSON.stringify(res.data);

  return {
    ok: true,
    model: res.model,
    title: 'إجابة المساعد الذكي',
    text: answer,
  };
}
