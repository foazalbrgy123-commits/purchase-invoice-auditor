// Thermal Receipt Printing (80mm / 58mm) & Crisp A4 RTL Arabic PDF Export Engine
import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';
import { tafqeetYemeni } from './tafqeet.js';
import { getThermalMetrics, getThermalSettings } from './thermalSettings.js';
import { escapeHtml, formatDateArabic, formatMoneyPlain } from './utils.js';

const ARABIC_PRINT_FONT = "'Cairo','IBM Plex Sans Arabic',Tahoma,'Segoe UI',Arial,sans-serif";

function getStatusInfo(invoice) {
  const a = invoice.audit || {};
  if (invoice.alertsResolved) {
    return {
      key: 'resolved',
      label: 'تمت المعالجة / التسوية',
      short: 'تمت التسوية',
      color: '#0b6e4f',
      bg: '#e6f4ee',
      border: '#9bd5bd',
    };
  }
  if (a.status === 'discrepancy') {
    return {
      key: 'discrepancy',
      label: 'بها فروقات حسابية / تنبيهات',
      short: 'بها فروقات',
      color: '#be123c',
      bg: '#ffe4e6',
      border: '#fda4af',
    };
  }
  if (a.status === 'warning') {
    return {
      key: 'warning',
      label: 'تحتاج مراجعة (ارتفاع سعر / تنبيه)',
      short: 'تحتاج مراجعة',
      color: '#c2410c',
      bg: '#ffedd5',
      border: '#fdba74',
    };
  }
  return {
    key: 'verified',
    label: 'سليمة ومطابقة حسابياً',
    short: 'سليمة',
    color: '#0b6e4f',
    bg: '#e6f4ee',
    border: '#9bd5bd',
  };
}

