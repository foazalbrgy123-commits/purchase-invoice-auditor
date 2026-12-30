// Smart Accountant Pro («المحاسب الذكي برو») Excel Items Parser, Importer & Exporter
// Handles title/branding header rows, hamza variants («الأسم»), Yemeni units, trailing spaces,
// comma thousands separators, junk ledger rows, barcodes, duplicate merging, and bulk IndexedDB writes.

import * as XLSX from 'xlsx';
import {
  addCustomItemsBulk,
  getAllItemPacksSync,
  getAllSalePricesSync,
  getCustomItemsSync,
  saveItemPacksBulk,
  saveSalePricesBulk,
} from './db.js';
import { parsePackFromName } from './packUtils.js';
import {
  escapeSpreadsheetCell,
  normalizeArabic,
  normalizeDigits,
  normalizeUnit,
  roundMoney,
  toNumber,
} from './utils.js';

const CANONICAL_IMPORT_UNIT_MAP = new Map([
  ['حبه', 'حبة'],
  ['شده', 'شدة'],
  ['دبه', 'دبة'],
  ['علبه', 'علبة'],
  ['كرتونه', 'كرتون'],
  ['عروسه', 'عروسة'],
  ['ربطه', 'ربطة'],
  ['قطمه', 'قطمة'],
  ['شنطه', 'شنطة'],
  ['قاروره', 'قارورة'],
  ['زجاجه', 'زجاجة'],
  ['قطعه', 'قطعة'],
  ['باكيت', 'باكت'],
  ['بكت', 'باكت'],
  ['كغم', 'كيلو'],
  ['كغ', 'كيلو'],
  ['كجم', 'كيلو'],
]);

const HEADER_SYNONYMS = {
  name: [
    'الاسم',
    'اسم الصنف',
    'اسم الماده',
    'اسم المنتج',
    'الصنف',
    'الماده',
    'البيان',
    'item name',
    'product name',
    'name',
    'item',
  ],
  barcode: [
    'الباركود',
    'باركود',
    'رقم الباركود',
    'كود الصنف',
    'الكود',
    'رمز الصنف',
    'sku',
    'barcode',
    'code',
  ],
  unit: ['الوحده', 'وحده', 'الوحدة القياسيه', 'وحده القياس', 'unit', 'uom'],
  purchasePrice: [
    'سعر الشراء',
    'التكلفه',
    'سعر التكلفه',
    'الشراء',
    'سعر المورد',
    'اخر شراء',
    'purchase price',
    'cost',
    'cost price',
  ],
  salePrice: [
    'سعر البيع',
    'البيع',
    'السعر',
    'سعر المفرد',
    'سعر القطاعي',
    'سعر الجمله',
    'sale price',
    'selling price',
    'price',
  ],
  category: ['التصنيف', 'المجموعه', 'القسم', 'الفئه', 'category', 'group'],
  packSize: ['التعبئه', 'العبوه', 'عدد الحبات', 'الشد', 'pack size', 'pack'],
};

const LEDGER_JUNK_WORDS = new Set([
  'له',
  'عليه',
  'التفاصيل',
  'الرصيد',
  'الاجمالي',
  'المجموع',
  'الاجمالي الكلي',
  'اجمالي',
  'مجموع',
  'الاسم',
  'اسم الصنف',
  'الصنف',
  'قائمه الاصناف',
]);

