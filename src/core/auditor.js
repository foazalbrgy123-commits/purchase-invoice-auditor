// Instant Offline-First Accounting & Anomaly Audit Engine
import {
  CURRENCIES,
  arabicSimilarity,
  formatMoneyPlain,
  normalizeArabic,
  normalizeUnit,
  roundMoney,
  toNumber,
} from './utils.js';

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
  const tolerance = Math.max(0, toNumber(settings.roundingTolerance, 5));
  const spikeThreshold = Math.max(1, toNumber(settings.priceSpikeThreshold, 10));
  const criticalSpikeThreshold = Math.max(spikeThreshold * 2, 20);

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
    const lineDiscount = Math.max(0, toNumber(raw.discount, 0));
    const hasStatedLine = raw.lineTotal !== '' && raw.lineTotal !== null && raw.lineTotal !== undefined;
    const statedLine = hasStatedLine ? toNumber(raw.lineTotal, 0) : null;

    const gross = roundMoney(qty * unitPrice, decimals);
    const expectedLine = roundMoney(gross - lineDiscount, decimals);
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

    if (gross > 0 && lineDiscount / gross > 0.3) {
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

    let lineDiff = 0;
    if (statedLine !== null) {
      lineDiff = roundMoney(statedLine - expectedLine, decimals);
      if (Math.abs(lineDiff) > tolerance) {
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

    // Cross-supplier price comparison (STRICTLY same item name + same unit + same currency, includes same-day earlier invoices)
    // Flags ANY price difference >= 0.01 (even 1 riyal, no minimum percentage threshold):
    // - Increase (> 0): RED alert (severity: 'danger', type: 'price_spike')
    // - Decrease (< 0): GREEN saving note (severity: 'ok', type: 'price_saving')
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
        const issue = {
          id: `spike_${idx}`,
          severity: 'danger',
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
      statedLine: statedLine ?? expectedLine,
      lineDiff,
      priceChangePct,
      lastPrice,
      unitPriceDiff,
      prevDate,
      prevSupplier,
      prevInvoiceNumber,
      isOtherSupplier,
      issues: lineIssues,
      hasError: lineIssues.some((i) => i.severity === 'danger'),
      hasWarn: lineIssues.some((i) => i.severity === 'warn'),
      hasSaving: lineIssues.some((i) => i.severity === 'ok'),
    });
  });

  // Global discount & tax
  const globalDiscount = Math.max(0, toNumber(invoice.discount, 0));
  const taxRate = Math.max(0, toNumber(invoice.taxRate, 0));
  const taxInclusive = Boolean(invoice.taxInclusive);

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

  // Check stated tax if provided
  const statedTax =
    invoice.statedTax !== '' && invoice.statedTax !== null && invoice.statedTax !== undefined
      ? toNumber(invoice.statedTax, null)
      : null;
  if (statedTax !== null && taxRate > 0) {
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

  // Check stated subtotal if provided
  const statedSubtotal =
    invoice.statedSubtotal !== '' && invoice.statedSubtotal !== null && invoice.statedSubtotal !== undefined
      ? toNumber(invoice.statedSubtotal, null)
      : null;
  if (statedSubtotal !== null && Math.abs(statedSubtotal - computedSubtotal) > tolerance) {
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

  // Check stated grand total
  const hasStatedTotal =
    invoice.statedTotal !== '' && invoice.statedTotal !== null && invoice.statedTotal !== undefined;
  const statedTotal = hasStatedTotal ? toNumber(invoice.statedTotal, computedTotal) : computedTotal;
  const totalDiff = roundMoney(statedTotal - computedTotal, decimals);

  if (Math.abs(totalDiff) > tolerance) {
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

  // Duplicate invoice check
  const normSupplier = normalizeArabic(invoice.supplierName);
  const normNum = normalizeArabic(invoice.invoiceNumber);
  if (normSupplier) {
    const dupByNum = normNum
      ? existingInvoices.find(
          (other) =>
            other.id !== invoice.id &&
            normalizeArabic(other.supplierName) === normSupplier &&
            normalizeArabic(other.invoiceNumber) === normNum
        )
      : null;

    if (dupByNum) {
      issues.push({
        id: 'duplicate_invoice',
        severity: 'danger',
        type: 'duplicate',
        title: 'فاتورة مكررة محتملة!',
        detail: `يوجد سجل مطابق لنفس المورد ورقم الفاتورة (${dupByNum.invoiceNumber}) بتاريخ ${dupByNum.date}.`,
      });
    } else if (invoice.date && statedTotal > 0) {
      const dupByMatch = existingInvoices.find(
        (other) =>
          other.id !== invoice.id &&
          normalizeArabic(other.supplierName) === normSupplier &&
          other.date === invoice.date &&
          Math.abs(toNumber(other.statedTotal) - statedTotal) <= tolerance
      );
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
    if (issue.severity === 'danger') {
      score -= issue.type === 'grand_total' || issue.type === 'duplicate' ? 28 : 18;
    } else if (issue.severity === 'warn') {
      score -= 8;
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
    totalDiff,
    dangerCount,
    warnCount,
    issues,
    lineResults,
    auditedAt: new Date().toISOString(),
  };
}
