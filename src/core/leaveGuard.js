// حارس المغادرة + الحفظ التلقائي للمسودات + مؤشر «انشغال» لتأجيل OTA (المرحلة 1).
//
// قرار تجربة الاستخدام (موثق عمداً):
// المسودات تُحفظ تلقائياً في localStorage وتستمر عبر التبويبات وإعادة التشغيل،
// لذلك التنقل بين التبويبات لا يُزعج المستخدم بتأكيد ما دامت المسودة جديدة
// ومحفوظة تلقائياً. التأكيد يظهر فقط عند:
//   1) إجراء مدمّر يستبدل/يمسح المسودة (تفريغ، التقاط سريع، تعديل/نسخ فاتورة،
//      إضافة فاتورة لمورد، المساعد يستبدل مسودة الكاشير، فتح بيع للتعديل...).
//   2) مغادرة وضع تعديل فاتورة/بيع موجود مع تغييرات غير محفوظة (مقارنة بخط الأساس).
// هذا الملف بلا تبعيات وبلا لمس DOM عند الاستيراد حتى يعمل في اختبارات Node.

export const INVOICE_DRAFT_KEY = 'pia_draft_invoice_v1';
export const SALE_DRAFT_KEY = 'pia_draft_sale_v1';

// حد تقريبي لحجم الصور داخل localStorage (الحصة النموذجية ~5MB للمتصفح كله).
// فوقه نحفظ النص والبنود فقط حتى لا نفقد المسودة كلها بسبب الصور.
export const MAX_DRAFT_IMAGE_CHARS = 1_500_000;

