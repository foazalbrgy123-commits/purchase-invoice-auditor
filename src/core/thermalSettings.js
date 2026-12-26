// Local thermal & print design preferences persisted in localStorage
export const THERMAL_SETTINGS_KEY = 'pia_thermal_print_settings';

export const THERMAL_PAPER_SIZES = ['80', '58', 'a4'];
export const THERMAL_TEMPLATES = ['classic', 'compact', 'dashed'];
export const THERMAL_BORDER_STYLES = ['sharp', 'rounded'];
export const THERMAL_LOGO_POSITIONS = ['top', 'side'];
export const THERMAL_FONT_SIZES = [18, 20, 22];
export const THERMAL_FONT_FAMILIES = ['Cairo', 'Tajawal', 'Tahoma', 'Arial'];
export const THERMAL_FONT_WEIGHTS = [600, 800];

export const DEFAULT_THERMAL_SETTINGS = Object.freeze({
  // أ) الورق والقالب الحراري
  paperSize: '80', // '80' (576px / 72mm) | '58' (384px / 48mm) | 'a4' (794px / 210mm)
  templateStyle: 'classic', // 'classic' | 'compact' | 'dashed'
  borderStyle: 'rounded', // 'sharp' | 'rounded' (12px commercial boxes by default)
  rowSpacing: 8, // px vertical padding inside table item rows (2..18)
  headerSpacing: 10, // px bottom padding / gap below header (2..24)

  // ب) الرأس والشعار
  logoBase64: '', // Base64 data URL (resized & grayscale-ready for 1-bit monochrome print)
  logoPosition: 'top', // 'top' (أعلى الوسط) | 'side' (بجانب البيانات)
  shopName: 'تموينات التعاون للمواد الغذائية والبهارات',
  showShopName: true,
  address: 'جولة مصعب',
  showAddress: true,
  phones: '772258489',
  showPhones: true,

  // ج) الخطوط والمقاسات
  fontFamily: 'Cairo', // Cairo | Tajawal | Tahoma | Arial
  fontWeight: 800, // 600 (متوسط) | 800 (عريض)
  brandFontSize: 24, // px at 80mm reference (16..34)
  fontSize: 20, // px table/items reference size (14..28, presets 18/20/22)
  lineHeight: 1.45, // unitless (1.15..2.0)

  // د) عرض البيانات والتذييل
  showTime: true,
  showDate: true,
  showSignature: false,
  footerNote: 'البضاعة المباعة لا ترد ولا تستبدل بعد خروجها من المحل.',
});

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function asBool(val, fallback) {
  if (typeof val === 'boolean') return val;
  if (val === 'true' || val === 1) return true;
  if (val === 'false' || val === 0) return false;
  return fallback;
}