function getSafeFilePart(str, fallback = 'invoice') {
  const clean = String(str || '')
    .trim()
    .replace(/[^\p{L}\p{N}\-_]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return clean || fallback;
}

/**
 * Separates adjacent digits and Arabic letters with a single space so ligatures
 * and units like (500جم، 250مل، 10كجم) never clip or merge during canvas rendering.
 */
export function separateNumbersAndArabic(text) {
  return String(text ?? '')
    .replace(/(\d)([\u0600-\u06FF])/g, '$1 $2')
    .replace(/([\u0600-\u06FF])(\d)/g, '$1 $2')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function formatPrintDateTime(prefs) {
  const now = new Date();
  const parts = [];
  if (prefs.showDate) {
    parts.push(
      now.toLocaleDateString('ar-YE', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      })
    );
  }
  if (prefs.showTime) {
    parts.push(
      now.toLocaleTimeString('ar-YE', {
        hour: '2-digit',
        minute: '2-digit',
      })
    );
  }
  return parts.join(' - ');
}

function buildReceiptHeaderHtml({ docTitle, m }) {
  const { prefs, sizes, borderThick, ruleStyle, headerPadBottom, logoMaxPx, is58, fontWeight } = m;
  const shopNameText = String(prefs.shopName || '').trim();
  const addressText = String(prefs.address || '').trim();
  const phonesText = String(prefs.phones || '').trim();

  const logoImgHtml = prefs.logoBase64
    ? `<img src="${prefs.logoBase64}" alt="شعار المحل" class="th-logo" style="display:block;max-width:${logoMaxPx}px;max-height:${Math.round(logoMaxPx * 0.72)}px;width:auto;height:auto;object-fit:contain;filter:grayscale(1) contrast(2.2);background:#ffffff;margin:${prefs.logoPosition === 'side' ? '0' : '0 auto 6px'};" />`
    : '';

  const textLines = `
    ${prefs.showShopName && shopNameText ? `<div class="th-brand" style="font-size:${sizes.brand}px;line-height:${m.lineHeight};color:#000000;font-weight:${fontWeight};">${escapeHtml(separateNumbersAndArabic(shopNameText))}</div>` : ''}
    ${prefs.showAddress && addressText ? `<div class="th-address" style="font-size:${Math.max(11, sizes.footer)}px;line-height:${m.lineHeight};color:#000000;font-weight:${fontWeight};padding-top:2px;">${escapeHtml(separateNumbersAndArabic(addressText))}</div>` : ''}
    ${prefs.showPhones && phonesText ? `<div class="th-phones" dir="ltr" style="font-size:${Math.max(11, sizes.footer)}px;line-height:${m.lineHeight};color:#000000;font-weight:${fontWeight};padding-top:1px;letter-spacing:0.3px;">${escapeHtml(phonesText)}</div>` : ''}
    <div class="th-sub" style="font-size:${sizes.title}px;line-height:${Math.max(1.2, m.lineHeight - 0.05)};color:#000000;font-weight:${fontWeight};padding-top:${is58 ? 3 : 5}px;">${escapeHtml(docTitle)}</div>
  `;

  if (logoImgHtml && prefs.logoPosition === 'side') {
    return `
      <div class="th-header th-header-side" style="display:flex;align-items:center;justify-content:space-between;gap:${is58 ? 6 : 12}px;padding:${is58 ? 4 : 6}px 4px ${headerPadBottom}px;border-bottom:${borderThick}px ${ruleStyle} #000000;text-align:right;">
        <div style="flex:1;min-width:0;">${textLines}</div>
        <div style="flex-shrink:0;display:flex;align-items:center;justify-content:center;">${logoImgHtml}</div>
      </div>
    `;
  }

  return `
    <div class="th-header th-header-top" style="text-align:center;padding:${is58 ? 4 : 6}px 4px ${headerPadBottom}px;border-bottom:${borderThick}px ${ruleStyle} #000000;">
      ${logoImgHtml}
      ${textLines}
    </div>
  `;
}

function buildReceiptSignatureHtml(m) {
  const { prefs, sizes, fontWeight, is58, boxRadius, ruleStyle } = m;
  if (!prefs.showSignature) return '';
  return `
    <div class="th-signature" style="display:flex;align-items:flex-end;justify-content:space-between;gap:10px;border:1.5px ${ruleStyle} #000000;border-radius:${boxRadius}px;padding:${is58 ? 6 : 10}px ${is58 ? 6 : 10}px;margin:${is58 ? 6 : 8}px 0 4px;font-size:${Math.max(11, sizes.footer)}px;font-weight:${fontWeight};color:#000000;min-height:${is58 ? 40 : 54}px;box-sizing:border-box;page-break-inside:avoid;break-inside:avoid;">
      <div style="white-space:nowrap;">توقيع المستلم / الختم:</div>
      <div style="flex:1;border-bottom:1.5px ${ruleStyle} #000000;height:1px;margin-bottom:3px;"></div>
    </div>
  `;
}

function buildReceiptFooterHtml({ m, extraLine = '' }) {
  const { prefs, sizes, fontWeight, is58, ruleStyle } = m;
  const noteText = String(prefs.footerNote || '').trim();
  const stamp = formatPrintDateTime(prefs);
  const phonesText = String(prefs.phones || '').trim();

  return `
    <div style="border-top:1.5px ${ruleStyle === 'dashed' ? 'dashed' : 'dashed'} #000000;margin:${is58 ? 6 : 9}px 0 4px;width:100%;height:0;"></div>
    <div class="th-footer" style="text-align:center;font-size:${sizes.footer}px;color:#000000;font-weight:${fontWeight};line-height:${Math.max(1.3, m.lineHeight)};padding:4px 0 ${is58 ? 6 : 8}px;">
      ${noteText ? `<div class="th-footer-note">${escapeHtml(separateNumbersAndArabic(noteText))}</div>` : ''}
      ${prefs.showPhones && phonesText ? `<div dir="ltr" class="th-footer-phones" style="font-size:${sizes.footer + 1}px;letter-spacing:0.4px;">${escapeHtml(phonesText)}</div>` : ''}
      ${extraLine ? `<div>${escapeHtml(extraLine)}</div>` : ''}
      ${stamp ? `<div class="th-footer-stamp" style="font-size:${Math.max(10, sizes.footer - 2)}px;padding-top:2px;">${escapeHtml(stamp)}</div>` : ''}
    </div>
  `;
}

function wrapReceiptTable(tableInnerHtml, m) {
  const { borderThick, ruleStyle, radius, fontStack, fontWeight, sizes } = m;
  if (radius > 0) {
    return `
      <div class="th-table-frame" style="border:${borderThick}px ${ruleStyle} #000000;border-radius:${radius}px;overflow:hidden;box-sizing:border-box;">
        <table class="th-table" style="table-layout:fixed;width:100%;border-collapse:separate;border-spacing:0;color:#000000;font-family:${fontStack};font-weight:${fontWeight};font-size:${sizes.table}px;box-sizing:border-box;">
          ${tableInnerHtml}
        </table>
      </div>
    `;
  }
  return `
    <table class="th-table" style="table-layout:fixed;width:100%;border-collapse:separate;border-spacing:0;border-top:${borderThick}px ${ruleStyle} #000000;border-bottom:${borderThick}px ${ruleStyle} #000000;color:#000000;font-family:${fontStack};font-weight:${fontWeight};font-size:${sizes.table}px;box-sizing:border-box;">
      ${tableInnerHtml}
    </table>
  `;
}

/**
 * Generates a crisp, reference-style pure black-and-white thermal receipt
 * automatically applying ALL user preferences from «تصميم وإعدادات الطباعة»
 * (paperSize 80/58/A4, templateStyle, borderStyle, spacing, logo, shop/address/phones,
 * typography, showDate/showTime/showSignature, footerNote).
 */
export function buildThermalReceiptHtml(invoice, settings = {}, prefsOverride = null) {
  const m = getThermalMetrics(prefsOverride || getThermalSettings());
  const { prefs, widthPx, fontStack, fontWeight, sizes, is58, borderThick, borderHeader, ruleStyle, vSepStyle, rowSepStyle, boxRadius, radius, padOuter, lineHeight } = m;

  const cur = invoice.currency || settings.defaultCurrency || 'YER';
  const a = invoice.audit || {};
  const st = getStatusInfo(invoice);
  const items = Array.isArray(invoice.items) ? invoice.items : [];
  const lineResults = Array.isArray(a.lineResults) ? a.lineResults : [];
  const issues = (a.issues || []).filter(
    (i) => i.severity === 'danger' || i.type === 'price_spike' || i.severity === 'warn'
  );

  const formatNumOnly = (val) => formatMoneyPlain(val, cur).replace(/\s+\S+$/, '');
  const discountVal = Number(invoice.discount) || 0;
  const discountText =
    discountVal > 0 ? `- ${formatMoneyPlain(discountVal, cur)}` : '0.00';

  const kvRow = (label, valueHtml, { extraStyle = '', valueDir = '', wrap = false } = {}) => `
    <tr>
      <td align="right" style="text-align:right;vertical-align:top;white-space:nowrap;padding:${is58 ? 3 : 5}px ${m.padCellX}px ${is58 ? 3 : 5}px ${is58 ? 5 : 8}px;line-height:${lineHeight};color:#000000;font-weight:${fontWeight};${extraStyle}">${label}</td>
      <td align="left" ${valueDir ? `dir="${valueDir}"` : ''} style="text-align:left;vertical-align:top;padding:${is58 ? 3 : 5}px ${m.padCellX}px;line-height:${lineHeight};color:#000000;font-weight:${fontWeight};${wrap ? 'overflow-wrap:anywhere;' : 'white-space:nowrap;'}${extraStyle}">${valueHtml}</td>
    </tr>
  `;

  const solidRuleRow = `
    <tr>
      <td colspan="2" style="padding:3px 0;margin:0;">
        <div style="border-top:${borderThick}px ${ruleStyle} #000000;width:100%;height:0;"></div>
      </td>
    </tr>
  `;

  const thBase =
    `border-bottom:${borderHeader}px ${ruleStyle} #000000;padding:${m.padCellY}px ${m.padCellX}px ${m.padCellBottom}px;font-size:${sizes.table}px;line-height:${Math.max(1.2, lineHeight - 0.05)};color:#000000;font-weight:${fontWeight};vertical-align:middle;white-space:nowrap;`;

  const rowsHtml = items.length
    ? items
        .map((it, idx) => {
          const lr = lineResults[idx] || {};
          const isLast = idx === items.length - 1;
          const lineTotal =
            it.lineTotal !== '' && it.lineTotal !== null && it.lineTotal !== undefined
              ? Number(it.lineTotal)
              : Number(lr.expectedLine ?? (Number(it.qty) || 0) * (Number(it.unitPrice) || 0));
          const hasPriceDiff =
            lr.unitPriceDiff !== null &&
            lr.unitPriceDiff !== undefined &&
            Math.abs(lr.unitPriceDiff) >= 0.01;
          const flag =
            lr.hasError && !(hasPriceDiff && lr.unitPriceDiff > 0)
              ? '[فرق!]'
              : hasPriceDiff
                ? lr.unitPriceDiff > 0
                  ? `[+${lr.priceChangePct}%]`
                  : `[وفر ${Math.abs(lr.unitPriceDiff)}]`
                : '';

          const itemName = separateNumbersAndArabic(it.name || `بند ${idx + 1}`);
          const unitText = separateNumbersAndArabic(it.unit || '—') || '—';
          const rowBorder = isLast ? 'border-bottom:0;' : `border-bottom:${rowSepStyle};`;
          const tdBase = `padding:${m.padCellY}px ${m.padCellX}px ${m.padCellBottom}px;vertical-align:middle;color:#000000;font-weight:${fontWeight};font-size:${sizes.table}px;line-height:${lineHeight};${rowBorder}`;

          return `
            <tr class="th-item-row" style="page-break-inside:avoid;break-inside:avoid;">
              <td style="${tdBase}${vSepStyle}text-align:right;overflow-wrap:anywhere;">
                <div>${escapeHtml(itemName)}</div>
                ${flag ? `<div style="font-size:${sizes.itemFlag}px;line-height:1.3;padding-top:2px;">${escapeHtml(separateNumbersAndArabic(flag))}</div>` : ''}
              </td>
              <td style="${tdBase}${vSepStyle}text-align:center;overflow-wrap:anywhere;">${escapeHtml(unitText)}</td>
              <td style="${tdBase}${vSepStyle}text-align:center;white-space:nowrap;">${Number(it.qty) || 0}</td>
              <td style="${tdBase}${vSepStyle}text-align:center;direction:ltr;white-space:nowrap;">${escapeHtml(formatNumOnly(it.unitPrice))}</td>
              <td style="${tdBase}text-align:center;direction:ltr;white-space:nowrap;">${escapeHtml(formatNumOnly(lineTotal))}</td>
            </tr>
          `;
        })
        .join('')
    : `<tr class="th-item-row"><td colspan="5" style="text-align:center;padding:${m.padCellY}px 4px;font-size:${sizes.table}px;line-height:${lineHeight};color:#000000;font-weight:${fontWeight};">لا توجد بنود تفصيلية</td></tr>`;

  const alertsBlock =
    issues.length > 0
      ? `
        <div class="th-alerts" style="width:100%;text-align:right;padding:${is58 ? 5 : 8}px 2px 4px;page-break-inside:avoid;break-inside:avoid;">
          <div class="th-alerts-title" style="padding:2px 0 4px;font-size:${sizes.alertTitle}px;line-height:${lineHeight};color:#000000;font-weight:${fontWeight};">التنبيهات (${issues.length}):</div>
          ${issues
            .map(
              (iss) =>
                `<div class="th-alert-line" style="padding:2px 0;font-size:${sizes.alertLine}px;line-height:${lineHeight};color:#000000;font-weight:${fontWeight};">- ${escapeHtml(separateNumbersAndArabic(iss.title))}</div>`
            )
            .join('')}
        </div>
      `
      : '';

  const supplierLabel = separateNumbersAndArabic(invoice.supplierName || 'غير محدد');
  const outerBorder = radius > 0 ? `border:1.5px ${ruleStyle} #000000;border-radius:${radius}px;` : '';

  return `
    <div
      class="thermal-receipt th-tpl-${prefs.templateStyle} th-brd-${prefs.borderStyle}"
      dir="rtl"
      lang="ar"
      style="width:${widthPx}px;max-width:${widthPx}px;margin:0;padding:${padOuter}px;background:#ffffff;color:#000000;font-family:${fontStack};font-size:${sizes.table}px;font-weight:${fontWeight};line-height:${lineHeight};letter-spacing:0;box-sizing:border-box;text-align:right;${outerBorder}"
    >
      <!-- 1. Header & Logo -->
      ${buildReceiptHeaderHtml({ docTitle: 'سند تدقيق فاتورة مشتريات', m })}

      <!-- 2. Invoice Metadata (2-column Grid) -->
      <div
        class="th-meta-grid"
        style="display:grid;grid-template-columns:1.25fr 0.75fr;gap:${is58 ? 4 : 6}px ${is58 ? 6 : 10}px;padding:${m.padMetaY}px ${m.padMetaX}px;font-size:${sizes.meta}px;line-height:${lineHeight};color:#000000;font-weight:${fontWeight};box-sizing:border-box;"
      >
        <div style="text-align:right;overflow-wrap:anywhere;">المورد: ${escapeHtml(supplierLabel)}</div>
        ${prefs.showDate ? `<div style="text-align:left;white-space:nowrap;">التاريخ: <span dir="ltr">${escapeHtml(invoice.date || '—')}</span></div>` : `<div style="text-align:left;white-space:nowrap;">العملة: ${escapeHtml(cur)}</div>`}
        <div style="text-align:right;overflow-wrap:anywhere;">رقم الفاتورة: <span dir="ltr">${escapeHtml(invoice.invoiceNumber || 'بدون رقم')}</span></div>
        ${prefs.showDate ? `<div style="text-align:left;white-space:nowrap;">العملة: ${escapeHtml(cur)}</div>` : '<div></div>'}
      </div>

      <!-- 3. 5-Column Bordered Items Table -->
      ${wrapReceiptTable(
        `
        <colgroup>
          <col style="width:38%;" />
          <col style="width:15%;" />
          <col style="width:12%;" />
          <col style="width:17%;" />
          <col style="width:18%;" />
        </colgroup>
        <thead>
          <tr>
            <th style="${thBase}${vSepStyle}text-align:right;">الصنف</th>
            <th style="${thBase}${vSepStyle}text-align:center;">الوحدة</th>
            <th style="${thBase}${vSepStyle}text-align:center;">الكمية</th>
            <th style="${thBase}${vSepStyle}text-align:center;">السعر</th>
            <th style="${thBase}text-align:center;">الإجمالي</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
        `,
        m
      )}

      <!-- 4. Totals & Audit Summary -->
      <table class="th-kv" style="width:100%;border-collapse:separate;border-spacing:0;margin-top:4px;color:#000000;font-family:${fontStack};font-weight:${fontWeight};font-size:${sizes.totals}px;">
        <tbody>
          ${kvRow('الإجمالي الفرعي:', escapeHtml(formatMoneyPlain(a.computedSubtotal ?? invoice.statedTotal, cur)), { extraStyle: `font-size:${sizes.totals}px;` })}
          ${kvRow('الخصم:', escapeHtml(discountText), { extraStyle: `font-size:${sizes.totals}px;` })}
          ${Number(invoice.taxRate) > 0 ? kvRow(`الضريبة (${invoice.taxRate}%):`, escapeHtml(formatMoneyPlain(a.computedTax, cur)), { extraStyle: `font-size:${sizes.totals}px;` }) : ''}
          ${solidRuleRow}
          ${kvRow('الإجمالي النهائي:', escapeHtml(formatMoneyPlain(a.computedTotal ?? invoice.statedTotal, cur)), { extraStyle: `font-size:${sizes.grandTotal}px;` })}
          ${
            Math.abs(a.totalDiff || 0) > 0.01
              ? `
            ${kvRow('المسجل بالفاتورة:', escapeHtml(formatMoneyPlain(invoice.statedTotal, cur)), { extraStyle: `font-size:${sizes.auditDiff}px;` })}
            ${kvRow('الفرق المكتشف:', `${escapeHtml(formatMoneyPlain(Math.abs(a.totalDiff), cur))} ${a.totalDiff > 0 ? '(زيادة)' : '(نقص)'}`, { extraStyle: `font-size:${sizes.auditDiff}px;` })}
          `
              : ''
          }
        </tbody>
      </table>

      <div
        class="th-status-box"
        style="text-align:center;border:${borderHeader}px ${ruleStyle} #000000;border-radius:${boxRadius}px;padding:${is58 ? 6 : 8}px 6px ${is58 ? 8 : 11}px;margin:${is58 ? 6 : 8}px 0 4px;font-size:${sizes.status}px;line-height:${lineHeight};color:#000000;font-weight:${fontWeight};page-break-inside:avoid;break-inside:avoid;"
      >
        حالة التدقيق: ${escapeHtml(st.short)} (${a.score ?? 100}/100)
      </div>

      ${alertsBlock}
      ${buildReceiptSignatureHtml(m)}
      ${buildReceiptFooterHtml({ m, extraLine: 'مدقق فواتير تموينات التعاون' })}
    </div>
  `;
}

const ARABIC_WEEKDAYS = [
  'الأحد',
  'الاثنين',
  'الثلاثاء',
  'الأربعاء',
  'الخميس',
  'الجمعة',
  'السبت',
];

function formatCommercialDate(isoDate) {
  const raw = String(isoDate || '').trim();
  const match = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (!match) return raw || '—';
  const y = Number(match[1]);
  const mo = Number(match[2]);
  const d = Number(match[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  const dayName = Number.isNaN(dt.getTime()) ? '' : ARABIC_WEEKDAYS[dt.getUTCDay()];
  const slashDate = `${y}/${String(mo).padStart(2, '0')}/${String(d).padStart(2, '0')}`;
  return dayName ? `${dayName} ${slashDate}` : slashDate;
}

function formatNumberCommas(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0';
  const rounded = Math.round(n * 100) / 100;
  const hasDecimals = Math.abs(rounded - Math.round(rounded)) > 0.001;
  return rounded.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: hasDecimals ? 2 : 0,
  });
}

/**
 * Official Commercial Thermal Sales Receipt (80mm / 576px default, adapts to 58mm / A4 & Print Designer settings).
 * Pure black-and-white 1-bit Monochrome ready, preserving separateNumbersAndArabic Regex.
 */
export function buildSalesReceiptHtml(sale, settings = {}, prefsOverride = null) {
  const m = getThermalMetrics(prefsOverride || getThermalSettings());
  const {
    prefs,
    widthPx,
    fontStack,
    fontWeight,
    sizes,
    is58,
    isRounded,
    borderThick,
    borderHeader,
    ruleStyle,
    padOuter,
    lineHeight,
    logoMaxPx,
    headerPadBottom,
  } = m;

  const items = Array.isArray(sale.items) ? sale.items : [];
  const totalQtyVal = items.reduce((sum, it) => sum + Math.max(0, Number(it.qty) || 0), 0);
  const totalQtyClean = Math.round(totalQtyVal * 1000) / 1000;

  const subtotalVal =
    sale.subtotal !== undefined && sale.subtotal !== null
      ? Number(sale.subtotal) || 0
      : items.reduce((sum, it) => sum + (Number(it.qty) || 0) * (Number(it.unitPrice) || 0), 0);
  const discountVal = Math.max(0, Number(sale.discount) || 0);
  const totalVal =
    sale.total !== undefined && sale.total !== null
      ? Number(sale.total) || 0
      : Math.max(0, subtotalVal - discountVal);

  const isCredit = sale.paymentType === 'credit' || sale.paymentType === 'آجل';
  const invoiceTypeTitle = isCredit ? 'فاتورة بيع آجل' : 'فاتورة بيع نقد';

  const rawCustomer = String(sale.customerName || '').trim();
  const isCashCustomer = !rawCustomer || rawCustomer === 'عميل نقدي';
  const customerDisplay = isCashCustomer
    ? 'عميل نقدي'
    : `السيد / ${separateNumbersAndArabic(rawCustomer)} المحترم`;

  const prevBalanceVal = Math.max(0, Number(sale.previousBalance) || 0);
  const hasPrevBalance = prevBalanceVal > 0;
  const balanceDueVal = hasPrevBalance
    ? isCredit
      ? Math.round((prevBalanceVal + totalVal) * 100) / 100
      : Math.round(prevBalanceVal * 100) / 100
    : 0;

  const cardRadius = isRounded ? (is58 ? 8 : 12) : 0;
  const boxBorder = `${borderHeader}px ${ruleStyle} #000000`;

  // Header contact single-line assembly (honors showAddress / showPhones toggles)
  const addressText = prefs.showAddress ? String(prefs.address || '').trim() : '';
  const phonesText = prefs.showPhones ? String(prefs.phones || '').trim() : '';
  const contactParts = [];
  if (addressText) {
    contactParts.push(`<span>العنوان: ${escapeHtml(separateNumbersAndArabic(addressText))}</span>`);
  }
  if (phonesText) {
    contactParts.push(`<span>هاتف: <span dir="ltr" style="display:inline-block;">${escapeHtml(phonesText)}</span></span>`);
  }
  const contactLineHtml = contactParts.length
    ? `<div class="th-address" style="font-size:${Math.max(11, sizes.meta - 1)}px;line-height:${lineHeight};color:#000000;font-weight:${fontWeight};padding-top:3px;">${contactParts.join(' &nbsp; ')}</div>`
    : '';

  const shopNameText = String(prefs.shopName || '').trim();
  const logoImgHtml = prefs.logoBase64
    ? `<img src="${prefs.logoBase64}" alt="شعار المحل" class="th-logo" style="display:block;max-width:${logoMaxPx}px;max-height:${Math.round(logoMaxPx * 0.72)}px;width:auto;height:auto;object-fit:contain;filter:grayscale(1) contrast(2.2);background:#ffffff;margin:${prefs.logoPosition === 'side' ? '0' : '0 auto 5px'};" />`
    : '';

  const headerTopLines = `
    ${prefs.showShopName && shopNameText ? `<div class="th-brand" style="font-size:${sizes.brand}px;line-height:${lineHeight};color:#000000;font-weight:${fontWeight};">${escapeHtml(separateNumbersAndArabic(shopNameText))}</div>` : ''}
    ${contactLineHtml}
  `;

  const headerHtml =
    logoImgHtml && prefs.logoPosition === 'side'
      ? `
        <div class="th-header th-header-side" style="display:flex;align-items:center;justify-content:space-between;gap:${is58 ? 6 : 12}px;padding:${is58 ? 4 : 6}px 4px ${Math.max(10, headerPadBottom + 4)}px;border-bottom:${borderThick}px ${ruleStyle} #000000;text-align:right;">
          <div style="flex:1;min-width:0;text-align:center;">${headerTopLines}</div>
          <div style="flex-shrink:0;display:flex;align-items:center;justify-content:center;">${logoImgHtml}</div>
        </div>
      `
      : `
        <div class="th-header th-header-top" style="text-align:center;padding:${is58 ? 4 : 6}px 4px ${Math.max(10, headerPadBottom + 4)}px;border-bottom:${borderThick}px ${ruleStyle} #000000;">
          ${logoImgHtml}
          ${headerTopLines}
        </div>
      `;

  // Clean horizontal-only table rows (no cluttered vertical borders!)
  const thBase =
    `border-top:${borderThick}px ${ruleStyle} #000000;border-bottom:${borderThick}px ${ruleStyle} #000000;padding:${m.padCellY}px ${m.padCellX}px ${m.padCellBottom + 4}px;font-size:${sizes.table}px;line-height:${Math.max(1.2, lineHeight - 0.05)};color:#000000;font-weight:${fontWeight};vertical-align:middle;white-space:nowrap;`;

  const rowsHtml = items.length
    ? items
        .map((it, idx) => {
          const qty = Number(it.qty) || 0;
          const unitPrice = Number(it.unitPrice) || 0;
          const lineTotal = qty * unitPrice;
          const itemName = separateNumbersAndArabic(it.name || `صنف ${idx + 1}`);
          const unitText = separateNumbersAndArabic(it.unit || 'حبة') || 'حبة';
          const isLast = idx === items.length - 1;
          const rowBorder = isLast
            ? `border-bottom:${borderThick}px ${ruleStyle} #000000;`
            : `border-bottom:${prefs.templateStyle === 'dashed' ? '1px dashed #000000' : '1px solid #000000'};`;
          const tdBase = `padding:${m.padCellY}px ${m.padCellX}px ${m.padCellBottom + 4}px;vertical-align:middle;color:#000000;font-weight:${fontWeight};font-size:${sizes.table}px;line-height:${lineHeight};${rowBorder}`;

          return `
            <tr class="th-item-row" style="page-break-inside:avoid;break-inside:avoid;">
              <td style="${tdBase}text-align:right;overflow-wrap:anywhere;">${escapeHtml(itemName)}</td>
              <td style="${tdBase}text-align:center;overflow-wrap:anywhere;">${escapeHtml(unitText)}</td>
              <td style="${tdBase}text-align:center;white-space:nowrap;">${escapeHtml(formatNumberCommas(qty))}</td>
              <td style="${tdBase}text-align:center;direction:ltr;white-space:nowrap;">${escapeHtml(formatNumberCommas(unitPrice))}</td>
              <td style="${tdBase}text-align:center;direction:ltr;white-space:nowrap;">${escapeHtml(formatNumberCommas(lineTotal))}</td>
            </tr>
          `;
        })
        .join('')
    : `<tr class="th-item-row"><td colspan="5" style="text-align:center;padding:${m.padCellY}px 4px ${m.padCellBottom + 4}px;border-bottom:${borderThick}px ${ruleStyle} #000000;font-size:${sizes.table}px;line-height:${lineHeight};color:#000000;font-weight:${fontWeight};">لا توجد أصناف</td></tr>`;

  const formattedDate = formatCommercialDate(sale.date);
  const totalTafqeet = separateNumbersAndArabic(tafqeetYemeni(totalVal));
  const balanceTafqeet = hasPrevBalance ? separateNumbersAndArabic(tafqeetYemeni(balanceDueVal)) : '';

  const footerNoteText = String(prefs.footerNote || '').trim();
  const timeStamp = prefs.showTime
    ? new Date().toLocaleTimeString('ar-YE', { hour: '2-digit', minute: '2-digit' })
    : '';

  return `
    <div
      class="thermal-receipt thermal-sales-receipt th-tpl-${prefs.templateStyle} th-brd-${prefs.borderStyle}"
      dir="rtl"
      lang="ar"
      style="width:${widthPx}px;max-width:${widthPx}px;margin:0;padding:${padOuter}px;background:#ffffff;color:#000000;font-family:${fontStack};font-size:${sizes.table}px;font-weight:${fontWeight};line-height:${lineHeight};letter-spacing:0;box-sizing:border-box;text-align:right;"
    >
      <!-- 1. Commercial Top Header -->
      ${headerHtml}
      <div class="th-sub" style="text-align:center;font-size:${sizes.title}px;line-height:${Math.max(1.25, lineHeight)};color:#000000;font-weight:${fontWeight};padding:${is58 ? 4 : 5}px 4px ${is58 ? 10 : 14}px;border-bottom:${borderThick}px ${ruleStyle} #000000;">
        ${escapeHtml(invoiceTypeTitle)}
      </div>

      <!-- 2. Two Side-by-Side Rounded Boxes (Customer | Invoice# & Arabic Date) -->
      <div
        class="th-dual-boxes"
        style="display:grid;grid-template-columns:1.2fr 1fr;gap:${is58 ? 5 : 8}px;margin:${is58 ? 6 : 10}px 0;box-sizing:border-box;"
      >
        <div
          class="th-customer-box"
          style="border:${boxBorder};border-radius:${cardRadius}px;padding:${is58 ? 6 : 8}px ${is58 ? 8 : 12}px ${is58 ? 10 : 14}px;display:flex;align-items:center;justify-content:center;text-align:center;font-size:${sizes.meta}px;line-height:${lineHeight};font-weight:${fontWeight};color:#000000;overflow-wrap:anywhere;box-sizing:border-box;"
        >
          ${escapeHtml(customerDisplay)}
        </div>
        <div
          class="th-invmeta-box"
          style="border:${boxBorder};border-radius:${cardRadius}px;padding:${is58 ? 6 : 7}px ${is58 ? 7 : 11}px ${is58 ? 10 : 14}px;display:flex;flex-direction:column;justify-content:center;gap:4px;text-align:right;font-size:${Math.max(10, sizes.meta - 1)}px;line-height:${lineHeight};font-weight:${fontWeight};color:#000000;box-sizing:border-box;"
        >
          <div style="white-space:nowrap;">رقم <span dir="ltr" style="display:inline-block;">${escapeHtml(sale.invoiceNumber || '—')}</span></div>
          ${prefs.showDate ? `<div style="overflow-wrap:anywhere;">التاريخ : <span style="display:inline-block;">${escapeHtml(separateNumbersAndArabic(formattedDate))}</span></div>` : ''}
        </div>
      </div>

      <!-- 3. 5-Column Clean Horizontal-Only Table -->
      <table
        class="th-table"
        style="table-layout:fixed;width:100%;border-collapse:collapse;border-spacing:0;color:#000000;font-family:${fontStack};font-weight:${fontWeight};font-size:${sizes.table}px;box-sizing:border-box;"
      >
        <colgroup>
          <col style="width:38%;" />
          <col style="width:15%;" />
          <col style="width:12%;" />
          <col style="width:17%;" />
          <col style="width:18%;" />
        </colgroup>
        <thead>
          <tr>
            <th style="${thBase}text-align:right;">الصنف</th>
            <th style="${thBase}text-align:center;">الوحدة</th>
            <th style="${thBase}text-align:center;">الكمية</th>
            <th style="${thBase}text-align:center;">السعر</th>
            <th style="${thBase}text-align:center;">الإجمالي</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>

      <!-- 4. Totals Row (Single Line: Qty right | Total flush left) -->
      ${
        discountVal > 0
          ? `<table style="width:100%;border-collapse:collapse;margin-top:4px;color:#000000;font-family:${fontStack};font-weight:${fontWeight};font-size:${Math.max(11, sizes.totals - 2)}px;">
              <tr>
                <td align="right" style="text-align:right;padding:4px 4px 2px;white-space:nowrap;">المجموع: ${escapeHtml(formatNumberCommas(subtotalVal))} ر.ي</td>
                <td align="left" style="text-align:left;padding:4px 4px 2px;white-space:nowrap;">الخصم: - ${escapeHtml(formatNumberCommas(discountVal))} ر.ي</td>
              </tr>
            </table>`
          : ''
      }
      <table
        class="th-total-line"
        style="width:100%;border-collapse:collapse;margin-top:2px;color:#000000;font-family:${fontStack};font-weight:${fontWeight};font-size:${sizes.grandTotal}px;page-break-inside:avoid;break-inside:avoid;"
      >
        <tr>
          <td align="right" style="text-align:right;padding:${is58 ? 6 : 8}px 4px ${is58 ? 8 : 11}px;white-space:nowrap;line-height:${lineHeight};">الكمية ${escapeHtml(formatNumberCommas(totalQtyClean))}</td>
          <td align="left" style="text-align:left;padding:${is58 ? 6 : 8}px 4px ${is58 ? 8 : 11}px;white-space:nowrap;line-height:${lineHeight};">الإجمالي ${escapeHtml(formatNumberCommas(totalVal))} ر.ي</td>
        </tr>
      </table>

      <!-- 5. Tafqeet Box (Rounded Rectangle) -->
      <div
        class="th-tafqeet-box"
        style="border:${boxBorder};border-radius:${cardRadius}px;padding:${is58 ? 6 : 8}px ${is58 ? 10 : 14}px ${is58 ? 11 : 15}px;margin:${is58 ? 5 : 7}px 0;text-align:center;font-size:${Math.max(11, sizes.totals - 1)}px;font-weight:${fontWeight};line-height:${lineHeight};color:#000000;box-sizing:border-box;overflow-wrap:anywhere;page-break-inside:avoid;break-inside:avoid;"
      >
        ${escapeHtml(totalTafqeet)}
      </div>

      <!-- 6. Optional Previous Balance Box -->
      ${
        hasPrevBalance
          ? `
        <div
          class="th-balance-box"
          style="border:${borderThick}px ${ruleStyle} #000000;border-radius:${cardRadius}px;padding:${is58 ? 6 : 8}px ${is58 ? 10 : 16}px ${is58 ? 11 : 15}px;margin:${is58 ? 5 : 7}px 0;text-align:center;font-size:${Math.max(11, sizes.totals - 1)}px;font-weight:${fontWeight};line-height:${lineHeight};color:#000000;box-sizing:border-box;overflow-wrap:anywhere;page-break-inside:avoid;break-inside:avoid;"
        >
          <div>الرصيد عليكم ${escapeHtml(formatNumberCommas(balanceDueVal))} ر.ي</div>
          <div style="font-size:${Math.max(10, sizes.meta - 1)}px;padding-top:2px;">(${escapeHtml(balanceTafqeet)})</div>
        </div>`
          : ''
      }

      ${buildReceiptSignatureHtml(m)}

      <!-- 7. Commercial Footer Policy + Closing Rule -->
      <div class="th-footer" style="text-align:center;font-size:${Math.max(11, sizes.footer)}px;color:#000000;font-weight:${fontWeight};line-height:${Math.max(1.35, lineHeight)};padding:${is58 ? 6 : 8}px 6px ${is58 ? 8 : 12}px;">
        ${footerNoteText ? `<div class="th-footer-note">${escapeHtml(separateNumbersAndArabic(footerNoteText))}</div>` : ''}
        ${timeStamp ? `<div class="th-footer-stamp" style="font-size:${Math.max(10, sizes.footer - 2)}px;padding-top:3px;">${escapeHtml(timeStamp)}</div>` : ''}
      </div>
      <div style="border-top:${borderThick}px ${ruleStyle} #000000;margin:2px 0 ${is58 ? 4 : 6}px;width:100%;height:0;"></div>
    </div>
  `;
}

/**
 * Strict 1-bit Monochrome Threshold filter:
 * Any pixel darker than threshold (190) becomes pure #000000, lighter becomes pure #FFFFFF.
 * Eliminates all gray anti-aliasing blur around Arabic letters for sharp thermal heads.
 */
function applyThermalMonochromeThreshold(canvas, threshold = 190) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return canvas;
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 128) {
      d[i] = 255;
      d[i + 1] = 255;
      d[i + 2] = 255;
      d[i + 3] = 255;
      continue;
    }
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const bw = lum < threshold ? 0 : 255;
    d[i] = bw;
    d[i + 1] = bw;
    d[i + 2] = bw;
    d[i + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

/**
 * Renders a thermal receipt HTML template into a razor-sharp 1-bit monochrome canvas
 * (576px for 80mm or 384px for 58mm, scale: 1) using saved thermal preferences.
 */
export async function renderThermalReceiptCanvas(
  invoice,
  settings = {},
  { threshold = 190, thermalSettings = null, htmlBuilder = null } = {}
) {
  const m = getThermalMetrics(thermalSettings || getThermalSettings());
  const { widthPx, fontFamily, fontWeight, sizes } = m;
  const builder = typeof htmlBuilder === 'function' ? htmlBuilder : buildThermalReceiptHtml;

  if (document.fonts?.load && (fontFamily === 'Cairo' || fontFamily === 'Tajawal')) {
    try {
      await Promise.all([
        document.fonts.load(`${fontWeight} ${sizes.title}px "${fontFamily}"`),
        document.fonts.load(`${fontWeight} ${sizes.brand}px "${fontFamily}"`),
        document.fonts.load(`${fontWeight} ${sizes.table}px "${fontFamily}"`),
      ]);
      await document.fonts.ready;
    } catch {
      // fallback gracefully to Tahoma / Arial offline
    }
  }

  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:-10000px;top:0;width:${widthPx}px;margin:0;padding:0;background:#ffffff;z-index:-1;`;
  host.innerHTML = builder(invoice, settings, m.prefs);
  document.body.appendChild(host);

  try {
    const target = host.firstElementChild || host;
    const canvas = await html2canvas(target, {
      scale: 1,
      useCORS: true,
      backgroundColor: '#ffffff',
      width: widthPx,
      windowWidth: widthPx,
      logging: false,
      onclone(clonedDoc) {
        clonedDoc
          .querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"], link[rel="manifest"]')
          .forEach((el) => el.remove());
        clonedDoc.querySelectorAll('link[rel="stylesheet"]').forEach((el) => {
          const href = el.getAttribute('href') || '';
          if (!href.includes('fonts.googleapis.com')) {
            el.remove();
          }
        });
      },
    });

    applyThermalMonochromeThreshold(canvas, threshold);
    return canvas;
  } finally {
    host.remove();
  }
}

/**
 * Generates a sharp, pure black-and-white thermal PDF Blob sized dynamically
 * (72mm wide for 80mm paper, 48mm wide for 58mm paper) using saved thermal preferences.
 */
export async function generateThermalPdfBlob(
  invoice,
  settings = {},
  thermalSettings = null,
  { htmlBuilder = null, filename = 'receipt.pdf' } = {}
) {
  const m = getThermalMetrics(thermalSettings || getThermalSettings());
  const pageWidthMm = m.pageWidthMm;
  const canvas = await renderThermalReceiptCanvas(invoice, settings, {
    threshold: 190,
    thermalSettings: m.prefs,
    htmlBuilder,
  });

  const pdfHeight = Math.max(20, Number(((canvas.height * pageWidthMm) / canvas.width).toFixed(1)));
  const orientation = pdfHeight >= pageWidthMm ? 'portrait' : 'landscape';

  const pdf = new jsPDF({
    orientation,
    unit: 'mm',
    format: [pageWidthMm, pdfHeight],
    compress: true,
  });

  const imgData = canvas.toDataURL('image/png');
  pdf.addImage(imgData, 'PNG', 0, 0, pageWidthMm, pdfHeight, '', 'SLOW');

  const blob = pdf.output('blob');
  const safeName = filename || 'receipt.pdf';
  const file =
    typeof File !== 'undefined'
      ? new File([blob], safeName, { type: 'application/pdf' })
      : null;

  return {
    blob,
    file,
    filename: safeName,
    widthMm: pageWidthMm,
    heightMm: pdfHeight,
    widthPx: canvas.width,
    heightPx: canvas.height,
  };
}

function getOrCreatePrintStage() {
  let stage = document.getElementById('print-stage');
  if (!stage) {
    stage = document.createElement('div');
    stage.id = 'print-stage';
    stage.className = 'print-stage';
    document.body.appendChild(stage);
  }
  return stage;
}

function setDynamicPageRule(cssText) {
  let styleEl = document.getElementById('dynamic-print-page');
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = 'dynamic-print-page';
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = cssText;
}

/**
 * Triggers lightweight Native Browser Print (window.print) with pure HTML/CSS layout
 * matching saved thermal paper width (72mm for 80mm / 48mm for 58mm).
 */
export function printThermalReceipt(
  invoice,
  settings = {},
  thermalSettings = null,
  { htmlBuilder = null } = {}
) {
  const m = getThermalMetrics(thermalSettings || getThermalSettings());
  const builder = typeof htmlBuilder === 'function' ? htmlBuilder : buildThermalReceiptHtml;
  const stage = getOrCreatePrintStage();
  stage.innerHTML = builder(invoice, settings, m.prefs);

  setDynamicPageRule(`
    @media print {
      @page {
        size: ${m.pageWidthMm}mm auto;
        margin: 0mm;
      }
    }
  `);

  document.body.dataset.printMode = 'thermal';

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    delete document.body.dataset.printMode;
    stage.innerHTML = '';
    setDynamicPageRule('');
    window.removeEventListener('afterprint', cleanup);
  };

  window.addEventListener('afterprint', cleanup);
  setTimeout(() => {
    window.print();
    setTimeout(cleanup, 3000);
  }, 50);
}

