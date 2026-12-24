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

export function roundMoney(val, decimals = 2) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** decimals;
  return Math.round((n + Number.EPSILON) * f) / f;
}

export function toNumber(val, fallback = 0) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : fallback;
  const normalized = String(val ?? '')
    // Convert Arabic-Indic digits ٠-٩ to 0-9
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[٫,]/g, (ch) => (ch === '٫' ? '.' : ''))
    .replace(/[^0-9.\-]/g, '');
  const n = parseFloat(normalized);
  return Number.isFinite(n) ? n : fallback;
}

export function formatMoney(val, currencyCode = 'YER', { showSymbol = true, signed = false } = {}) {
  const cur = CURRENCIES[currencyCode] || CURRENCIES.YER;
  const num = Number(val) || 0;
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
  const num = Number(val) || 0;
  const formatted = num.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: Math.max(cur.decimals, 2),
  });
  return `${formatted} ${cur.symbol}`;
}

export function formatDateArabic(isoDate) {
  if (!isoDate) return '—';
  const d = new Date(`${isoDate.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString('ar-YE', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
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
    .replace(/\s+/g, ' ')
    .trim();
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

export function exportInvoicesCSV(invoices) {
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
  const csvEsc = (v) => `"${String(v ?? '').replaceAll('"', '""')}"`;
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
  const csv = '\uFEFF' + [headers.map(csvEsc).join(','), ...rows].join('\r\n');
  downloadFile(csv, `تقرير-فواتير-المشتريات-${todayISO()}.csv`, 'text/csv;charset=utf-8;');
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
