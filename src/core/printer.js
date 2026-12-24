// Thermal Receipt Printing (80mm / 58mm) & Professional A4 RTL Arabic PDF Export Engine
import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';
import { escapeHtml, formatDateArabic, formatMoneyPlain } from './utils.js';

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
 * Generates high-contrast monochrome HTML tailored for 80mm or 58mm thermal receipt printers.
 */
export function buildThermalReceiptHtml(invoice, settings = {}, widthMm = '80') {
  const w = String(widthMm) === '58' ? '58' : '80';
  const cur = invoice.currency || settings.defaultCurrency || 'YER';
  const a = invoice.audit || {};
  const st = getStatusInfo(invoice);
  const items = Array.isArray(invoice.items) ? invoice.items : [];
  const lineResults = Array.isArray(a.lineResults) ? a.lineResults : [];
  const issues = (a.issues || []).filter((i) => i.severity === 'danger' || i.type === 'price_spike' || i.severity === 'warn');

  const rowsHtml = items.length
    ? items
        .map((it, idx) => {
          const lr = lineResults[idx] || {};
          const lineTotal =
            it.lineTotal !== '' && it.lineTotal !== null && it.lineTotal !== undefined
              ? Number(it.lineTotal)
              : Number(lr.expectedLine ?? (Number(it.qty) || 0) * (Number(it.unitPrice) || 0));
          const flag = lr.hasError ? ' [فرق!]' : lr.priceChangePct >= (settings.priceSpikeThreshold || 10) ? ` [+${lr.priceChangePct}%]` : '';
          return `
            <tr>
              <td class="th-col-name">
                ${escapeHtml(it.name || `بند ${idx + 1}`)}${it.unit ? ` <span class="th-unit">(${escapeHtml(it.unit)})</span>` : ''}${flag ? `<strong class="th-flag">${escapeHtml(flag)}</strong>` : ''}
              </td>
              <td class="th-col-qty">${Number(it.qty) || 0}</td>
              <td class="th-col-num">${escapeHtml(formatMoneyPlain(it.unitPrice, cur).replace(/\s+\S+$/, ''))}</td>
              <td class="th-col-num"><strong>${escapeHtml(formatMoneyPlain(lineTotal, cur).replace(/\s+\S+$/, ''))}</strong></td>
            </tr>
          `;
        })
        .join('')
    : `<tr><td colspan="4" style="text-align:center;padding:6px 0;">لا توجد بنود تفصيلية</td></tr>`;

  const alertsBlock =
    issues.length > 0
      ? `
        <div class="th-sep"></div>
        <div class="th-alerts">
          <div class="th-alerts-title">ملخص التنبيهات (${issues.length}):</div>
          ${issues
            .map((iss) => `<div class="th-alert-line">• ${escapeHtml(iss.title)}</div>`)
            .join('')}
        </div>
      `
      : '';

  const printedAt = new Date().toLocaleString('ar-YE', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });

  return `
    <div class="thermal-receipt thermal-${w}" dir="rtl">
      <div class="th-header">
        <div class="th-brand">تموينات التعاون - تدقيق مشتريات</div>
        <div class="th-sub">سند تدقيق فاتورة مشتريات (${w}mm)</div>
      </div>

      <div class="th-sep"></div>

      <div class="th-meta">
        <div class="th-meta-row"><span>المورد:</span><strong>${escapeHtml(invoice.supplierName || 'غير محدد')}</strong></div>
        <div class="th-meta-row"><span>رقم الفاتورة:</span><strong>${escapeHtml(invoice.invoiceNumber || 'بدون رقم')}</strong></div>
        <div class="th-meta-row"><span>التاريخ:</span><strong>${escapeHtml(invoice.date || '—')}</strong></div>
        <div class="th-meta-row"><span>العملة:</span><strong>${escapeHtml(cur)}</strong></div>
      </div>

      <div class="th-sep"></div>

      <table class="th-table">
        <thead>
          <tr>
            <th class="th-col-name">الصنف</th>
            <th class="th-col-qty">الكمية</th>
            <th class="th-col-num">السعر</th>
            <th class="th-col-num">الإجمالي</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>

      <div class="th-sep"></div>

      <div class="th-totals">
        <div class="th-meta-row"><span>المجموع الفرعي:</span><span>${escapeHtml(formatMoneyPlain(a.computedSubtotal ?? invoice.statedTotal, cur))}</span></div>
        ${Number(invoice.discount) > 0 ? `<div class="th-meta-row"><span>الخصم:</span><span>- ${escapeHtml(formatMoneyPlain(invoice.discount, cur))}</span></div>` : ''}
        ${Number(invoice.taxRate) > 0 ? `<div class="th-meta-row"><span>الضريبة (${invoice.taxRate}%):</span><span>${escapeHtml(formatMoneyPlain(a.computedTax, cur))}</span></div>` : ''}
        <div class="th-meta-row th-grand"><span>الإجمالي النهائي:</span><strong>${escapeHtml(formatMoneyPlain(a.computedTotal ?? invoice.statedTotal, cur))}</strong></div>
        ${
          Math.abs(a.totalDiff || 0) > 0.01
            ? `
          <div class="th-meta-row"><span>المسجل بالفاتورة:</span><span>${escapeHtml(formatMoneyPlain(invoice.statedTotal, cur))}</span></div>
          <div class="th-meta-row th-diff"><span>الفرق المكتشف:</span><strong>${escapeHtml(formatMoneyPlain(Math.abs(a.totalDiff), cur))} ${a.totalDiff > 0 ? '(زيادة)' : '(نقص)'}</strong></div>
        `
            : ''
        }
      </div>

      <div class="th-sep"></div>

      <div class="th-status-box">
        <div>حالة التدقيق: <strong>${escapeHtml(st.short)}</strong></div>
        <div class="th-score">الدرجة: ${a.score ?? 100} / 100</div>
      </div>

      ${alertsBlock}

      <div class="th-sep"></div>
      <div class="th-footer">
        <div>طُبع بتاريخ: ${escapeHtml(printedAt)}</div>
        <div>مدقق فواتير المشتريات</div>
      </div>
    </div>
  `;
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
 * Triggers native browser/Android print dialog formatted strictly for 80mm or 58mm thermal printers.
 */
