// Document Design & Thermal Print Settings persisted in localStorage (and mirrored to IndexedDB settings store)
export const THERMAL_SETTINGS_KEY = 'pia_thermal_print_settings';

export const THERMAL_PAPER_SIZES = ['80', '58', 'a4'];
export const ROLL_TEMPLATES = ['classic', 'compact', 'receipt'];
export const CELL_SHAPES = ['sharp', 'rounded', 'separated', 'separated-rounded'];
export const DOC_LAYOUTS = ['classic', 'cards', 'bar', 'formal', 'two-col', 'simple'];
export const PAGE_FRAMES = ['none', 'line', 'double', 'dashed', 'dotted', 'rounded'];
export const HEADER_MODELS = [
  'logo-side',
  'logo-top',
  'data-only',
  'logo-only',
  'logo-right',
  'logo-left',
  'logo-bottom',
];

export const DOC_FONT_OPTIONS = Object.freeze([
  { id: 'font-1', label: 'خط رقم 1', familyName: 'IBM Plex Sans Arabic', stack: "'IBM Plex Sans Arabic','Cairo',Tahoma,Arial,sans-serif", weightBoost: 0 },
  { id: 'font-2', label: 'خط رقم 2', familyName: 'Readex Pro', stack: "'Readex Pro','Cairo',Tahoma,Arial,sans-serif", weightBoost: 0 },
  { id: 'font-3', label: 'خط رقم 3', familyName: 'Noto Sans Arabic', stack: "'Noto Sans Arabic','Tajawal',Tahoma,Arial,sans-serif", weightBoost: 0 },
  { id: 'cairo', label: 'خط كايرو (Cairo)', familyName: 'Cairo', stack: "'Cairo',Tahoma,Arial,sans-serif", weightBoost: 0 },
  { id: 'tajawal', label: 'خط تجول (Tajawal)', familyName: 'Tajawal', stack: "'Tajawal',Tahoma,Arial,sans-serif", weightBoost: 0 },
  { id: 'almarai', label: 'خط المراعي (Almarai)', familyName: 'Almarai', stack: "'Almarai','Cairo',Tahoma,Arial,sans-serif", weightBoost: 0 },
  { id: 'noto-naskh', label: 'خط نوتو نسخ (Noto Naskh)', familyName: 'Noto Naskh Arabic', stack: "'Noto Naskh Arabic','Amiri',Tahoma,serif", weightBoost: 0 },
  { id: 'noto-bold', label: 'خط نوتو البارز (Noto Bold)', familyName: 'Noto Sans Arabic', stack: "'Noto Sans Arabic','Cairo',Tahoma,Arial,sans-serif", weightBoost: 800 },
  { id: 'amiri-bold', label: 'خط أميري عريض (Amiri Bold)', familyName: 'Amiri', stack: "'Amiri','Noto Naskh Arabic',Tahoma,serif", weightBoost: 700 },
]);

export const THERMAL_FONT_FAMILIES = DOC_FONT_OPTIONS.map((f) => f.id);
export const THERMAL_FONT_WEIGHTS = [600, 700, 800];

const LEGACY_FONT_MAP = {
  Cairo: 'cairo',
  Tajawal: 'tajawal',
  Tahoma: 'font-1',
  Arial: 'font-1',
};

const LEGACY_TEMPLATE_MAP = {
  classic: 'classic',
  compact: 'compact',
  dashed: 'receipt',
  receipt: 'receipt',
};

