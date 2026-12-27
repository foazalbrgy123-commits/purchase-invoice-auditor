// Shared Self-Learning Pack Memory & Item-Specific Units helper
// Used by both the Smart Assistant (online/offline) and Quick Cashier screen.
import { normalizeArabic, normalizeUnit, roundMoney, toNumber } from './utils.js';

/**
 * Normalizes a requested sub-unit display label into a clean canonical Arabic singular label.
 */
export function normalizeSubUnitLabel(rawUnit) {
  const n = normalizeArabic(rawUnit || '');
  if (!n) return 'حبة';
  if (/^(?:قاروره|قارور|قوارير|زجاجه|زجاج|بطل|bottle)$/.test(n)) return 'قارورة';
  if (/^(?:علبه|علب|قوطي|can|tin)$/.test(n)) return 'علبة';
  if (/^(?:كيس|اكياس|كيسه|bag)$/.test(n)) return 'كيس';
  if (/^(?:كيلو|كجم|كغ|كيلوجرام|كيلوغرام|kg)$/.test(n)) return 'كيلو';
  if (/^(?:باكت|باكيت|بكت|عبوه|pack|pkt)$/.test(n)) return 'باكت';
  if (/^(?:حبه|حب|حبات|قطعه|قطع|وحده|واحده|مفرد|تجزيه|فرط|pc|pcs|piece)$/.test(n)) return 'حبة';
  return String(rawUnit || 'حبة').trim() || 'حبة';
}

/**
 * Extracts container packSize & subUnit from an item name.
 * Carefully distinguishes count vs weight/volume (e.g. "6×1.5 لتر" -> count 6, NOT 1.5!).
 * Returns { packSize: number, subUnit: string } or null if no reliable pack count is found.
 */