export function normalizeThermalSettings(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};

  const paperRaw = String(src.paperSize ?? DEFAULT_THERMAL_SETTINGS.paperSize).toLowerCase();
  const paperSize = THERMAL_PAPER_SIZES.includes(paperRaw)
    ? paperRaw
    : DEFAULT_THERMAL_SETTINGS.paperSize;

  const templateStyle = THERMAL_TEMPLATES.includes(src.templateStyle)
    ? src.templateStyle
    : DEFAULT_THERMAL_SETTINGS.templateStyle;

  const borderStyle = THERMAL_BORDER_STYLES.includes(src.borderStyle)
    ? src.borderStyle
    : DEFAULT_THERMAL_SETTINGS.borderStyle;

  const logoPosition = THERMAL_LOGO_POSITIONS.includes(src.logoPosition)
    ? src.logoPosition
    : DEFAULT_THERMAL_SETTINGS.logoPosition;

  const rowSpacing = Math.round(
    clampNum(src.rowSpacing, 2, 18, DEFAULT_THERMAL_SETTINGS.rowSpacing)
  );
  const headerSpacing = Math.round(
    clampNum(src.headerSpacing, 2, 24, DEFAULT_THERMAL_SETTINGS.headerSpacing)
  );

  const fontFamily = THERMAL_FONT_FAMILIES.includes(src.fontFamily)
    ? src.fontFamily
    : DEFAULT_THERMAL_SETTINGS.fontFamily;

  const parsedWeight = Number(src.fontWeight);
  const fontWeight = THERMAL_FONT_WEIGHTS.includes(parsedWeight)
    ? parsedWeight
    : DEFAULT_THERMAL_SETTINGS.fontWeight;

  const fontSize = Math.round(
    clampNum(src.fontSize, 14, 28, DEFAULT_THERMAL_SETTINGS.fontSize)
  );
  const brandFontSize = Math.round(
    clampNum(src.brandFontSize, 16, 36, DEFAULT_THERMAL_SETTINGS.brandFontSize)
  );
  const lineHeight = Number(
    clampNum(src.lineHeight, 1.15, 2.0, DEFAULT_THERMAL_SETTINGS.lineHeight).toFixed(2)
  );

  const logoBase64 =
    typeof src.logoBase64 === 'string' && src.logoBase64.startsWith('data:image/')
      ? src.logoBase64
      : '';

  const shopName =
    typeof src.shopName === 'string' ? src.shopName : DEFAULT_THERMAL_SETTINGS.shopName;
  const address =
    typeof src.address === 'string' ? src.address : DEFAULT_THERMAL_SETTINGS.address;
  const phones =
    typeof src.phones === 'string' ? src.phones : DEFAULT_THERMAL_SETTINGS.phones;
  const footerNote =
    typeof src.footerNote === 'string' ? src.footerNote : DEFAULT_THERMAL_SETTINGS.footerNote;

  return {
    paperSize,
    templateStyle,
    borderStyle,
    rowSpacing,
    headerSpacing,
    logoBase64,
    logoPosition,
    shopName,
    showShopName: asBool(src.showShopName, DEFAULT_THERMAL_SETTINGS.showShopName),
    address,
    showAddress: asBool(src.showAddress, DEFAULT_THERMAL_SETTINGS.showAddress),
    phones,
    showPhones: asBool(src.showPhones, DEFAULT_THERMAL_SETTINGS.showPhones),
    fontFamily,
    fontWeight,
    brandFontSize,
    fontSize,
    lineHeight,
    showTime: asBool(src.showTime, DEFAULT_THERMAL_SETTINGS.showTime),
    showDate: asBool(src.showDate, DEFAULT_THERMAL_SETTINGS.showDate),
    showSignature: asBool(src.showSignature, DEFAULT_THERMAL_SETTINGS.showSignature),
    footerNote,
  };
}

export function getThermalSettings() {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_THERMAL_SETTINGS };
    const raw = localStorage.getItem(THERMAL_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_THERMAL_SETTINGS };
    return normalizeThermalSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_THERMAL_SETTINGS };
  }
}

export function saveThermalSettings(patch = {}, { replace = false } = {}) {
  const next = normalizeThermalSettings(replace ? patch : { ...getThermalSettings(), ...patch });
  let persisted = true;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(THERMAL_SETTINGS_KEY, JSON.stringify(next));
    }
  } catch {
    persisted = false;
  }
  return persisted ? next : next;
}

export function trySaveThermalSettings(fullOrPatch = {}, { replace = false } = {}) {
  const next = normalizeThermalSettings(
    replace ? fullOrPatch : { ...getThermalSettings(), ...fullOrPatch }
  );
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(THERMAL_SETTINGS_KEY, JSON.stringify(next));
    }
    return { ok: true, settings: next };
  } catch (err) {
    return { ok: false, settings: next, error: err };
  }
}

export function resetThermalSettings() {
  const defaults = { ...DEFAULT_THERMAL_SETTINGS };
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(THERMAL_SETTINGS_KEY, JSON.stringify(defaults));
    }
  } catch {
    // ignore storage errors
  }
  return defaults;
}