export function printThermalReceipt(invoice, settings = {}, widthMm = '80') {
  const w = String(widthMm) === '58' ? '58' : '80';
  const stage = getOrCreatePrintStage();
  stage.innerHTML = buildThermalReceiptHtml(invoice, settings, w);

  setDynamicPageRule(`
    @media print {
      @page {
        size: ${w}mm auto;
        margin: 2mm;
      }
    }
  `);

  document.body.dataset.printMode = `thermal-${w}`;

  const cleanup = () => {
    delete document.body.dataset.printMode;
    stage.innerHTML = '';
    setDynamicPageRule('');
    window.removeEventListener('afterprint', cleanup);
  };

  window.addEventListener('afterprint', cleanup);
  setTimeout(() => {
    window.print();
    setTimeout(cleanup, 1200);
  }, 80);
}

/**
 * Generates professional A4 RTL Arabic HTML report styled with the app's emerald, orange, and crimson colors.
 * Used for rasterizing crisp Arabic PDFs via html2canvas + jsPDF.
 */
export function buildA4ReportHtml(invoice, settings = {}) {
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
          const isSpike = lr.priceChangePct !== null && lr.priceChangePct >= (settings.priceSpikeThreshold || 10);
          const rowBg = lr.hasError ? '#fff1f2' : isSpike || lr.hasWarn ? '#fffbeb' : idx % 2 === 1 ? '#f8faf8' : '#ffffff';

          return `
            <tr style="background:${rowBg};">
              <td style="padding:10px 8px;border-bottom:1px solid #e5e7eb;text-align:center;color:#6b7280;">${idx + 1}</td>
              <td style="padding:10px 10px;border-bottom:1px solid #e5e7eb;">
                <div style="font-weight:700;color:#111915;">${escapeHtml(it.name || `بند ${idx + 1}`)}</div>
                ${
                  isSpike
                    ? `<div style="font-size:11px;color:${lr.priceChangePct >= 20 ? '#be123c' : '#c2410c'};margin-top:2px;">ارتفاع سعر: السابق ${escapeHtml(formatMoneyPlain(lr.lastPrice, cur))} ← الجديد ${escapeHtml(formatMoneyPlain(it.unitPrice, cur))} (+${lr.priceChangePct}%)</div>`
                    : ''
                }
              </td>
              <td style="padding:10px 8px;border-bottom:1px solid #e5e7eb;text-align:center;white-space:nowrap;">${Number(it.qty) || 0} ${escapeHtml(it.unit || '')}</td>
              <td style="padding:10px 8px;border-bottom:1px solid #e5e7eb;text-align:left;direction:ltr;white-space:nowrap;">${escapeHtml(formatMoneyPlain(it.unitPrice, cur))}</td>
              <td style="padding:10px 8px;border-bottom:1px solid #e5e7eb;text-align:left;direction:ltr;white-space:nowrap;">${escapeHtml(formatMoneyPlain(expected, cur))}</td>
              <td style="padding:10px 8px;border-bottom:1px solid #e5e7eb;text-align:left;direction:ltr;font-weight:700;color:${lr.hasError ? '#be123c' : '#111915'};white-space:nowrap;">${escapeHtml(formatMoneyPlain(stated, cur))}</td>
            </tr>
          `;
        })
        .join('')
    : `<tr><td colspan="6" style="padding:20px;text-align:center;color:#6b7280;">لم يتم تسجيل بنود تفصيلية لهذه الفاتورة</td></tr>`;

  const issuesHtml =
    issues.length === 0
      ? `
        <div style="background:#e6f4ee;border:1px solid #9bd5bd;border-radius:10px;padding:12px 14px;color:#065f46;font-size:13px;">
          <strong>الفاتورة مطابقة وسليمة 100%</strong> — جميع البنود والضرائب والإجمالي النهائي مطابقة دون أي فروقات أو قفزات سعرية.
        </div>
      `
      : issues
          .map((iss) => {
            const isDanger = iss.severity === 'danger';
            return `
              <div style="background:${isDanger ? '#fff1f2' : '#fffbeb'};border:1px solid ${isDanger ? '#fda4af' : '#fcd34d'};border-right:4px solid ${isDanger ? '#be123c' : '#ea580c'};border-radius:8px;padding:10px 12px;margin-bottom:8px;">
                <div style="font-weight:700;font-size:13px;color:${isDanger ? '#9f1239' : '#9a3412'};">${escapeHtml(iss.title)}</div>
                <div style="font-size:12px;color:#374151;margin-top:3px;line-height:1.5;">${escapeHtml(iss.detail)}</div>
              </div>
            `;
          })
          .join('');

  return `
    <div dir="rtl" lang="ar" style="width:794px;background:#ffffff;color:#111915;font-family:'IBM Plex Sans Arabic',Tahoma,'Segoe UI',Arial,sans-serif;padding:34px 36px;box-sizing:border-box;line-height:1.5;">
      <!-- Top Brand Banner -->
      <div style="background:linear-gradient(135deg,#0b6e4f 0%,#084d37 100%);color:#ffffff;border-radius:14px;padding:20px 24px;display:flex;justify-content:space-between;align-items:center;gap:16px;margin-bottom:20px;">
        <div>
          <div style="font-size:21px;font-weight:700;letter-spacing:-0.2px;">تموينات التعاون — تقرير تدقيق فاتورة</div>
          <div style="font-size:13px;opacity:0.88;margin-top:4px;">${escapeHtml(settings.storeName || 'تموينات التعاون')} • مدقق فواتير المشتريات</div>
        </div>
        <div style="background:${st.bg};color:${st.color};border:1.5px solid ${st.border};border-radius:999px;padding:7px 14px;font-size:13px;font-weight:700;white-space:nowrap;">
          ${escapeHtml(st.short)} • ${a.score ?? 100}/100
        </div>
      </div>

      <!-- Metadata Grid -->
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:18px;">
        <div style="background:#f4f5f1;border:1px solid #e5e7eb;border-radius:10px;padding:10px 12px;">
          <div style="font-size:11px;color:#6b7280;">اسم المورد</div>
          <div style="font-size:13px;font-weight:700;margin-top:3px;color:#111915;">${escapeHtml(invoice.supplierName || 'غير محدد')}</div>
        </div>
        <div style="background:#f4f5f1;border:1px solid #e5e7eb;border-radius:10px;padding:10px 12px;">
          <div style="font-size:11px;color:#6b7280;">رقم الفاتورة</div>
          <div style="font-size:13px;font-weight:700;margin-top:3px;color:#111915;direction:ltr;text-align:right;">${escapeHtml(invoice.invoiceNumber || 'بدون رقم')}</div>
        </div>
        <div style="background:#f4f5f1;border:1px solid #e5e7eb;border-radius:10px;padding:10px 12px;">
          <div style="font-size:11px;color:#6b7280;">تاريخ الفاتورة</div>
          <div style="font-size:13px;font-weight:700;margin-top:3px;color:#111915;">${escapeHtml(formatDateArabic(invoice.date))}</div>
        </div>
        <div style="background:#f4f5f1;border:1px solid #e5e7eb;border-radius:10px;padding:10px 12px;">
          <div style="font-size:11px;color:#6b7280;">العملة / عدد البنود</div>
          <div style="font-size:13px;font-weight:700;margin-top:3px;color:#111915;">${escapeHtml(cur)} • ${items.length} بند</div>
        </div>
      </div>

      <!-- Reconciliation Strip -->
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:20px;">
        <div style="background:#ffffff;border:1.5px solid #e5e7eb;border-radius:10px;padding:12px 14px;">
          <div style="font-size:11px;color:#6b7280;">المسجل في الفاتورة</div>
          <div style="font-size:18px;font-weight:700;color:#111915;margin-top:3px;">${escapeHtml(formatMoneyPlain(invoice.statedTotal, cur))}</div>
        </div>
        <div style="background:#e6f4ee;border:1.5px solid #9bd5bd;border-radius:10px;padding:12px 14px;">
          <div style="font-size:11px;color:#065f46;">الإجمالي الصحيح بعد التدقيق</div>
          <div style="font-size:18px;font-weight:700;color:#0b6e4f;margin-top:3px;">${escapeHtml(formatMoneyPlain(a.computedTotal ?? invoice.statedTotal, cur))}</div>
        </div>
        <div style="background:${Math.abs(a.totalDiff || 0) > (settings.roundingTolerance || 5) ? '#fff1f2' : '#f4f5f1'};border:1.5px solid ${Math.abs(a.totalDiff || 0) > (settings.roundingTolerance || 5) ? '#fda4af' : '#e5e7eb'};border-radius:10px;padding:12px 14px;">
          <div style="font-size:11px;color:${Math.abs(a.totalDiff || 0) > (settings.roundingTolerance || 5) ? '#9f1239' : '#6b7280'};">صافي الفرق</div>
          <div style="font-size:18px;font-weight:700;color:${Math.abs(a.totalDiff || 0) > (settings.roundingTolerance || 5) ? '#be123c' : '#0b6e4f'};margin-top:3px;">
            ${Math.abs(a.totalDiff || 0) > 0.01 ? `${a.totalDiff > 0 ? '+' : '-'}${escapeHtml(formatMoneyPlain(Math.abs(a.totalDiff), cur))}` : '0'}
          </div>
        </div>
      </div>

      <!-- Line Items Table -->
      <div style="margin-bottom:20px;">
        <div style="font-size:14px;font-weight:700;color:#0b6e4f;margin-bottom:8px;padding-bottom:6px;border-bottom:2px solid #0b6e4f;">تفاصيل البنود</div>
        <table style="width:100%;border-collapse:collapse;font-size:12px;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;">
          <thead>
            <tr style="background:#f0f2ec;color:#1f2937;">
              <th style="padding:10px 8px;border-bottom:1.5px solid #d1d5db;width:36px;">#</th>
              <th style="padding:10px 10px;border-bottom:1.5px solid #d1d5db;text-align:right;">الصنف</th>
              <th style="padding:10px 8px;border-bottom:1.5px solid #d1d5db;text-align:center;">الكمية / الوحدة</th>
              <th style="padding:10px 8px;border-bottom:1.5px solid #d1d5db;text-align:left;">سعر الوحدة</th>
              <th style="padding:10px 8px;border-bottom:1.5px solid #d1d5db;text-align:left;">الإجمالي الصحيح</th>
              <th style="padding:10px 8px;border-bottom:1.5px solid #d1d5db;text-align:left;">المسجل</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>

        <div style="display:flex;justify-content:flex-end;margin-top:10px;">
          <div style="width:290px;background:#f4f5f1;border:1px solid #e5e7eb;border-radius:10px;padding:10px 14px;font-size:12.5px;">
            <div style="display:flex;justify-content:space-between;padding:3px 0;"><span>المجموع الفرعي الصحيح:</span><strong>${escapeHtml(formatMoneyPlain(a.computedSubtotal ?? invoice.statedTotal, cur))}</strong></div>
            ${Number(invoice.discount) > 0 ? `<div style="display:flex;justify-content:space-between;padding:3px 0;"><span>الخصم العام:</span><strong>- ${escapeHtml(formatMoneyPlain(invoice.discount, cur))}</strong></div>` : ''}
            ${Number(invoice.taxRate) > 0 ? `<div style="display:flex;justify-content:space-between;padding:3px 0;"><span>الضريبة (${invoice.taxRate}%${invoice.taxInclusive ? ' شاملة' : ''}):</span><strong>${escapeHtml(formatMoneyPlain(a.computedTax, cur))}</strong></div>` : ''}
            <div style="border-top:1.5px solid #d1d5db;margin:6px 0;"></div>
            <div style="display:flex;justify-content:space-between;padding:3px 0;font-size:14px;color:#0b6e4f;"><strong>الإجمالي النهائي الصحيح:</strong><strong>${escapeHtml(formatMoneyPlain(a.computedTotal ?? invoice.statedTotal, cur))}</strong></div>
          </div>
        </div>
      </div>

      <!-- Audit Findings / Price Alerts -->
      <div style="margin-bottom:18px;">
        <div style="font-size:14px;font-weight:700;color:#ea580c;margin-bottom:8px;padding-bottom:6px;border-bottom:2px solid #ea580c;">نتائج التدقيق وتنبيهات الأسعار والفروقات</div>
        ${issuesHtml}
      </div>

      ${invoice.notes ? `<div style="background:#f4f5f1;border:1px solid #e5e7eb;border-radius:8px;padding:10px 12px;font-size:12px;margin-bottom:16px;"><strong>ملاحظات:</strong> ${escapeHtml(invoice.notes)}</div>` : ''}

      <!-- Footer -->
      <div style="border-top:1px solid #e5e7eb;padding-top:10px;display:flex;justify-content:space-between;font-size:11px;color:#6b7280;">
        <span>تطبيق مدقق فواتير المشتريات — ${escapeHtml(settings.storeName || 'تموينات التعاون')}</span>
        <span>تاريخ إنشاء التقرير: ${escapeHtml(printedAt)}</span>
      </div>
    </div>
  `;
}

