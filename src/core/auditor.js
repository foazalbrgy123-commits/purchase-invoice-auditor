// Instant Offline-First Accounting & Anomaly Audit Engine
import { CURRENCIES, formatMoneyPlain, normalizeArabic, roundMoney, toNumber } from './utils.js';

/**
 * Builds historical price map from existing invoices (excluding the invoice being audited).
 * Key: normalized item name. Value: latest purchase record { unitPrice, date, supplierName, currency }.
 */
export function buildPriceHistory(existingInvoices, excludeId = null) {
  const map = new Map();
  const sorted = [...existingInvoices]
    .filter((inv) => inv.id !== excludeId)
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

  for (const inv of sorted) {
    const cur = inv.currency || 'YER';
    for (const item of inv.items || []) {
      const key = normalizeArabic(item.name);
      const price = toNumber(item.unitPrice);
      if (!key || price <= 0) continue;
      map.set(`${key}__${cur}`, {
        name: item.name,
        unitPrice: price,
        date: inv.date,
        supplierName: inv.supplierName,
        currency: cur,
      });
    }
  }
  return map;
}

/**
 * Audits an invoice synchronously in <1ms against:
 * 1) Line-item math (qty × unitPrice - discount) vs stated line total
 * 2) Subtotal vs sum of lines
 * 3) Global discount & tax calculation (exclusive or inclusive)
 * 4) Grand total vs stated invoice total (with configurable rounding tolerance)
 * 5) Duplicate invoice detection (supplier + invoiceNumber OR supplier + date + total)
 * 6) Historical unit price spikes (compared to previous recorded purchase)
 * 7) Unusual values (negative qty, zero price, discount > 30%)
 */
export function auditInvoice(invoice, existingInvoices = [], settings = {}) {
  const currency = invoice.currency || settings.defaultCurrency || 'YER';
  const curMeta = CURRENCIES[currency] || CURRENCIES.YER;
  const decimals = Math.max(curMeta.decimals, 2);
  const tolerance = Math.max(0, toNumber(settings.roundingTolerance, 5));
  const spikeThreshold = Math.max(1, toNumber(settings.priceSpikeThreshold, 10));

  const items = Array.isArray(invoice.items) ? invoice.items : [];
  const priceHistory = buildPriceHistory(existingInvoices, invoice.id);

  const issues = [];
  const lineResults = [];
  let computedSubtotal = 0;

  items.forEach((raw, idx) => {
    const name = String(raw.name || '').trim() || `بند #${idx + 1}`;
    const qty = toNumber(raw.qty, 0);
    const unitPrice = toNumber(raw.unitPrice, 0);
    const lineDiscount = Math.max(0, toNumber(raw.discount, 0));
    const hasStatedLine = raw.lineTotal !== '' && raw.lineTotal !== null && raw.lineTotal !== undefined;
    const statedLine = hasStatedLine ? toNumber(raw.lineTotal, 0) : null;

    const gross = roundMoney(qty * unitPrice, decimals);
    const expectedLine = roundMoney(gross - lineDiscount, decimals);
    computedSubtotal = roundMoney(computedSubtotal + expectedLine, decimals);

    const lineIssues = [];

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

    // Historical price anomaly check
    let priceChangePct = null;
    let lastPrice = null;
    const normKey = `${normalizeArabic(raw.name)}__${currency}`;
    if (unitPrice > 0 && priceHistory.has(normKey)) {
      const prev = priceHistory.get(normKey);
      lastPrice = prev.unitPrice;
      const pct = ((unitPrice - prev.unitPrice) / prev.unitPrice) * 100;
      priceChangePct = roundMoney(pct, 1);
      if (pct >= spikeThreshold) {
        const issue = {
          id: `spike_${idx}`,
          severity: 'warn',
          type: 'price_spike',
          lineIndex: idx,
          amount: roundMoney((unitPrice - prev.unitPrice) * qty, decimals),
          title: `ارتفاع سعر "${name}" (+${priceChangePct}%)`,
          detail: `السعر الحالي ${formatMoneyPlain(unitPrice, currency)} مقابل آخر شراء ${formatMoneyPlain(prev.unitPrice, currency)} بتاريخ ${prev.date || 'سابق'} (زيادة ${formatMoneyPlain((unitPrice - prev.unitPrice) * qty, currency)} على الكمية).`,
        };
        issues.push(issue);
        lineIssues.push(issue);
      }
    }

    lineResults.push({
      index: idx,
      expectedLine,
      statedLine: statedLine ?? expectedLine,
      lineDiff,
      priceChangePct,
      lastPrice,
      issues: lineIssues,
      hasError: lineIssues.some((i) => i.severity === 'danger'),
      hasWarn: lineIssues.some((i) => i.severity === 'warn'),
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
  const statedTax = invoice.statedTax !== '' && invoice.statedTax !== null && invoice.statedTax !== undefined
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
  const statedSubtotal = invoice.statedSubtotal !== '' && invoice.statedSubtotal !== null && invoice.statedSubtotal !== undefined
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
  const hasStatedTotal = invoice.statedTotal !== '' && invoice.statedTotal !== null && invoice.statedTotal !== undefined;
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