export function getThermalFontStack(fontFamily = 'Cairo') {
  switch (fontFamily) {
    case 'Tajawal':
      return "'Tajawal',Tahoma,Arial,sans-serif";
    case 'Tahoma':
      return "Tahoma,'Cairo',Arial,sans-serif";
    case 'Arial':
      return "Arial,Tahoma,'Cairo',sans-serif";
    case 'Cairo':
    default:
      return "'Cairo',Tahoma,Arial,sans-serif";
  }
}

/**
 * Computes exact proportional sizes and template tokens for the receipt template
 * based on paper width (80mm => 576px / 72mm, 58mm => 384px / 48mm, A4 => 794px / 210mm),
 * template style (classic | compact | dashed), border style (sharp | rounded), and typography preferences.
 */
export function getThermalMetrics(prefsRaw) {
  const prefs = normalizeThermalSettings(prefsRaw);
  const is58 = prefs.paperSize === '58';
  const isA4 = prefs.paperSize === 'a4';
  const widthPx = is58 ? 384 : isA4 ? 794 : 576;
  const pageWidthMm = is58 ? 48 : isA4 ? 210 : 72;
  const scale = is58 ? 384 / 576 : isA4 ? 1.12 : 1;

  const isCompact = prefs.templateStyle === 'compact';
  const isDashed = prefs.templateStyle === 'dashed';
  const isRounded = prefs.borderStyle === 'rounded';

  const px = (baseVal, minVal = 10) => Math.max(minVal, Math.round(baseVal * scale));
  const base = prefs.fontSize; // 20 default at 80mm

  // Base 80mm reference hierarchy
  const base80 = {
    brand: prefs.brandFontSize, // default 24
    title: Math.round(base * 1.4), // 25 | 28 | 31
    meta: Math.max(13, base - 2), // 16 | 18 | 20
    table: Math.max(13, base - 2), // 16 | 18 | 20 (fits 5-col table crisply)
    itemFlag: Math.max(12, base - 4), // 14 | 16 | 18
    totals: base, // 18 | 20 | 22
    grandTotal: Math.round(base * 1.2), // 22 | 24 | 26
    auditDiff: Math.max(13, base - 2), // 16 | 18 | 20
    status: Math.round(base * 1.05), // 19 | 21 | 23
    alertTitle: Math.max(14, base - 2), // 16 | 18 | 20
    alertLine: Math.max(12, base - 3), // 15 | 17 | 19
    footer: Math.max(13, Math.round(base * 0.8)), // 14 | 16 | 18
  };

  // Compact template reduces vertical spacing slightly while preserving user stepper adjustment
  const effectiveRowGap = isCompact ? Math.max(2, prefs.rowSpacing - 3) : prefs.rowSpacing;
  const effectiveHeaderGap = isCompact
    ? Math.max(2, prefs.headerSpacing - 4)
    : prefs.headerSpacing;

  const lineHeight = isCompact ? Math.max(1.15, Number((prefs.lineHeight - 0.12).toFixed(2))) : prefs.lineHeight;

  const borderThick = is58 ? 1.5 : 2;
  const borderHeader = is58 ? 1 : 1.5;
  const ruleStyle = isDashed ? 'dashed' : 'solid';
  const vSepStyle = isCompact
    ? 'border-left:1px dotted #000000;'
    : isDashed
      ? 'border-left:1px dashed #000000;'
      : 'border-left:1px solid #000000;';
  const rowSepStyle = isDashed
    ? '1px dashed #000000'
    : isCompact
      ? '1px solid #000000'
      : '1px dashed #000000';
  const radius = isRounded ? (is58 ? 6 : 10) : 0;
  const boxRadius = isRounded ? (is58 ? 6 : 8) : 0;

  return {
    prefs,
    is58,
    isA4,
    isCompact,
    isDashed,
    isRounded,
    widthPx,
    pageWidthMm,
    fontWeight: prefs.fontWeight,
    fontFamily: prefs.fontFamily,
    fontStack: getThermalFontStack(prefs.fontFamily),
    lineHeight,
    base80,
    sizes: {
      brand: px(base80.brand, 14),
      title: px(base80.title, 16),
      meta: px(base80.meta, 11),
      table: px(base80.table, 11),
      itemFlag: px(base80.itemFlag, 10),
      totals: px(base80.totals, 12),
      grandTotal: px(base80.grandTotal, 14),
      auditDiff: px(base80.auditDiff, 11),
      status: px(base80.status, 13),
      alertTitle: px(base80.alertTitle, 11),
      alertLine: px(base80.alertLine, 10),
      footer: px(base80.footer, 10),
    },
    padOuter: isA4 ? 22 : is58 ? 4 : 6,
    padCellY: px(effectiveRowGap, 2),
    padCellBottom: px(effectiveRowGap + 1, 3),
    padCellX: px(isCompact ? 3 : 4, 2),
    padMetaY: px(isCompact ? 5 : 8, 4),
    padMetaX: px(4, 3),
    headerPadBottom: px(effectiveHeaderGap, 2),
    borderThick,
    borderHeader,
    ruleStyle,
    vSepStyle,
    rowSepStyle,
    radius,
    boxRadius,
    logoMaxPx: is58 ? 72 : isA4 ? 115 : prefs.logoPosition === 'side' ? 84 : 112,
  };
}

