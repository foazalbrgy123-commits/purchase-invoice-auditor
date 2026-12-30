// Shared utilities: formatting, Arabic search normalization, image compression, export

export const CURRENCIES = {
  YER: { code: 'YER', symbol: 'ر.ي', name: 'ريال يمني', decimals: 0 },
  SAR: { code: 'SAR', symbol: 'ر.س', name: 'ريال سعودي', decimals: 2 },
  USD: { code: 'USD', symbol: '$', name: 'دولار أمريكي', decimals: 2 },
  AED: { code: 'AED', symbol: 'د.إ', name: 'درهم إماراتي', decimals: 2 },
};

export function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Neutralizes spreadsheet formula injection: a *text* cell whose first
 * character is =, +, -, @, tab or CR is prefixed with an apostrophe so
 * Excel/Sheets render it as text instead of evaluating it. Real numbers
 * pass through untouched (a numeric -5 stays numeric).
 */
export function escapeSpreadsheetCell(value) {
  if (typeof value !== 'string') return value;
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/**
 * Returns the URL only when it is safe to put in an <img src>: an inline
 * data:image/... URL or an https:// URL. Anything else (javascript:,
 * data:text/html, http:, protocol-relative, quote breakouts) yields ''.
 */
export function safeImageUrl(raw) {
  const url = String(raw ?? '').trim();
  if (!url || /[\s"'<>]/.test(url)) return '';
  if (/^data:image\/(png|jpe?g|gif|webp|bmp|svg\+xml);/i.test(url)) return url;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? url : '';
  } catch {
    return '';
  }
}

export function roundMoney(val, decimals = 2) {
  const n = typeof val === 'string' ? toNumber(val, NaN) : Number(val);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** decimals;
  // Symmetric for negatives: round the magnitude, then re-apply the sign,
  // so roundMoney(-1.005) === -roundMoney(1.005). The tiny relative nudge
  // only repairs binary floating-point representation error (1.005*100).
  const magnitude = Math.round(Math.abs(n) * f * (1 + 1e-12)) / f;
  return n < 0 ? -magnitude : magnitude;
}

/** Converts Arabic-Indic (٠-٩) and Persian/Extended Arabic-Indic (۰-۹) digits to ASCII. */
export function normalizeDigits(val) {
  return String(val ?? '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
}

/**
 * Strict-but-tolerant numeric parsing.
 * - '12,50' -> 12.5 (comma decimal), '1,234.56' -> 1234.56 (comma thousands),
 *   '1.234,56' -> 1234.56 (European), '1e3' -> 1000.
 * - A single comma followed by exactly 3 digits is a thousands separator
 *   ('1,610' -> 1610, the Yemeni thermal-receipt convention), while a single
 *   dot is always decimal here ('12.280' -> 12.28). Money-context thousands
 *   dots are handled by parseMoneyForCurrency in ai.js, not here.
 * - Arabic-Indic/Persian digits and the Arabic decimal separator (٫) work.
 * - Non-numeric input returns `fallback` (pass null to detect invalid input).
 */
export function toNumber(val, fallback = 0) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : fallback;
  if (val === null || val === undefined || typeof val === 'boolean') return fallback;
  const cleaned = normalizeDigits(val)
    .replace(/٫/g, '.')
    .replace(/٬/g, ',')
    .replace(/[\s_]/g, '')
    .trim();
  if (!cleaned) return fallback;
  const tokenMatch = cleaned.match(/[+-]?(?:\d[\d.,]*|\.\d+)(?:[eE][+-]?\d+)?/);
  if (!tokenMatch) return fallback;
  let token = tokenMatch[0];
  // Reject strings that are mostly not a number (e.g. 'abc', '12a34' is kept
  // lenient for pasted amounts with a currency suffix, but a leading letter
  // before any digit means it is not a numeric field).
  if (!/^[+-]?[\d.]/.test(cleaned) && !/^[$€£]/.test(cleaned)) return fallback;

  let sign = 1;
  if (token.startsWith('-')) sign = -1;
  token = token.replace(/^[+-]/, '');

  let exponent = 0;
  const expMatch = token.match(/^([\d.,]+)[eE]([+-]?\d+)$/);
  if (expMatch) {
    token = expMatch[1];
    exponent = parseInt(expMatch[2], 10);
  }

  const hasDot = token.includes('.');
  const hasComma = token.includes(',');
  let normalized;
  if (hasDot && hasComma) {
    // Last separator is the decimal one; the other is thousands.
    const decimalSep = token.lastIndexOf('.') > token.lastIndexOf(',') ? '.' : ',';
    const thousandsSep = decimalSep === '.' ? ',' : '.';
    normalized = token.split(thousandsSep).join('').replace(decimalSep, '.');
    // Any remaining separators of the decimal kind are thousands too.
    const parts = normalized.split('.');
    normalized = parts.length > 2 ? parts.slice(0, -1).join('') + '.' + parts[parts.length - 1] : normalized;
  } else if (hasComma) {
    const parts = token.split(',');
    if (parts.length > 2) {
      // '1,234,567' thousands; '1,234,56' European thousands + decimal.
      normalized =
        parts[parts.length - 1].length === 3
          ? parts.join('')
          : parts.slice(0, -1).join('') + '.' + parts[parts.length - 1];
    } else if (parts[1].length === 3 && parts[0] !== '0' && parts[0].length <= 3) {
      normalized = parts.join(''); // thousands: 1,610 -> 1610
    } else {
      normalized = parts.join('.'); // decimal: 12,50 -> 12.5
    }
  } else if (hasDot) {
    const parts = token.split('.');
    if (parts.length > 2) {
      normalized =
        parts.slice(1).every((g) => g.length === 3)
          ? parts.join('')
          : parts.slice(0, -1).join('') + '.' + parts[parts.length - 1];
    } else {
      normalized = token; // pure decimal: 12.280 -> 12.28
    }
  } else {
    normalized = token;
  }

  const n = sign * parseFloat(normalized) * 10 ** exponent;
  return Number.isFinite(n) ? n : fallback;
}

export function formatMoney(val, currencyCode = 'YER', { showSymbol = true, signed = false } = {}) {
  const cur = CURRENCIES[currencyCode] || CURRENCIES.YER;
  // Unknown amounts (null/''/NaN/Infinity/non-numeric) render as '—',
  // never as a fabricated 0. Numeric strings are parsed via toNumber.
  const num = toNumber(val, NaN);
  if (!Number.isFinite(num)) return '—';
  const absFormatted = Math.abs(num).toLocaleString('en-US', {
    minimumFractionDigits: Math.abs(num % 1) > 0.004 ? Math.min(2, Math.max(cur.decimals, 2)) : 0,
    maximumFractionDigits: Math.max(cur.decimals, 2),
  });
  const sign = num < -0.004 ? '-' : signed && num > 0.004 ? '+' : '';
  const valuePart = `<span class="num" dir="ltr">${sign}${absFormatted}</span>`;
  return showSymbol ? `${valuePart} ${cur.symbol}` : valuePart;
}

export function formatInvoicesCount(n) {
  const count = Number(n) || 0;
  if (count === 0) return 'لا توجد فواتير';
  if (count === 1) return 'فاتورة واحدة';
  if (count === 2) return 'فاتورتان';
  if (count <= 10) return `${count} فواتير`;
  return `${count} فاتورة`;
}

export function toLatinDigits(value) {
  return String(value ?? '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
}

export function formatItemsCount(n) {
  const count = Math.max(0, Math.floor(Number(n) || 0));
  if (count === 0) return 'لا توجد أصناف';
  if (count === 1) return 'صنف واحد';
  if (count === 2) return 'صنفان';
  if (count <= 10) return `${count} أصناف`;
  return `${count} صنف`;
}

export function formatErrorsCount(n) {
  const count = Number(n) || 0;
  if (count === 0) return 'دون أخطاء';
  if (count === 1) return 'خطأ واحد';
  if (count === 2) return 'خطآن';
  if (count <= 10) return `${count} أخطاء`;
  return `${count} خطأ`;
}

export function formatMoneyPlain(val, currencyCode = 'YER') {
  const cur = CURRENCIES[currencyCode] || CURRENCIES.YER;
  const num = toNumber(val, NaN);
  if (!Number.isFinite(num)) return '—';
  const formatted = num.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: Math.max(cur.decimals, 2),
  });
  return `${formatted} ${cur.symbol}`;
}

export function formatDateArabic(isoDate) {
  if (!isoDate) return '—';
  const d = new Date(`${isoDate.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(d.getTime())) return toLatinDigits(isoDate);
  return toLatinDigits(
    d.toLocaleDateString('ar-YE-u-nu-latn', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      numberingSystem: 'latn',
    })
  );
}

export function todayISO() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function uid(prefix = 'inv') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Normalizes Arabic text for ultra-fast fuzzy search:
 * removes diacritics, tatweel, unifies alef/ya/ta marbuta, converts Arabic digits.
 */
export function normalizeArabic(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/\s+/g, ' ')
    .trim();
}

export const COMMON_UNITS = [
  'كرتون',
  'شدة',
  'كيس',
  'تنك',
  'دبة',
  'علبة',
  'حبة',
  'شنطة',
  'درزن',
  'باكت',
];

const UNIT_SYNONYM_MAP = {
  // حبة / قطعة
  حبه: 'حبه',
  حب: 'حبه',
  قطعه: 'حبه',
  قطع: 'حبه',
  وحده: 'حبه',
  واحده: 'حبه',
  مفرد: 'حبه',
  pcs: 'حبه',
  pc: 'حبه',
  piece: 'حبه',
  // كرتون / كرتونة
  كرتون: 'كرتون',
  كرتونه: 'كرتون',
  كراتين: 'كرتون',
  كر: 'كرتون',
  carton: 'كرتون',
  ctn: 'كرتون',
  // شدة / ربطة
  شده: 'شده',
  شد: 'شده',
  ربطه: 'شده',
  رابطه: 'شده',
  bundle: 'شده',
  // كيس
  كيس: 'كيس',
  اكياس: 'كيس',
  bag: 'كيس',
  // تنك / تنكة
  تنك: 'تنك',
  تنكه: 'تنك',
  تنكات: 'تنك',
  tin: 'تنك',
  // دبة / جالون
  دبه: 'دبه',
  دبات: 'دبه',
  جالون: 'دبه',
  غالون: 'دبه',
  gallon: 'دبه',
  // علبة / قارورة
  علبه: 'علبه',
  علب: 'علبه',
  قاروره: 'علبه',
  can: 'علبه',
  // شنطة
  شنطه: 'شنطه',
  شنط: 'شنطه',
  // درزن / دستة
  درزن: 'درزن',
  در: 'درزن',
  دسته: 'درزن',
  dozen: 'درزن',
  dz: 'درزن',
  // باكت / باكيت / عبوة
  باكت: 'باكت',
  باكيت: 'باكت',
  بكت: 'باكت',
  عبوه: 'باكت',
  pack: 'باكت',
  pkt: 'باكت',
};

/**
 * Normalizes unit names and unifies common synonyms (e.g. حبة/قطعة, كرتون/كرتونة, دبة/جالون)
 * so price comparisons never miss a match due to wording variations.
 */
export function normalizeUnit(unit) {
  const n = normalizeArabic(unit || 'حبة');
  if (!n) return 'حبه';
  return UNIT_SYNONYM_MAP[n] || n;
}

/**
 * Normalized Levenshtein similarity (0..1) for Arabic strings.
 * Handles 1-2 letter typos like "زيت الجبل الأخضر" vs "زيت الجبل الأخطر" (~93.8%).
 */
export function arabicSimilarity(rawA, rawB) {
  const a = normalizeArabic(rawA || '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const b = normalizeArabic(rawB || '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (!a || !b) return 0;
  if (a === b) return 1;

  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  const maxLen = Math.max(m, n);
  return maxLen === 0 ? 1 : (maxLen - dp[m][n]) / maxLen;
}

/**
 * Compresses & optionally enhances contrast of an uploaded invoice photo
 * for fast Android storage in IndexedDB and reduced mobile bandwidth to AI.
 */
export async function compressInvoiceImage(file, { maxDim = 1400, quality = 0.78, enhanceContrast = false } = {}) {
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('تعذر قراءة ملف الصورة'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('صيغة الصورة غير مدعومة'));
    el.src = dataUrl;
  });

  let { width, height } = img;
  if (width > maxDim || height > maxDim) {
    const ratio = Math.min(maxDim / width, maxDim / height);
    width = Math.round(width * ratio);
    height = Math.round(height * ratio);
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (enhanceContrast) {
    ctx.filter = 'contrast(1.22) brightness(1.04) saturate(0.2)';
  }
  ctx.drawImage(img, 0, 0, width, height);

  const compressedUrl = canvas.toDataURL('image/jpeg', quality);
  const base64 = compressedUrl.split(',')[1] || '';

  // Also create a small thumbnail for fast list/storage preview
  const thumbRatio = Math.min(360 / width, 360 / height, 1);
  const tCanvas = document.createElement('canvas');
  tCanvas.width = Math.max(1, Math.round(width * thumbRatio));
  tCanvas.height = Math.max(1, Math.round(height * thumbRatio));
  tCanvas.getContext('2d').drawImage(canvas, 0, 0, tCanvas.width, tCanvas.height);

  return {
    dataUrl: compressedUrl,
    thumbnailUrl: tCanvas.toDataURL('image/jpeg', 0.68),
    base64,
    mimeType: 'image/jpeg',
    width,
    height,
    bytes: Math.round((base64.length * 3) / 4),
  };
}

export function buildDisputeMessage(invoice, storeName = 'متجرنا') {
  const cur = invoice.currency || 'YER';
  const audit = invoice.audit || {};
  const lines = [];
  lines.push(`السلام عليكم ورحمة الله وبركاته،`);
  lines.push(`الأخوة في ${invoice.supplierName || 'المورد'} المحترمين،`);
  lines.push('');
  lines.push(
    `تمت مراجعة وتدقيق فاتورة المشتريات رقم (${invoice.invoiceNumber || 'بدون رقم'}) المؤرخة في ${invoice.date || todayISO()} من قِبل ${storeName}، وتبيّنت الملاحظات التالية:`
  );
  lines.push('');

  const issueLines = (audit.issues || []).filter((i) => i.severity === 'danger' || i.severity === 'warn');
  if (issueLines.length === 0) {
    lines.push('الفاتورة مطابقة حسابياً ولا توجد فروقات.');
  } else {
    issueLines.forEach((issue, idx) => {
      lines.push(`${idx + 1}. ${issue.title}: ${issue.detail}`);
    });
  }

  lines.push('');
  lines.push(`• إجمالي الفاتورة المسجل: ${formatMoneyPlain(invoice.statedTotal, cur)}`);
  lines.push(`• الإجمالي الصحيح بعد التدقيق: ${formatMoneyPlain(audit.computedTotal ?? invoice.statedTotal, cur)}`);
  if (Math.abs(audit.totalDiff || 0) > 0.01) {
    const dir = audit.totalDiff > 0 ? 'زيادة مسجلة على الفاتورة بمقدار' : 'نقص بمقدار';
    lines.push(`• صافي الفرق: ${dir} ${formatMoneyPlain(Math.abs(audit.totalDiff), cur)}`);
  }
  lines.push('');
  lines.push('نرجو التكرم بالمراجعة وتصحيح الفاتورة أو إصدار إشعار دائن بالفرق.');
  lines.push('شاكرين لكم حسن تعاونكم.');
  return lines.join('\n');
}

export function downloadFile(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function buildInvoicesCsv(invoices) {
  const headers = [
    'رقم الفاتورة',
    'المورد',
    'التاريخ',
    'العملة',
    'عدد البنود',
    'الإجمالي المسجل',
    'الإجمالي الصحيح',
    'الفرق',
    'درجة التدقيق',
    'الحالة',
    'عدد التنبيهات',
    'ملاحظات',
  ];
  const statusLabel = {
    verified: 'مطابقة',
    warning: 'تحتاج مراجعة',
    discrepancy: 'توجد فروقات',
  };
  const csvEsc = (v) =>
    `"${String(typeof v === 'string' ? escapeSpreadsheetCell(v) : (v ?? '')).replaceAll('"', '""')}"`;
  const rows = invoices.map((inv) => {
    const a = inv.audit || {};
    return [
      inv.invoiceNumber,
      inv.supplierName,
      inv.date,
      inv.currency || 'YER',
      (inv.items || []).length,
      inv.statedTotal,
      a.computedTotal ?? inv.statedTotal,
      a.totalDiff ?? 0,
      a.score ?? 100,
      statusLabel[a.status] || a.status || 'مطابقة',
      (a.issues || []).length,
      inv.notes || '',
    ]
      .map(csvEsc)
      .join(',');
  });
  // UTF-8 BOM guarantees proper Arabic rendering in Microsoft Excel & Google Sheets
  return '\uFEFF' + [headers.map(csvEsc).join(','), ...rows].join('\r\n');
}

export function exportInvoicesCSV(invoices) {
  downloadFile(buildInvoicesCsv(invoices), `تقرير-فواتير-المشتريات-${todayISO()}.csv`, 'text/csv;charset=utf-8;');
}

export async function copyToClipboard(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

export function formatBytes(bytes) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