export const DEFAULT_THERMAL_SETTINGS = Object.freeze({
  // Paper width (576px default for 80mm thermal rolls)
  paperSize: '80', // '80' (576px / 72mm) | '58' (384px / 48mm) | 'a4' (794px / 210mm)

  // === 2. قسم: الطباعة الحرارية (البكرة) ===
  templateStyle: 'classic', // 'classic' | 'compact' | 'receipt'
  cellShape: 'separated-rounded', // 'sharp' | 'rounded' | 'separated' | 'separated-rounded'
  cellGap: 5.0, // الهامش بين الخلايا (0.0 .. 14.0)
  docLayout: 'two-col', // 'classic' | 'cards' | 'bar' | 'formal' | 'two-col' | 'simple'
  pageFrame: 'rounded', // 'none' | 'line' | 'double' | 'dashed' | 'dotted' | 'rounded'
  headerModel: 'data-only', // 'logo-side' | 'logo-top' | 'data-only' | 'logo-only' | 'logo-right' | 'logo-left' | 'logo-bottom'
  headerLineHeight: 1.6, // تباعد أسطر الرأس (1.0 .. 2.6)
  nameFontScale: 3.0, // حجم خط الاسم (1.0 .. 6.0) => 24px at 3.0
  contactFontScale: 4.0, // حجم خط العنوان والهاتف (1.0 .. 6.0) => 17px at 4.0
  showAddress: true, // إظهار العنوان (مفعّل افتراضياً)
  showPhones: false, // إظهار الهواتف (معطّل افتراضياً)
  showHeaderDivider: true, // خط فاصل تحت الرأس (مفعّل افتراضياً)
  headerBottomSpace: 5.0, // المسافة تحت الرأس (0.0 .. 24.0)
  rowSpacing: 1.5, // المسافة بين الصفوف (0.0 .. 12.0)
  signatureSpace: 0.0, // مساحة التوقيع (0.0 .. 40.0)
  bottomPaperMargin: 0.0, // هامش أسفل الورقة (0.0 .. 40.0)

  // === 3. قسم: الرأس والشعار ===
  logoBase64: '',
  shopName: 'تموينات التعاون للمواد الغذائية والبهارات',
  showShopName: true,
  address: 'العنوان: جولة مصعب هاتف: 772258489',
  phones: '772258489',

  // === 4. قسم: الخطوط ===
  bodyFont: 'font-1', // خط المتن (افتراضي: خط رقم 1)
  headerFont: 'font-1', // خط الترويسة (افتراضي: خط رقم 1)
  bodyFontScale: 2.0, // حجم الخط (1.0 .. 5.0) => 20px at 2.0
  lineHeight: 1.5, // المسافة بين السطور في نصوص وجداول المستند (1.0 .. 2.5)
  fontWeight: 800,

  // === 5. قسم: عرض البيانات ===
  showTime: false, // عرض الوقت في الطباعة (معطّل افتراضياً)
  showPrintDate: false, // عرض تاريخ الطباعة (معطّل افتراضياً)
  showDate: true, // تاريخ الفاتورة داخل صندوق البيانات
  showItemsInStatement: false, // عرض أصناف الفاتورة في البيان (معطّل افتراضياً)
  showBalanceInReceipt: true, // إضافة الرصيد المتبقي في السند (مفعّل افتراضياً)
  showTotalQty: true, // عرض إجمالي الكمية في الفاتورة عند الطباعة (مفعّل افتراضياً)
  fixedHeaderRows: 1, // عدد الصفوف الثابتة في رأس الفواتير (1 .. 4)

  // === 6. قسم: الكلمات الدلالية والنصوص ===
  labelCashTitle: 'فاتورة بيع نقد',
  labelCreditTitle: 'فاتورة بيع آجل',
  labelAuditTitle: 'سند تدقيق فاتورة مشتريات',
  labelCustomerPrefix: 'السيد /',
  labelCustomerSuffix: 'المحترم',
  labelBalance: 'الرصيد عليكم',
  labelCurrency: 'ر.ي',

  // === 7. قسم: التواقيع والختم والملاحظات ===
  footerNote: 'البضاعة المباعة لا ترد ولا تستبدل بعد خروجها من المحل.',
  showSignature: false,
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

function resolveFontId(rawVal, fallback = 'font-1') {
  if (!rawVal) return fallback;
  if (DOC_FONT_OPTIONS.some((f) => f.id === rawVal)) return rawVal;
  if (LEGACY_FONT_MAP[rawVal]) return LEGACY_FONT_MAP[rawVal];
  return fallback;
}

export function getDocFontMeta(fontId) {
  const id = resolveFontId(fontId, 'font-1');
  return DOC_FONT_OPTIONS.find((f) => f.id === id) || DOC_FONT_OPTIONS[0];
}

export function normalizeThermalSettings(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};

  const paperRaw = String(src.paperSize ?? DEFAULT_THERMAL_SETTINGS.paperSize).toLowerCase();
  const paperSize = THERMAL_PAPER_SIZES.includes(paperRaw)
    ? paperRaw
    : DEFAULT_THERMAL_SETTINGS.paperSize;

  const tplRaw = LEGACY_TEMPLATE_MAP[src.templateStyle] || src.templateStyle;
  const templateStyle = ROLL_TEMPLATES.includes(tplRaw)
    ? tplRaw
    : DEFAULT_THERMAL_SETTINGS.templateStyle;

  const cellShape = CELL_SHAPES.includes(src.cellShape)
    ? src.cellShape
    : DEFAULT_THERMAL_SETTINGS.cellShape;

  const docLayout = DOC_LAYOUTS.includes(src.docLayout)
    ? src.docLayout
    : DEFAULT_THERMAL_SETTINGS.docLayout;

  const pageFrame = PAGE_FRAMES.includes(src.pageFrame)
    ? src.pageFrame
    : DEFAULT_THERMAL_SETTINGS.pageFrame;

  const headerModel = HEADER_MODELS.includes(src.headerModel)
    ? src.headerModel
    : DEFAULT_THERMAL_SETTINGS.headerModel;

  const bodyFont = resolveFontId(
    src.bodyFont ?? src.fontFamily,
    DEFAULT_THERMAL_SETTINGS.bodyFont
  );
  const headerFont = resolveFontId(
    src.headerFont ?? src.fontFamily,
    DEFAULT_THERMAL_SETTINGS.headerFont
  );

  // Support legacy fontSize (14..28px) gracefully while prioritizing new bodyFontScale (1.0..5.0)
  let bodyFontScale = DEFAULT_THERMAL_SETTINGS.bodyFontScale;
  if (src.bodyFontScale !== undefined && src.bodyFontScale !== null && src.bodyFontScale !== '') {
    bodyFontScale = Number(clampNum(src.bodyFontScale, 1.0, 5.0, 2.0).toFixed(1));
  } else if (src.fontSize !== undefined && Number(src.fontSize) >= 12) {
    bodyFontScale = Number(clampNum((Number(src.fontSize) - 12) / 4, 1.0, 5.0, 2.0).toFixed(1));
  }

  const fontWeightNum = Number(src.fontWeight);
  const fontWeight = THERMAL_FONT_WEIGHTS.includes(fontWeightNum)
    ? fontWeightNum
    : DEFAULT_THERMAL_SETTINGS.fontWeight;

  const textOrDefault = (v, fb) => (typeof v === 'string' ? v : fb);

  return {
    paperSize,
    templateStyle,
    cellShape,
    cellGap: Number(clampNum(src.cellGap, 0.0, 14.0, DEFAULT_THERMAL_SETTINGS.cellGap).toFixed(1)),
    docLayout,
    pageFrame,
    headerModel,
    headerLineHeight: Number(
      clampNum(src.headerLineHeight, 1.0, 2.6, DEFAULT_THERMAL_SETTINGS.headerLineHeight).toFixed(1)
    ),
    nameFontScale: Number(
      clampNum(src.nameFontScale, 1.0, 6.0, DEFAULT_THERMAL_SETTINGS.nameFontScale).toFixed(1)
    ),
    contactFontScale: Number(
      clampNum(src.contactFontScale, 1.0, 6.0, DEFAULT_THERMAL_SETTINGS.contactFontScale).toFixed(1)
    ),
    showAddress: asBool(src.showAddress, DEFAULT_THERMAL_SETTINGS.showAddress),
    showPhones: asBool(src.showPhones, DEFAULT_THERMAL_SETTINGS.showPhones),
    showHeaderDivider: asBool(src.showHeaderDivider, DEFAULT_THERMAL_SETTINGS.showHeaderDivider),
    headerBottomSpace: Number(
      clampNum(src.headerBottomSpace, 0.0, 24.0, DEFAULT_THERMAL_SETTINGS.headerBottomSpace).toFixed(1)
    ),
    rowSpacing: Number(
      clampNum(src.rowSpacing, 0.0, 12.0, DEFAULT_THERMAL_SETTINGS.rowSpacing).toFixed(1)
    ),
    signatureSpace: Number(
      clampNum(src.signatureSpace, 0.0, 40.0, DEFAULT_THERMAL_SETTINGS.signatureSpace).toFixed(1)
    ),
    bottomPaperMargin: Number(
      clampNum(src.bottomPaperMargin, 0.0, 40.0, DEFAULT_THERMAL_SETTINGS.bottomPaperMargin).toFixed(1)
    ),

    logoBase64:
      typeof src.logoBase64 === 'string' && src.logoBase64.startsWith('data:image/')
        ? src.logoBase64
        : '',
    shopName: textOrDefault(src.shopName, DEFAULT_THERMAL_SETTINGS.shopName),
    showShopName: asBool(src.showShopName, DEFAULT_THERMAL_SETTINGS.showShopName),
    address: textOrDefault(src.address, DEFAULT_THERMAL_SETTINGS.address),
    phones: textOrDefault(src.phones, DEFAULT_THERMAL_SETTINGS.phones),

    bodyFont,
    headerFont,
    bodyFontScale,
    lineHeight: Number(
      clampNum(src.lineHeight, 1.0, 2.5, DEFAULT_THERMAL_SETTINGS.lineHeight).toFixed(1)
    ),
    fontWeight,

    showTime: asBool(src.showTime, DEFAULT_THERMAL_SETTINGS.showTime),
    showPrintDate: asBool(src.showPrintDate, DEFAULT_THERMAL_SETTINGS.showPrintDate),
    showDate: asBool(src.showDate, DEFAULT_THERMAL_SETTINGS.showDate),
    showItemsInStatement: asBool(
      src.showItemsInStatement,
      DEFAULT_THERMAL_SETTINGS.showItemsInStatement
    ),
    showBalanceInReceipt: asBool(
      src.showBalanceInReceipt,
      DEFAULT_THERMAL_SETTINGS.showBalanceInReceipt
    ),
    showTotalQty: asBool(src.showTotalQty, DEFAULT_THERMAL_SETTINGS.showTotalQty),
    fixedHeaderRows: Math.round(
      clampNum(src.fixedHeaderRows, 1, 4, DEFAULT_THERMAL_SETTINGS.fixedHeaderRows)
    ),

    labelCashTitle: textOrDefault(src.labelCashTitle, DEFAULT_THERMAL_SETTINGS.labelCashTitle),
    labelCreditTitle: textOrDefault(src.labelCreditTitle, DEFAULT_THERMAL_SETTINGS.labelCreditTitle),
    labelAuditTitle: textOrDefault(src.labelAuditTitle, DEFAULT_THERMAL_SETTINGS.labelAuditTitle),
    labelCustomerPrefix: textOrDefault(
      src.labelCustomerPrefix,
      DEFAULT_THERMAL_SETTINGS.labelCustomerPrefix
    ),
    labelCustomerSuffix: textOrDefault(
      src.labelCustomerSuffix,
      DEFAULT_THERMAL_SETTINGS.labelCustomerSuffix
    ),
    labelBalance: textOrDefault(src.labelBalance, DEFAULT_THERMAL_SETTINGS.labelBalance),
    labelCurrency: textOrDefault(src.labelCurrency, DEFAULT_THERMAL_SETTINGS.labelCurrency),

    footerNote: textOrDefault(src.footerNote, DEFAULT_THERMAL_SETTINGS.footerNote),
    showSignature: asBool(src.showSignature, DEFAULT_THERMAL_SETTINGS.showSignature),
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

export function saveThermalSettings(patch = {}, options = {}) {
  return trySaveThermalSettings(patch, options).settings;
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

export function getThermalFontStack(fontId = 'font-1') {
  return getDocFontMeta(fontId).stack;
}

/**
 * Computes exact proportional pixels, font stacks, frame borders, cell shapes, and spacing
 * for both thermal templates (80mm => 576px, 58mm => 384px, A4 => 794px).
 */
export function getThermalMetrics(prefsRaw) {
  const prefs = normalizeThermalSettings(prefsRaw);
  const is58 = prefs.paperSize === '58';
  const isA4 = prefs.paperSize === 'a4';
  const widthPx = is58 ? 384 : isA4 ? 794 : 576;
  const pageWidthMm = is58 ? 48 : isA4 ? 210 : 72;
  const scale = is58 ? 384 / 576 : isA4 ? 1.08 : 1;

  const isCompact = prefs.templateStyle === 'compact';
  const isReceipt = prefs.templateStyle === 'receipt';
  const isSeparated =
    prefs.cellShape === 'separated' || prefs.cellShape === 'separated-rounded';
  const isCellRounded =
    prefs.cellShape === 'rounded' || prefs.cellShape === 'separated-rounded';

  const px = (baseVal, minVal = 10) => Math.max(minVal, Math.round(baseVal * scale));

  // Scale formulas matching exact default expectations:
  // bodyFontScale 2.0 => 20px | nameFontScale 3.0 => 24px | contactFontScale 4.0 => 17px
  const baseBody = Math.round(12 + prefs.bodyFontScale * 4);
  const baseName = Math.round(12 + prefs.nameFontScale * 4);
  const baseContact = Math.round(9 + prefs.contactFontScale * 2);

  const bodyFontMeta = getDocFontMeta(prefs.bodyFont);
  const headerFontMeta = getDocFontMeta(prefs.headerFont);

  const base80 = {
    brand: baseName,
    contact: baseContact,
    title: Math.round(baseBody * 1.25),
    meta: Math.max(13, baseBody - 2),
    table: Math.max(13, baseBody - 2),
    itemFlag: Math.max(12, baseBody - 4),
    totals: baseBody,
    grandTotal: Math.round(baseBody * 1.1),
    auditDiff: Math.max(13, baseBody - 2),
    status: Math.round(baseBody * 1.05),
    alertTitle: Math.max(14, baseBody - 2),
    alertLine: Math.max(12, baseBody - 3),
    footer: Math.max(13, Math.round(baseBody * 0.8)),
  };

  // Row padding combines compact adjustment + user rowSpacing control (default 1.5 => ~7px crisp thermal padding)
  const rawRowPad = 4 + prefs.rowSpacing * 2.5;
  const effectiveRowPad = isCompact ? Math.max(2, rawRowPad - 3) : rawRowPad;
  const headerGapPx = isCompact
    ? Math.max(2, prefs.headerBottomSpace * 1.2)
    : prefs.headerBottomSpace * 1.8;

  const lineHeight = isCompact
    ? Math.max(1.05, Number((prefs.lineHeight - 0.1).toFixed(2)))
    : prefs.lineHeight;

  const borderThick = is58 ? 1.5 : 2;
  const borderHeader = is58 ? 1 : 1.5;
  const ruleStyle = isReceipt ? 'dashed' : 'solid';
  const cellRadius = isCellRounded ? (is58 ? 7 : 12) : 0;
  const boxRadius = isCellRounded ? (is58 ? 6 : 10) : 0;
  const cellGapPx = isSeparated ? px(prefs.cellGap * 1.4, 2) : 0;

  // Page frame CSS rule
  let pageFrameCss = '';
  switch (prefs.pageFrame) {
    case 'line':
      pageFrameCss = `border:${borderThick}px solid #000000;border-radius:0px;`;
      break;
    case 'double':
      pageFrameCss = `border:${is58 ? 3 : 4}px double #000000;border-radius:0px;`;
      break;
    case 'dashed':
      pageFrameCss = `border:${borderThick}px dashed #000000;border-radius:0px;`;
      break;
    case 'dotted':
      pageFrameCss = `border:${borderThick}px dotted #000000;border-radius:0px;`;
      break;
    case 'rounded':
      pageFrameCss = `border:${borderThick}px solid #000000;border-radius:${is58 ? 10 : 14}px;`;
      break;
    case 'none':
    default:
      pageFrameCss = 'border:0;border-radius:0px;';
      break;
  }

  return {
    prefs,
    is58,
    isA4,
    isCompact,
    isReceipt,
    isDashed: isReceipt,
    isSeparated,
    isRounded: isCellRounded,
    widthPx,
    pageWidthMm,
    fontWeight: bodyFontMeta.weightBoost || prefs.fontWeight,
    headerFontWeight: headerFontMeta.weightBoost || prefs.fontWeight,
    fontFamily: bodyFontMeta.label,
    fontStack: bodyFontMeta.stack,
    headerFontStack: headerFontMeta.stack,
    bodyFontMeta,
    headerFontMeta,
    lineHeight,
    headerLineHeight: prefs.headerLineHeight,
    base80,
    sizes: {
      brand: px(base80.brand, 14),
      contact: px(base80.contact, 11),
      title: px(base80.title, 15),
      meta: px(base80.meta, 11),
      table: px(base80.table, 11),
      itemFlag: px(base80.itemFlag, 10),
      totals: px(base80.totals, 12),
      grandTotal: px(base80.grandTotal, 13),
      auditDiff: px(base80.auditDiff, 11),
      status: px(base80.status, 13),
      alertTitle: px(base80.alertTitle, 11),
      alertLine: px(base80.alertLine, 10),
      footer: px(base80.footer, 10),
      fontSize: baseBody,
    },
    padOuter: isA4 ? 22 : is58 ? 5 : 8,
    padCellY: px(effectiveRowPad, 2),
    padCellBottom: px(effectiveRowPad + 4, 5),
    padCellX: px(isCompact ? 3 : 5, 2),
    padMetaY: px(isCompact ? 5 : 7, 4),
    padMetaX: px(6, 4),
    cellGapPx,
    headerPadBottom: px(headerGapPx + 4, 4),
    signatureSpacePx: Math.round(prefs.signatureSpace * 2 * scale),
    bottomPaperMarginPx: Math.round(prefs.bottomPaperMargin * 2 * scale),
    borderThick,
    borderHeader,
    ruleStyle,
    vSepStyle: isCompact
      ? 'border-left:1px dotted #000000;'
      : isReceipt
        ? 'border-left:1px dashed #000000;'
        : 'border-left:1px solid #000000;',
    rowSepStyle: isReceipt ? '1px dashed #000000' : '1px solid #000000',
    radius: cellRadius,
    boxRadius,
    pageFrameCss,
    logoMaxPx: is58 ? 72 : isA4 ? 115 : 96,
  };
}

/**
 * Compresses & grayscales an uploaded logo image file to a compact Base64 PNG data URL
 * so it fits comfortably inside localStorage/IndexedDB and converts cleanly under 1-bit monochrome print.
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
    date: '2026-12-26',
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
