// Supplier Grouping, Unresolved Alerts Aggregator, & Supplier WhatsApp Dispute Builder
import {
  formatMoneyPlain,
  normalizeArabic,
  normalizeUnit,
  roundMoney,
  todayISO,
  toNumber,
} from './utils.js';

const ARITHMETIC_TYPES = new Set(['line_math', 'tax_mismatch', 'subtotal_mismatch', 'grand_total']);
const TRACKED_ALERT_TYPES = new Set([
  'price_spike',
  'line_math',
  'tax_mismatch',
  'subtotal_mismatch',
  'grand_total',
  'duplicate',
]);

export function isInvoiceResolved(inv) {
  return Boolean(inv?.alertsResolved);
}

/**
 * Returns all UNRESOLVED alerts across invoices:
 * - Price increases (price_spike)
 * - Arithmetic discrepancies (line_math, tax_mismatch, subtotal_mismatch, grand_total)
 * - Duplicates (duplicate)
 */
export function getUnresolvedAlerts(invoices = [], filter = 'all') {
  const alerts = [];
  for (const inv of invoices) {
    if (isInvoiceResolved(inv)) continue;
    for (const iss of inv.audit?.issues || []) {
      if (!TRACKED_ALERT_TYPES.has(iss.type)) continue;
      if (filter === 'price_spike' && iss.type !== 'price_spike') continue;
      if (filter === 'discrepancy' && !ARITHMETIC_TYPES.has(iss.type) && iss.type !== 'duplicate') continue;
      alerts.push({
        invoiceId: inv.id,
        invoiceNumber: inv.invoiceNumber || '',
        supplierName: inv.supplierName || 'مورد غير محدد',
        supplierKey: normalizeArabic(inv.supplierName || 'مورد غير محدد'),
        date: inv.date || '',
        currency: inv.currency || 'YER',
        issue: iss,
        category: iss.type === 'price_spike' ? 'price_spike' : iss.type === 'duplicate' ? 'duplicate' : 'discrepancy',
      });
    }
  }
  return alerts.sort((a, b) => {
    const d = String(b.date || '').localeCompare(String(a.date || ''));
    if (d !== 0) return d;
    const sevA = a.issue.severity === 'danger' ? 1 : 0;
    const sevB = b.issue.severity === 'danger' ? 1 : 0;
    return sevB - sevA;
  });
}

function compareDesc(a, b) {
  const d = String(b.date || '').localeCompare(String(a.date || ''));
  if (d !== 0) return d;
  return (b.updatedAt || 0) - (a.updatedAt || 0);
}

/**
 * Groups invoices automatically by normalized supplier name and merges any manually added suppliers.
 * Returns supplier cards sorted by most recently active transaction.
 */