/**
 * Compresses & grayscales an uploaded logo image file to a compact Base64 PNG/JPEG data URL
 * so it fits comfortably inside localStorage and converts cleanly under 1-bit monochrome print.
 */
export async function compressLogoToBase64(file, { maxWidth = 260, maxHeight = 140 } = {}) {
  if (!file) throw new Error('لم يتم اختيار صورة للشعار.');
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('تعذر قراءة ملف الصورة.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('ملف الصورة غير صالح.'));
    el.src = dataUrl;
  });

  let w = img.naturalWidth || img.width || maxWidth;
  let h = img.naturalHeight || img.height || maxHeight;
  const ratio = Math.min(1, maxWidth / w, maxHeight / h);
  w = Math.max(16, Math.round(w * ratio));
  h = Math.max(16, Math.round(h * ratio));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);

  // Convert to high-contrast grayscale so print threshold stays razor sharp and file stays tiny
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const crisp = lum < 210 ? Math.max(0, Math.round((lum - 20) * 0.9)) : 255;
    d[i] = crisp;
    d[i + 1] = crisp;
    d[i + 2] = crisp;
    d[i + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);

  return canvas.toDataURL('image/png');
}

export function buildSampleThermalInvoice(settings = {}) {
  return {
    supplierName: 'شركة الروضة للمواد الغذائية',
    invoiceNumber: 'INV-2026-1001',
    date: '2026-12-25',
    currency: settings.defaultCurrency || 'YER',
    discount: 0,
    taxRate: 0,
    statedTotal: 25300,
    items: [
      { name: 'أرز بسمتي 10 كجم', unit: 'كيس', qty: 2, unitPrice: 9400, lineTotal: 18800 },
      { name: 'شاي أسود 500 جم', unit: 'علبة', qty: 2, unitPrice: 2050, lineTotal: 4100 },
      { name: 'زيت طبخ 1 لتر', unit: 'دبة', qty: 1, unitPrice: 2400, lineTotal: 2400 },
    ],
    audit: {
      score: 100,
      status: 'verified',
      computedSubtotal: 25300,
      computedTax: 0,
      computedTotal: 25300,
      totalDiff: 0,
      lineResults: [{}, {}, {}],
      issues: [],
    },
  };
}

export function buildSampleSalesReceipt(settings = {}) {
  return {
    invoiceNumber: 'S-2026-014',
    date: '2026-12-26',
    customerName: 'أحمد محمد علي',
    paymentType: 'credit',
    previousBalance: 10000,
    currency: settings.defaultCurrency || 'YER',
    subtotal: 6900,
    discount: 0,
    total: 6900,
    items: [
      { name: 'زيت الجبل 1 لتر', unit: 'حبة', qty: 2, unitPrice: 2000 },
      { name: 'شاي أسود 500 جم', unit: 'علبة', qty: 1, unitPrice: 1700 },
      { name: 'سكر أبيض 2 كجم', unit: 'كيس', qty: 1, unitPrice: 1200 },
    ],
  };
}