/**
 * Triggers native vector HTML A4 RTL Arabic printing (Save as PDF with perfect connected Arabic shaping).
 */
export function printA4Report(invoice, settings = {}) {
  const stage = getOrCreatePrintStage();
  stage.innerHTML = buildA4ReportHtml(invoice, settings, { forPrint: true });

  setDynamicPageRule(`
    @media print {
      @page {
        size: A4 portrait;
        margin: 8mm;
      }
    }
  `);

  document.body.dataset.printMode = 'a4';

  const cleanup = () => {
    delete document.body.dataset.printMode;
    stage.innerHTML = '';
    setDynamicPageRule('');
    window.removeEventListener('afterprint', cleanup);
  };

  window.addEventListener('afterprint', cleanup);
  setTimeout(() => {
    window.print();
    setTimeout(cleanup, 1500);
  }, 120);
}

/**
 * Generates crisp A4 RTL Arabic HTML report styled with Cairo font, letter-spacing: 0 (preserves connected Arabic ligatures!),
 * and table-layout: fixed + strict colgroup widths so الكمية never wraps or drops outside its row.
 */
export function buildA4ReportHtml(invoice, settings = {}, { forPrint = false } = {}) {
  const cur = invoice.currency || settings.defaultCurrency || 'YER';
  const a = invoice.audit || {};
  const st = getStatusInfo(invoice);
  const items = Array.isArray(invoice.items) ? invoice.items : [];
  const lineResults = Array.isArray(a.lineResults) ? a.lineResults : [];
  const issues = a.issues || [];
  const printedAt = new Date().toLocaleString('ar-YE', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const rowsHtml = items.length
    ? items
        .map((it, idx) => {
          const lr = lineResults[idx] || {};
          const expected = Number(lr.expectedLine ?? (Number(it.qty) || 0) * (Number(it.unitPrice) || 0));
          const stated =
            it.lineTotal !== '' && it.lineTotal !== null && it.lineTotal !== undefined
              ? Number(it.lineTotal)
              : expected;
          const hasPriceDiff = lr.unitPriceDiff !== null && lr.unitPriceDiff !== undefined && Math.abs(lr.unitPriceDiff) >= 0.01;
          const isIncrease = hasPriceDiff && lr.unitPriceDiff > 0;
          const isSaving = hasPriceDiff && lr.unitPriceDiff < 0;
          const rowBg = lr.hasError ? '#fff1f2' : lr.hasWarn ? '#fffbeb' : isSaving ? '#f0fdf4' : idx % 2 === 1 ? '#f8faf8' : '#ffffff';
          const qtyText = `${Number(it.qty) || 0}`;
          const unitText = String(it.unit || '').trim();
          const prevSup = lr.prevSupplier ? ` (${escapeHtml(lr.prevSupplier)})` : '';

          return `
            <tr style="background:${rowBg};page-break-inside:avoid;">
              <td style="padding:9px 4px;border-bottom:1px solid #e5e7eb;text-align:center;color:#6b7280;vertical-align:middle;white-space:nowrap;">${idx + 1}</td>
              <td style="padding:9px 8px;border-bottom:1px solid #e5e7eb;text-align:right;vertical-align:middle;overflow-wrap:anywhere;letter-spacing:0;">
                <div style="font-weight:700;color:#111915;letter-spacing:0;">${escapeHtml(it.name || `بند ${idx + 1}`)}</div>
                ${
                  isIncrease
                    ? `<div style="font-size:10.5px;color:#be123c;margin-top:2px;letter-spacing:0;">ارتفاع: السابق ${escapeHtml(formatMoneyPlain(lr.lastPrice, cur))}${prevSup} ← الجديد ${escapeHtml(formatMoneyPlain(it.unitPrice, cur))} (+${lr.priceChangePct}%)</div>`
                    : isSaving
                      ? `<div style="font-size:10.5px;color:#0b6e4f;margin-top:2px;letter-spacing:0;">وفر ${escapeHtml(formatMoneyPlain(Math.abs(lr.unitPriceDiff), cur))}${lr.isOtherSupplier ? ` مقارنة بـ ${escapeHtml(lr.prevSupplier || 'مورد آخر')}` : prevSup} (${lr.priceChangePct}%)</div>`
                      : ''
                }
              </td>
              <td style="padding:9px 4px;border-bottom:1px solid #e5e7eb;text-align:center;vertical-align:middle;white-space:nowrap;font-weight:700;letter-spacing:0;">${escapeHtml(qtyText)}</td>
              <td style="padding:9px 4px;border-bottom:1px solid #e5e7eb;text-align:center;vertical-align:middle;white-space:nowrap;color:#374151;letter-spacing:0;">${escapeHtml(unitText || '—')}</td>
              <td style="padding:9px 6px;border-bottom:1px solid #e5e7eb;text-align:center;vertical-align:middle;direction:ltr;white-space:nowrap;letter-spacing:0;">${escapeHtml(formatMoneyPlain(it.unitPrice, cur).replace(/\s+\S+$/, ''))}</td>
              <td style="padding:9px 6px;border-bottom:1px solid #e5e7eb;text-align:center;vertical-align:middle;direction:ltr;white-space:nowrap;letter-spacing:0;">${escapeHtml(formatMoneyPlain(expected, cur).replace(/\s+\S+$/, ''))}</td>
              <td style="padding:9px 6px;border-bottom:1px solid #e5e7eb;text-align:center;vertical-align:middle;direction:ltr;font-weight:700;color:${lr.hasError ? '#be123c' : '#111915'};white-space:nowrap;letter-spacing:0;">${escapeHtml(formatMoneyPlain(stated, cur).replace(/\s+\S+$/, ''))}</td>
            </tr>
          `;
        })
        .join('')
    : `<tr><td colspan="7" style="padding:20px;text-align:center;color:#6b7280;">لم يتم تسجيل بنود تفصيلية لهذه الفاتورة</td></tr>`;

  const issuesHtml =
    issues.length === 0
      ? `
        <div style="background:#e6f4ee;border:1px solid #9bd5bd;border-radius:10px;padding:12px 14px;color:#065f46;font-size:12.5px;letter-spacing:0;">
          <strong>الفاتورة مطابقة وسليمة 100%</strong> — جميع البنود والضرائب والإجمالي النهائي مطابقة دون أي فروقات أو قفزات سعرية.
        </div>
      `
      : issues
          .map((iss) => {
            const isDanger = iss.severity === 'danger';
            const isOk = iss.severity === 'ok';
            const bg = isDanger ? '#fff1f2' : isOk ? '#e6f4ee' : '#fffbeb';
            const border = isDanger ? '#fda4af' : isOk ? '#9bd5bd' : '#fcd34d';
            const accent = isDanger ? '#be123c' : isOk ? '#0b6e4f' : '#ea580c';
            const titleCol = isDanger ? '#9f1239' : isOk ? '#065f46' : '#9a3412';
            return `
              <div style="background:${bg};border:1px solid ${border};border-right:4px solid ${accent};border-radius:8px;padding:9px 12px;margin-bottom:7px;page-break-inside:avoid;letter-spacing:0;">
                <div style="font-weight:700;font-size:12.5px;color:${titleCol};letter-spacing:0;">${escapeHtml(iss.title)}</div>
                <div style="font-size:11.5px;color:#374151;margin-top:2px;line-height:1.5;letter-spacing:0;">${escapeHtml(iss.detail)}</div>
              </div>
            `;
          })
          .join('');

  const widthStyle = forPrint ? 'width:100%;max-width:100%;padding:6px 4px;' : 'width:794px;padding:30px 32px;';

  return `
    <div dir="rtl" lang="ar" class="a4-report-sheet" style="${widthStyle}background:#ffffff;color:#111915;font-family:${ARABIC_PRINT_FONT};box-sizing:border-box;line-height:1.45;letter-spacing:0;word-spacing:normal;">
      <!-- Top Brand Banner -->
      <div style="background:linear-gradient(135deg,#0b6e4f 0%,#084d37 100%);color:#ffffff;border-radius:12px;padding:18px 22px;display:flex;justify-content:space-between;align-items:center;gap:14px;margin-bottom:16px;letter-spacing:0;">
        <div style="letter-spacing:0;">
          <div style="font-size:20px;font-weight:700;letter-spacing:0;">تموينات التعاون — تقرير تدقيق فاتورة</div>
          <div style="font-size:12.5px;opacity:0.9;margin-top:3px;letter-spacing:0;">${escapeHtml(settings.storeName || 'تموينات التعاون')} • مدقق فواتير المشتريات</div>
        </div>
        <div style="background:${st.bg};color:${st.color};border:1.5px solid ${st.border};border-radius:999px;padding:6px 14px;font-size:12.5px;font-weight:700;white-space:nowrap;letter-spacing:0;">
          ${escapeHtml(st.short)} • ${a.score ?? 100}/100
        </div>
      </div>

      <!-- Metadata Grid -->
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:14px;letter-spacing:0;">
        <div style="background:#f4f5f1;border:1px solid #e5e7eb;border-radius:9px;padding:9px 11px;">
          <div style="font-size:10.5px;color:#6b7280;">اسم المورد</div>
          <div style="font-size:12.5px;font-weight:700;margin-top:2px;color:#111915;letter-spacing:0;">${escapeHtml(invoice.supplierName || 'غير محدد')}</div>
        </div>
        <div style="background:#f4f5f1;border:1px solid #e5e7eb;border-radius:9px;padding:9px 11px;">
          <div style="font-size:10.5px;color:#6b7280;">رقم الفاتورة</div>
          <div style="font-size:12.5px;font-weight:700;margin-top:2px;color:#111915;direction:ltr;text-align:right;">${escapeHtml(invoice.invoiceNumber || 'بدون رقم')}</div>
        </div>
        <div style="background:#f4f5f1;border:1px solid #e5e7eb;border-radius:9px;padding:9px 11px;">
          <div style="font-size:10.5px;color:#6b7280;">تاريخ الفاتورة</div>
          <div style="font-size:12.5px;font-weight:700;margin-top:2px;color:#111915;letter-spacing:0;">${escapeHtml(formatDateArabic(invoice.date))}</div>
        </div>
        <div style="background:#f4f5f1;border:1px solid #e5e7eb;border-radius:9px;padding:9px 11px;">
          <div style="font-size:10.5px;color:#6b7280;">العملة / عدد البنود</div>
          <div style="font-size:12.5px;font-weight:700;margin-top:2px;color:#111915;letter-spacing:0;">${escapeHtml(cur)} • ${items.length} بند</div>
        </div>
      </div>

      <!-- Reconciliation Strip -->
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:16px;letter-spacing:0;">
        <div style="background:#ffffff;border:1.5px solid #e5e7eb;border-radius:9px;padding:10px 12px;">
          <div style="font-size:10.5px;color:#6b7280;">المسجل في الفاتورة</div>
          <div style="font-size:17px;font-weight:700;color:#111915;margin-top:2px;">${escapeHtml(formatMoneyPlain(invoice.statedTotal, cur))}</div>
        </div>
        <div style="background:#e6f4ee;border:1.5px solid #9bd5bd;border-radius:9px;padding:10px 12px;">
          <div style="font-size:10.5px;color:#065f46;">الإجمالي الصحيح بعد التدقيق</div>
          <div style="font-size:17px;font-weight:700;color:#0b6e4f;margin-top:2px;">${escapeHtml(formatMoneyPlain(a.computedTotal ?? invoice.statedTotal, cur))}</div>
        </div>
        <div style="background:${Math.abs(a.totalDiff || 0) > (settings.roundingTolerance || 5) ? '#fff1f2' : '#f4f5f1'};border:1.5px solid ${Math.abs(a.totalDiff || 0) > (settings.roundingTolerance || 5) ? '#fda4af' : '#e5e7eb'};border-radius:9px;padding:10px 12px;">
          <div style="font-size:10.5px;color:${Math.abs(a.totalDiff || 0) > (settings.roundingTolerance || 5) ? '#9f1239' : '#6b7280'};">صافي الفرق</div>
          <div style="font-size:17px;font-weight:700;color:${Math.abs(a.totalDiff || 0) > (settings.roundingTolerance || 5) ? '#be123c' : '#0b6e4f'};margin-top:2px;">
            ${Math.abs(a.totalDiff || 0) > 0.01 ? `${a.totalDiff > 0 ? '+' : '-'}${escapeHtml(formatMoneyPlain(Math.abs(a.totalDiff), cur))}` : '0'}
          </div>
        </div>
      </div>

      <!-- Fixed-Column Line Items Table -->
      <div style="margin-bottom:16px;">
        <div style="font-size:13.5px;font-weight:700;color:#0b6e4f;margin-bottom:7px;padding-bottom:5px;border-bottom:2px solid #0b6e4f;letter-spacing:0;">تفاصيل البنود (العملة: ${escapeHtml(cur)})</div>
        <table style="width:100%;table-layout:fixed;border-collapse:collapse;font-size:11.5px;border:1px solid #d1d5db;letter-spacing:0;">
          <colgroup>
            <col style="width:5%;" />
            <col style="width:36%;" />
            <col style="width:10%;" />
            <col style="width:10%;" />
            <col style="width:13%;" />
            <col style="width:13%;" />
            <col style="width:13%;" />
          </colgroup>
          <thead>
            <tr style="background:#f0f2ec;color:#111915;letter-spacing:0;">
              <th style="padding:9px 4px;border-bottom:1.5px solid #9ca3af;text-align:center;white-space:nowrap;">#</th>
              <th style="padding:9px 8px;border-bottom:1.5px solid #9ca3af;text-align:right;white-space:nowrap;">الصنف</th>
              <th style="padding:9px 4px;border-bottom:1.5px solid #9ca3af;text-align:center;white-space:nowrap;">الكمية</th>
              <th style="padding:9px 4px;border-bottom:1.5px solid #9ca3af;text-align:center;white-space:nowrap;">الوحدة</th>
              <th style="padding:9px 4px;border-bottom:1.5px solid #9ca3af;text-align:center;white-space:nowrap;">السعر</th>
              <th style="padding:9px 4px;border-bottom:1.5px solid #9ca3af;text-align:center;white-space:nowrap;">الصحيح</th>
              <th style="padding:9px 4px;border-bottom:1.5px solid #9ca3af;text-align:center;white-space:nowrap;">المسجل</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>

        <div style="display:flex;justify-content:flex-end;margin-top:10px;">
          <div style="width:300px;background:#f4f5f1;border:1px solid #d1d5db;border-radius:9px;padding:10px 14px;font-size:12px;letter-spacing:0;">
            <div style="display:flex;justify-content:space-between;padding:2px 0;"><span>المجموع الفرعي الصحيح:</span><strong>${escapeHtml(formatMoneyPlain(a.computedSubtotal ?? invoice.statedTotal, cur))}</strong></div>
            ${Number(invoice.discount) > 0 ? `<div style="display:flex;justify-content:space-between;padding:2px 0;"><span>الخصم العام:</span><strong>- ${escapeHtml(formatMoneyPlain(invoice.discount, cur))}</strong></div>` : ''}
            ${Number(invoice.taxRate) > 0 ? `<div style="display:flex;justify-content:space-between;padding:2px 0;"><span>الضريبة (${invoice.taxRate}%${invoice.taxInclusive ? ' شاملة' : ''}):</span><strong>${escapeHtml(formatMoneyPlain(a.computedTax, cur))}</strong></div>` : ''}
            <div style="border-top:1.5px solid #9ca3af;margin:5px 0;"></div>
            <div style="display:flex;justify-content:space-between;padding:2px 0;font-size:13.5px;color:#0b6e4f;"><strong>الإجمالي النهائي الصحيح:</strong><strong>${escapeHtml(formatMoneyPlain(a.computedTotal ?? invoice.statedTotal, cur))}</strong></div>
          </div>
        </div>
      </div>

      <!-- Audit Findings / Price Alerts -->
      <div style="margin-bottom:16px;">
        <div style="font-size:13.5px;font-weight:700;color:#ea580c;margin-bottom:7px;padding-bottom:5px;border-bottom:2px solid #ea580c;letter-spacing:0;">نتائج التدقيق وتنبيهات الأسعار والفروقات</div>
        ${issuesHtml}
      </div>

      ${invoice.notes ? `<div style="background:#f4f5f1;border:1px solid #e5e7eb;border-radius:8px;padding:9px 12px;font-size:11.5px;margin-bottom:14px;letter-spacing:0;"><strong>ملاحظات:</strong> ${escapeHtml(invoice.notes)}</div>` : ''}

      <!-- Footer -->
      <div style="border-top:1px solid #e5e7eb;padding-top:9px;display:flex;justify-content:space-between;font-size:10.5px;color:#6b7280;letter-spacing:0;">
        <span>مدقق فواتير المشتريات — ${escapeHtml(settings.storeName || 'تموينات التعاون')}</span>
        <span>تاريخ التقرير: ${escapeHtml(printedAt)}</span>
      </div>
    </div>
  `;
}

/**
 * Generates a crisp multi-page A4 RTL Arabic PDF Blob using high-DPI html2canvas + jsPDF
 * with Cairo Arabic font, letter-spacing: 0 (connected ligatures), and fixed table columns.
 */
export async function generateInvoicePdfBlob(invoice, settings = {}) {
  if (document.fonts?.load) {
    try {
      await Promise.all([
        document.fonts.load('400 14px "Cairo"'),
        document.fonts.load('700 14px "Cairo"'),
      ]);
      await document.fonts.ready;
    } catch {
      // fallback gracefully to system Arabic fonts offline
    }
  }

  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-10000px;top:0;width:794px;background:#fff;z-index:-1;';
  host.innerHTML = buildA4ReportHtml(invoice, settings, { forPrint: false });
  document.body.appendChild(host);

  try {
    const target = host.firstElementChild || host;
    const canvas = await html2canvas(target, {
      scale: 2.25,
      useCORS: true,
      backgroundColor: '#ffffff',
      width: 794,
      windowWidth: 794,
      logging: false,
      onclone(clonedDoc) {
        // Remove app stylesheets & icon links from clone so html2canvas stays clean with zero MIME/403 console errors
        clonedDoc.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"], link[rel="manifest"], link[rel="stylesheet"]').forEach((el) => {
          const href = el.getAttribute('href') || '';
          if (!href.includes('fonts.googleapis.com')) {
            el.remove();
          }
        });
      },
    });

    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
      compress: true,
    });

    const pageWidthMm = pdf.internal.pageSize.getWidth(); // 210mm
    const pageHeightMm = pdf.internal.pageSize.getHeight(); // 297mm
    const imgWidthMm = pageWidthMm;
    const imgHeightMm = (canvas.height * imgWidthMm) / canvas.width;

    const imgData = canvas.toDataURL('image/png');
    let heightLeft = imgHeightMm;
    let position = 0;

    pdf.addImage(imgData, 'PNG', 0, position, imgWidthMm, imgHeightMm);
    heightLeft -= pageHeightMm;

    while (heightLeft > 1) {
      position -= pageHeightMm;
      pdf.addPage();
      pdf.addImage(imgData, 'PNG', 0, position, imgWidthMm, imgHeightMm);
      heightLeft -= pageHeightMm;
    }

    const blob = pdf.output('blob');
    const safeSup = getSafeFilePart(invoice.supplierName, 'مورد');
    const safeNum = getSafeFilePart(invoice.invoiceNumber, invoice.date || 'فاتورة');
    const filename = `تقرير-تدقيق-${safeSup}-${safeNum}.pdf`;
    const file =
      typeof File !== 'undefined'
        ? new File([blob], filename, { type: 'application/pdf' })
        : null;

    return { blob, file, filename };
  } finally {
    host.remove();
  }
}

export function downloadPdfBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function canSharePdfFile(file) {
  try {
    return Boolean(file && navigator.share && navigator.canShare && navigator.canShare({ files: [file] }));
  } catch {
    return false;
  }
}
