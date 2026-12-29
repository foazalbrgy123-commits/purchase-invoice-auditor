// Instant Offline-First Accounting & Anomaly Audit Engine
import {
  CURRENCIES,
  arabicSimilarity,
  formatMoneyPlain,
  normalizeArabic,
  normalizeDigits,
  normalizeUnit,
  roundMoney,
  toNumber,
} from './utils.js';

/**
 * Parses an optional stated (printed) amount.
 * Empty/null/undefined -> { value: null } meaning "unknown" (never zero,
 * never a fabricated match). Non-numeric text -> { value: null, invalid: true }.
 */
export function parseStatedAmount(raw) {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) {
    return { value: null, invalid: false };
  }
  const n = toNumber(raw, null);
  if (n === null || !Number.isFinite(n)) return { value: null, invalid: true };
  return { value: n, invalid: false };
}

/**
 * Normalizes an invoice number for duplicate detection: Arabic-Indic/Persian
 * digits become ASCII, separators/spaces are stripped, letters upper-cased,
 * and leading zeros in each numeric run are removed
 * ('INV-00123' -> 'INV123', '٠٠١٢٣' -> '123', '0' -> '0').
 */
export function normalizeInvoiceNumber(raw) {
  const cleaned = normalizeDigits(raw ?? '')
    .toUpperCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
  if (!cleaned) return '';
  const stripped = cleaned.replace(/(^|\D)0+(?=\d)/g, '$1');
  return stripped === '' ? '0' : stripped;
}

function parseInvoiceDate(raw) {
  const m = String(raw || '').slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(t) ? t : null;
}

/** Duplicate window: same supplier + normalized number + same currency + dates within ±370 days. */
export const DUPLICATE_DATE_WINDOW_DAYS = 370;

function withinDuplicateWindow(dateA, dateB) {
  const a = parseInvoiceDate(dateA);
  const b = parseInvoiceDate(dateB);
  if (a === null || b === null) return false;
  return Math.abs(a - b) <= DUPLICATE_DATE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
}

function itemUnitKey(name, unit, currency) {
  const nName = normalizeArabic(name);
  const nUnit = normalizeUnit(unit || 'حبة');
  return `${nName}__${nUnit}__${currency || 'YER'}`;
}

function invoiceTimestamp(inv) {
  return Number(inv?.createdAt || inv?.updatedAt || 0);
}

function compareInvoicesAsc(a, b) {
  const d = String(a?.date || '').localeCompare(String(b?.date || ''));
  if (d !== 0) return d;
  const t = invoiceTimestamp(a) - invoiceTimestamp(b);
  if (t !== 0) return t;
  const numCmp = String(a?.invoiceNumber || '').localeCompare(String(b?.invoiceNumber || ''), undefined, {
    numeric: true,
    sensitivity: 'base',
  });
  if (numCmp !== 0) return numCmp;
  return String(a?.id || '').localeCompare(String(b?.id || ''));
}

function compareInvoicesDesc(a, b) {
  return compareInvoicesAsc(b, a);
}

/**
 * Builds historical price map from existing invoices across ALL suppliers (excluding the invoice being audited).
 * Key: normalized item name + normalized unit + currency (strictly same item & same unit across all suppliers).
 * Includes same-day invoices ordered by entry time (createdAt/updatedAt) then invoice number.
 */
export function buildPriceHistory(existingInvoices, excludeId = null, currentInvoice = null) {
  const map = new Map();
  const isExistingEdit = Boolean(currentInvoice?.isEditing || currentInvoice?.createdAt);

  const sorted = [...existingInvoices]
    .filter((inv) => {
      if (!inv || inv.id === excludeId) return false;
      // When auditing a saved/edited invoice, only compare against earlier invoices (including earlier same-day ones)
      if (currentInvoice && isExistingEdit && currentInvoice.date) {
        return compareInvoicesAsc(inv, currentInvoice) < 0;
      }
      // For a new invoice with a past date, only compare against invoices up to that date (including same-day earlier entries)
      if (currentInvoice?.date && inv.date && String(inv.date) > String(currentInvoice.date)) {
        return false;
      }
      return true;
    })
    .sort(compareInvoicesAsc);

  for (const inv of sorted) {
    const cur = inv.currency || 'YER';
    for (const item of inv.items || []) {
      const nName = normalizeArabic(item.name);
      const price = toNumber(item.unitPrice);
      if (!nName || price <= 0) continue;
      const unit = String(item.unit || 'وحدة').trim() || 'وحدة';
      map.set(itemUnitKey(item.name, unit, cur), {
        name: item.name,
        unit,
        unitPrice: price,
        date: inv.date || '',
        supplierName: inv.supplierName || 'مورد غير محدد',
        invoiceNumber: inv.invoiceNumber || '',
        invoiceId: inv.id,
        currency: cur,
      });
    }
  }
  return map;
}