export function buildSupplierGroups(invoices = [], customSuppliers = [], defaultCurrency = 'YER') {
  const map = new Map();

  // Seed manually added suppliers first so they show up even with 0 invoices
  for (const sup of customSuppliers || []) {
    const name = String(sup?.name || '').trim();
    if (!name) continue;
    const key = normalizeArabic(name);
    if (!map.has(key)) {
      map.set(key, {
        key,
        name,
        phone: String(sup?.phone || '').trim(),
        notes: String(sup?.notes || '').trim(),
        invoices: [],
        invoiceCount: 0,
        totalSpend: 0,
        currency: defaultCurrency,
        hasMixedCurrency: false,
        unresolvedAlerts: [],
        unresolvedPriceSpikes: 0,
        unresolvedDiscrepancies: 0,
        unresolvedDuplicates: 0,
        hasDanger: false,
        hasWarn: false,
        hasUnresolvedAlert: false,
        latestDate: '',
        latestUpdatedAt: sup?.createdAt || 0,
        items: [],
      });
    }
  }

  // Group invoices by normalized supplier name
  for (const inv of invoices) {
    const rawName = String(inv.supplierName || 'مورد غير محدد').trim() || 'مورد غير محدد';
    const key = normalizeArabic(rawName);
    if (!map.has(key)) {
      map.set(key, {
        key,
        name: rawName,
        phone: '',
        notes: '',
        invoices: [],
        invoiceCount: 0,
        totalSpend: 0,
        currency: inv.currency || defaultCurrency,
        hasMixedCurrency: false,
        unresolvedAlerts: [],
        unresolvedPriceSpikes: 0,
        unresolvedDiscrepancies: 0,
        unresolvedDuplicates: 0,
        hasDanger: false,
        hasWarn: false,
        hasUnresolvedAlert: false,
        latestDate: '',
        latestUpdatedAt: 0,
        items: [],
      });
    }

    const group = map.get(key);
    group.invoices.push(inv);
    group.invoiceCount += 1;

    const invCur = inv.currency || defaultCurrency;
    if (invCur !== defaultCurrency && invCur !== group.currency) {
      group.hasMixedCurrency = true;
    }
    if (invCur === defaultCurrency) {
      group.totalSpend = roundMoney(group.totalSpend + (Number(inv.audit?.computedTotal ?? inv.statedTotal) || 0), 2);
    }

    const invDate = String(inv.date || '');
    const invUpd = Number(inv.updatedAt || 0);
    if (invDate > group.latestDate || (invDate === group.latestDate && invUpd > group.latestUpdatedAt)) {
      group.latestDate = invDate;
      group.latestUpdatedAt = invUpd;
    }

    if (!isInvoiceResolved(inv)) {
      for (const iss of inv.audit?.issues || []) {
        if (!TRACKED_ALERT_TYPES.has(iss.type)) continue;
        group.unresolvedAlerts.push({ invoice: inv, issue: iss });
        if (iss.type === 'price_spike') group.unresolvedPriceSpikes += 1;
        else if (iss.type === 'duplicate') group.unresolvedDuplicates += 1;
        else group.unresolvedDiscrepancies += 1;

        if (iss.severity === 'danger') group.hasDanger = true;
        else group.hasWarn = true;
      }
    }
  }

  // Finalize sorting & per-supplier items catalog
  for (const group of map.values()) {
    group.invoices.sort(compareDesc);
    group.hasUnresolvedAlert = group.unresolvedAlerts.length > 0;

    // Build latest purchase price list per (item + unit + currency) for this supplier
    const itemMap = new Map();
    for (const inv of group.invoices) {
      const cur = inv.currency || defaultCurrency;
      for (const it of inv.items || []) {
        const name = String(it.name || '').trim();
        const unit = String(it.unit || 'وحدة').trim() || 'وحدة';
        const price = toNumber(it.unitPrice, 0);
        if (!name || price <= 0) continue;
        const itemKey = `${normalizeArabic(name)}__${normalizeUnit(unit)}__${cur}`;
        if (!itemMap.has(itemKey)) {
          itemMap.set(itemKey, {
            name,
            unit,
            unitPrice: price,
            currency: cur,
            date: inv.date || '',
            invoiceNumber: inv.invoiceNumber || '',
            invoiceId: inv.id,
            prevPrice: null,
            priceChangePct: null,
            purchasesCount: 1,
          });
        } else {
          const entry = itemMap.get(itemKey);
          entry.purchasesCount += 1;
          if (entry.prevPrice === null && inv.id !== entry.invoiceId) {
            entry.prevPrice = price;
            entry.priceChangePct = price > 0 ? roundMoney(((entry.unitPrice - price) / price) * 100, 1) : null;
          }
        }
      }
    }
    group.items = Array.from(itemMap.values()).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  }

  return Array.from(map.values()).sort((a, b) => {
    const d = String(b.latestDate || '').localeCompare(String(a.latestDate || ''));
    if (d !== 0) return d;
    return (b.latestUpdatedAt || 0) - (a.latestUpdatedAt || 0);
  });
}

/**
 * Generates a structured Arabic WhatsApp message for a supplier summarizing unresolved
 * price increases & arithmetic differences (supplier name, invoice number, item, prev & new price, diff).
 */
export function buildSupplierDisputeMessage(supplier, storeName = 'متجرنا') {
  const lines = [];
  lines.push('السلام عليكم ورحمة الله وبركاته،');
  lines.push(`الأخوة في ${supplier.name} المحترمين،`);
  lines.push('');

  if (!supplier.unresolvedAlerts || supplier.unresolvedAlerts.length === 0) {
    lines.push(`تمت مراجعة جميع فواتير المشتريات الخاصة بكم لدى ${storeName}، وجميعها مطابقة دون أي فروقات.`);
    return lines.join('\n');
  }

  lines.push(`أثناء مراجعة وتدقيق فواتيركم لدى ${storeName}، رصدنا الملاحظات والفروقات التالية:`);
  lines.push('');

  let idx = 1;
  for (const { invoice, issue } of supplier.unresolvedAlerts) {
    const cur = invoice.currency || supplier.currency || 'YER';
    const invRef = invoice.invoiceNumber ? `#${invoice.invoiceNumber}` : 'بدون رقم';
    if (issue.type === 'price_spike') {
      lines.push(
        `${idx}. ارتفاع سعر — فاتورة ${invRef} (${invoice.date || todayISO()}):\n   الصنف: ${issue.title}\n   السعر السابق: ${formatMoneyPlain(issue.prevPrice, cur)} ← السعر الجديد: ${formatMoneyPlain(issue.newPrice, cur)}\n   الزيادة للوحدة: ${formatMoneyPlain(issue.unitIncrease, cur)} (+${issue.pct}%)`
      );
    } else {
      const diffTxt = issue.amount ? ` (الفرق: ${formatMoneyPlain(Math.abs(issue.amount), cur)})` : '';
      lines.push(`${idx}. ${issue.title} — فاتورة ${invRef} (${invoice.date || todayISO()})${diffTxt}:\n   ${issue.detail}`);
    }
    idx += 1;
  }

  lines.push('');
  lines.push('نرجو التكرم بالمراجعة وتأكيد التسوية أو إصدار إشعار دائن بالفروقات.');
  lines.push('مع خالص الشكر والتقدير.');
  return lines.join('\n');
}