export function parsePackFromName(rawName) {
  if (!rawName) return null;
  const text = normalizeArabic(rawName)
    .replace(/٫/g, '.')
    .replace(/،/g, ',')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;

  const isValidCount = (n) => Number.isInteger(n) && n >= 2 && n <= 2000;

  // 1. Disambiguate "COUNT × VOLUME/WEIGHT" (e.g. "6×1.5 لتر", "24×330 مل", "12*400 جم", "6x1.5L", "24 × 250ml")
  //    Takes the COUNT (first number), NEVER the weight/volume (second number)!
  const countByWeightMatch = text.match(
    /(?:^|[^\d.])(\d{1,4})\s*[x×*]\s*(\d+(?:\.\d+)?)\s*(?:لتر|لترات|مل|ملي|ملل|جم|جرام|غرام|غ|كجم|كغ|كيلو|كيلوجرام|كيلوغرام|اوقيه|اونص|ml|l|ltr|g|gm|gr|kg|oz)(?=$|[^\p{L}\p{N}])/iu
  );
  if (countByWeightMatch) {
    const count = parseInt(countByWeightMatch[1], 10);
    if (isValidCount(count)) {
      const unitToken = countByWeightMatch[0];
      const subUnit = /(?:لتر|مل|ملي|ملل|ltr|\bml\b|\bl\b)/i.test(unitToken)
        ? 'قارورة'
        : 'علبة';
      return { packSize: count, subUnit };
    }
  }

  // 2. Reversed "VOLUME/WEIGHT × COUNT" (e.g. "1.5 لتر × 6", "330 مل × 24", "400 جم * 12")
  const weightByCountMatch = text.match(
    /\d+(?:\.\d+)?\s*(?:لتر|لترات|مل|ملي|ملل|جم|جرام|غرام|غ|كجم|كغ|كيلو|كيلوجرام|كيلوغرام|ml|l|ltr|g|gm|gr|kg|oz)\s*[x×*]\s*(\d{1,4})(?!\d|\.\d)/iu
  );
  if (weightByCountMatch) {
    const count = parseInt(weightByCountMatch[1], 10);
    if (isValidCount(count)) {
      const unitToken = weightByCountMatch[0];
      const subUnit = /(?:لتر|مل|ملي|ملل|ltr|\bml\b|\bl\b)/i.test(unitToken)
        ? 'قارورة'
        : 'علبة';
      return { packSize: count, subUnit };
    }
  }

  // 3. Explicit "درزن = 12" / "درزن 12" / "دستة 12"
  const dozenNumMatch = text.match(/(?:درزن|دسته)\s*[=:\-]?\s*(\d{1,3})(?=$|[^\d])/u);
  if (dozenNumMatch) {
    const count = parseInt(dozenNumMatch[1], 10);
    if (isValidCount(count)) return { packSize: count, subUnit: 'حبة' };
  }

  // 4. Explicit "<COUNT> <SUB_UNIT>" (e.g. "24 حبة", "12 علبة", "6 قوارير", "20 كيس", "10 باكت")
  const explicitCountSubMatch = text.match(
    /(?:^|[^\d.])(\d{1,4})\s*(حبه|حب|حبات|علبه|علب|قاروره|قوارير|زجاجه|كيس|اكياس|قطعه|قطع|باكت|باكيت|بكت|رول|شنطه)(?=$|[^\p{L}\p{N}])/u
  );
  if (explicitCountSubMatch) {
    const count = parseInt(explicitCountSubMatch[1], 10);
    if (isValidCount(count)) {
      return { packSize: count, subUnit: normalizeSubUnitLabel(explicitCountSubMatch[2]) };
    }
  }

  // 5. Explicit container + count (e.g. "شدة 6", "كرتون 48", "ربطة 12", "باكت 10", "بكت 24", "طقم 6")
  const containerCountMatch = text.match(
    /(?:شده|شد|ربطه|كرتون|كرتونه|كراتين|صندوق|شوال|جوال|باكت|باكيت|بكت|طقم)\s*[=:\-]?\s*(\d{1,4})(?!\s*(?:لتر|مل|جم|جرام|غرام|غ|كجم|كغ|كيلو|ml|l|g|kg))/iu
  );
  if (containerCountMatch) {
    const count = parseInt(containerCountMatch[1], 10);
    if (isValidCount(count)) {
      return { packSize: count, subUnit: 'حبة' };
    }
  }

  // 6. Multiplication sign before count: "×24", "x24", "*24", "× 24" (ignoring decimals like "×1.5")
  const multOnlyMatch = text.match(/[x×*]\s*(\d{1,4})(?![\d.]|\s*(?:لتر|مل|ملي|جم|جرام|غرام|غ|ml|l|g|gm|gr|oz))/iu);
  if (multOnlyMatch) {
    const count = parseInt(multOnlyMatch[1], 10);
    if (isValidCount(count)) {
      return { packSize: count, subUnit: 'حبة' };
    }
  }

  // 7. Sack / bulk weight in kilograms (e.g. "50 كجم", "25 كيلو", "10 كغ") -> subUnit is "كيلو"
  const kgPackMatch = text.match(/(?:^|[^\d.])(\d{1,3})\s*(?:كجم|كغ|كيلو|كيلوجرام|كيلوغرام|kg)(?=$|[^\p{L}\p{N}])/iu);
  if (kgPackMatch) {
    const kg = parseInt(kgPackMatch[1], 10);
    if (isValidCount(kg)) {
      return { packSize: kg, subUnit: 'كيلو' };
    }
  }

  // 8. Standalone "درزن" / "دستة" without explicit number -> 12
  if (/(?:^|\s)(?:درزن|دسته)(?:\s|$)/u.test(text)) {
    return { packSize: 12, subUnit: 'حبة' };
  }

  return null;
}

/**
 * Resolves pack info for an item:
 * 1) Checks saved IndexedDB itemPacks first
 * 2) Falls back to extracting packSize from item name
 */