/**
 * Builds a unique catalog of previously registered items sorted newest-first
 * for instant Autocomplete suggestions (showing latest purchase price + unit).
 */
export function buildItemCatalog(existingInvoices = [], excludeId = null) {
  const sortedDesc = [...existingInvoices]
    .filter((inv) => inv && inv.id !== excludeId)
    .sort(compareInvoicesDesc);

  const map = new Map();
  for (const inv of sortedDesc) {
    const cur = inv.currency || 'YER';
    for (const item of inv.items || []) {
      const name = String(item.name || '').trim();
      const price = toNumber(item.unitPrice, 0);
      if (!name) continue;
      const unit = String(item.unit || 'حبة').trim() || 'حبة';
      const key = itemUnitKey(name, unit, cur);
      if (!map.has(key)) {
        map.set(key, {
          key,
          name,
          normName: normalizeArabic(name),
          unit,
          canonicalUnit: normalizeUnit(unit),
          unitPrice: price,
          currency: cur,
          supplierName: inv.supplierName || 'مورد غير محدد',
          invoiceNumber: inv.invoiceNumber || '',
          date: inv.date || '',
        });
      }
    }
  }
  return Array.from(map.values());
}

/**
 * Returns the closest existing catalog item whose Arabic similarity exceeds threshold (> 0.80),
 * excluding exact normalized matches (already linked).
 */
export function findSimilarItem(typedName, catalog = [], threshold = 0.8) {
  const normTyped = normalizeArabic(typedName || '');
  if (!normTyped || normTyped.length < 3) return null;

  let best = null;
  let bestScore = 0;

  for (const entry of catalog) {
    if (!entry?.normName) continue;
    if (entry.normName === normTyped) return null; // Already exact normalized match!
    const sim = arabicSimilarity(normTyped, entry.normName);
    if (sim > threshold && sim > bestScore) {
      bestScore = sim;
      best = { ...entry, similarity: roundMoney(sim * 100, 0) };
    }
  }
  return best;
}

/**
 * Fast local Quick Price Lookup for the Home screen.
 * Searches all stored invoices sorted by newest date first, returning for each matching
 * (item + unit + currency): latest purchase price, unit, supplier, invoice number, date,
 * and optional previous price delta.
 */
export function searchLatestPrices(invoices = [], query = '', { limit = 20 } = {}) {
  const nq = normalizeArabic(query);
  if (!nq) return [];

  const sortedDesc = [...invoices].sort(compareInvoicesDesc);
  const latestMap = new Map();

  for (const inv of sortedDesc) {
    const cur = inv.currency || 'YER';
    for (const item of inv.items || []) {
      const price = toNumber(item.unitPrice);
      const name = String(item.name || '').trim();
      if (!name || price <= 0) continue;
      const unit = String(item.unit || 'وحدة').trim() || 'وحدة';
      const hay = normalizeArabic(`${name} ${unit} ${inv.supplierName || ''} ${inv.invoiceNumber || ''}`);
      if (!hay.includes(nq)) continue;

      const key = itemUnitKey(name, unit, cur);
      if (!latestMap.has(key)) {
        latestMap.set(key, {
          name,
          unit,
          unitPrice: price,
          currency: cur,
          supplierName: inv.supplierName || 'مورد غير محدد',
          invoiceNumber: inv.invoiceNumber || '',
          invoiceId: inv.id,
          date: inv.date || '',
          updatedAt: inv.updatedAt || 0,
          prevPrice: null,
          priceDiff: null,
          priceChangePct: null,
          occurrences: 1,
        });
      } else {
        const existing = latestMap.get(key);
        existing.occurrences += 1;
        // Record the immediately preceding purchase price (from an older invoice)
        if (existing.prevPrice === null && inv.id !== existing.invoiceId) {
          existing.prevPrice = price;
          existing.priceDiff = roundMoney(existing.unitPrice - price, 2);
          existing.priceChangePct = price > 0 ? roundMoney(((existing.unitPrice - price) / price) * 100, 1) : null;
        }
      }
    }
  }

  return Array.from(latestMap.values())
    .sort((a, b) => {
      const d = String(b.date || '').localeCompare(String(a.date || ''));
      if (d !== 0) return d;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    })
    .slice(0, limit);
}

/**
 * Audits an invoice synchronously in <1ms against:
 * 1) Line-item math (qty × unitPrice - discount) vs stated line total
 * 2) Subtotal vs sum of lines
 * 3) Global discount & tax calculation (exclusive or inclusive)
 * 4) Grand total vs stated invoice total (with configurable rounding tolerance)
 * 5) Duplicate invoice detection (supplier + invoiceNumber OR supplier + date + total)
 * 6) Historical unit price increases (strictly SAME item AND SAME unit & currency)
 * 7) Unusual values (negative qty, zero price, discount > 30%)
 */