const hasText = (v) => String(v ?? '').trim() !== '';
const num = (v) => {
  const n = Number(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
};

function invoiceItemMeaningful(it) {
  if (!it || typeof it !== 'object') return false;
  return (
    hasText(it.name) ||
    num(it.unitPrice) !== 0 ||
    hasText(it.lineTotal) ||
    num(it.discount) !== 0 ||
    (num(it.qty) !== 0 && num(it.qty) !== 1 && hasText(it.name))
  );
}

function saleItemMeaningful(it) {
  if (!it || typeof it !== 'object') return false;
  return hasText(it.name) || num(it.unitPrice) !== 0;
}

// لقطة قابلة للمقارنة من الحقول ذات المعنى فقط (لخط أساس وضع التعديل).
export function snapshotInvoice(draft) {
  if (!draft || typeof draft !== 'object') return '';
  return JSON.stringify({
    supplierName: String(draft.supplierName || '').trim(),
    invoiceNumber: String(draft.invoiceNumber || '').trim(),
    date: draft.date || '',
    currency: draft.currency || '',
    discount: num(draft.discount),
    taxRate: num(draft.taxRate),
    taxInclusive: Boolean(draft.taxInclusive),
    statedSubtotal: String(draft.statedSubtotal ?? ''),
    statedTax: String(draft.statedTax ?? ''),
    statedTotal: String(draft.statedTotal ?? ''),
    notes: String(draft.notes || '').trim(),
    imageCount: Array.isArray(draft.imageParts) ? draft.imageParts.length : draft.imageUrl ? 1 : 0,
    items: (Array.isArray(draft.items) ? draft.items : []).map((it) => ({
      name: String(it?.name || '').trim(),
      qty: num(it?.qty),
      unit: String(it?.unit || ''),
      unitPrice: num(it?.unitPrice),
      discount: num(it?.discount),
      lineTotal: String(it?.lineTotal ?? ''),
    })),
  });
}

export function snapshotSale(draft) {
  if (!draft || typeof draft !== 'object') return '';
  return JSON.stringify({
    customerName: String(draft.customerName || '').trim(),
    date: draft.date || '',
    paymentType: draft.paymentType || 'cash',
    previousBalance: num(draft.previousBalance),
    currency: draft.currency || '',
    discount: num(draft.discount),
    items: (Array.isArray(draft.items) ? draft.items : []).map((it) => ({
      name: String(it?.name || '').trim(),
      unit: String(it?.unit || ''),
      qty: num(it?.qty),
      unitPrice: num(it?.unitPrice),
    })),
  });
}

/**
 * تحويل فاتورة مبيعات محفوظة (نقدي/آجل) إلى مسودة تعديل كاملة للكاشير
 * مع الحفاظ على المعرّف الأصلي ورقم الفاتورة وكل البنود وخط الأساس.
 */
export function buildEditableSaleDraft(sale, { fallbackCurrency = 'YER', fallbackDate = '' } = {}) {
  if (!sale || typeof sale !== 'object') {
    throw new Error('بيانات الفاتورة غير صالحة أو مفقودة');
  }
  const saleId = String(sale.id || '').trim();
  if (!saleId) {
    throw new Error('معرّف الفاتورة مفقود ولا يمكن فتحها للتعديل');
  }
  const cloned = JSON.parse(JSON.stringify(sale));
  const rawPay = String(cloned.paymentType || '').trim();
  const isCredit = rawPay === 'credit' || rawPay === 'آجل';
  const rawCustomer = String(cloned.customerName || '').trim();
  const rawPrevBal = num(cloned.previousBalance);
  const rawDiscount = num(cloned.discount);
  const rawDate = String(cloned.date || '').trim();
  const dateStr = rawDate || fallbackDate || new Date().toISOString().slice(0, 10);
  const currency = String(cloned.currency || fallbackCurrency || 'YER').trim() || 'YER';

  const rawItems = Array.isArray(cloned.items) ? cloned.items : [];
  const items = rawItems.length
    ? rawItems.map((it) => {
        const safeIt = it && typeof it === 'object' ? { ...it } : {};
        const name = String(safeIt.name ?? safeIt.itemName ?? '').trim();
        const unit = String(safeIt.unit || 'حبة').trim() || 'حبة';
        const hasQty = safeIt.qty !== undefined && safeIt.qty !== null && String(safeIt.qty).trim() !== '';
        const qty = hasQty ? num(safeIt.qty) : 1;
        const rawPrice =
          safeIt.unitPrice !== undefined && safeIt.unitPrice !== null && String(safeIt.unitPrice).trim() !== ''
            ? safeIt.unitPrice
            : safeIt.price !== undefined && safeIt.price !== null && String(safeIt.price).trim() !== ''
              ? safeIt.price
              : '';
        const unitPrice = rawPrice === '' ? '' : num(rawPrice);
        return {
          ...safeIt,
          name,
          unit,
          qty,
          unitPrice,
        };
      })
    : [{ name: '', unit: 'حبة', qty: 1, unitPrice: '' }];

  const nextDraft = {
    ...cloned,
    id: saleId,
    seq: cloned.seq ?? null,
    invoiceNumber: String(cloned.invoiceNumber || '').trim(),
    date: dateStr,
    currency,
    paymentType: isCredit ? 'credit' : 'cash',
    customerName: rawCustomer && rawCustomer !== 'عميل نقدي' ? rawCustomer : '',
    previousBalance: rawPrevBal > 0 ? rawPrevBal : '',
    discount: rawDiscount > 0 ? rawDiscount : 0,
    items,
    isEditing: true,
    createdAt: cloned.createdAt ?? null,
  };
  nextDraft._baseline = snapshotSale(nextDraft);
  return nextDraft;
}

/**
 * هل مسودة الفاتورة فيها محتوى ذو معنى يستحق الحماية؟
 * إذا وُجد خط أساس (وضع تعديل) فالمقارنة به هي الحاسمة.
 */
export function isInvoiceDirty(draft, { settings = {}, baseline = null } = {}) {
  if (!draft || typeof draft !== 'object') return false;
  const base = baseline ?? draft._baseline ?? null;
  if (base) return snapshotInvoice(draft) !== base;
  if (hasText(draft.supplierName) || hasText(draft.invoiceNumber) || hasText(draft.notes)) return true;
  if (hasText(draft.statedSubtotal) || hasText(draft.statedTax) || hasText(draft.statedTotal)) return true;
  if (num(draft.discount) !== 0) return true;
  // الضريبة/العملة الافتراضية من الإعدادات ليست «تعديلاً» بحد ذاتها.
  if (settings.defaultTaxRate !== undefined && num(draft.taxRate) !== num(settings.defaultTaxRate)) return true;
  if (settings.defaultTaxRate === undefined && num(draft.taxRate) !== 0 && draft.isEditing) return true;
  if (
    settings.defaultCurrency &&
    draft.currency &&
    draft.currency !== settings.defaultCurrency &&
    (Array.isArray(draft.items) && draft.items.some(invoiceItemMeaningful))
  ) {
    return true;
  }
  if (hasText(draft.imageUrl) || (Array.isArray(draft.imageParts) && draft.imageParts.length > 0)) return true;
  if (hasText(draft.aiSummary)) return true;
  return Array.isArray(draft.items) && draft.items.some(invoiceItemMeaningful);
}

export function isCashierDirty(draft, { baseline = null } = {}) {
  if (!draft || typeof draft !== 'object') return false;
  const base = baseline ?? draft._baseline ?? null;
  if (base) return snapshotSale(draft) !== base;
  if (hasText(draft.customerName) && String(draft.customerName).trim() !== 'عميل نقدي') return true;
  if (num(draft.discount) !== 0 || num(draft.previousBalance) !== 0) return true;
  if (draft.paymentType === 'credit' || draft.paymentType === 'آجل') {
    // نوع الدفع وحده بلا بنود/عميل لا يستحق تأكيداً.
    if (Array.isArray(draft.items) && draft.items.some(saleItemMeaningful)) return true;
  }
  return Array.isArray(draft.items) && draft.items.some(saleItemMeaningful);
}

/**
 * هل هذه الفاتورة محفوظة مسبقاً برقمها ومعرّفها ولا تحتوي على أي تعديلات غير محفوظة؟
 * يُستخدم لمنع الحفظ المكرر ولتحديد ما إذا كان زر «طباعة» يطبع مباشرة دون تنبيه.
 */
export function isSaleSavedAndClean(draft) {
  if (!draft || typeof draft !== 'object') return false;
  const hasSavedIdentity = Boolean(
    draft.isEditing &&
      String(draft.id || '').trim() &&
      String(draft.invoiceNumber || '').trim()
  );
  if (!hasSavedIdentity) return false;
  return !isCashierDirty(draft);
}

/**
 * تأكيد موحد قبل إجراء مدمّر/مغادرة تعديل.
 * dirty: boolean أو دالة تُقيَّم الآن. يعيد true إذا يجوز المتابعة.
 */
export async function confirmLeaveIfDirty(dirty, message) {
  const isDirty = typeof dirty === 'function' ? Boolean(dirty()) : Boolean(dirty);
  if (!isDirty) return true;
  const confirmFn = globalThis.confirm;
  if (typeof confirmFn !== 'function') return true;
  return Boolean(confirmFn.call(globalThis, message));
}

// ===== تسلسل المسودات للحفظ التلقائي =====

function stripTransient(draft) {
  const out = {};
  for (const [k, v] of Object.entries(draft || {})) {
    if (k.startsWith('_')) continue; // خط الأساس وغيره من الحقول المؤقتة
    if (typeof v === 'function' || v === undefined) continue;
    out[k] = v;
  }
  return out;
}

export function serializeInvoiceDraft(draft) {
  if (!draft || typeof draft !== 'object') return null;
  const out = stripTransient(draft);
  // imageParts تحمل File objects لا تُسلسل؛ نحتفظ بـ dataUrl فقط عند الحاجة.
  const parts = Array.isArray(draft.imageParts) ? draft.imageParts : [];
  const imageChars =
    String(draft.imageUrl || '').length +
    parts.reduce((s, p) => s + String(p?.dataUrl || '').length, 0) +
    (Array.isArray(draft.extraImages)
      ? draft.extraImages.reduce((s, u) => s + String(u || '').length, 0)
      : 0);
  if (imageChars > MAX_DRAFT_IMAGE_CHARS) {
    // الصور أكبر من أن تُحفظ بأمان: نحفظ النص والبنود ونعلّم أن الصور حُذفت.
    out.imageUrl = '';
    out.imageParts = [];
    out.extraImages = [];
    out.imageBytes = 0;
    out._imagesDroppedForAutosave = true;
  } else {
    out.imageParts = parts
      .filter((p) => p && hasText(p.dataUrl))
      .map((p) => ({
        id: p.id || '',
        dataUrl: p.dataUrl,
        base64: p.base64 || String(p.dataUrl).split(',')[1] || '',
        mimeType: p.mimeType || 'image/jpeg',
        bytes: p.bytes || 0,
        file: null,
      }));
  }
  out._autosavedAt = Date.now();
  return out;
}

export function serializeSaleDraft(draft) {
  if (!draft || typeof draft !== 'object') return null;
  const out = stripTransient(draft);
  out._autosavedAt = Date.now();
  return out;
}

// تحليل آمن: JSON تالف أو شكل غير متوقع يعيد null بدل أن يكسر الإقلاع.
export function parseStoredDraft(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (!Array.isArray(parsed.items)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function defaultStorage() {
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

/**
 * حفظ مسودة في التخزين. عند تجاوز الحصة يعيد المحاولة بلا صور،
 * وأي فشل آخر يُبتلع بصمت (الحفظ التلقائي لا يجب أن يكسر الإدخال).
 */
export function saveDraftToStorage(key, serialized, storage = defaultStorage()) {
  if (!storage || !serialized) return false;
  try {
    storage.setItem(key, JSON.stringify(serialized));
    return true;
  } catch {
    try {
      const slim = { ...serialized, imageUrl: '', imageParts: [], extraImages: [], imageBytes: 0 };
      storage.setItem(key, JSON.stringify(slim));
      return true;
    } catch {
      return false;
    }
  }
}

export function loadDraftFromStorage(key, storage = defaultStorage()) {
  if (!storage) return null;
  try {
    return parseStoredDraft(storage.getItem(key));
  } catch {
    return null;
  }
}

export function clearDraftFromStorage(key, storage = defaultStorage()) {
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // ignore
  }
}

// ===== مؤشر الانشغال لتأجيل تطبيق OTA أثناء التحرير/الطباعة/الاستعادة =====

let busyPredicate = null;
let busyReasonsProvider = null;

export function registerBusyPredicate(fn) {
  busyPredicate = typeof fn === 'function' ? fn : null;
}

export function registerBusyReasonsProvider(fn) {
  busyReasonsProvider = typeof fn === 'function' ? fn : null;
}

export function getAppBusyReasons() {
  if (busyReasonsProvider) {
    try {
      const list = busyReasonsProvider();
      if (Array.isArray(list)) return list.filter(Boolean).map(String);
    } catch {
      return [];
    }
  }
  return isAppBusy() ? ['عمل غير محفوظ جارٍ'] : [];
}

export function isAppBusy() {
  if (busyReasonsProvider) {
    try {
      const list = busyReasonsProvider();
      if (Array.isArray(list) && list.length > 0) return true;
    } catch {
      // fall through
    }
  }
  if (!busyPredicate) return false;
  try {
    return Boolean(busyPredicate());
  } catch {
    return false;
  }
}