export function resolveItemPackInfo(itemName, getSavedPackFn = () => null) {
  const cleanName = String(itemName || '').trim();
  if (!cleanName) return null;

  const saved = getSavedPackFn(cleanName);
  if (saved && Number(saved.packSize) >= 2) {
    return {
      packSize: Number(saved.packSize),
      subUnit: saved.subUnit || 'حبة',
      parentUnit: saved.parentUnit || '',
      source: saved.source || 'saved',
      saved: true,
    };
  }

  const parsed = parsePackFromName(cleanName);
  if (parsed && parsed.packSize >= 2) {
    return {
      packSize: parsed.packSize,
      subUnit: parsed.subUnit || 'حبة',
      parentUnit: '',
      source: 'parsed',
      saved: false,
    };
  }

  return null;
}

/**
 * Detects whether a user question asks about the small/retail unit price.
 * Returns { isSmallUnitQuery: boolean, requestedSubUnit: string, explicitSubUnit: boolean }
 */
export function detectSmallUnitQuery(question) {
  const norm = normalizeArabic(question || '');
  if (!norm) return { isSmallUnitQuery: false, requestedSubUnit: '', explicitSubUnit: false };

  // Exclude pack-edit commands from small-unit price queries
  if (/(?:عدل|غير|تعديل|تغيير|حدث|خلي)\s*عدد\s*(?:حبات|الحبات|علب|العلب|قوارير|القوارير|اكياس|الاكياس|الكيلو|كيلو)/.test(norm)) {
    return { isSmallUnitQuery: false, requestedSubUnit: '', explicitSubUnit: false };
  }

  const patterns = [
    { re: /(?:^|[\s،,؟?])(?:ب?ال)?(?:قاروره|قوارير)(?:$|[\s،,؟?])/u, sub: 'قارورة', explicit: true },
    { re: /(?:^|[\s،,؟?])(?:ب?ال)?(?:علبه|علب)(?:$|[\s،,؟?])/u, sub: 'علبة', explicit: true },
    { re: /(?:^|[\s،,؟?])(?:ب?ال)?(?:كيلو|كجم|كغ)(?:$|[\s،,؟?])/u, sub: 'كيلو', explicit: true },
    { re: /(?:^|[\s،,؟?])(?:ب?ال)?(?:كيس|اكياس)(?:$|[\s،,؟?])/u, sub: 'كيس', explicit: true },
    { re: /(?:^|[\s،,؟?])(?:ب?ال)?(?:حبه|حبات|قطعه|قطع|واحده)(?:$|[\s،,؟?])/u, sub: 'حبة', explicit: true },
    { re: /(?:^|[\s،,؟?])(?:ب?ال)?(?:مفرد|تجزيه|فرط|بالحبه|للحبه|للعلبه|للكيلو|للقاروره)(?:$|[\s،,؟?])/u, sub: 'حبة', explicit: false },
  ];

  const endB = '(?=$|[^\\p{L}\\p{N}])';
  for (const p of patterns) {
    if (p.re.test(norm)) {
      if (p.sub === 'كيس' && !/(?:سعر|كم|بكم|بكام)\s*(?:ال)?كيس/.test(norm) && !/(?:مفرد|تجزيه|فرط)/.test(norm)) {
        continue;
      }
      if (p.sub === 'علبة' && !/(?:سعر|كم|بكم|بكام|لـ|ال)?\s*(?:ال)?علب/.test(norm) && !/(?:مفرد|تجزيه|فرط)/.test(norm)) {
        continue;
      }
      if (/(?:فاتوره|جهز|اعمل|سجل|اضف|ضيف|وزيد|وكمان)/.test(norm) && !/(?:كم|سعر|بكم|بكام|احسب|تجزيه|مفرد)/.test(norm)) {
        continue;
      }
      if (/(?:عدل|غير|خلي|خليه|تعديل)\s*(?:سعر|السعر)/.test(norm)) {
        continue;
      }
      const isCountInsideName =
        p.sub === 'حبة'
          ? new RegExp(`\\d+\\s*(?:حبه|حبات)${endB}`, 'u').test(norm) &&
            !new RegExp(`(?:سعر|كم|بكم|بكام)\\s*(?:ال)?(?:حبه|قطعه|واحده|مفرد|تجزيه|فرط)${endB}`, 'u').test(norm)
          : p.sub === 'علبة'
            ? new RegExp(`\\d+\\s*(?:علبه|علب)${endB}`, 'u').test(norm) &&
              !new RegExp(`(?:سعر|كم|بكم|بكام)\\s*(?:ال)?(?:علبه|مفرد|تجزيه|فرط)${endB}`, 'u').test(norm)
            : p.sub === 'كيلو'
              ? new RegExp(`\\d+\\s*(?:كيلو|كجم|كغ)${endB}`, 'u').test(norm) &&
                !new RegExp(`(?:سعر|كم|بكم|بكام)\\s*(?:ال)?(?:كيلو|كجم|كغ|مفرد|تجزيه|فرط)${endB}`, 'u').test(norm)
              : false;
      if (isCountInsideName) continue;

      return { isSmallUnitQuery: true, requestedSubUnit: p.sub, explicitSubUnit: p.explicit };
    }
  }
  return { isSmallUnitQuery: false, requestedSubUnit: '', explicitSubUnit: false };
}

