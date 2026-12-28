// AI Vision & Smart Local Receipt Parsing Engine
import { arabicSimilarity, normalizeArabic, todayISO, toNumber } from './utils.js';
export { arabicSimilarity };

export const GEMINI_MODELS_BASE =
  'https://generativelanguage.googleapis.com/v1beta/models';

export const GEMINI_PRIMARY_MODEL = 'gemini-3.5-flash-lite';
export const GEMINI_EMERGENCY_FALLBACK = 'gemini-3.8-flash';

export const GEMINI_FALLBACK_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
];

export const GEMINI_MODELS_CACHE_KEY = 'pia_gemini_models_cache';
export const GEMINI_ACTIVE_MODEL_KEY = 'pia_gemini_active_model';
export const GEMINI_REQUEST_TIMEOUT_MS = 20000; // 20 seconds timeout
const RETRYABLE_HTTP_STATUSES = new Set([404, 429, 503]);
const MAX_FALLBACK_ATTEMPTS = 2; // Primary model + 1 emergency fallback only

function createDeadlineController(timeoutMs = GEMINI_REQUEST_TIMEOUT_MS, externalSignal = null) {
  const controller = new AbortController();
  let timedOut = false;
  let cancelled = false;

  const onExternalAbort = () => {
    cancelled = true;
    try {
      controller.abort();
    } catch {
      // ignore
    }
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          try {
            controller.abort();
          } catch {
            // ignore
          }
        }, timeoutMs)
      : null;

  return {
    signal: controller.signal,
    wasTimedOut: () => timedOut,
    wasCancelled: () => cancelled,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

let memoryModelsCache = null; // { keyHash, ts, ids }
let memoryActiveModel = '';

function safeStorageGet(key) {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeStorageSet(key, value) {
  try {
    if (typeof localStorage !== 'undefined') {
      if (value === null || value === undefined || value === '') {
        localStorage.removeItem(key);
      } else {
        localStorage.setItem(key, String(value));
      }
    }
  } catch {
    // ignore storage quota/privacy errors
  }
}

function apiKeyFingerprint(apiKey) {
  const s = String(apiKey || '').trim();
  if (!s) return '';
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${s.length}_${(h >>> 0).toString(16)}`;
}

export function normalizeModelPreference(pref) {
  const p = String(pref || '').trim().toLowerCase();
  if (p === 'flash' || p === 'pro') return p;
  return 'auto';
}

export function getActiveGeminiModel() {
  if (memoryActiveModel) return memoryActiveModel;
  const saved = safeStorageGet(GEMINI_ACTIVE_MODEL_KEY) || '';
  if (saved) memoryActiveModel = saved;
  return memoryActiveModel;
}

export function setActiveGeminiModel(model) {
  const clean = String(model || '').replace(/^models\//, '').trim();
  if (!clean) return '';
  memoryActiveModel = clean;
  safeStorageSet(GEMINI_ACTIVE_MODEL_KEY, clean);
  return clean;
}

export function clearGeminiModelCache() {
  memoryModelsCache = null;
  safeStorageSet(GEMINI_MODELS_CACHE_KEY, '');
}

function readCachedModelIds(apiKey) {
  const keyHash = apiKeyFingerprint(apiKey);
  if (!keyHash) return null;
  const now = Date.now();
  if (
    memoryModelsCache &&
    memoryModelsCache.keyHash === keyHash &&
    now - memoryModelsCache.ts < GEMINI_CACHE_TTL_MS &&
    Array.isArray(memoryModelsCache.ids) &&
    memoryModelsCache.ids.length > 0
  ) {
    return memoryModelsCache.ids;
  }
  try {
    const raw = safeStorageGet(GEMINI_MODELS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      parsed.keyHash === keyHash &&
      now - Number(parsed.ts || 0) < GEMINI_CACHE_TTL_MS &&
      Array.isArray(parsed.ids) &&
      parsed.ids.length > 0
    ) {
      memoryModelsCache = parsed;
      return parsed.ids;
    }
  } catch {
    // ignore corrupt cache
  }
  return null;
}

function writeCachedModelIds(apiKey, ids) {
  const keyHash = apiKeyFingerprint(apiKey);
  if (!keyHash || !Array.isArray(ids) || ids.length === 0) return;
  const entry = { keyHash, ts: Date.now(), ids: Array.from(new Set(ids)) };
  memoryModelsCache = entry;
  safeStorageSet(GEMINI_MODELS_CACHE_KEY, JSON.stringify(entry));
}

const DIRECT_PROMPT = `أنت مدقق فواتير مشتريات محترف. استخرج البيانات كما هي مطبوعة حرفياً دون تصحيح الأخطاء الحسابية للمورد.
مهم جداً:
- العملة هي الريال اليمني (YER). في الفواتير الحرارية اليمنية، الفاصلة (,) أو النقطة (.) في الأرقام مثل 1,610 أو 12.280 هي فاصلة آلاف وليست كسوراً عشرية. أرجِع جميع الأسعار والإجماليات كأعداد صحيحة كاملة بدون فواصل آلاف (مثلاً 80500 وليس 80.5، و 1610 وليس 1.61).
- لا تحذف بنداً مطبوعاً مرتين داخل الصورة نفسها، واستخرج وحدة الشراء (كرتون، شدة، حبة، كيس، جالون، علبة، درزن) إن وجدت.
أعد كائن JSON فقط بالحقول التالية:
{
  "supplierName": "اسم المورد",
  "invoiceNumber": "رقم الفاتورة",
  "date": "YYYY-MM-DD",
  "currency": "YER أو SAR أو USD أو AED",
  "statedSubtotal": number أو null,
  "discount": number,
  "taxRate": number,
  "statedTax": number أو null,
  "statedTotal": number أو null,
  "aiSummary": "ملاحظة مختصرة بالعربية عن وضوح الفاتورة أو أي رسوم إضافية",
  "items": [
    { "name": "اسم الصنف", "qty": number, "unit": "وحدة", "unitPrice": number, "discount": number, "lineTotal": number }
  ]
}`;

function getGeminiUrl(model) {
  const clean = String(model || '').replace(/^models\//, '').trim();
  return `${GEMINI_MODELS_BASE}/${clean}:generateContent`;
}

/**
 * Scores a Gemini model ID according to stability, version recency, and user preference.
 * Returns negative score for unsupported/non-multimodal models.
 */
export function scoreGeminiModel(name, preference = 'auto') {
  const n = String(name || '').replace(/^models\//, '').toLowerCase();
  if (!n || !n.includes('gemini')) return -100;
  if (
    /embed|tts|image|imagen|veo|audio|aqa|robotics|live|computer-use|bison|gecko|whisper|learnlm|thinking-exp|native-audio|dialog|transcribe|robotics/.test(
      n
    )
  ) {
    return -100;
  }

  const pref = normalizeModelPreference(preference);
  const isPreview = /\bpreview\b|preview-/.test(n);
  const isExp = /\bexp\b|experimental|-exp/.test(n);
  const isLatestAlias = /-latest$/.test(n);
  const isFlashLite = n.includes('flash-lite');
  const isFlash = n.includes('flash') && !isFlashLite;
  const isPro = n.includes('pro');

  let score = 100;

  // Stability bonus: strongly prefer latest stable over preview/exp
  if (!isPreview && !isExp) {
    score += isLatestAlias ? 35 : 70;
  } else if (isPreview) {
    score += 10;
  }

  // Version bonus (e.g. 2.5 -> +250, 3.0 -> +300, 2.0 -> +200, 1.5 -> +150)
  const verMatch = n.match(/gemini-(\d+(?:\.\d+)?)/);
  if (verMatch) {
    score += Math.round(parseFloat(verMatch[1]) * 100);
  } else if (isLatestAlias) {
    // Alias like gemini-flash-latest tracks a current release, slightly below explicit stable version
    score += 210;
  }

  // Preference weighting
  if (pref === 'pro') {
    if (isPro) score += 240;
    else if (isFlash) score += 160;
    else if (isFlashLite) score += 100;
  } else {
    // 'auto' and 'flash' favor latest stable Flash for fast daily responsiveness
    if (isFlash) score += 260;
    else if (isFlashLite) score += 210;
    else if (isPro) score += 110;
  }

  // Minor preference against older tiny/8b models
  if (n.includes('8b')) score -= 25;
  // Prefer un-pinned clean IDs over dated snapshots like -001 / -002 when version matches
  if (/-\d{3}$/.test(n)) score -= 5;
  // Prefer standard over deprecated 1.0
  if (verMatch && parseFloat(verMatch[1]) < 1.5) score -= 200;

  return score;
}

/**
 * Ranks model IDs for a given preference ('auto' | 'flash' | 'pro'),
 * keeping only valid Gemini generateContent candidates.
 */
export function rankGeminiModels(modelIds, preference = 'auto') {
  const unique = Array.from(
    new Set(
      (Array.isArray(modelIds) ? modelIds : [])
        .map((id) => String(id || '').replace(/^models\//, '').trim())
        .filter(Boolean)
    )
  );
  return unique
    .filter((id) => scoreGeminiModel(id, preference) > 0)
    .sort((a, b) => scoreGeminiModel(b, preference) - scoreGeminiModel(a, preference));
}

/**
 * Returns the pinned stable Gemini model list directly (no /v1beta/models fetch).
 * Avoids selecting overloaded preview/latest models (HTTP 503).
 */
export async function discoverAvailableModels(_apiKey, options = {}) {
  const opts = options instanceof Set ? { preference: 'auto' } : options || {};
  const pref = normalizeModelPreference(opts.preference);
  return pref === 'pro'
    ? ['gemini-2.5-pro', GEMINI_PRIMARY_MODEL]
    : [GEMINI_PRIMARY_MODEL, GEMINI_EMERGENCY_FALLBACK];
}

/**
 * Returns the pinned ordered model queue:
 * - Default/Auto/Flash/Chat: ['gemini-3.5-flash-lite', 'gemini-3.8-flash']
 * - Explicit Pro (invoice scanning): ['gemini-2.5-pro', 'gemini-3.5-flash-lite']
 */
export async function buildGeminiModelQueue({
  preferredModel = '',
  preference = 'auto',
  fastChat = false,
} = {}) {
  const pref = fastChat ? 'flash' : normalizeModelPreference(preference);
  const pinned =
    pref === 'pro'
      ? ['gemini-2.5-pro', GEMINI_PRIMARY_MODEL]
      : [GEMINI_PRIMARY_MODEL, GEMINI_EMERGENCY_FALLBACK];

  const queue = [];
  const pushUnique = (id) => {
    const clean = String(id || '').replace(/^models\//, '').trim();
    if (clean && !queue.includes(clean)) queue.push(clean);
  };

  if (preferredModel && pinned.includes(preferredModel)) {
    pushUnique(preferredModel);
  }
  for (const m of pinned) pushUnique(m);
  return queue.slice(0, MAX_FALLBACK_ATTEMPTS);
}

function extractGoogleErrorMessage(rawText) {
  try {
    const parsed = JSON.parse(rawText);
    return parsed?.error?.message || parsed?.message || rawText;
  } catch {
    return rawText || 'Unknown error';
  }
}

/**
 * Offline-first Smart Arabic/English Invoice Text Parser.
 * Works immediately with zero API keys on WhatsApp/SMS/copied OCR invoice text.
 */
export function parseInvoiceTextLocally(rawText, defaultCurrency = 'YER') {
  const text = String(rawText || '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/٫/g, '.');

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let supplierName = '';
  let invoiceNumber = '';
  let date = '';
  let currency = defaultCurrency;
  let statedTotal = '';
  let statedSubtotal = '';
  let discount = 0;
  let taxRate = 0;
  let statedTax = '';
  const items = [];

  if (/ر\.?\s*س|SAR|ريال\s*سعودي/i.test(text)) currency = 'SAR';
  else if (/د\.?\s*إ|AED|درهم/i.test(text)) currency = 'AED';
  else if (/\$|USD|دولار/i.test(text)) currency = 'USD';
  else if (/ر\.?\s*ي|YER|ريال\s*يمني/i.test(text)) currency = 'YER';

  for (const line of lines) {
    // Supplier detection
    const supMatch = line.match(/(?:المورد|الشركة|مؤسسة|من|متجر)\s*[:\-]?\s*(.+)/i);
    if (supMatch && !supplierName && !/(?:فاتورة|اجمالي|مجموع|تاريخ)/.test(supMatch[1])) {
      supplierName = supMatch[1].trim();
      continue;
    }

    // Invoice number
    const numMatch = line.match(/(?:رقم\s*الفاتورة|فاتورة\s*رقم|رقم|INV|NO\.?)\s*[:\-#]?\s*([A-Z0-9\-\/]{2,20})/i);
    if (numMatch && !invoiceNumber) {
      invoiceNumber = numMatch[1].trim();
      continue;
    }

    // Date (YYYY-MM-DD or DD/MM/YYYY)
    const isoDate = line.match(/(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
    const dmyDate = line.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
    if (!date && isoDate) {
      date = `${isoDate[1]}-${isoDate[2].padStart(2, '0')}-${isoDate[3].padStart(2, '0')}`;
      continue;
    } else if (!date && dmyDate) {
      date = `${dmyDate[3]}-${dmyDate[2].padStart(2, '0')}-${dmyDate[1].padStart(2, '0')}`;
      continue;
    }

    // Grand total
    if (/(?:الإجمالي|الاجمالي|المجموع النهائي|الصافي|المطلوب|Total)/i.test(line)) {
      const nums = line.match(/\d[\d,]*(?:\.\d+)?/g);
      if (nums && nums.length) {
        statedTotal = toNumber(nums[nums.length - 1]);
      }
      continue;
    }

    // Subtotal
    if (/(?:المجموع الفرعي|قبل الضريبة|Subtotal)/i.test(line)) {
      const nums = line.match(/\d[\d,]*(?:\.\d+)?/g);
      if (nums && nums.length) statedSubtotal = toNumber(nums[nums.length - 1]);
      continue;
    }

    // Discount
    if (/(?:الخصم|خصم|تخفيض|Discount)/i.test(line)) {
      const nums = line.match(/\d[\d,]*(?:\.\d+)?/g);
      if (nums && nums.length) discount = toNumber(nums[nums.length - 1]);
      continue;
    }

    // Tax
    if (/(?:الضريبة|ضريبة|قيمة مضافة|VAT|Tax)/i.test(line)) {
      const pctMatch = line.match(/(\d+(?:\.\d+)?)\s*%/);
      if (pctMatch) taxRate = toNumber(pctMatch[1]);
      const nums = line.replace(/\d+(?:\.\d+)?\s*%/, '').match(/\d[\d,]*(?:\.\d+)?/g);
      if (nums && nums.length) statedTax = toNumber(nums[nums.length - 1]);
      continue;
    }

    // Try matching item line formats:
    // e.g. "أرز بسمتي | 10 | 8200 | 82000" or "زيت طبخ 5 × 3500 = 18000" or "سكر 4 3000 12000"
    const cleanLine = line.replace(/^[\-\*•\d]+[.)]\s*/, '');
    if (cleanLine.includes('|')) {
      const cols = cleanLine.split('|').map((c) => c.trim()).filter(Boolean);
      if (cols.length >= 3) {
        const name = cols[0];
        const qty = toNumber(cols[1], 1);
        const unitPrice = toNumber(cols[2], 0);
        const lineTotal = cols[3] !== undefined ? toNumber(cols[3], qty * unitPrice) : '';
        if (name && unitPrice > 0) {
          items.push({ name, qty, unit: 'وحدة', unitPrice, discount: 0, lineTotal });
          continue;
        }
      }
    }

    const eqMatch = cleanLine.match(/^(.+?)\s+(\d+(?:\.\d+)?)\s*[xX×*]\s*(\d[\d,]*(?:\.\d+)?)\s*(?:=\s*(\d[\d,]*(?:\.\d+)?))?/);
    if (eqMatch) {
      const name = eqMatch[1].replace(/[:\-]+$/, '').trim();
      const qty = toNumber(eqMatch[2], 1);
      const unitPrice = toNumber(eqMatch[3], 0);
      const lineTotal = eqMatch[4] ? toNumber(eqMatch[4]) : '';
      if (name && unitPrice > 0) {
        items.push({ name, qty, unit: 'وحدة', unitPrice, discount: 0, lineTotal });
        continue;
      }
    }

    const looseNums = [...cleanLine.matchAll(/(\d[\d,]*(?:\.\d+)?)/g)];
    if (looseNums.length >= 2) {
      const firstIdx = looseNums[0].index;
      const name = cleanLine.slice(0, firstIdx).replace(/[:\-—]+$/, '').trim();
      if (name.length >= 2) {
        const nums = looseNums.map((m) => toNumber(m[1]));
        const qty = nums[0] > 0 && nums[0] < 10000 ? nums[0] : 1;
        const unitPrice = nums[1] || 0;
        const lineTotal = nums[2] !== undefined ? nums[2] : '';
        if (unitPrice > 0) {
          items.push({ name, qty, unit: 'وحدة', unitPrice, discount: 0, lineTotal });
        }
      }
    }
  }

  if (!supplierName && lines.length > 0 && !items.length) {
    supplierName = lines[0].slice(0, 60);
  }

  return {
    supplierName: supplierName || 'مورد غير محدد',
    invoiceNumber,
    date: date || todayISO(),
    currency,
    statedSubtotal,
    discount,
    taxRate,
    statedTax,
    statedTotal,
    items,
    aiSummary:
      items.length > 0
        ? `تم استخراج ${items.length} بنود محلياً باستخدام المحلل الذكي دون اتصال بالإنترنت. يرجى مراجعة الأرقام قبل الحفظ.`
        : 'تعذر التعرف على بنود منظمة تلقائياً. جرب التنسيق: "اسم الصنف 5 × 2000 = 10000" أو فعّل Gemini AI.',
  };
}

/**
 * Parses money safely for Yemeni Rial (YER) where thermal receipts often print
 * thousands separators as either "," (1,610) or "." (12.280).
 */
export function parseMoneyForCurrency(val, currency = 'YER') {
  if (val === '' || val === null || val === undefined) return '';
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;

  let s = String(val)
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/٫/g, '.')
    .replace(/[^\d.,\-]/g, '')
    .trim();
  if (!s) return 0;

  if (currency === 'YER') {
    // e.g. "12.280", "1,610", "80.500", "1,250,000" -> remove thousands separators
    if (/^\d{1,3}(?:[.,]\d{3})+$/.test(s)) {
      return parseInt(s.replace(/[.,]/g, ''), 10) || 0;
    }
    // Single dot or comma with exactly 3 trailing digits: treat as thousands
    if (/^\d+[.,]\d{3}$/.test(s)) {
      return parseInt(s.replace(/[.,]/g, ''), 10) || 0;
    }
  }

  return toNumber(s, 0);
}

/**
 * Checks if a YER numeric value looks like a thousands value misread as a decimal
 * (e.g. 1.61 -> 1610, 80.5 -> 80500, 12.28 -> 12280).
 */
function isSuspectYerDecimal(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 100 && Math.abs(v % 1) > 0.0001;
}

export function normalizeExtracted(raw, defaultCurrency) {
  const allowedCurrencies = ['YER', 'SAR', 'USD', 'AED'];
  const currency = allowedCurrencies.includes(raw?.currency) ? raw.currency : defaultCurrency;
  const parse = (v) => parseMoneyForCurrency(v, currency);

  const items = Array.isArray(raw?.items)
    ? raw.items
        .map((it) => ({
          name: String(it?.name || '').trim(),
          qty: toNumber(it?.qty, 1),
          unit: String(it?.unit || 'وحدة').trim() || 'وحدة',
          unitPrice: Number(parse(it?.unitPrice)) || 0,
          discount: Math.max(0, Number(parse(it?.discount)) || 0),
          lineTotal:
            it?.lineTotal !== undefined && it?.lineTotal !== null && it?.lineTotal !== ''
              ? Number(parse(it.lineTotal))
              : '',
        }))
        .filter((it) => it.name || it.unitPrice > 0)
    : [];

  let statedSubtotal =
    raw?.statedSubtotal !== undefined && raw?.statedSubtotal !== null && raw?.statedSubtotal !== ''
      ? Number(parse(raw.statedSubtotal))
      : '';
  let discount = Math.max(0, Number(parse(raw?.discount)) || 0);
  let statedTax =
    raw?.statedTax !== undefined && raw?.statedTax !== null && raw?.statedTax !== ''
      ? Number(parse(raw.statedTax))
      : '';
  let statedTotal =
    raw?.statedTotal !== undefined && raw?.statedTotal !== null && raw?.statedTotal !== ''
      ? Number(parse(raw.statedTotal))
      : '';

  const fixedNotes = [];

  // Smart YER thousands auto-correction when rest of the invoice is in the thousands
  if (currency === 'YER') {
    const allNumbers = [
      statedSubtotal,
      statedTotal,
      ...items.map((i) => i.unitPrice),
      ...items.map((i) => i.lineTotal),
    ].filter((v) => typeof v === 'number' && Number.isFinite(v) && v > 0);

    const hasThousandsContext = allNumbers.some((v) => v >= 1000);

    if (hasThousandsContext) {
      items.forEach((it) => {
        if (isSuspectYerDecimal(it.unitPrice)) {
          const oldVal = it.unitPrice;
          it.unitPrice = Math.round(oldVal * 1000);
          fixedNotes.push(`${it.name || 'بند'}: ${oldVal} ← ${it.unitPrice}`);
        }
        if (typeof it.lineTotal === 'number' && isSuspectYerDecimal(it.lineTotal)) {
          const oldVal = it.lineTotal;
          it.lineTotal = Math.round(oldVal * 1000);
          fixedNotes.push(`إجمالي ${it.name || 'بند'}: ${oldVal} ← ${it.lineTotal}`);
        }
      });

      if (typeof statedSubtotal === 'number' && isSuspectYerDecimal(statedSubtotal)) {
        const oldVal = statedSubtotal;
        statedSubtotal = Math.round(oldVal * 1000);
        fixedNotes.push(`الفرعي: ${oldVal} ← ${statedSubtotal}`);
      }
      if (typeof statedTotal === 'number' && isSuspectYerDecimal(statedTotal)) {
        const oldVal = statedTotal;
        statedTotal = Math.round(oldVal * 1000);
        fixedNotes.push(`الإجمالي: ${oldVal} ← ${statedTotal}`);
      }
    }
  }

  const baseSummary = String(raw?.aiSummary || '').trim();
  const autoFixSummary =
    fixedNotes.length > 0
      ? `تم تصحيح فواصل آلاف يمنية تلقائياً (×1000): ${fixedNotes.slice(0, 4).join('، ')}${fixedNotes.length > 4 ? ` (+${fixedNotes.length - 4})` : ''} — يرجى المراجعة.`
      : '';

  return {
    supplierName: String(raw?.supplierName || '').trim(),
    invoiceNumber: String(raw?.invoiceNumber || '').trim(),
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(raw?.date || '')) ? raw.date : '',
    currency,
    statedSubtotal,
    discount,
    taxRate: Math.max(0, toNumber(raw?.taxRate, 0)),
    statedTax,
    statedTotal,
    items,
    aiSummary: [autoFixSummary, baseSummary].filter(Boolean).join(' • '),
  };
}

/**
 * Checks if two line items from adjacent thermal receipt photos represent the same printed line
 * at the overlap edge between Part N and Part N+1:
 * Matches (qty + unitPrice + lineTotal) AND Arabic item-name similarity > 75% (0.75)
 * to catch slight OCR typos like "زيت الجبل الأخضر" vs "زيت الجبل الأخطر".
 */
export function itemsMatchAtOverlap(a, b) {
  const qtyA = toNumber(a?.qty, 0);
  const qtyB = toNumber(b?.qty, 0);
  const priceA = toNumber(a?.unitPrice, 0);
  const priceB = toNumber(b?.unitPrice, 0);
  if (Math.abs(qtyA - qtyB) > 0.001) return false;
  if (Math.abs(priceA - priceB) > 1) return false;

  const ltA = a?.lineTotal !== '' && a?.lineTotal !== undefined ? toNumber(a.lineTotal, null) : null;
  const ltB = b?.lineTotal !== '' && b?.lineTotal !== undefined ? toNumber(b.lineTotal, null) : null;
  if (ltA !== null && ltB !== null && Math.abs(ltA - ltB) > 1) return false;

  const sim = arabicSimilarity(a?.name || '', b?.name || '');
  return sim >= 0.75;
}

/**
 * Merges extracted invoices from multiple photographed parts of a long thermal receipt.
 * - Header info (supplier, number, date, currency): prefers first non-empty (top of receipt).
 * - Footer totals (subtotal, discount, tax, statedTotal): prefers last non-empty (bottom of receipt).
 * - Overlap deduplication: compares ONLY the tail of merged items against the head of the next part
 *   using (qty + unitPrice + lineTotal + name similarity >= 75%) so legitimate duplicate lines
 *   printed twice inside the SAME image are preserved intact!
 */
export function mergeInvoiceParts(partInvoices, defaultCurrency = 'YER') {
  if (!Array.isArray(partInvoices) || partInvoices.length === 0) {
    return { invoice: normalizeExtracted({}, defaultCurrency), removedDuplicatesCount: 0 };
  }

  const merged = {
    supplierName: '',
    invoiceNumber: '',
    date: '',
    currency: defaultCurrency,
    statedSubtotal: '',
    discount: 0,
    taxRate: 0,
    statedTax: '',
    statedTotal: '',
    items: [],
    aiSummary: '',
  };

  let removedDuplicatesCount = 0;
  const summaries = [];

  for (let p = 0; p < partInvoices.length; p++) {
    const part = normalizeExtracted(partInvoices[p], defaultCurrency);

    // Header from earliest part that contains it
    if (!merged.supplierName && part.supplierName) merged.supplierName = part.supplierName;
    if (!merged.invoiceNumber && part.invoiceNumber) merged.invoiceNumber = part.invoiceNumber;
    if (!merged.date && part.date) merged.date = part.date;
    if (part.currency) merged.currency = merged.currency || part.currency;

    // Totals from latest part that contains them (usually the bottom strip of a thermal receipt)
    if (part.statedSubtotal !== '') merged.statedSubtotal = part.statedSubtotal;
    if (part.discount > 0) merged.discount = part.discount;
    if (part.taxRate > 0) merged.taxRate = part.taxRate;
    if (part.statedTax !== '') merged.statedTax = part.statedTax;
    if (part.statedTotal !== '') merged.statedTotal = part.statedTotal;

    if (part.aiSummary) summaries.push(`جزء ${p + 1}: ${part.aiSummary}`);

    if (p === 0) {
      merged.items.push(...part.items);
      continue;
    }

    // 1. Detect contiguous overlap block at boundary between tail of merged.items and head of part.items
    const maxOverlap = Math.min(merged.items.length, part.items.length, 15);
    let bestOverlap = 0;

    for (let k = maxOverlap; k >= 1; k--) {
      let allMatch = true;
      for (let i = 0; i < k; i++) {
        const tailItem = merged.items[merged.items.length - k + i];
        const headItem = part.items[i];
        if (!itemsMatchAtOverlap(tailItem, headItem)) {
          allMatch = false;
          break;
        }
      }
      if (allMatch) {
        bestOverlap = k;
        break;
      }
    }

    if (bestOverlap > 0) {
      removedDuplicatesCount += bestOverlap;
      merged.items.push(...part.items.slice(bestOverlap));
    } else {
      // 2. Secondary boundary guard: catch slightly shifted/skipped overlapping rows in the tail window
      const tailSlice = merged.items.slice(-10);
      const filteredNext = [];
      let nonMatchStreak = 0;
      for (let i = 0; i < part.items.length; i++) {
        const candidate = part.items[i];
        const inBoundaryZone = i < 10 && nonMatchStreak < 2;
        if (inBoundaryZone && tailSlice.some((prev) => itemsMatchAtOverlap(prev, candidate))) {
          removedDuplicatesCount += 1;
          nonMatchStreak = 0;
        } else {
          nonMatchStreak += 1;
          filteredNext.push(candidate);
        }
      }
      merged.items.push(...filteredNext);
    }
  }

  if (!merged.date) merged.date = todayISO();

  const dedupNote =
    removedDuplicatesCount > 0
      ? `تم دمج ${partInvoices.length} أجزاء وحذف ${removedDuplicatesCount} بند مكرر تلقائياً عند حواف التقاء الصور.`
      : partInvoices.length > 1
        ? `تم دمج ${partInvoices.length} أجزاء في فاتورة واحدة (${merged.items.length} بند).`
        : '';

  merged.aiSummary = [dedupNote, ...summaries].filter(Boolean).join(' • ');

  return {
    invoice: merged,
    removedDuplicatesCount,
  };
}

/**
 * Direct client-side Gemini API call with dynamic auto-latest discovery (/v1beta/models)
 * and silent automatic fallback on HTTP 404, 429, and 503.
 */
async function callDirectGeminiWithFallback({
  apiKey,
  imageBase64,
  mimeType,
  rawText,
  defaultCurrency,
  partIndex = null,
  totalParts = null,
  preferredModel = '',
  preference = 'auto',
  timeoutMs = GEMINI_REQUEST_TIMEOUT_MS,
  signal = null,
  maxAttempts = MAX_FALLBACK_ATTEMPTS,
}) {
  const partHint =
    partIndex && totalParts && totalParts > 1
      ? `\nملاحظة: هذه الصورة هي الجزء رقم (${partIndex}) من أصل (${totalParts}) أجزاء لنفس الفاتورة الحرارية الطويلة. استخرج فقط ما يظهر في هذا الجزء ولا تخمّن الإجمالي النهائي إن لم يكن ظاهراً هنا.`
      : '';

  const parts = [{ text: `${DIRECT_PROMPT}\nالعملة الافتراضية: ${defaultCurrency}${partHint}` }];
  if (rawText?.trim()) parts.push({ text: `نص الفاتورة:\n${rawText.trim()}` });
  if (imageBase64) parts.push({ inline_data: { mime_type: mimeType || 'image/jpeg', data: imageBase64 } });

  const deadline = createDeadlineController(timeoutMs, signal);
  const pref = normalizeModelPreference(preference);
  const tried = new Set();
  const attempts = [];

  try {
    const queue = await buildGeminiModelQueue({
      apiKey,
      preferredModel,
      preference: pref,
      signal: deadline.signal,
    });

    while (queue.length > 0 && attempts.length < maxAttempts) {
      if (deadline.wasCancelled()) {
        const err = new Error('تم إلغاء الطلب.');
        err.aborted = true;
        throw err;
      }
      if (deadline.wasTimedOut()) {
        const err = new Error('انتهت المهلة الزمنية (20 ثانية) — حاول مرة أخرى.');
        err.timedOut = true;
        throw err;
      }

      const model = queue.shift();
      if (!model || tried.has(model)) continue;
      tried.add(model);

      const url = getGeminiUrl(model);
      let res;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            contents: [{ role: 'user', parts }],
            generationConfig: {
              temperature: 0.1,
              responseMimeType: 'application/json',
            },
          }),
          signal: deadline.signal,
        });
      } catch (netErr) {
        if (deadline.wasCancelled()) {
          const err = new Error('تم إلغاء الطلب.');
          err.aborted = true;
          err.model = model;
          throw err;
        }
        if (deadline.wasTimedOut()) {
          const err = new Error('انتهت المهلة الزمنية (20 ثانية) — حاول مرة أخرى أو تحقق من سرعة الإنترنت.');
          err.timedOut = true;
          err.model = model;
          throw err;
        }
        const err = new Error(`تعذر الاتصال بالنموذج (${model}): ${netErr.message}`);
        err.model = model;
        err.googleMessage = netErr.message;
        throw err;
      }

      if (res.ok) {
        const data = await res.json();
        const txt = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        if (!txt) {
          const err = new Error(`النموذج (${model}) لم يُرجع بيانات قابلة للقراءة.`);
          err.model = model;
          err.googleMessage = 'Empty candidates response';
          throw err;
        }
        const cleaned = txt.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
        let parsed;
        try {
          parsed = JSON.parse(cleaned);
        } catch (parseErr) {
          const err = new Error(`النموذج (${model}) أرجع صيغة JSON غير مكتملة: ${parseErr.message}`);
          err.model = model;
          err.googleMessage = parseErr.message;
          throw err;
        }
        setActiveGeminiModel(model);
        return { model, raw: parsed, attempts };
      }

      const rawErr = await res.text();
      const googleMessage = extractGoogleErrorMessage(rawErr);
      attempts.push({ model, status: res.status, message: googleMessage });

      // Silently switch to the single emergency fallback on 404, 429, or 503
      if (!RETRYABLE_HTTP_STATUSES.has(res.status)) {
        const err = new Error(`النموذج المستخدم: ${model} (HTTP ${res.status})\n${googleMessage}`);
        err.model = model;
        err.status = res.status;
        err.googleMessage = googleMessage;
        throw err;
      }
    }

    const lastAttempt = attempts[attempts.length - 1];
    const details = attempts.map((a) => `• ${a.model} [${a.status}]: ${a.message}`).join('\n');
    const err = new Error(`فشلت جميع نماذج Gemini المتاحة:\n${details}`);
    err.model = lastAttempt?.model || GEMINI_FALLBACK_MODELS[0];
    err.status = lastAttempt?.status || 404;
    err.googleMessage = details;
    throw err;
  } finally {
    deadline.cleanup();
  }
}

/**
 * Extracts invoice fields using configured mode:
 * - auto: uses direct BYOK key if present, else tries Netlify serverless fn, else local smart parser (for text).
 * - netlify: calls /.netlify/functions/audit-invoice
 * - direct: calls Gemini API directly using user's local key
 * - local: offline deterministic text parser
 */
export async function extractInvoice({
  imageBase64 = '',
  mimeType = 'image/jpeg',
  rawText = '',
  settings = {},
  partIndex = null,
  totalParts = null,
  preferredModel = '',
}) {
  const defaultCurrency = settings.defaultCurrency || 'YER';
  const mode = settings.aiMode || 'auto';
  const modelPreference = normalizeModelPreference(settings.aiModelPreference);
  const hasKey = Boolean(settings.geminiApiKey && settings.geminiApiKey.trim().length > 10);

  // Offline / Local mode
  if (mode === 'local') {
    if (!rawText.trim()) {
      return {
        ok: false,
        source: 'local',
        error: 'في الوضع المحلي بدون ذكاء اصطناعي يمكنك لصق نص الفاتورة أو الإدخال اليدوي.',
      };
    }
    return {
      ok: true,
      source: 'smart_text',
      invoice: parseInvoiceTextLocally(rawText, defaultCurrency),
    };
  }

  // Try Direct Gemini API key if mode is direct OR auto with key
  if ((mode === 'direct' || (mode === 'auto' && hasKey)) && navigator.onLine) {
    if (!hasKey) {
      return {
        ok: false,
        source: 'direct',
        error: 'أدخل مفتاح Gemini API في الإعدادات أولاً لتفعيل التحليل المباشر.',
      };
    }
    try {
      const { model, raw } = await callDirectGeminiWithFallback({
        apiKey: settings.geminiApiKey.trim(),
        imageBase64,
        mimeType,
        rawText,
        defaultCurrency,
        partIndex,
        totalParts,
        preferredModel,
        preference: modelPreference,
      });
      return {
        ok: true,
        source: 'ai_gemini',
        model,
        invoice: normalizeExtracted(raw, defaultCurrency),
      };
    } catch (err) {
      const exactError = err.googleMessage
        ? `تعذر التحليل عبر Gemini API:\n${err.message}`
        : `تعذر التحليل عبر Gemini (${err.model || GEMINI_FALLBACK_MODELS[0]}): ${err.message}`;
      if (mode === 'direct' || (mode === 'auto' && hasKey && !rawText.trim())) {
        return {
          ok: false,
          source: 'direct',
          model: err.model,
          error: exactError,
        };
      }
      if (mode === 'auto' && rawText.trim()) {
        return {
          ok: true,
          source: 'smart_text',
          fallbackNotice: `${exactError} — تم التحليل بالمحلل المحلي الذكي.`,
          invoice: parseInvoiceTextLocally(rawText, defaultCurrency),
        };
      }
    }
  }

  // Try Netlify Serverless Function (skip auto-probe on localhost preview where functions aren't mounted)
  const isLocalHost =
    typeof window !== 'undefined' &&
    /^(localhost|127\.0\.0\.1|\:\:1)$/i.test(window.location.hostname);
  if ((mode === 'netlify' || (mode === 'auto' && !isLocalHost)) && navigator.onLine) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 32000);
      const res = await fetch('/.netlify/functions/audit-invoice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64,
          mimeType,
          rawText,
          defaultCurrency,
          partIndex,
          totalParts,
          preferredModel,
          aiModelPreference: modelPreference,
        }),
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (res.ok) {
        const data = await res.json();
        return {
          ok: true,
          source: 'ai_gemini_netlify',
          model: data.model,
          invoice: normalizeExtracted(data.invoice, defaultCurrency),
        };
      }

      const errData = await res.json().catch(() => ({}));
      const modelLabel = errData.model || GEMINI_FALLBACK_MODELS[0];
      const msgLabel = errData.errorMessage || errData.detail || errData.error || `HTTP ${res.status}`;
      const formattedErr = errData.model
        ? `فشل الاتصال بنموذج Gemini (${modelLabel}) [HTTP ${res.status}]:\n${msgLabel}`
        : msgLabel;

      if (mode === 'netlify' || (mode === 'auto' && !rawText.trim())) {
        return {
          ok: false,
          source: 'netlify',
          model: modelLabel,
          error: formattedErr,
        };
      }
    } catch (err) {
      if (mode === 'netlify') {
        return {
          ok: false,
          source: 'netlify',
          error: `تعذر الوصول إلى دالة Netlify (/.netlify/functions/audit-invoice): ${err.message}`,
        };
      }
    }
  }

  // Graceful fallback for text input
  if (rawText.trim()) {
    return {
      ok: true,
      source: 'smart_text',
      fallbackNotice: navigator.onLine
        ? 'تم التحليل بالمحلل المحلي الذكي لعدم توفر مفتاح Gemini API حالياً. يمكنك إضافة المفتاح في الإعدادات أو Netlify.'
        : 'أنت غير متصل بالإنترنت — تم التحليل محلياً بنجاح.',
      invoice: parseInvoiceTextLocally(rawText, defaultCurrency),
    };
  }

  return {
    ok: false,
    source: 'needs_ai_config',
    error: navigator.onLine
      ? 'لاستخراج البيانات تلقائياً من صورة الفاتورة، أضف مفتاح Gemini API في صفحة الإعدادات (أو كمتغير بيئة GEMINI_API_KEY على Netlify). يمكنك الآن الإدخال اليدوي أو لصق النص بينما تبقى الصورة مرفقة بالفاتورة.'
      : 'أنت غير متصل بالإنترنت حالياً. تم إرفاق الصورة محلياً ويمكنك إدخال البنود يدوياً أو إعادة التحليل بالذكاء الاصطناعي عند عودة الاتصال.',
  };
}

/**
 * Extracts multiple photographed strips of a long thermal receipt sequentially
 * and merges them into one invoice while removing duplicate overlap lines at boundaries.
 */
export async function extractMultiPartInvoice({ parts, settings = {}, onProgress = () => {} }) {
  const validParts = (parts || []).filter((p) => p && p.base64);
  if (validParts.length === 0) {
    return { ok: false, error: 'لا توجد صور مرفقة للتحليل.' };
  }

  const extractedList = [];
  const modelsUsed = new Set();
  let preferredModel = '';
  let finalSource = 'ai_gemini';

  for (let i = 0; i < validParts.length; i++) {
    onProgress({ current: i + 1, total: validParts.length });
    const part = validParts[i];
    const res = await extractInvoice({
      imageBase64: part.base64,
      mimeType: part.mimeType || 'image/jpeg',
      settings,
      partIndex: i + 1,
      totalParts: validParts.length,
      preferredModel,
    });

    if (!res.ok) {
      return {
        ok: false,
        failedPart: i + 1,
        model: res.model,
        source: res.source,
        error: validParts.length > 1 ? `خطأ في تحليل الجزء (${i + 1} من ${validParts.length}):\n${res.error}` : res.error,
      };
    }

    extractedList.push(res.invoice);
    if (res.model) {
      modelsUsed.add(res.model);
      preferredModel = res.model;
    }
    if (res.source) finalSource = res.source;
  }

  const { invoice, removedDuplicatesCount } = mergeInvoiceParts(
    extractedList,
    settings.defaultCurrency || 'YER'
  );

  return {
    ok: true,
    source: finalSource,
    models: Array.from(modelsUsed),
    partsCount: validParts.length,
    removedDuplicatesCount,
    invoice,
  };
}

/**
 * Reusable Gemini JSON call helper (used by Actionable Smart Assistant & Quick Cashier parsing).
 * Uses dynamic /v1beta/models discovery with preference ranking ('auto' | 'flash' | 'pro')
 * and silent fallback on HTTP 404, 429, and 503.
 */
export async function runGeminiJsonPrompt({
  prompt,
  rawText = '',
  imageBase64 = '',
  mimeType = 'image/jpeg',
  history = [],
  settings = {},
  preferredModel = '',
  fastChat = false,
  timeoutMs = GEMINI_REQUEST_TIMEOUT_MS,
  signal = null,
  maxAttempts = MAX_FALLBACK_ATTEMPTS,
}) {
  const apiKey = String(settings.geminiApiKey || '').trim();
  const mode = settings.aiMode || 'auto';
  const preference = normalizeModelPreference(settings.aiModelPreference);
  const hasKey = apiKey.length > 10;

  if (!navigator.onLine) {
    return { ok: false, offline: true, error: 'أنت غير متصل بالإنترنت حالياً.' };
  }
  if (mode === 'local') {
    return { ok: false, localMode: true, error: 'تم ضبط التطبيق على الوضع المحلي بدون ذكاء اصطناعي.' };
  }
  if (!hasKey) {
    return {
      ok: false,
      needsKey: true,
      error: 'أضف مفتاح Gemini API في صفحة الإعدادات لتفعيل القراءة بالذكاء الاصطناعي.',
    };
  }

  const normalizedHistory = Array.isArray(history)
    ? history
        .filter((m) => m && typeof m.text === 'string' && m.text.trim())
        .slice(-15)
        .map((m) => ({
          role: m.role === 'model' || m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.text.trim().slice(0, 700) }],
        }))
    : [];

  const useSystemInstruction = normalizedHistory.length > 0;
  const parts = useSystemInstruction ? [] : [{ text: prompt }];
  if (rawText?.trim()) parts.push({ text: rawText.trim() });
  if (imageBase64) parts.push({ inline_data: { mime_type: mimeType || 'image/jpeg', data: imageBase64 } });

  const contents = [...normalizedHistory, { role: 'user', parts }];
  const deadline = createDeadlineController(timeoutMs, signal);
  const tried = new Set();
  const attempts = [];

  try {
    const queue = await buildGeminiModelQueue({
      apiKey,
      preferredModel,
      preference,
      fastChat,
      signal: deadline.signal,
    });

    while (queue.length > 0 && attempts.length < maxAttempts) {
      if (deadline.wasCancelled()) {
        return { ok: false, aborted: true, error: 'تم إلغاء الطلب.' };
      }
      if (deadline.wasTimedOut()) {
        return {
          ok: false,
          timedOut: true,
          error: 'انتهت المهلة الزمنية (20 ثانية) — حاول مرة أخرى أو تحقق من سرعة الإنترنت.',
        };
      }

      const model = queue.shift();
      if (!model || tried.has(model)) continue;
      tried.add(model);

      const url = getGeminiUrl(model);
      const reqBody = {
        contents,
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
        },
      };
      if (useSystemInstruction && prompt) {
        reqBody.systemInstruction = { parts: [{ text: prompt }] };
      }

      let res;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify(reqBody),
          signal: deadline.signal,
        });
      } catch (netErr) {
        if (deadline.wasCancelled()) {
          return { ok: false, aborted: true, model, error: 'تم إلغاء الطلب.' };
        }
        if (deadline.wasTimedOut()) {
          return {
            ok: false,
            timedOut: true,
            model,
            error: 'انتهت المهلة الزمنية (20 ثانية) — حاول مرة أخرى أو تحقق من سرعة الإنترنت.',
          };
        }
        return {
          ok: false,
          model,
          error: `تعذر الاتصال بالنموذج (${model}): ${netErr.message}`,
        };
      }

      if (res.ok) {
        const data = await res.json();
        const txt = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        if (!txt) {
          return {
            ok: false,
            model,
            error: `النموذج (${model}) لم يُرجع بيانات قابلة للقراءة.`,
          };
        }
        const cleaned = txt.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
        let parsed;
        try {
          parsed = JSON.parse(cleaned);
        } catch (parseErr) {
          return {
            ok: false,
            model,
            error: `النموذج (${model}) أرجع صيغة JSON غير مكتملة: ${parseErr.message}`,
          };
        }
        setActiveGeminiModel(model);
        return { ok: true, model, data: parsed };
      }

      const rawErr = await res.text();
      const googleMessage = extractGoogleErrorMessage(rawErr);
      attempts.push({ model, status: res.status, message: googleMessage });

      // Silently switch to the single emergency fallback on 404, 429, or 503
      if (!RETRYABLE_HTTP_STATUSES.has(res.status)) {
        return {
          ok: false,
          model,
          status: res.status,
          error: `النموذج المستخدم: ${model} (HTTP ${res.status})\n${googleMessage}`,
        };
      }
    }

    const lastAttempt = attempts[attempts.length - 1];
    const details = attempts.map((a) => `• ${a.model} [${a.status}]: ${a.message}`).join('\n');
    return {
      ok: false,
      model: lastAttempt?.model || GEMINI_FALLBACK_MODELS[0],
      status: lastAttempt?.status || 404,
      error: `تعذر الحصول على رد من Gemini:\n${details}`,
    };
  } finally {
    deadline.cleanup();
  }
}

/**
 * Normalizes conversation history into clean alternating text-only Gemini turns (up to 15 messages).
 * Ensures the sequence starts with 'user' and never sends duplicate consecutive roles.
 */
function normalizeAgentHistory(history = [], maxMessages = 15) {
  if (!Array.isArray(history)) return [];
  const raw = history
    .filter((m) => m && typeof m.text === 'string' && m.text.trim())
    .slice(-maxMessages)
    .map((m) => ({
      role: m.role === 'model' || m.role === 'assistant' ? 'model' : 'user',
      text: m.text.trim().slice(0, 700),
    }));

  // Gemini REST multiturn contents should start with a 'user' message
  while (raw.length > 0 && raw[0].role !== 'user') {
    raw.shift();
  }

  const merged = [];
  for (const item of raw) {
    const prev = merged[merged.length - 1];
    if (prev && prev.role === item.role) {
      prev.parts[0].text = `${prev.parts[0].text}\n${item.text}`.slice(0, 1200);
    } else {
      merged.push({
        role: item.role,
        parts: [{ text: item.text }],
      });
    }
  }
  return merged;
}

/**
 * Gemini Function Calling / Tools Agent Loop (v1.9.0).
 * Preserves pinned models (gemini-3.5-flash-lite + fallback gemini-3.8-flash),
 * executes up to `maxToolSteps` (default 2) tool-call rounds locally on IndexedDB,
 * preserves thoughtSignature/model content verbatim across turns, and ignores internal thought parts.
 */
export async function runGeminiAgentWithTools({
  systemInstruction = '',
  history = [],
  userMessage = '',
  images = [],
  tools = [],
  executeTool = async () => ({ ok: false, error: 'أداة غير معرفة' }),
  settings = {},
  preferredModel = '',
  fastChat = true,
  timeoutMs = 25000,
  maxAttempts = MAX_FALLBACK_ATTEMPTS,
  maxToolSteps = 2,
  onStatus = null,
  signal = null,
}) {
  const apiKey = String(settings.geminiApiKey || '').trim();
  const mode = settings.aiMode || 'auto';
  const preference = normalizeModelPreference(settings.aiModelPreference);
  const hasKey = apiKey.length > 10;

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { ok: false, offline: true, networkError: true, error: 'أنت غير متصل بالإنترنت حالياً.' };
  }
  if (mode === 'local') {
    return { ok: false, localMode: true, error: 'تم ضبط التطبيق على الوضع المحلي.' };
  }
  if (!hasKey) {
    return {
      ok: false,
      needsKey: true,
      error: 'أضف مفتاح Gemini API في صفحة الإعدادات لتفعيل المساعد الذكي.',
    };
  }

  const baseHistory = normalizeAgentHistory(history, 15);
  const msgText = String(userMessage || '').trim();
  const imageParts = Array.isArray(images)
    ? images
        .filter((img) => img && typeof img.data === 'string' && img.data.trim().length > 0)
        .slice(0, 4)
        .map((img) => ({
          inlineData: {
            mimeType: typeof img.mimeType === 'string' && img.mimeType.trim() ? img.mimeType.trim() : 'image/jpeg',
            data: img.data.trim(),
          },
        }))
    : [];

  if (!msgText && imageParts.length === 0) {
    return { ok: false, error: 'اكتب سؤالك أو طلبك أولاً.' };
  }

  // Build active user turn parts (keeps inlineData for the full active Function Calling loop only)
  const contents = [...baseHistory];
  if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
    const prevText = contents[contents.length - 1].parts?.[0]?.text || '';
    const mergedText = prevText && msgText ? `${prevText}\n${msgText}` : (prevText || msgText);
    const mergedParts = [...imageParts, ...(mergedText ? [{ text: mergedText }] : [])];
    contents[contents.length - 1] = {
      role: 'user',
      parts: mergedParts,
    };
  } else {
    contents.push({
      role: 'user',
      parts: [...imageParts, ...(msgText ? [{ text: msgText }] : [])],
    });
  }

  const deadline = createDeadlineController(timeoutMs, signal);
  const hasTools = Array.isArray(tools) && tools.length > 0;
  const triedModels = new Set();
  const attempts = [];
  let toolsUsedCount = 0;

  try {
    const queue = await buildGeminiModelQueue({
      apiKey,
      preferredModel,
      preference,
      fastChat,
      signal: deadline.signal,
    });

    let activeModel = '';
    while ((activeModel || queue.length > 0) && attempts.length < maxAttempts + maxToolSteps) {
      if (!activeModel) {
        while (queue.length > 0) {
          const candidate = queue.shift();
          if (candidate && !triedModels.has(candidate)) {
            activeModel = candidate;
            triedModels.add(candidate);
            break;
          }
        }
        if (!activeModel) break;
      }

      const conversation = contents.map((turn) => ({
        ...turn,
        parts: Array.isArray(turn.parts) ? turn.parts.map((p) => ({ ...p })) : [],
      }));
      let toolStepsTaken = 0;
      let modelFailedRetryable = false;

      // Up to maxToolSteps rounds of tool calls + 1 final synthesis turn
      for (let round = 0; round <= maxToolSteps; round++) {
        if (deadline.wasCancelled()) {
          return { ok: false, aborted: true, error: 'تم إلغاء الطلب.' };
        }
        if (deadline.wasTimedOut()) {
          return {
            ok: false,
            timedOut: true,
            model: activeModel,
            error: 'انتهت المهلة الزمنية — تحقق من سرعة الإنترنت وحاول مرة أخرى.',
          };
        }

        const allowToolsThisRound = hasTools && round < maxToolSteps;
        const reqBody = {
          contents: conversation,
          generationConfig: {
            temperature: 0.15,
          },
        };
        if (systemInstruction) {
          reqBody.systemInstruction = { parts: [{ text: systemInstruction }] };
        }
        if (hasTools) {
          reqBody.tools = [{ functionDeclarations: tools }];
          reqBody.toolConfig = {
            functionCallingConfig: {
              mode: allowToolsThisRound ? 'AUTO' : 'NONE',
            },
          };
        }

        let res;
        try {
          res = await fetch(getGeminiUrl(activeModel), {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': apiKey,
            },
            body: JSON.stringify(reqBody),
            signal: deadline.signal,
          });
        } catch (netErr) {
          if (deadline.wasCancelled()) {
            return { ok: false, aborted: true, model: activeModel, error: 'تم إلغاء الطلب.' };
          }
          if (deadline.wasTimedOut()) {
            return {
              ok: false,
              timedOut: true,
              networkError: true,
              model: activeModel,
              error: 'انتهت المهلة الزمنية — حاول مرة أخرى.',
            };
          }
          return {
            ok: false,
            networkError: true,
            model: activeModel,
            error: `تعذر الاتصال بالنموذج (${activeModel}): ${netErr.message}`,
          };
        }

        if (!res.ok) {
          const rawErr = await res.text();
          const googleMessage = extractGoogleErrorMessage(rawErr);
          attempts.push({ model: activeModel, status: res.status, message: googleMessage });
          if (RETRYABLE_HTTP_STATUSES.has(res.status) && queue.length > 0) {
            activeModel = '';
            modelFailedRetryable = true;
            break;
          }
          return {
            ok: false,
            model: activeModel,
            status: res.status,
            error: `النموذج المستخدم: ${activeModel} (HTTP ${res.status})\n${googleMessage}`,
          };
        }

        let data;
        try {
          data = await res.json();
        } catch (jsonErr) {
          return {
            ok: false,
            model: activeModel,
            error: `استجابة غير صالحة من النموذج (${activeModel}): ${jsonErr?.message || 'JSON parse error'}`,
          };
        }
        const candidateContent = data?.candidates?.[0]?.content;
        const parts = Array.isArray(candidateContent?.parts) ? candidateContent.parts : [];
        const functionCalls = parts
          .filter((p) => p && p.functionCall && typeof p.functionCall.name === 'string')
          .map((p) => p.functionCall);

        if (functionCalls.length > 0 && allowToolsThisRound) {
          toolStepsTaken += 1;
          toolsUsedCount += functionCalls.length;
          if (typeof onStatus === 'function') {
            try {
              onStatus('جاري البحث في البيانات...');
            } catch {
              // ignore status callback errors so chat flow never crashes
            }
          }

          // Preserve exact model turn (including thoughtSignature if returned by Gemini 3.x)
          conversation.push({
            role: 'model',
            parts,
          });

          const responseParts = [];
          for (const call of functionCalls) {
            let toolOutput;
            try {
              const safeToolArgs =
                call.args && typeof call.args === 'object' && !Array.isArray(call.args) ? call.args : {};
              if (typeof executeTool === 'function') {
                toolOutput = await executeTool(call.name, safeToolArgs);
              } else {
                toolOutput = { ok: false, error: 'أداة غير معرفة' };
              }
            } catch (toolErr) {
              toolOutput = { ok: false, error: toolErr?.message || 'تعذر تنفيذ الأداة المحلية.' };
            }
            const wrapped =
              toolOutput && typeof toolOutput === 'object' && !Array.isArray(toolOutput)
                ? toolOutput
                : { value: toolOutput };
            const fnResp = {
              name: call.name,
              response: { result: wrapped },
            };
            if (call.id) fnResp.id = call.id;
            responseParts.push({ functionResponse: fnResp });
          }

          conversation.push({
            role: 'user',
            parts: responseParts,
          });
          continue;
        }

        // Extract visible text (skip internal thought parts)
        const textOut = parts
          .filter((p) => p && typeof p.text === 'string' && !p.thought)
          .map((p) => p.text)
          .join('')
          .trim();

        setActiveGeminiModel(activeModel);
        return {
          ok: true,
          model: activeModel,
          text: textOut,
          toolSteps: toolStepsTaken,
          toolsUsed: toolsUsedCount,
        };
      }

      if (!modelFailedRetryable) {
        break;
      }
    }

    const lastAttempt = attempts[attempts.length - 1];
    const details = attempts.map((a) => `• ${a.model} [${a.status}]: ${a.message}`).join('\n');
    return {
      ok: false,
      model: lastAttempt?.model || GEMINI_PRIMARY_MODEL,
      status: lastAttempt?.status || 503,
      error: details || 'تعذر الحصول على رد من Gemini.',
    };
  } finally {
    deadline.cleanup();
  }
}