/** Cleans item names: collapses newlines/tabs/double spaces and trims. */
export function cleanImportName(raw) {
  return String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\u200f|\u200e|\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normalizes unit spelling while preserving real Yemeni retail/wholesale units
 * (قرطاس, وزن, قطمة, نص, ربع, سطل, عروسة, 5كيلو, نص كيس, etc.).
 */
export function cleanImportUnit(rawUnit) {
  const cleaned = cleanImportName(rawUnit);
  if (!cleaned || /^[.\-_–—/\\]+$/.test(cleaned)) return 'حبة';
  const norm = normalizeArabic(cleaned);
  if (!norm || norm === '0') return 'حبة';
  if (CANONICAL_IMPORT_UNIT_MAP.has(norm)) {
    return CANONICAL_IMPORT_UNIT_MAP.get(norm);
  }
  return cleaned;
}

/**
 * Keeps real barcodes (4..32 alphanumeric/hyphen chars), rejects Arabic words
 * like «حبة» or «عليـــه» and placeholder zeros/dots.
 */
export function cleanBarcode(raw) {
  if (raw === null || raw === undefined) return '';
  let str = typeof raw === 'number' && Number.isFinite(raw)
    ? (Number.isInteger(raw) ? String(raw) : String(Math.round(raw)))
    : String(raw);
  str = normalizeDigits(str).replace(/[\s\r\n\t]+/g, '').trim();
  if (!str) return '';
  if (!/^[A-Za-z0-9-]{4,32}$/.test(str)) return '';
  if (/^0+$/.test(str)) return '';
  return str;
}

/** Parses Excel price cell (numbers, comma thousands, Arabic digits, trailing spaces). */
export function cleanImportPrice(raw) {
  if (raw === null || raw === undefined || raw === '') return 0;
  const num = toNumber(raw, 0);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return roundMoney(num, 2);
}

/**
 * Returns { skip: boolean, reason: string } for junk/ledger/title rows.
 */
export function classifyImportRow({ name, rawUnit, purchasePrice, salePrice, rawBarcode }) {
  if (!name) return { skip: true, reason: 'اسم فارغ' };

  const normName = normalizeArabic(name);
  if (!normName) return { skip: true, reason: 'اسم فارغ' };

  if (LEDGER_JUNK_WORDS.has(normName)) {
    return { skip: true, reason: 'صف ترويسة/كشف حساب' };
  }

  const normBarcode = normalizeArabic(rawBarcode || '');
  if (
    (normName === 'له' && normBarcode === 'عليه') ||
    (normBarcode === 'عليه' && normalizeArabic(rawUnit || '') === 'التفاصيل')
  ) {
    return { skip: true, reason: 'صف ترويسة كشف حساب' };
  }

  // Pure numeric names (e.g. "54000") with zero prices are almost always stray ledger numbers
  if (/^\d+(?:[.,]\d+)?$/.test(normName) && purchasePrice <= 0 && salePrice <= 0) {
    return { skip: true, reason: 'اسم رقمي بدون أسعار' };
  }

  return { skip: false, reason: '' };
}

function normalizeHeaderCell(val) {
  return normalizeArabic(cleanImportName(val))
    .replace(/[:*]/g, '')
    .trim();
}

/**
 * Scans the first `maxScanRows` rows to find the real column header row,
 * skipping store branding/title rows (e.g. Smart Accountant Pro rows 0..3).
 */
export function detectHeaderRow(rows = [], maxScanRows = 15) {
  const limit = Math.min(rows.length, maxScanRows);
  let bestIdx = 0;
  let bestScore = -1;

  for (let i = 0; i < limit; i++) {
    const row = Array.isArray(rows[i]) ? rows[i] : [];
    const normCells = row.map(normalizeHeaderCell).filter(Boolean);
    if (normCells.length < 2) continue;

    let score = 0;
    const matchedFields = new Set();
    for (const cell of normCells) {
      for (const [field, synonyms] of Object.entries(HEADER_SYNONYMS)) {
        if (matchedFields.has(field)) continue;
        if (synonyms.some((syn) => cell === normalizeArabic(syn))) {
          score += field === 'name' ? 5 : field === 'salePrice' || field === 'purchasePrice' ? 3 : 2;
          matchedFields.add(field);
        }
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  return bestScore >= 4 ? bestIdx : 0;
}

/**
 * Maps header column indices to canonical item fields.
 */
export function detectColumnMapping(headers = []) {
  const mapping = {
    name: -1,
    barcode: -1,
    unit: -1,
    purchasePrice: -1,
    salePrice: -1,
    category: -1,
    packSize: -1,
  };
  const usedCols = new Set();
  const normHeaders = headers.map(normalizeHeaderCell);

  // Pass 1: exact normalized synonym matches
  for (const [field, synonyms] of Object.entries(HEADER_SYNONYMS)) {
    const normSyns = synonyms.map((s) => normalizeArabic(s));
    const idx = normHeaders.findIndex((h, col) => !usedCols.has(col) && h && normSyns.includes(h));
    if (idx !== -1) {
      mapping[field] = idx;
      usedCols.add(idx);
    }
  }

  // Pass 2: fuzzy contains matches for remaining fields
  for (const [field, synonyms] of Object.entries(HEADER_SYNONYMS)) {
    if (mapping[field] !== -1) continue;
    const normSyns = synonyms.map((s) => normalizeArabic(s)).filter((s) => s.length >= 3);
    const idx = normHeaders.findIndex(
      (h, col) => !usedCols.has(col) && h && normSyns.some((syn) => h.includes(syn))
    );
    if (idx !== -1) {
      mapping[field] = idx;
      usedCols.add(idx);
    }
  }

  // Safe fallback if the very first column exists and name wasn't matched
  if (mapping.name === -1 && headers.length > 0) {
    mapping.name = 0;
  }

  return mapping;
}

function richnessScore(item) {
  return (
    (item.salePrice > 0 ? 4 : 0) +
    (item.purchasePrice > 0 ? 3 : 0) +
    (item.barcode ? 2 : 0) +
    (item.category ? 1 : 0) +
    (item.packSize >= 2 ? 1 : 0)
  );
}

/**
 * Parses an ArrayBuffer / Uint8Array from an .xlsx / .xls / .csv file into
 * normalized items plus rich preview & warning statistics.
 */
export function parseExcelItemsBuffer(buffer, { sheetName = '', headerRowOverride = null, mappingOverride = null } = {}) {
  const wb = XLSX.read(buffer, { type: 'array', cellDates: false });
  const sheets = Array.isArray(wb.SheetNames) ? [...wb.SheetNames] : [];
  if (!sheets.length) {
    throw new Error('ملف الإكسل لا يحتوي على أي ورقة عمل');
  }

  const activeSheet = sheetName && sheets.includes(sheetName) ? sheetName : sheets[0];
  const ws = wb.Sheets[activeSheet];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false });

  if (!rows.length) {
    throw new Error('ورقة العمل المحددة فارغة');
  }

  const headerRowIndex =
    Number.isInteger(headerRowOverride) && headerRowOverride >= 0 && headerRowOverride < rows.length
      ? headerRowOverride
      : detectHeaderRow(rows);

  const rawHeaderRow = Array.isArray(rows[headerRowIndex]) ? rows[headerRowIndex] : [];
  const maxCols = Math.max(
    rawHeaderRow.length,
    ...rows.slice(headerRowIndex + 1, headerRowIndex + 25).map((r) => (Array.isArray(r) ? r.length : 0))
  );
  const headers = Array.from({ length: maxCols }, (_, i) => cleanImportName(rawHeaderRow[i]) || `عمود ${i + 1}`);

  const detectedMapping = detectColumnMapping(headers);
  const mapping = mappingOverride ? { ...detectedMapping, ...mappingOverride } : detectedMapping;

  const deduped = new Map();
  const skippedSamples = [];
  const belowCostWarnings = [];
  let totalRawRows = 0;
  let skippedCount = 0;
  let duplicateMergedCount = 0;
  let invalidBarcodeCount = 0;
  let unitDefaultedCount = 0;
  let extractedPackCount = 0;
  let withSalePriceCount = 0;
  let withPurchasePriceCount = 0;
  let withBarcodeCount = 0;

  for (let r = headerRowIndex + 1; r < rows.length; r++) {
    const row = Array.isArray(rows[r]) ? rows[r] : [];
    const hasAnyValue = row.some((c) => cleanImportName(c) !== '');
    if (!hasAnyValue) continue;
    totalRawRows += 1;

    const rawName = mapping.name >= 0 ? row[mapping.name] : '';
    const rawBarcode = mapping.barcode >= 0 ? row[mapping.barcode] : '';
    const rawUnit = mapping.unit >= 0 ? row[mapping.unit] : '';
    const rawPurchase = mapping.purchasePrice >= 0 ? row[mapping.purchasePrice] : '';
    const rawSale = mapping.salePrice >= 0 ? row[mapping.salePrice] : '';
    const rawCategory = mapping.category >= 0 ? row[mapping.category] : '';
    const rawPack = mapping.packSize >= 0 ? row[mapping.packSize] : '';

    const name = cleanImportName(rawName);
    const purchasePrice = cleanImportPrice(rawPurchase);
    const salePrice = cleanImportPrice(rawSale);

    const check = classifyImportRow({ name, rawUnit, purchasePrice, salePrice, rawBarcode });
    if (check.skip) {
      skippedCount += 1;
      if (skippedSamples.length < 25) {
        skippedSamples.push({
          rowNumber: r + 1,
          name: name || String(rawName ?? '').trim() || '(فارغ)',
          rawUnit: cleanImportName(rawUnit),
          reason: check.reason,
        });
      }
      continue;
    }

    const cleanedRawUnit = cleanImportName(rawUnit);
    const unit = cleanImportUnit(rawUnit);
    if (!cleanedRawUnit || /^[.\-_–—/\\]+$/.test(cleanedRawUnit) || normalizeArabic(cleanedRawUnit) === '0') {
      unitDefaultedCount += 1;
    }

    const rawBarcodeStr = cleanImportName(rawBarcode);
    const barcode = cleanBarcode(rawBarcode);
    if (rawBarcodeStr && rawBarcodeStr !== '0' && !barcode) {
      invalidBarcodeCount += 1;
    }

    const category = cleanImportName(rawCategory);
    const explicitPack = Math.round(toNumber(rawPack, 0));
    const parsedPack = explicitPack >= 2 && explicitPack <= 2000
      ? { packSize: explicitPack, subUnit: 'حبة', explicit: true }
      : parsePackFromName(name);

    const item = {
      rowNumber: r + 1,
      name,
      unit,
      purchasePrice,
      salePrice,
      barcode,
      category,
      packSize: parsedPack?.packSize >= 2 ? parsedPack.packSize : 0,
      packSubUnit: parsedPack?.subUnit || 'حبة',
      packSource: parsedPack?.explicit ? 'excel' : parsedPack?.packSize >= 2 ? 'extracted' : '',
    };

    const dedupeKey = `${normalizeArabic(name)}__${normalizeUnit(unit)}`;
    if (deduped.has(dedupeKey)) {
      duplicateMergedCount += 1;
      const prev = deduped.get(dedupeKey);
      const winner = richnessScore(item) >= richnessScore(prev) ? item : prev;
      const loser = winner === item ? prev : item;
      deduped.set(dedupeKey, {
        ...winner,
        salePrice: winner.salePrice > 0 ? winner.salePrice : loser.salePrice,
        purchasePrice: winner.purchasePrice > 0 ? winner.purchasePrice : loser.purchasePrice,
        barcode: winner.barcode || loser.barcode,
        category: winner.category || loser.category,
        packSize: winner.packSize >= 2 ? winner.packSize : loser.packSize,
        packSubUnit: winner.packSize >= 2 ? winner.packSubUnit : loser.packSubUnit,
        packSource: winner.packSize >= 2 ? winner.packSource : loser.packSource,
      });
    } else {
      deduped.set(dedupeKey, item);
    }
  }

  const items = Array.from(deduped.values());
  const unitCounts = new Map();

  for (const it of items) {
    if (it.salePrice > 0) withSalePriceCount += 1;
    if (it.purchasePrice > 0) withPurchasePriceCount += 1;
    if (it.barcode) withBarcodeCount += 1;
    if (it.packSize >= 2) extractedPackCount += 1;
    if (it.purchasePrice > 0 && it.salePrice > 0 && it.salePrice < it.purchasePrice) {
      belowCostWarnings.push({
        name: it.name,
        unit: it.unit,
        purchasePrice: it.purchasePrice,
        salePrice: it.salePrice,
      });
    }
    unitCounts.set(it.unit, (unitCounts.get(it.unit) || 0) + 1);
  }

  const topUnits = Array.from(unitCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([unit, count]) => ({ unit, count }));

  return {
    sheets,
    sheetName: activeSheet,
    headerRowIndex,
    headers,
    mapping,
    items,
    previewRows: items.slice(0, 8),
    skippedSamples,
    belowCostWarnings,
    topUnits,
    stats: {
      totalRawRows,
      validCount: items.length,
      skippedCount,
      duplicateMergedCount,
      withSalePriceCount,
      withPurchasePriceCount,
      withBarcodeCount,
      invalidBarcodeCount,
      unitDefaultedCount,
      extractedPackCount,
      belowCostCount: belowCostWarnings.length,
    },
  };
}

/**
 * Bulk-imports parsed items into existing IndexedDB stores (DB_VERSION = 4):
 * - customItems: name, defaultUnit, extraUnits, optional barcode/purchasePrice/category
 * - salePrices: only positive salePrice (> 0)
 * - itemPacks: extracted/explicit packSize (never overwrites manual/user entries!)
 */
export async function importParsedItemsToStore({
  items = [],
  mode = 'merge', // 'merge' | 'fill_empty' | 'add_only'
  defaultCurrency = 'YER',
} = {}) {
  const existingCustomMap = new Map(getCustomItemsSync().map((c) => [c.key, c]));
  const existingSalePriceKeys = new Map(
    getAllSalePricesSync().map((sp) => [`${normalizeArabic(sp.name)}__${normalizeUnit(sp.unit)}`, sp])
  );
  const existingPackMap = new Map(getAllItemPacksSync().map((p) => [p.key, p]));

  const customPayloads = [];
  const salePricePayloads = [];
  const packPayloads = [];

  let addedItems = 0;
  let updatedItems = 0;
  let skippedExisting = 0;

  for (const it of items) {
    const cleanName = cleanImportName(it?.name);
    if (!cleanName) continue;
    const normKey = normalizeArabic(cleanName);
    const unit = cleanImportUnit(it?.unit);
    const spKey = `${normKey}__${normalizeUnit(unit)}`;
    const prevCustom = existingCustomMap.get(normKey);
    const prevSale = existingSalePriceKeys.get(spKey);
    const prevPack = existingPackMap.get(normKey);

    if (mode === 'add_only' && (prevCustom || prevSale)) {
      skippedExisting += 1;
      continue;
    }

    if (prevCustom) {
      updatedItems += 1;
    } else {
      addedItems += 1;
    }

    const purchasePrice = cleanImportPrice(it?.purchasePrice);
    const salePrice = cleanImportPrice(it?.salePrice);
    const barcode = cleanBarcode(it?.barcode);
    const category = cleanImportName(it?.category);

    if (mode === 'fill_empty' && prevCustom) {
      customPayloads.push({
        name: prevCustom.name || cleanName,
        defaultUnit: unit,
        barcode: prevCustom.barcode || barcode || undefined,
        purchasePrice: prevCustom.purchasePrice > 0 ? undefined : (purchasePrice > 0 ? purchasePrice : undefined),
        purchaseCurrency: prevCustom.purchaseCurrency || defaultCurrency,
        category: prevCustom.category || category || undefined,
        source: prevCustom.source || 'excel',
      });
    } else {
      customPayloads.push({
        name: cleanName,
        defaultUnit: unit,
        ...(barcode ? { barcode } : {}),
        ...(purchasePrice > 0 ? { purchasePrice, purchaseCurrency: defaultCurrency } : {}),
        ...(category ? { category } : {}),
        source: 'excel',
      });
    }

    if (salePrice > 0) {
      if (mode === 'fill_empty' && prevSale && Number(prevSale.price) > 0) {
        // Keep existing sale price untouched
      } else {
        salePricePayloads.push({ name: cleanName, unit, price: salePrice });
      }
    }

    const packSize = Math.round(Number(it?.packSize) || 0);
    if (packSize >= 2 && packSize <= 2000) {
      const isManualPrev = prevPack && (prevPack.source === 'manual' || prevPack.source === 'user' || prevPack.source === 'chat');
      if (isManualPrev) {
        // Never overwrite user-taught pack sizes
      } else if (mode === 'fill_empty' && prevPack && prevPack.packSize >= 2) {
        // Keep existing pack size
      } else {
        packPayloads.push({
          name: cleanName,
          packSize,
          subUnit: it?.packSubUnit || 'حبة',
          parentUnit: unit,
          source: it?.packSource === 'excel' ? 'excel' : 'extracted',
        });
      }
    }
  }

  await addCustomItemsBulk(customPayloads, { emitEvent: true });
  await saveSalePricesBulk(salePricePayloads);
  await saveItemPacksBulk(packPayloads, { preserveManual: true });

  return {
    totalProcessed: items.length,
    addedItems,
    updatedItems,
    skippedExisting,
    savedSalePrices: salePricePayloads.length,
    savedPacks: packPayloads.length,
  };
}

/** Builds a clean Arabic RTL Excel template workbook matching Smart Accountant Pro columns. */
export function buildItemsTemplateWorkbook() {
  const data = [
    ['الأسم', 'الباركود', 'الوحدة', 'سعر الشراء', 'سعر البيع'],
    ['حليب ممتاز 24×170 جم', '6291102160103', 'كرتون', 5400, 5800],
    ['سكر الأسرة 10 كجم', '', 'كيس', 6800, 7200],
    ['شاي كبوس 100 كيس', '', 'باكت', 1450, 1650],
  ];
  const ws = XLSX.utils.aoa_to_sheet(data);
  ws['!cols'] = [{ wch: 34 }, { wch: 18 }, { wch: 12 }, { wch: 14 }, { wch: 14 }];
  ws['!views'] = [{ rightToLeft: true }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'الأصناف');
  return wb;
}

/** Exports the unified items list to an Arabic RTL Excel workbook. */
export function exportItemsToExcelWorkbook(items = [], storeName = 'تموينات التعاون') {
  const rows = [
    [escapeSpreadsheetCell(storeName), '', '', '', ''],
    ['قائمة الأصناف', '', '', '', ''],
    ['الأسم', 'الباركود', 'الوحدة', 'سعر الشراء', 'سعر البيع'],
  ];
  for (const it of items) {
    rows.push([
      escapeSpreadsheetCell(String(it.name || '')),
      escapeSpreadsheetCell(String(it.barcode || '')),
      escapeSpreadsheetCell(String(it.unit || 'حبة')),
      Number(it.purchasePrice) > 0 ? roundMoney(it.purchasePrice, 2) : 0,
      Number(it.salePrice) > 0 ? roundMoney(it.salePrice, 2) : 0,
    ]);
  }
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = [{ wch: 36 }, { wch: 18 }, { wch: 12 }, { wch: 14 }, { wch: 14 }];
  ws['!views'] = [{ rightToLeft: true }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'الأصناف');
  return wb;
}

export function downloadWorkbook(wb, filename = 'altaawon-items.xlsx') {
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([out], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 500);
}