/**
 * Generates a crisp multi-page A4 RTL Arabic PDF Blob using lazy-loaded html2canvas + jsPDF.
 * Arabic ligatures, RTL direction, and app colors are preserved with 100% fidelity.
 */
export async function generateInvoicePdfBlob(invoice, settings = {}) {
  if (document.fonts?.ready) {
    try {
      await document.fonts.ready;
    } catch {
      // ignore font readiness failure offline
    }
  }

  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-10000px;top:0;width:794px;background:#fff;z-index:-1;';
  host.innerHTML = buildA4ReportHtml(invoice, settings);
  document.body.appendChild(host);

  try {
    const target = host.firstElementChild || host;
    const canvas = await html2canvas(target, {
      scale: 2,
      useCORS: true,
      backgroundColor: '#ffffff',
      width: 794,
      windowWidth: 794,
      logging: false,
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

    // Slice neatly across pages if content exceeds one A4 sheet
    const imgData = canvas.toDataURL('image/jpeg', 0.92);
    let heightLeft = imgHeightMm;
    let position = 0;

    pdf.addImage(imgData, 'JPEG', 0, position, imgWidthMm, imgHeightMm);
    heightLeft -= pageHeightMm;

    while (heightLeft > 1) {
      position -= pageHeightMm;
      pdf.addPage();
      pdf.addImage(imgData, 'JPEG', 0, position, imgWidthMm, imgHeightMm);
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