/**
 * Checks whether a user message is purely answering a pending pack-size question (e.g. "24", "١٢ علبة", "فيها 48").
 */
export function parsePackSizeAnswer(rawText) {
  const norm = normalizeArabic(rawText || '').trim();
  if (!norm) return null;
  const m = norm.match(
    /^(?:فيها|فيه|عددها|عدده|تحتوي|يحتوي|العبوه|الكرتون|الشده|الشوال|هو|هي|\s)*(?:على\s+)?(\d{1,5})\s*(?:حبه|حب|حبات|علبه|علب|قاروره|قوارير|كيس|اكياس|كيلو|كجم|كغ|قطعه|قطع|باكت|وحده)?$/
  );
  if (!m) return null;
  const n = parseInt(m[1], 10);
  if (!Number.isInteger(n) || n <= 0 || n > 10000) return null;
  const subMatch = norm.match(/(حبه|حبات|علبه|علب|قاروره|قوارير|كيس|اكياس|كيلو|كجم|كغ|باكت|قطعه)/);
  return {
    packSize: n,
    subUnit: subMatch ? normalizeSubUnitLabel(subMatch[1]) : '',
  };
}

/**
 * Parses explicit "عدّل عدد حبات [صنف] إلى [رقم]" commands.
 * Allows missing item name (pronoun like "حباته") so active context can supply lastItem.
 */