export function auditInvoice(invoice, existingInvoices = [], settings = {}) {
  const currency = invoice.currency || settings.defaultCurrency || 'YER';
  const curMeta = CURRENCIES[currency] || CURRENCIES.YER;
  const decimals = Math.max(curMeta.decimals, 2);
  const baseTolerance = Math.max(0, toNumber(settings.roundingTolerance, 5));
  // Rounding tolerance scaled by currency magnitude: the configured value is
  // in YER-scale units, so for 2-decimal currencies it is capped at 0.05
  // (5 SAR/USD would hide real errors), and multi-line totals get a small
  // per-line rounding allowance. A user-set smaller value is always honored.
  const currencyUnit = curMeta.decimals === 0 ? 1 : 0.01;
  const lineTolerance = curMeta.decimals === 0 ? baseTolerance : Math.min(baseTolerance, 0.05);
  const toleranceFor = (lineCount = 1) =>
    Math.max(lineTolerance, Math.min(lineCount, 50) * currencyUnit * 0.5);
  const tolerance = toleranceFor(Math.max(1, (invoice.items || []).length));
  const spikeThreshold = Math.max(0.1, toNumber(settings.priceSpikeThreshold, 10));

  const items = Array.isArray(invoice.items) ? invoice.items : [];
  const priceHistory = buildPriceHistory(existingInvoices, invoice.id, invoice);

  const issues = [];
  const lineResults = [];
  let computedSubtotal = 0;

  items.forEach((raw, idx) => {
    const name = String(raw.name || '').trim() || `بند #${idx + 1}`;
    const unit = String(raw.unit || 'وحدة').trim() || 'وحدة';
    const qty = toNumber(raw.qty, 0);
    const unitPrice = toNumber(raw.unitPrice, 0);
    const rawLineDiscount = toNumber(raw.discount, 0);
    const lineDiscount = Math.max(0, rawLineDiscount);
    const statedLineParsed = parseStatedAmount(raw.lineTotal);
    const statedLine = statedLineParsed.value;

    const gross = roundMoney(qty * unitPrice, decimals);
    // Expected line is clamped at >= 0: a discount larger than the line
    // value is a danger issue below, never a negative expected total.
    const expectedLine = Math.max(0, roundMoney(gross - lineDiscount, decimals));
    computedSubtotal = roundMoney(computedSubtotal + expectedLine, decimals);

    const lineIssues = [];

    // Smart YER decimal-vs-thousands guard (e.g. 1.61 or 80.5 in a thousands-scale invoice)
    if (currency === 'YER') {
      const hasThousandsInInvoice =
        toNumber(invoice.statedTotal, 0) >= 1000 ||
        toNumber(invoice.statedSubtotal, 0) >= 1000 ||
        items.some((x) => toNumber(x.unitPrice, 0) >= 1000 || toNumber(x.lineTotal, 0) >= 1000);
      if (hasThousandsInInvoice) {
        const suspectPrice = unitPrice > 0 && unitPrice < 100 && Math.abs(unitPrice % 1) > 0.0001;
        const suspectTotal =
          statedLine !== null && statedLine > 0 && statedLine < 100 && Math.abs(statedLine % 1) > 0.0001;
        if (suspectPrice || suspectTotal) {
          const sampleOld = suspectPrice ? unitPrice : statedLine;
          const suggested = Math.round(sampleOld * 1000);
          const issue = {
            id: `yer_dec_${idx}`,
            severity: 'warn',
            type: 'yer_decimal_suspect',
            lineIndex: idx,
            title: `احتمال قراءة فاصلة الآلاف ككسر عشري (${name})`,
            detail: `القيمة المسجلة (${sampleOld}) بالريال اليمني تبدو غير معتادة مقابل بقية الفاتورة بالآلاف. هل تقصد ${formatMoneyPlain(suggested, currency)}؟ يرجى المراجعة.`,
          };
          issues.push(issue);
          lineIssues.push(issue);
        }
      }
    }

    if (qty <= 0) {
      const issue = {
        id: `qty_${idx}`,
        severity: 'danger',
        type: 'invalid_qty',
        lineIndex: idx,
        title: `كمية غير صالحة (${name})`,
        detail: `الكمية المسجلة (${qty}) يجب أن تكون أكبر من الصفر.`,
      };
      issues.push(issue);
      lineIssues.push(issue);
    }

    if (unitPrice <= 0) {
      const issue = {
        id: `price_zero_${idx}`,
        severity: 'warn',
        type: 'zero_price',
        lineIndex: idx,
        title: `سعر صفر أو مفقود (${name})`,
        detail: 'تحقق ما إذا كان البند مجانياً (بونص) أم أن السعر لم يُسجل.',
      };
      issues.push(issue);
      lineIssues.push(issue);
    }

    if (rawLineDiscount < 0) {
      const issue = {
        id: `disc_neg_${idx}`,
        severity: 'danger',
        type: 'invalid_discount',
        lineIndex: idx,
        title: `خصم سالب على (${name})`,
        detail: `الخصم المسجل (${rawLineDiscount}) لا يمكن أن يكون سالباً؛ تم تجاهله في الحساب.`,
      };
      issues.push(issue);
      lineIssues.push(issue);
    } else if (lineDiscount > gross && gross >= 0 && lineDiscount > 0) {
      const issue = {
        id: `disc_over_${idx}`,
        severity: 'danger',
        type: 'discount_exceeds_value',
        lineIndex: idx,
        amount: roundMoney(lineDiscount - gross, decimals),
        title: `خصم أكبر من قيمة البند (${name})`,
        detail: `الخصم ${formatMoneyPlain(lineDiscount, currency)} يتجاوز قيمة البند ${formatMoneyPlain(gross, currency)}؛ تم احتساب إجمالي البند صفراً كحد أدنى.`,
      };
      issues.push(issue);
      lineIssues.push(issue);
    } else if (gross > 0 && lineDiscount / gross > 0.3) {
      const pct = roundMoney((lineDiscount / gross) * 100, 1);
      const issue = {
        id: `disc_${idx}`,
        severity: 'warn',
        type: 'high_discount',
        lineIndex: idx,
        title: `خصم مرتفع على (${name})`,
        detail: `نسبة الخصم ${pct}% تتجاوز 30% من قيمة البند.`,
      };
      issues.push(issue);
      lineIssues.push(issue);
    }

    if (statedLineParsed.invalid) {
      const issue = {
        id: `line_total_invalid_${idx}`,
        severity: 'warn',
        type: 'invalid_line_total',
        lineIndex: idx,
        title: `إجمالي بند غير رقمي (${name})`,
        detail: 'قيمة «المسجل» لهذا البند ليست رقماً؛ تم تجاهلها في المطابقة.',
      };
      issues.push(issue);
      lineIssues.push(issue);
    }

    let lineDiff = null; // null = stated line total unknown
    if (statedLine !== null) {
      lineDiff = roundMoney(statedLine - expectedLine, decimals);
      if (Math.abs(lineDiff) > lineTolerance) {
        const direction = lineDiff > 0 ? 'زيادة' : 'نقص';
        const issue = {
          id: `line_math_${idx}`,
          severity: 'danger',
          type: 'line_math',
          lineIndex: idx,
          amount: lineDiff,
          title: `خطأ حسابي في بند "${name}"`,
          detail: `الصحيح ${formatMoneyPlain(expectedLine, currency)} (${qty} × ${formatMoneyPlain(unitPrice, currency)}${lineDiscount > 0 ? ` - خصم ${formatMoneyPlain(lineDiscount, currency)}` : ''})، لكن المسجل ${formatMoneyPlain(statedLine, currency)} (${direction} ${formatMoneyPlain(Math.abs(lineDiff), currency)}).`,
        };
        issues.push(issue);
        lineIssues.push(issue);
      }
    }

    // Cross-supplier price comparison (STRICTLY same item name + same unit + same currency, includes same-day earlier invoices).
    // Increase severity follows the configured priceSpikeThreshold (%):
    //   pct >= threshold        -> 'danger' (score penalty scaled by excess)
    //   threshold/2 <= pct < thr -> 'warn'
    //   0 < pct < threshold/2    -> 'info' (noted, tiny penalty, no warning status)
    // Decrease -> 'ok' saving note.
    let priceChangePct = null;
    let lastPrice = null;
    let unitPriceDiff = null;
    let prevDate = null;
    let prevSupplier = null;
    let prevInvoiceNumber = null;
    let isOtherSupplier = false;
    const normKey = itemUnitKey(raw.name, unit, currency);
    const curSupplierNorm = normalizeArabic(invoice.supplierName || '');

    if (unitPrice > 0 && priceHistory.has(normKey)) {
      const prev = priceHistory.get(normKey);
      lastPrice = prev.unitPrice;
      prevDate = prev.date;
      prevSupplier = prev.supplierName;
      prevInvoiceNumber = prev.invoiceNumber;
      isOtherSupplier = Boolean(prevSupplier && normalizeArabic(prevSupplier) !== curSupplierNorm);
      unitPriceDiff = roundMoney(unitPrice - prev.unitPrice, decimals);
      const pct = ((unitPrice - prev.unitPrice) / prev.unitPrice) * 100;
      priceChangePct = roundMoney(pct, 1);

      const prevRefText = `${prev.invoiceNumber ? `#${prev.invoiceNumber} ` : ''}${prev.date || ''}`.trim();
      const supplierLabel = isOtherSupplier
        ? `مورد آخر: ${prev.supplierName}`
        : `نفس المورد: ${prev.supplierName}`;

      if (unitPriceDiff >= 0.01) {
        const totalImpact = roundMoney(unitPriceDiff * qty, decimals);
        const pctLabel = Math.abs(priceChangePct) > 0 ? `+${priceChangePct}%` : '+<0.1%';
        const spikeSeverity =
          pct >= spikeThreshold ? 'danger' : pct >= spikeThreshold / 2 ? 'warn' : 'info';
        const spikePenalty =
          spikeSeverity === 'danger'
            ? Math.min(28, 12 + ((pct - spikeThreshold) / spikeThreshold) * 8)
            : spikeSeverity === 'warn'
              ? 6
              : 2;
        const issue = {
          id: `spike_${idx}`,
          severity: spikeSeverity,
          scorePenalty: spikePenalty,
          spikeThreshold,
          type: 'price_spike',
          lineIndex: idx,
          unit,
          prevPrice: prev.unitPrice,
          newPrice: unitPrice,
          unitIncrease: unitPriceDiff,
          pct: priceChangePct,
          prevDate: prev.date,
          prevSupplier: prev.supplierName,
          prevInvoiceNumber: prev.invoiceNumber,
          isOtherSupplier,
          amount: totalImpact,
          title: `ارتفاع سعر "${name}" (${unit}) +${formatMoneyPlain(unitPriceDiff, currency)} (${pctLabel})`,
          detail: `السعر السابق: ${formatMoneyPlain(prev.unitPrice, currency)} (${supplierLabel}) ← السعر الجديد: ${formatMoneyPlain(unitPrice, currency)} • الفرق: +${formatMoneyPlain(unitPriceDiff, currency)} للوحدة (${pctLabel})${qty > 1 ? ` • إجمالي الزيادة: ${formatMoneyPlain(totalImpact, currency)}` : ''}${prevRefText ? ` • فاتورة ${prevRefText}` : ''}.`,
        };
        issues.push(issue);
        lineIssues.push(issue);
      } else if (unitPriceDiff <= -0.01) {
        const absUnitSave = roundMoney(Math.abs(unitPriceDiff), decimals);
        const totalSave = roundMoney(absUnitSave * qty, decimals);
        const pctLabel = `${priceChangePct}%`;
        const comparisonPhrase = isOtherSupplier
          ? `مقارنة بمورد آخر (${prev.supplierName})`
          : `مقارنة بسعر سابق من نفس المورد (${prev.supplierName})`;
        const issue = {
          id: `saving_${idx}`,
          severity: 'ok',
          type: 'price_saving',
          lineIndex: idx,
          unit,
          prevPrice: prev.unitPrice,
          newPrice: unitPrice,
          unitSaving: absUnitSave,
          totalSaving: totalSave,
          pct: priceChangePct,
          prevDate: prev.date,
          prevSupplier: prev.supplierName,
          prevInvoiceNumber: prev.invoiceNumber,
          isOtherSupplier,
          amount: -totalSave,
          title: `انخفاض سعر "${name}" (${unit}) — وفر قدره ${formatMoneyPlain(absUnitSave, currency)}`,
          detail: `وفر قدره ${formatMoneyPlain(absUnitSave, currency)} للوحدة (${pctLabel}) ${comparisonPhrase}${qty > 1 ? ` • إجمالي الوفر: ${formatMoneyPlain(totalSave, currency)}` : ''} • السعر السابق: ${formatMoneyPlain(prev.unitPrice, currency)} ← الجديد: ${formatMoneyPlain(unitPrice, currency)}${prevRefText ? ` • فاتورة ${prevRefText}` : ''}.`,
        };
        issues.push(issue);
        lineIssues.push(issue);
      }
    }

    lineResults.push({
      index: idx,
      unit,
      expectedLine,
      statedLine,
      lineDiff,
      priceChangePct,
      lastPrice,
      unitPriceDiff,
      prevDate,
      prevSupplier,
      prevInvoiceNumber,
      isOtherSupplier,
      issues: lineIssues,
      priceSpikeSeverity:
        lineIssues.find((i) => i.type === 'price_spike')?.severity || null,
      hasError: lineIssues.some((i) => i.severity === 'danger'),
      hasWarn: lineIssues.some((i) => i.severity === 'warn'),
      hasSaving: lineIssues.some((i) => i.severity === 'ok'),
    });
  });

  // Global discount & tax (with sanity checks; computation uses clamped values)
  const rawGlobalDiscount = toNumber(invoice.discount, 0);
  const globalDiscount = Math.max(0, rawGlobalDiscount);
  const rawTaxRate = toNumber(invoice.taxRate, null);
  const taxRate = Math.min(100, Math.max(0, rawTaxRate ?? 0));
  const taxInclusive = Boolean(invoice.taxInclusive);

  if (rawGlobalDiscount < 0) {
    issues.push({
      id: 'global_discount_negative',
      severity: 'danger',
      type: 'invalid_discount',
      title: 'خصم عام سالب',
      detail: `الخصم العام المسجل (${rawGlobalDiscount}) لا يمكن أن يكون سالباً؛ تم تجاهله في الحساب.`,
    });
  } else if (globalDiscount > computedSubtotal && globalDiscount > 0) {
    issues.push({
      id: 'global_discount_exceeds',
      severity: 'danger',
      type: 'discount_exceeds_value',
      amount: roundMoney(globalDiscount - computedSubtotal, decimals),
      title: 'الخصم العام أكبر من مجموع البنود',
      detail: `الخصم ${formatMoneyPlain(globalDiscount, currency)} يتجاوز مجموع البنود ${formatMoneyPlain(computedSubtotal, currency)}؛ تم احتساب الإجمالي صفراً كحد أدنى.`,
    });
  }
  if (rawTaxRate === null && invoice.taxRate !== '' && invoice.taxRate !== null && invoice.taxRate !== undefined) {
    issues.push({
      id: 'tax_rate_invalid',
      severity: 'warn',
      type: 'invalid_tax_rate',
      title: 'نسبة ضريبة غير رقمية',
      detail: 'قيمة نسبة الضريبة ليست رقماً؛ تم احتسابها صفراً.',
    });
  } else if (rawTaxRate !== null && (rawTaxRate < 0 || rawTaxRate > 100)) {
    issues.push({
      id: 'tax_rate_sanity',
      severity: 'danger',
      type: 'invalid_tax_rate',
      title: 'نسبة ضريبة غير منطقية',
      detail: `نسبة الضريبة المسجلة (${rawTaxRate}%) خارج النطاق 0–100%؛ تم احتسابها ${taxRate}% في التدقيق.`,
    });
  }

  const afterDiscount = Math.max(0, roundMoney(computedSubtotal - globalDiscount, decimals));
  let computedTax = 0;
  let computedTotal = afterDiscount;

  if (taxRate > 0) {
    if (taxInclusive) {
      computedTax = roundMoney(afterDiscount - afterDiscount / (1 + taxRate / 100), decimals);
      computedTotal = afterDiscount;
    } else {
      computedTax = roundMoney(afterDiscount * (taxRate / 100), decimals);
      computedTotal = roundMoney(afterDiscount + computedTax, decimals);
    }
  }
  computedTotal = Math.max(0, computedTotal);

  // Stated (printed) values: null = unknown. Unknown is never treated as
  // zero and never produces a mismatch or a fabricated match.
  const statedTaxParsed = parseStatedAmount(invoice.statedTax);
  const statedTax = statedTaxParsed.value;
  if (statedTaxParsed.invalid) {
    issues.push({
      id: 'stated_tax_invalid',
      severity: 'warn',
      type: 'invalid_stated_tax',
      title: 'ضريبة مسجلة غير رقمية',
      detail: 'قيمة الضريبة المسجلة ليست رقماً؛ تم تجاهلها في المطابقة.',
    });
  } else if (statedTax !== null && taxRate > 0) {
    const taxDiff = roundMoney(statedTax - computedTax, decimals);
    if (Math.abs(taxDiff) > tolerance) {
      issues.push({
        id: 'tax_mismatch',
        severity: 'danger',
        type: 'tax_mismatch',
        amount: taxDiff,
        title: 'فرق في قيمة الضريبة',
        detail: `الضريبة المحسوبة (${taxRate}%) هي ${formatMoneyPlain(computedTax, currency)}، بينما المسجلة ${formatMoneyPlain(statedTax, currency)} (فرق ${formatMoneyPlain(Math.abs(taxDiff), currency)}).`,
      });
    }
  }

  const statedSubtotalParsed = parseStatedAmount(invoice.statedSubtotal);
  const statedSubtotal = statedSubtotalParsed.value;
  if (statedSubtotalParsed.invalid) {
    issues.push({
      id: 'stated_subtotal_invalid',
      severity: 'warn',
      type: 'invalid_stated_subtotal',
      title: 'مجموع فرعي مسجل غير رقمي',
      detail: 'قيمة المجموع الفرعي المسجل ليست رقماً؛ تم تجاهلها في المطابقة.',
    });
  } else if (statedSubtotal !== null && Math.abs(statedSubtotal - computedSubtotal) > tolerance) {
    const subDiff = roundMoney(statedSubtotal - computedSubtotal, decimals);
    issues.push({
      id: 'subtotal_mismatch',
      severity: 'danger',
      type: 'subtotal_mismatch',
      amount: subDiff,
      title: 'خطأ في المجموع الفرعي للبنود',
      detail: `مجموع البنود الصحيح ${formatMoneyPlain(computedSubtotal, currency)} بينما المسجل ${formatMoneyPlain(statedSubtotal, currency)}.`,
    });
  }

  const statedTotalParsed = parseStatedAmount(invoice.statedTotal);
  const statedTotal = statedTotalParsed.value;
  const totalDiff =
    statedTotal === null ? null : roundMoney(statedTotal - computedTotal, decimals);

  if (statedTotalParsed.invalid) {
    issues.push({
      id: 'stated_total_invalid',
      severity: 'warn',
      type: 'invalid_stated_total',
      title: 'إجمالي مطبوع غير رقمي',
      detail: 'قيمة الإجمالي المطبوع ليست رقماً؛ لا يمكن مطابقة الإجمالي حتى تُصحح.',
    });
  } else if (totalDiff !== null && Math.abs(totalDiff) > tolerance) {
    const dir = totalDiff > 0 ? 'مبلغ زائد مسجل على الفاتورة' : 'نقص في إجمالي الفاتورة';
    issues.push({
      id: 'grand_total_mismatch',
      severity: 'danger',
      type: 'grand_total',
      amount: totalDiff,
      title: `فرق في الإجمالي النهائي (${dir})`,
      detail: `الإجمالي الصحيح ${formatMoneyPlain(computedTotal, currency)}، بينما المطبوع في الفاتورة ${formatMoneyPlain(statedTotal, currency)} (فرق ${formatMoneyPlain(Math.abs(totalDiff), currency)}).`,
    });
  }

  // Duplicate invoice check: same supplier + normalized invoice number
  // (leading zeros/separators/Arabic digits ignored) + same currency +
  // dates within ±370 days (DUPLICATE_DATE_WINDOW_DAYS).
  const normSupplier = normalizeArabic(invoice.supplierName);
  const normNum = normalizeInvoiceNumber(invoice.invoiceNumber);
  if (normSupplier) {
    const sameSupplierCurrency = (other) =>
      other &&
      other.id !== invoice.id &&
      normalizeArabic(other.supplierName) === normSupplier &&
      (other.currency || 'YER') === currency;
    const dupByNum = normNum
      ? existingInvoices.find(
          (other) =>
            sameSupplierCurrency(other) &&
            normalizeInvoiceNumber(other.invoiceNumber) === normNum &&
            withinDuplicateWindow(other.date, invoice.date)
        )
      : null;

    if (dupByNum) {
      issues.push({
        id: 'duplicate_invoice',
        severity: 'danger',
        type: 'duplicate',
        title: 'فاتورة مكررة محتملة!',
        detail: `يوجد سجل مطابق لنفس المورد ورقم الفاتورة (${dupByNum.invoiceNumber}) والعملة بتاريخ ${dupByNum.date}.`,
      });
    } else if (invoice.date && statedTotal !== null && statedTotal > 0) {
      const dupByMatch = existingInvoices.find((other) => {
        if (!sameSupplierCurrency(other) || other.date !== invoice.date) return false;
        const otherTotal = parseStatedAmount(other.statedTotal).value;
        return otherTotal !== null && Math.abs(otherTotal - statedTotal) <= tolerance;
      });
      if (dupByMatch) {
        issues.push({
          id: 'duplicate_soft',
          severity: 'warn',
          type: 'duplicate',
          title: 'تشابه مع فاتورة أخرى في نفس اليوم',
          detail: `توجد فاتورة لنفس المورد بتاريخ ${dupByMatch.date} وبنفس الإجمالي تقريباً (#${dupByMatch.invoiceNumber || 'بدون رقم'}).`,
        });
      }
    }
  }

  // Empty items check
  if (items.length === 0) {
    issues.push({
      id: 'no_items',
      severity: 'warn',
      type: 'no_items',
      title: 'لم يتم إدخال بنود تفصيلية',
      detail: 'أضف بنود الفاتورة ليتمكن المدقق من مطابقة كل سطر والأسعار التاريخية.',
    });
  }

  // Calculate audit health score (0-100)
  let score = 100;
  for (const issue of issues) {
    if (typeof issue.scorePenalty === 'number') {
      score -= issue.scorePenalty;
    } else if (issue.severity === 'danger') {
      score -= issue.type === 'grand_total' || issue.type === 'duplicate' ? 28 : 18;
    } else if (issue.severity === 'warn') {
      score -= 8;
    } else if (issue.severity === 'info') {
      score -= 2;
    }
  }
  score = Math.max(0, Math.min(100, Math.round(score)));

  const dangerCount = issues.filter((i) => i.severity === 'danger').length;
  const warnCount = issues.filter((i) => i.severity === 'warn').length;
  const status = dangerCount > 0 ? 'discrepancy' : warnCount > 0 ? 'warning' : 'verified';

  return {
    status,
    score,
    computedSubtotal,
    globalDiscount,
    computedTax,
    computedTotal,
    statedTotal,
    statedSubtotal,
    statedTax,
    totalDiff,
    tolerance,
    dangerCount,
    warnCount,
    issues,
    lineResults,
    auditedAt: new Date().toISOString(),
  };
}

