// Local thermal print preferences persisted in localStorage
export const THERMAL_SETTINGS_KEY = 'pia_thermal_print_settings';

export const THERMAL_PAPER_SIZES = ['80', '58'];
export const THERMAL_FONT_SIZES = [18, 20, 22];
export const THERMAL_FONT_FAMILIES = ['Cairo', 'Tajawal', 'Tahoma', 'Arial'];
export const THERMAL_FONT_WEIGHTS = [600, 800];

export const DEFAULT_THERMAL_SETTINGS = Object.freeze({
  paperSize: '80', // '80' => 576px (72mm), '58' => 384px (48mm)
  fontSize: 20, // 18 (صغير) | 20 (متوسط) | 22 (كبير)
  fontFamily: 'Cairo', // Cairo | Tajawal | Tahoma | Arial
  fontWeight: 800, // 600 (متوسط) | 800 (عريض)
});

export function normalizeThermalSettings(raw = {}) {
  const paperSize = String(raw.paperSize) === '58' ? '58' : '80';

  const parsedSize = Number(raw.fontSize);
  const fontSize = THERMAL_FONT_SIZES.includes(parsedSize)
    ? parsedSize
    : DEFAULT_THERMAL_SETTINGS.fontSize;

  const fontFamily = THERMAL_FONT_FAMILIES.includes(raw.fontFamily)
    ? raw.fontFamily
    : DEFAULT_THERMAL_SETTINGS.fontFamily;

  const parsedWeight = Number(raw.fontWeight);
  const fontWeight = THERMAL_FONT_WEIGHTS.includes(parsedWeight)
    ? parsedWeight
    : DEFAULT_THERMAL_SETTINGS.fontWeight;

  return { paperSize, fontSize, fontFamily, fontWeight };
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

export function saveThermalSettings(patch = {}) {
  const next = normalizeThermalSettings({ ...getThermalSettings(), ...patch });
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(THERMAL_SETTINGS_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore storage quota errors gracefully
  }
  return next;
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
 * Computes exact proportional sizes for the receipt template based on paper width
 * (80mm => 576px / 72mm, 58mm => 384px / 48mm) and user base table/items font size (18 / 20 / 22px).
 */
export function getThermalMetrics(prefsRaw) {
  const prefs = normalizeThermalSettings(prefsRaw);
  const is58 = prefs.paperSize === '58';
  const widthPx = is58 ? 384 : 576;
  const pageWidthMm = is58 ? 48 : 72;
  const scale = is58 ? 384 / 576 : 1;

  const px = (baseVal, minVal = 10) => Math.max(minVal, Math.round(baseVal * scale));
  const base = prefs.fontSize; // 18 | 20 | 22 at 80mm

  // Base 80mm reference hierarchy (proportional to chosen item font size)
  const base80 = {
    brand: Math.round(base * 1.2), // 22 | 24 | 26
    title: Math.round(base * 1.4), // 25 | 28 | 31
    meta: Math.max(15, base - 2), // 16 | 18 | 20
    table: Math.max(15, base - 2), // 16 | 18 | 20 (fits 5-col table crisply without wrapping)
    itemFlag: Math.max(13, base - 4), // 14 | 16 | 18
    totals: base, // 18 | 20 | 22
    grandTotal: Math.round(base * 1.2), // 22 | 24 | 26
    auditDiff: Math.max(15, base - 2), // 16 | 18 | 20
    status: Math.round(base * 1.05), // 19 | 21 | 23
    alertTitle: Math.max(16, base - 2), // 16 | 18 | 20
    alertLine: Math.max(14, base - 3), // 15 | 17 | 19
    footer: Math.round(base * 0.8), // 14 | 16 | 18
  };

  return {
    prefs,
    is58,
    widthPx,
    pageWidthMm,
    fontWeight: prefs.fontWeight,
    fontFamily: prefs.fontFamily,
    fontStack: getThermalFontStack(prefs.fontFamily),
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
    padCellY: px(8, 5),
    padCellBottom: px(10, 6),
    padCellX: px(4, 2),
    padMetaY: px(8, 5),
    padMetaX: px(4, 3),
    borderThick: is58 ? 1.5 : 2,
    borderHeader: is58 ? 1 : 1.5,
  };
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