export function parseUpdatePackCommand(rawText) {
  const orig = String(rawText || '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .trim();
  const norm = normalizeArabic(orig);

  const match = norm.match(
    /^(?:(?:عدل|غير|تعديل|تغيير|حدث|اضبط|خلي)\s+)?عدد\s*(?:ال)?(حبات|حبه|علب|علبه|قوارير|قاروره|اكياس|كيس|كيلو|القطع|قطع|الوحدات|وحدات)(ه|ها)?(?:\s+(?:في|ل|تبع|حق|من|صنف))?(?:\s+(.+?))?(?:\s+(?:الي|الى|ل|بي|ب|هو|هي|يكون)\s*|\s*[=:]\s*)(\d{1,5})\s*(?:حبه|حبات|علبه|علب|قاروره|قوارير|كيس|كيلو|قطعه|قطع)?$/
  );
  if (!match) return null;

  const packSize = parseInt(match[4], 10);
  if (!Number.isInteger(packSize) || packSize < 1 || packSize > 10000) return null;

  const unitWord = match[1];
  const subUnit =
    unitWord.includes('وحد') ? '' : normalizeSubUnitLabel(unitWord);
  let itemName = String(match[3] || '').trim();
  if (/^(?:هذا|هذه|نفسه|نفسها|الصنف|العبوه|الكرتون|الشده|ه|ها)$/.test(itemName)) {
    itemName = '';
  }

  return {
    itemName,
    packSize,
    subUnit,
    hasPronoun: Boolean(match[2]) || !itemName,
  };
}

/**
 * Collects item-specific units for the Quick Cashier row picker:
 * - Units recorded in salePrices for this normalized item
 * - Units recorded in purchaseCatalog for this normalized item
 * - Units recorded in customItems (defaultUnit + extraUnits[]) for this normalized item
 * - Derived small unit (itemPack.subUnit) if packSize >= 2 is saved in IndexedDB or extracted from name
 */
export function getItemSpecificUnits(
  itemName,
  { salePrices = [], purchaseCatalog = [], customItems = [], getSavedPackFn = () => null, currentUnit = '' } = {}
) {
  const cleanName = String(itemName || '').trim();
  const normName = normalizeArabic(cleanName);
  if (!normName) {
    return {
      isRegistered: false,
      units: [],
      itemPack: null,
      subUnit: '',
      packSize: null,
      unitPriceMap: new Map(),
    };
  }

  const seenUnits = new Map(); // canonicalUnit -> displayLabel
  const unitPriceMap = new Map(); // canonicalUnit -> { salePrice, purchasePrice, currency, isDerived? }
  let isRegistered = false;

  const addUnit = (rawUnit, displayOverride = '') => {
    const label = String(displayOverride || rawUnit || '').trim();
    if (!label) return;
    const canon = normalizeUnit(label);
    if (!seenUnits.has(canon)) {
      seenUnits.set(canon, label);
    }
  };

  // 1. Saved sale prices (highest priority for display label & price)
  for (const sp of salePrices || []) {
    if (normalizeArabic(sp?.name) !== normName) continue;
    isRegistered = true;
    const u = String(sp.unit || 'حبة').trim() || 'حبة';
    const canon = normalizeUnit(u);
    addUnit(u);
    if (toNumber(sp.price, 0) > 0) {
      const prev = unitPriceMap.get(canon) || {};
      if (!prev.salePrice) {
        unitPriceMap.set(canon, { ...prev, salePrice: toNumber(sp.price, 0) });
      }
    }
  }

  // 2. Purchase invoice catalog
  for (const entry of purchaseCatalog || []) {
    if ((entry?.normName || normalizeArabic(entry?.name)) !== normName) continue;
    isRegistered = true;
    const u = String(entry.unit || 'حبة').trim() || 'حبة';
    const canon = normalizeUnit(u);
    addUnit(u);
    if (toNumber(entry.unitPrice, 0) > 0) {
      const prev = unitPriceMap.get(canon) || {};
      if (!prev.purchasePrice) {
        unitPriceMap.set(canon, {
          ...prev,
          purchasePrice: toNumber(entry.unitPrice, 0),
          currency: entry.currency || 'YER',
        });
      }
    }
  }

  // 3. Custom items (defaultUnit + any extraUnits saved on future invoices)
  for (const ci of customItems || []) {
    if (normalizeArabic(ci?.name) !== normName) continue;
    isRegistered = true;
    if (ci.defaultUnit) addUnit(ci.defaultUnit);
    if (Array.isArray(ci.extraUnits)) {
      for (const eu of ci.extraUnits) {
        if (eu) addUnit(eu);
      }
    }
  }

  // 4. Pack info (saved in IndexedDB OR extracted from name)
  const itemPack = resolveItemPackInfo(cleanName, getSavedPackFn);
  if (isRegistered && itemPack && itemPack.packSize >= 2) {
    const subLabel = itemPack.subUnit || 'حبة';
    addUnit(subLabel);
    const subCanon = normalizeUnit(subLabel);

    // Compute derived small-unit sale price if no direct saved sale price exists
    const existingSub = unitPriceMap.get(subCanon) || {};
    if (!existingSub.salePrice) {
      let parentPrice = 0;
      let parentUnit = '';
      if (itemPack.parentUnit) {
        const pInfo = unitPriceMap.get(normalizeUnit(itemPack.parentUnit));
        if (pInfo?.salePrice > 0) {
          parentPrice = pInfo.salePrice;
          parentUnit = seenUnits.get(normalizeUnit(itemPack.parentUnit)) || itemPack.parentUnit;
        }
      }
      if (!parentPrice) {
        for (const [canon, info] of unitPriceMap.entries()) {
          if (canon !== subCanon && info?.salePrice > 0) {
            parentPrice = info.salePrice;
            parentUnit = seenUnits.get(canon) || canon;
            break;
          }
        }
      }
      if (parentPrice > 0) {
        unitPriceMap.set(subCanon, {
          ...existingSub,
          derivedSalePrice: roundMoney(parentPrice / itemPack.packSize, 2),
          derivedFromUnit: parentUnit,
          derivedFromPrice: parentPrice,
          packSize: itemPack.packSize,
        });
      }
    }
  }

  // Keep currently selected unit visible on an already-registered row
  if (isRegistered && currentUnit) {
    addUnit(currentUnit);
  }

  return {
    isRegistered,
    units: Array.from(seenUnits.values()),
    itemPack,
    subUnit: itemPack?.subUnit || '',
    packSize: itemPack?.packSize || null,
    unitPriceMap,
  };
}

/**
 * Resolves sale price when switching units in Quick Cashier:
 * 1) Saved sale price for (itemName, targetUnit)
 * 2) If targetUnit is the item's derived small unit and no direct sale price exists,
 *    divides the large-unit sale price (DB first, then optional fallbackPrevPrice) by packSize.
 */
export function resolveCashierUnitPrice(
  itemName,
  targetUnit,
  {
    salePrices = [],
    purchaseCatalog = [],
    customItems = [],
    getSavedPackFn = () => null,
    prevUnit = '',
    prevPrice = 0,
  } = {}
) {
  const cleanName = String(itemName || '').trim();
  const cleanUnit = String(targetUnit || 'حبة').trim() || 'حبة';
  if (!cleanName) return { price: null, source: 'none' };

  const targetCanon = normalizeUnit(cleanUnit);
  const normName = normalizeArabic(cleanName);

  // 1. Exact saved sale price for (itemName, targetUnit)
  const exactSale = (salePrices || []).find(
    (sp) =>
      normalizeArabic(sp?.name) === normName &&
      normalizeUnit(sp?.unit || 'حبة') === targetCanon &&
      toNumber(sp?.price, 0) > 0
  );
  if (exactSale) {
    return {
      price: toNumber(exactSale.price, 0),
      source: 'saved',
      unit: cleanUnit,
    };
  }

  // 2. Derived price from packSize when switching to the small unit
  const info = getItemSpecificUnits(cleanName, {
    salePrices,
    purchaseCatalog,
    customItems,
    getSavedPackFn,
  });
  const pack = info.itemPack;
  if (pack && pack.packSize >= 2 && normalizeUnit(pack.subUnit || 'حبة') === targetCanon) {
    const subInfo = info.unitPriceMap.get(targetCanon);
    if (subInfo?.derivedSalePrice > 0) {
      return {
        price: subInfo.derivedSalePrice,
        source: 'derived',
        packSize: pack.packSize,
        subUnit: pack.subUnit || cleanUnit,
        fromUnit: subInfo.derivedFromUnit,
        fromPrice: subInfo.derivedFromPrice,
      };
    }

    // Fallback: user just typed a large-unit price in the current row before saving
    const numericPrev = toNumber(prevPrice, 0);
    if (numericPrev > 0 && prevUnit && normalizeUnit(prevUnit) !== targetCanon) {
      return {
        price: roundMoney(numericPrev / pack.packSize, 2),
        source: 'derived',
        packSize: pack.packSize,
        subUnit: pack.subUnit || cleanUnit,
        fromUnit: prevUnit,
        fromPrice: numericPrev,
      };
    }
  }

  return { price: null, source: 'none', isRegistered: info.isRegistered, itemPack: pack };
}