/**
 * Save-time validation (Arabic messages). Returns a list of
 * { field, index?, message } — empty list means the invoice may be saved.
 * `field` keys map to form controls in scan.js for highlighting.
 * Completely empty item rows are ignored; at least one valid item is required.
 */
export function validateInvoiceForSave(invoice = {}) {
  const errors = [];
  if (!String(invoice.supplierName || '').trim()) {
    errors.push({ field: 'supplierName', message: 'يرجى إدخال اسم المورد' });
  }

  const rawItems = Array.isArray(invoice.items) ? invoice.items : [];
  const isEmptyRow = (it) =>
    !String(it?.name || '').trim() &&
    (it?.unitPrice === '' || it?.unitPrice === null || it?.unitPrice === undefined || toNumber(it?.unitPrice, 0) === 0) &&
    (it?.lineTotal === '' || it?.lineTotal === null || it?.lineTotal === undefined) &&
    toNumber(it?.discount, 0) === 0;
  const items = rawItems
    .map((it, index) => ({ it, index }))
    .filter(({ it }) => !isEmptyRow(it));

  if (items.length === 0) {
    errors.push({ field: 'items', message: 'أضف بنداً واحداً على الأقل باسم وكمية وسعر' });
  }

  let subtotal = 0;
  for (const { it, index } of items) {
    const label = `البند ${index + 1}`;
    if (!String(it.name || '').trim()) {
      errors.push({ field: 'itemName', index, message: `${label}: اسم الصنف مطلوب` });
    }
    const qty = toNumber(it.qty, null);
    if (qty === null || qty <= 0) {
      errors.push({ field: 'itemQty', index, message: `${label}: الكمية يجب أن تكون أكبر من الصفر` });
    }
    const price =
      it.unitPrice === '' || it.unitPrice === null || it.unitPrice === undefined
        ? 0
        : toNumber(it.unitPrice, null);
    if (price === null || price < 0) {
      errors.push({ field: 'itemPrice', index, message: `${label}: السعر يجب أن يكون صفراً أو أكثر` });
    }
    const lineDiscount = toNumber(it.discount ?? 0, null);
    if (lineDiscount === null || lineDiscount < 0) {
      errors.push({ field: 'itemDiscount', index, message: `${label}: خصم البند لا يمكن أن يكون سالباً` });
    } else if (qty !== null && price !== null && lineDiscount > qty * price) {
      errors.push({ field: 'itemDiscount', index, message: `${label}: الخصم أكبر من قيمة البند` });
    }
    const statedLine = parseStatedAmount(it.lineTotal);
    if (statedLine.invalid || (statedLine.value !== null && statedLine.value < 0)) {
      errors.push({ field: 'itemLineTotal', index, message: `${label}: الإجمالي المسجل يجب أن يكون رقماً صفراً أو أكثر` });
    }
    if (qty !== null && price !== null && lineDiscount !== null) {
      subtotal += Math.max(0, qty * price - Math.max(0, lineDiscount));
    }
  }

  const discount = toNumber(invoice.discount ?? 0, null);
  if (discount === null || discount < 0) {
    errors.push({ field: 'discount', message: 'الخصم العام يجب أن يكون صفراً أو أكثر' });
  } else if (items.length > 0 && discount > subtotal) {
    errors.push({ field: 'discount', message: 'الخصم العام أكبر من مجموع البنود' });
  }

  const taxRate = toNumber(invoice.taxRate ?? 0, null);
  if (taxRate === null || taxRate < 0 || taxRate > 100) {
    errors.push({ field: 'taxRate', message: 'نسبة الضريبة يجب أن تكون بين 0 و100%' });
  }

  for (const [field, label] of [
    ['statedSubtotal', 'المجموع الفرعي المسجل'],
    ['statedTax', 'الضريبة المسجلة'],
    ['statedTotal', 'الإجمالي المطبوع'],
  ]) {
    const parsed = parseStatedAmount(invoice[field]);
    if (parsed.invalid || (parsed.value !== null && parsed.value < 0)) {
      errors.push({ field, message: `${label} يجب أن يكون رقماً صفراً أو أكثر (أو اتركه فارغاً)` });
    }
  }

  if (discount !== null && taxRate !== null && taxRate >= 0 && taxRate <= 100) {
    const afterDiscount = subtotal - Math.max(0, discount);
    const total = invoice.taxInclusive ? afterDiscount : afterDiscount * (1 + taxRate / 100);
    if (total < 0) {
      errors.push({ field: 'discount', message: 'الإجمالي النهائي لا يمكن أن يكون سالباً' });
    }
  }

  return errors;
}
