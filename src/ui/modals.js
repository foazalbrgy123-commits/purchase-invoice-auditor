// Modals, Toast, Invoice Detail / Print Report, WhatsApp Dispute Sheet, & Lightbox
import { searchLatestPrices } from '../core/auditor.js';
import { icon } from '../core/icons.js';
import {
  buildThermalReceiptHtml,
  canSharePdfFile,
  downloadPdfBlob,
  downloadPngFile,
  generateInvoicePdfBlob,
  generateThermalReceiptPng,
  printA4Report,
  printThermalReceiptImage,
  sendThermalReceiptToRawBt,
} from '../core/printer.js';
import { buildSupplierDisputeMessage, getUnresolvedAlerts } from '../core/suppliers.js';
import {
  buildDisputeMessage,
  copyToClipboard,
  escapeHtml,
  formatDateArabic,
  formatMoney,
} from '../core/utils.js';

let activeModal = null;

export function showToast(message, type = 'default', duration = 3000) {
  let host = document.getElementById('toast-container');
  if (!host) {
    host = document.createElement('div');
    host.id = 'toast-container';
    host.className = 'toast-container';
    host.setAttribute('aria-live', 'polite');
    document.body.appendChild(host);
  }
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  const ic = type === 'ok' ? 'checkCircle' : type === 'danger' ? 'alertOctagon' : type === 'warn' ? 'alertTriangle' : 'info';
  el.innerHTML = `${icon(ic)}<span>${escapeHtml(message)}</span>`;
  host.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(-8px)';
    el.style.transition = 'all 180ms ease';
    setTimeout(() => el.remove(), 200);
  }, duration);
}

export function closeModal() {
  if (activeModal) {
    activeModal.remove();
    activeModal = null;
    document.body.style.overflow = '';
  }
}

export function openModal({ title, bodyHtml, footerHtml = '', onMount = null }) {
  closeModal();
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-sheet" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
      <div class="modal-handle"></div>
      <div class="modal-head">
        <h2>${escapeHtml(title)}</h2>
        <button type="button" class="icon-btn" data-modal-close aria-label="إغلاق">
          ${icon('close')}
        </button>
      </div>
      <div class="modal-body">${bodyHtml}</div>
      ${footerHtml ? `<div class="modal-footer">${footerHtml}</div>` : ''}
    </div>
  `;

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop || e.target.closest('[data-modal-close]')) {
      closeModal();
    }
  });

  document.body.appendChild(backdrop);
  document.body.style.overflow = 'hidden';
  activeModal = backdrop;
  if (typeof onMount === 'function') onMount(backdrop);
  return backdrop;
}

export function openImageLightbox(dataUrl, title = 'صورة الفاتورة') {
  openModal({
    title,
    bodyHtml: `<img src="${dataUrl}" alt="${escapeHtml(title)}" class="lightbox-img" />`,
    footerHtml: `<button type="button" class="btn btn-secondary btn-block" data-modal-close>إغلاق</button>`,
  });
}

export function openDisputeModal(invoice, settings) {
  const msg = buildDisputeMessage(invoice, settings.storeName || 'متجرنا');
  openModal({
    title: 'رسالة مراجعة للمورد',
    bodyHtml: `
      <div class="stack-sm">
        <p class="text-sm text-muted" style="margin:0;">
          تم تجهيز نص رسمي مفصل يوضح جميع الفروقات وتغيرات الأسعار لإرساله مباشرة عبر واتساب أو نسخه.
        </p>
        <div class="field mt-1">
          <label for="dispute-text">نص الرسالة (قابل للتعديل)</label>
          <textarea id="dispute-text" class="textarea" rows="11">${escapeHtml(msg)}</textarea>
        </div>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-whatsapp flex-1" id="btn-send-wa">
        ${icon('whatsapp')} إرسال عبر واتساب
      </button>
      <button type="button" class="btn btn-secondary flex-1" id="btn-copy-dispute">
        ${icon('copy')} نسخ الرسالة
      </button>
    `,
    onMount(root) {
      const ta = root.querySelector('#dispute-text');
      root.querySelector('#btn-copy-dispute')?.addEventListener('click', async () => {
        const ok = await copyToClipboard(ta.value);
        showToast(ok ? 'تم نسخ الرسالة بنجاح' : 'تعذر النسخ التلقائي', ok ? 'ok' : 'warn');
      });
      root.querySelector('#btn-send-wa')?.addEventListener('click', () => {
        const encoded = encodeURIComponent(ta.value);
        window.open(`https://wa.me/?text=${encoded}`, '_blank', 'noopener,noreferrer');
      });
    },
  });
}

export function openInvoiceDetailModal(invoice, settings, { onEdit, onDelete, onDuplicate }) {
  const cur = invoice.currency || 'YER';
  const a = invoice.audit || {};
  const statusMap = {
    verified: { cls: 'ok', label: 'مطابقة حسابياً', ic: 'checkCircle' },
    warning: { cls: 'warn', label: 'تحتاج مراجعة', ic: 'alertTriangle' },
    discrepancy: { cls: 'danger', label: 'توجد فروقات', ic: 'alertOctagon' },
  };
  const st = statusMap[a.status] || statusMap.verified;

  const sourceMap = {
    ai_gemini: 'Gemini AI (مباشر)',
    ai_gemini_netlify: 'Gemini AI (Netlify)',
    smart_text: 'تحليل نصي محلي',
    manual: 'إدخال يدوي',
  };

  const issuesHtml =
    (a.issues || []).length === 0
      ? `<div class="alert-item ok">${icon('checkCircle')}<div><div class="alert-title">الفاتورة سليمة 100%</div><div class="alert-desc">جميع البنود والضرائب والإجمالي النهائي مطابقة تماماً دون أي تكرار أو فرق سعر.</div></div></div>`
      : `<div class="stack-sm">${a.issues
          .map(
            (iss) => {
              const cls = iss.severity === 'danger' ? 'danger' : iss.severity === 'ok' ? 'ok' : 'warn';
              const ic = iss.severity === 'danger' ? 'alertOctagon' : iss.severity === 'ok' ? 'checkCircle' : 'alertTriangle';
              return `
          <div class="alert-item ${cls}">
            ${icon(ic)}
            <div>
              <div class="alert-title">${escapeHtml(iss.title)}</div>
              <div class="alert-desc">${escapeHtml(iss.detail)}</div>
            </div>
          </div>`;
            }
          )
          .join('')}</div>`;

  const allImages = [
    ...(invoice.imageUrl ? [invoice.imageUrl] : []),
    ...(Array.isArray(invoice.extraImages) ? invoice.extraImages.filter(Boolean) : []),
  ];

  const linesHtml = (invoice.items || [])
    .map((item, idx) => {
      const res = (a.lineResults || [])[idx] || {};
      const rowCls = res.hasError ? 'row-danger' : res.hasWarn ? 'row-warn' : '';
      const hasDiffPrice = res.unitPriceDiff !== null && res.unitPriceDiff !== undefined && Math.abs(res.unitPriceDiff) >= 0.01;
      const isIncrease = hasDiffPrice && res.unitPriceDiff > 0;
      const prevSup = res.prevSupplier ? ` (${escapeHtml(res.prevSupplier)})` : '';
      return `
        <tr class="${rowCls}">
          <td>
            <div class="fw-semi">${escapeHtml(item.name || `بند #${idx + 1}`)}</div>
            ${
              hasDiffPrice
                ? isIncrease
                  ? `<div class="text-xs" style="color:var(--danger);">
                      ارتفاع: السابق ${formatMoney(res.lastPrice, cur, { showSymbol: false })}${prevSup} ← الجديد ${formatMoney(item.unitPrice, cur, { showSymbol: false })} (+${res.priceChangePct}%)
                    </div>`
                  : `<div class="text-xs" style="color:var(--ok);">
                      وفر ${formatMoney(Math.abs(res.unitPriceDiff), cur)} ${res.isOtherSupplier ? `مقارنة بـ ${escapeHtml(res.prevSupplier || 'مورد آخر')}` : `عن السابق${prevSup}`} (${res.priceChangePct}%)
                    </div>`
                : ''
            }
          </td>
          <td><span class="num">${item.qty}</span> ${escapeHtml(item.unit || '')}</td>
          <td>${formatMoney(item.unitPrice, cur, { showSymbol: false })}</td>
          <td>${formatMoney(res.expectedLine ?? item.qty * item.unitPrice, cur, { showSymbol: false })}</td>
          <td class="fw-bold" style="${res.hasError ? 'color:var(--danger);' : ''}">
            ${formatMoney(item.lineTotal !== '' && item.lineTotal !== undefined ? item.lineTotal : res.expectedLine, cur, { showSymbol: false })}
          </td>
        </tr>
      `;
    })
    .join('');

  const bodyHtml = `
    <div class="stack">
      <div class="card-subtle">
        <div class="row-between wrap">
          <div>
            <div class="fw-bold" style="font-size:1.05rem;">${escapeHtml(invoice.supplierName || 'مورد غير محدد')}</div>
            <div class="text-xs text-muted mt-1">
              ${invoice.invoiceNumber ? `رقم: <span class="num">${escapeHtml(invoice.invoiceNumber)}</span> • ` : ''}
              ${formatDateArabic(invoice.date)} • ${escapeHtml(sourceMap[invoice.source] || 'مدقق محلي')}
            </div>
          </div>
          <span class="badge badge-${st.cls}">${icon(st.ic)} ${st.label}</span>
        </div>

        <div class="recon-grid">
          <div class="recon-cell">
            <span>المسجل بالفاتورة</span>
            <strong>${formatMoney(invoice.statedTotal, cur)}</strong>
          </div>
          <div class="recon-cell">
            <span>الصحيح بعد التدقيق</span>
            <strong style="color:var(--brand);">${formatMoney(a.computedTotal ?? invoice.statedTotal, cur)}</strong>
          </div>
          <div class="recon-cell">
            <span>صافي الفرق</span>
            <strong style="color:${Math.abs(a.totalDiff || 0) > (settings.roundingTolerance || 5) ? 'var(--danger)' : 'var(--ok)'};">
              ${Math.abs(a.totalDiff || 0) > 0.01 ? formatMoney(a.totalDiff, cur, { signed: true }) : '0'}
            </strong>
          </div>
        </div>
      </div>

      ${allImages.length ? `
        <div class="no-print stack-sm">
          <div class="parts-grid">
            ${allImages
              .map(
                (url, i) => `
              <button type="button" class="part-card" data-view-part="${i}" style="padding:0;">
                <img src="${url}" alt="جزء ${i + 1} من الفاتورة" />
                <span class="part-label">${allImages.length > 1 ? `جزء ${i + 1}` : 'صورة الفاتورة'}</span>
              </button>`
              )
              .join('')}
          </div>
        </div>
      ` : ''}

      <div>
        <div class="section-head">
          <h3 class="section-title">${icon('shield')} نتائج التدقيق (الدرجة: <span class="num">${a.score ?? 100}</span>/100)</h3>
        </div>
        ${issuesHtml}
      </div>

      ${(invoice.items || []).length ? `
        <div>
          <div class="section-head">
            <h3 class="section-title">${icon('list')} تفاصيل البنود (${invoice.items.length})</h3>
          </div>
          <div class="audit-table-wrap">
            <table class="audit-table">
              <thead>
                <tr>
                  <th>الصنف</th>
                  <th>الكمية</th>
                  <th>السعر</th>
                  <th>الصحيح</th>
                  <th>المسجل</th>
                </tr>
              </thead>
              <tbody>${linesHtml}</tbody>
            </table>
          </div>
          <div class="card-subtle mt-2 stack-sm text-sm">
            <div class="row-between"><span>المجموع الفرعي الصحيح</span><strong>${formatMoney(a.computedSubtotal, cur)}</strong></div>
            ${invoice.discount > 0 ? `<div class="row-between"><span>الخصم العام</span><strong>- ${formatMoney(invoice.discount, cur)}</strong></div>` : ''}
            ${invoice.taxRate > 0 ? `<div class="row-between"><span>الضريبة (${invoice.taxRate}%${invoice.taxInclusive ? ' شاملة' : ''})</span><strong>${formatMoney(a.computedTax, cur)}</strong></div>` : ''}
            <div class="divider"></div>
            <div class="row-between fw-bold"><span>الإجمالي النهائي الصحيح</span><span style="color:var(--brand);">${formatMoney(a.computedTotal, cur)}</span></div>
          </div>
        </div>
      ` : ''}

      <!-- Quick Print & PDF Export Actions -->
      <div class="no-print form-grid-2">
        <button type="button" class="btn btn-secondary" id="btn-detail-thermal">
          ${icon('printer')} طباعة حرارية
        </button>
        <button type="button" class="btn btn-soft" id="btn-detail-pdf">
          ${icon('download')} تصدير PDF
        </button>
      </div>

      ${invoice.notes ? `<div class="card-subtle text-sm"><strong>ملاحظات:</strong> ${escapeHtml(invoice.notes)}</div>` : ''}
    </div>
  `;

  const footerHtml = `
    <div style="display:flex;align-items:center;gap:6px;width:100%;">
      ${a.status !== 'verified' ? `<button type="button" class="btn btn-whatsapp flex-1" id="btn-detail-dispute" style="padding:0 10px;font-size:0.82rem;min-width:0;">${icon('whatsapp')} مخاطبة المورد</button>` : ''}
      <button type="button" class="btn btn-primary ${a.status === 'verified' ? 'flex-1' : ''}" id="btn-detail-edit" style="padding:0 12px;font-size:0.82rem;">${icon('edit')} تعديل</button>
      <button type="button" class="btn btn-secondary" id="btn-detail-dup" style="width:42px;padding:0;flex-shrink:0;" aria-label="تكرار" title="نسخ كفاتورة جديدة">${icon('copy')}</button>
      <button type="button" class="btn btn-danger" id="btn-detail-delete" style="width:42px;padding:0;flex-shrink:0;" aria-label="حذف" title="حذف">${icon('trash')}</button>
    </div>
  `;

  openModal({
    title: 'تقرير تدقيق الفاتورة',
    bodyHtml,
    footerHtml,
    onMount(root) {
      root.querySelectorAll('[data-view-part]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const i = Number(btn.dataset.viewPart);
          const url = allImages[i];
          if (url) {
            openImageLightbox(
              url,
              allImages.length > 1
                ? `فاتورة ${invoice.invoiceNumber || invoice.supplierName} — جزء ${i + 1}`
                : `فاتورة ${invoice.invoiceNumber || invoice.supplierName}`
            );
          }
        });
      });
      root.querySelector('#btn-detail-thermal')?.addEventListener('click', () => {
        openThermalPrintModal(invoice, settings);
      });
      root.querySelector('#btn-detail-pdf')?.addEventListener('click', () => {
        openPdfExportModal(invoice, settings);
      });
      root.querySelector('#btn-detail-dispute')?.addEventListener('click', () => {
        openDisputeModal(invoice, settings);
      });
      root.querySelector('#btn-detail-edit')?.addEventListener('click', () => {
        closeModal();
        onEdit?.(invoice);
      });
      root.querySelector('#btn-detail-dup')?.addEventListener('click', () => {
        closeModal();
        onDuplicate?.(invoice);
      });
      root.querySelector('#btn-detail-delete')?.addEventListener('click', () => {
        if (confirm('هل أنت متأكد من حذف هذه الفاتورة نهائياً من السجل المحلي؟')) {
          closeModal();
          onDelete?.(invoice.id);
        }
      });
    },
  });
}

export function openThermalPrintModal(invoice, settings) {
  let widthMm = '80';
  let currentPng = null;
  let renderSeq = 0;

  openModal({
    title: 'معاينة الطباعة الحرارية (RawBT / RONGTA)',
    bodyHtml: `
      <div class="stack-sm">
        <div class="segmented segmented-2" role="tablist" aria-label="عرض الورق الحراري">
          <button type="button" class="seg-btn active" data-th-width="80" role="tab" aria-selected="true">80mm (طباعة 72mm)</button>
          <button type="button" class="seg-btn" data-th-width="58" role="tab" aria-selected="false">58mm (طباعة 48mm)</button>
        </div>
        <div class="alert-item info" style="padding:8px 10px;">
          ${icon('info')}
          <div class="alert-desc">تُحوَّل الفاتورة تلقائياً إلى صورة PNG أبيض وأسود عالية التباين (<span id="th-dpi-label">576px</span> / scale: 1) وتُرسل مباشرة إلى تطبيق <strong>RawBT</strong> على أندرويد لتجاوز نافذة طباعة النظام.</div>
        </div>
        <div class="thermal-preview-stage" id="thermal-preview-stage">
          <div class="ai-progress" style="width:100%;">
            <span class="spinner"></span>
            <span>جاري تحويل الفاتورة إلى صورة حرارية عالية التباين...</span>
          </div>
        </div>
      </div>
    `,
    footerHtml: `
      <div style="display:flex;flex-wrap:wrap;gap:6px;width:100%;">
        <button type="button" class="btn btn-primary flex-1" id="btn-do-rawbt-print" disabled>
          ${icon('printer')} <span>طباعة حرارية (RawBT)</span>
        </button>
        <button type="button" class="btn btn-secondary flex-1" id="btn-do-system-print" disabled>
          ${icon('printer')} <span>طباعة عبر النظام</span>
        </button>
        <button type="button" class="btn btn-soft btn-block" id="btn-share-thermal-png" disabled>
          ${icon('share')} <span>حفظ/مشاركة صورة الفاتورة</span>
        </button>
      </div>
    `,
    onMount(root) {
      const stage = root.querySelector('#thermal-preview-stage');
      const dpiLabel = root.querySelector('#th-dpi-label');
      const rawBtBtn = root.querySelector('#btn-do-rawbt-print');
      const sysPrintBtn = root.querySelector('#btn-do-system-print');
      const shareBtn = root.querySelector('#btn-share-thermal-png');

      const setButtonsDisabled = (disabled) => {
        if (rawBtBtn) rawBtBtn.disabled = disabled;
        if (sysPrintBtn) sysPrintBtn.disabled = disabled;
        if (shareBtn) shareBtn.disabled = disabled;
      };

      const buildAndShowPng = async () => {
        const seq = ++renderSeq;
        currentPng = null;
        setButtonsDisabled(true);
        if (stage) {
          stage.innerHTML = `
            <div class="ai-progress" style="width:100%;">
              <span class="spinner"></span>
              <span>جاري تجهيز صورة PNG حرارية (scale: 1)...</span>
            </div>
          `;
        }
        try {
          const generated = await generateThermalReceiptPng(invoice, settings, widthMm, { scale: 1 });
          if (seq !== renderSeq) return;
          currentPng = generated;
          if (stage) {
            stage.innerHTML = `
              <img
                src="${generated.dataUrl}"
                alt="معاينة صورة الفاتورة الحرارية ${widthMm}mm"
                class="thermal-preview-img thermal-preview-${widthMm}"
              />
            `;
          }
          setButtonsDisabled(false);
        } catch (err) {
          if (seq !== renderSeq) return;
          if (stage) {
            stage.innerHTML = buildThermalReceiptHtml(invoice, settings, widthMm);
          }
          showToast(err?.message || 'تعذر تحويل القالب إلى صورة', 'warn');
        }
      };

      buildAndShowPng();

      root.querySelectorAll('[data-th-width]').forEach((btn) => {
        btn.addEventListener('click', () => {
          widthMm = btn.dataset.thWidth;
          root.querySelectorAll('[data-th-width]').forEach((b) => {
            const active = b === btn;
            b.classList.toggle('active', active);
            b.setAttribute('aria-selected', String(active));
          });
          if (dpiLabel) dpiLabel.textContent = widthMm === '58' ? '384px' : '576px';
          buildAndShowPng();
        });
      });

      rawBtBtn?.addEventListener('click', () => {
        if (!currentPng?.dataUrl) return;
        try {
          sendThermalReceiptToRawBt(currentPng.dataUrl);
          showToast('تم إرسال الفاتورة إلى تطبيق RawBT', 'ok');
        } catch (err) {
          showToast(err?.message || 'تعذر فتح تطبيق RawBT', 'warn');
        }
      });

      sysPrintBtn?.addEventListener('click', async () => {
        if (!currentPng?.dataUrl) return;
        await printThermalReceiptImage(currentPng.dataUrl, widthMm);
      });

      shareBtn?.addEventListener('click', async () => {
        if (!currentPng) return;
        const canShare =
          currentPng.file &&
          navigator.share &&
          navigator.canShare &&
          navigator.canShare({ files: [currentPng.file] });

        if (canShare) {
          try {
            await navigator.share({
              title: `فاتورة حرارية — ${invoice.supplierName || ''}`,
              text: `صورة فاتورة تدقيق مشتريات #${invoice.invoiceNumber || ''}`,
              files: [currentPng.file],
            });
            return;
          } catch (err) {
            if (err?.name === 'AbortError') return;
          }
        }
        downloadPngFile(currentPng.blob || currentPng.dataUrl, currentPng.filename);
        showToast('تم حفظ صورة الفاتورة (PNG) بنجاح', 'ok');
      });
    },
  });
}

export function openPdfExportModal(invoice, settings) {
  let generated = null;

  openModal({
    title: 'تصدير تقرير PDF (A4 عربي)',
    bodyHtml: `
      <div class="stack-sm" id="pdf-export-state">
        <div class="ai-progress">
          <span class="spinner"></span>
          <span>جاري تجهيز ملف PDF احترافي بمقاس A4 عربي...</span>
        </div>
        <p class="text-xs text-muted" style="margin:0;text-align:center;">
          يتضمن كامل بيانات الفاتورة وجدول البنود وتنبيهات ارتفاع الأسعار والفروقات.
        </p>
      </div>
    `,
    footerHtml: `<button type="button" class="btn btn-secondary btn-block" data-modal-close>إغلاق</button>`,
    async onMount(root) {
      const stateEl = root.querySelector('#pdf-export-state');
      const footerEl = root.querySelector('.modal-footer');
      try {
        generated = await generateInvoicePdfBlob(invoice, settings);
        const canShare = canSharePdfFile(generated.file);
        const kb = (generated.blob.size / 1024).toFixed(0);

        if (stateEl) {
          stateEl.innerHTML = `
            <div class="alert-item ok">
              ${icon('checkCircle')}
              <div>
                <div class="alert-title">ملف PDF جاهز للتنزيل والمشاركة</div>
                <div class="alert-desc" style="word-break:break-word;">
                  ${escapeHtml(generated.filename)} • الحجم: <span class="num">${kb} KB</span> • مقاس A4 عربي (RTL)
                </div>
              </div>
            </div>
            <div class="card-subtle text-xs text-muted" style="line-height:1.6;">
              يشمل التقرير شعار <strong>تموينات التعاون</strong>، بيانات المورد والفاتورة، مطابقة الإجماليات، جدول البنود الكامل، وجميع تنبيهات الأسعار والفروقات بألوان التطبيق.
            </div>
          `;
        }

        if (footerEl) {
          footerEl.innerHTML = `
            <div style="display:flex;flex-wrap:wrap;gap:6px;width:100%;">
              <button type="button" class="btn btn-primary flex-1" id="btn-pdf-download">
                ${icon('download')} تنزيل PDF
              </button>
              <button type="button" class="btn btn-soft flex-1" id="btn-pdf-native-print">
                ${icon('printer')} طباعة / حفظ A4
              </button>
              ${
                canShare
                  ? `<button type="button" class="btn btn-whatsapp btn-block" id="btn-pdf-share">
                      ${icon('share')} مشاركة PDF من الجوال
                    </button>`
                  : ''
              }
            </div>
          `;

          footerEl.querySelector('#btn-pdf-download')?.addEventListener('click', () => {
            downloadPdfBlob(generated.blob, generated.filename);
            showToast('تم تنزيل ملف PDF بنجاح', 'ok');
          });
          footerEl.querySelector('#btn-pdf-native-print')?.addEventListener('click', () => {
            printA4Report(invoice, settings);
          });
          footerEl.querySelector('#btn-pdf-share')?.addEventListener('click', async () => {
            try {
              await navigator.share({
                title: `تقرير تدقيق — ${invoice.supplierName || ''}`,
                text: `تقرير تدقيق فاتورة مشتريات #${invoice.invoiceNumber || ''}`,
                files: [generated.file],
              });
            } catch (err) {
              if (err?.name !== 'AbortError') {
                downloadPdfBlob(generated.blob, generated.filename);
                showToast('تعذرت المشاركة المباشرة — تم تنزيل الملف بدلاً من ذلك', 'warn');
              }
            }
          });
        }
      } catch (err) {
        if (stateEl) {
          stateEl.innerHTML = `
            <div class="alert-item danger">
              ${icon('alertOctagon')}
              <div>
                <div class="alert-title">تعذر إنشاء ملف PDF</div>
                <div class="alert-desc">${escapeHtml(err?.message || 'حدث خطأ غير متوقع.')}</div>
              </div>
            </div>
          `;
        }
      }
    },
  });
}

export function openSupplierDisputeModal(supplier, settings) {
  const msg = buildSupplierDisputeMessage(supplier, settings.storeName || 'متجرنا');
  openModal({
    title: `مشاركة فروقات: ${supplier.name}`,
    bodyHtml: `
      <div class="stack-sm">
        <p class="text-sm text-muted" style="margin:0;">
          تم تجهيز رسالة منظمة تشمل اسم المورد، رقم الفاتورة، الصنف، السعر السابق والجديد، وقيمة الفرق لإرسالها مباشرة عبر واتساب.
        </p>
        <div class="field mt-1">
          <label for="sup-dispute-text">نص الرسالة (قابل للتعديل)</label>
          <textarea id="sup-dispute-text" class="textarea" rows="12">${escapeHtml(msg)}</textarea>
        </div>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-whatsapp flex-1" id="btn-sup-send-wa">
        ${icon('whatsapp')} إرسال عبر واتساب
      </button>
      <button type="button" class="btn btn-secondary flex-1" id="btn-sup-copy-wa">
        ${icon('copy')} نسخ النص
      </button>
    `,
    onMount(root) {
      const ta = root.querySelector('#sup-dispute-text');
      root.querySelector('#btn-sup-copy-wa')?.addEventListener('click', async () => {
        const ok = await copyToClipboard(ta.value);
        showToast(ok ? 'تم نسخ الرسالة بنجاح' : 'تعذر النسخ التلقائي', ok ? 'ok' : 'warn');
      });
      root.querySelector('#btn-sup-send-wa')?.addEventListener('click', () => {
        const phoneDigits = String(supplier.phone || '').replace(/[^0-9]/g, '');
        const encoded = encodeURIComponent(ta.value);
        const url = phoneDigits ? `https://wa.me/${phoneDigits}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
        window.open(url, '_blank', 'noopener,noreferrer');
      });
    },
  });
}

export function openAlertsModal({ invoices, initialFilter = 'all', onOpenInvoice, onResolveInvoice }) {
  let activeFilter = initialFilter;

  function buildBody(filter) {
    const allCount = getUnresolvedAlerts(invoices, 'all').length;
    const spikeCount = getUnresolvedAlerts(invoices, 'price_spike').length;
    const discCount = getUnresolvedAlerts(invoices, 'discrepancy').length;
    const alerts = getUnresolvedAlerts(invoices, filter);

    return `
      <div class="stack-sm">
        <div class="chip-row">
          <button type="button" class="chip ${filter === 'all' ? 'active' : ''}" data-alert-filter="all">الكل (<span class="num">${allCount}</span>)</button>
          <button type="button" class="chip ${filter === 'price_spike' ? 'active' : ''}" data-alert-filter="price_spike">زيادات الأسعار (<span class="num">${spikeCount}</span>)</button>
          <button type="button" class="chip ${filter === 'discrepancy' ? 'active' : ''}" data-alert-filter="discrepancy">فروقات وتكرار (<span class="num">${discCount}</span>)</button>
        </div>

        ${
          alerts.length === 0
            ? `<div class="empty-state" style="padding:28px 16px;">
                ${icon('checkCircle')}
                <h3>لا توجد تنبيهات غير معالجة</h3>
                <p>جميع الفواتير ضمن هذا القسم مطابقة أو تمت تسويتها بنجاح.</p>
              </div>`
            : `<div class="stack-sm mt-1">
                ${alerts
                  .map((a) => {
                    const cls = a.issue.severity === 'danger' ? 'danger' : 'warn';
                    const ic = a.category === 'price_spike' ? 'trendingUp' : 'alertOctagon';
                    return `
                      <div class="alert-card ${cls}">
                        <button type="button" class="alert-card-main" data-alert-open="${escapeHtml(a.invoiceId)}">
                          <div class="alert-item ${cls}" style="padding:0;background:transparent;border:0;">
                            ${icon(ic)}
                            <div class="flex-1" style="min-width:0;">
                              <div class="alert-title">${escapeHtml(a.issue.title)}</div>
                              <div class="alert-desc">${escapeHtml(a.supplierName)}${a.invoiceNumber ? ` • #${escapeHtml(a.invoiceNumber)}` : ''} • ${formatDateArabic(a.date)}</div>
                              <div class="alert-desc mt-1">${escapeHtml(a.issue.detail)}</div>
                            </div>
                          </div>
                        </button>
                        <div class="alert-card-actions">
                          <button type="button" class="btn btn-soft btn-sm" data-alert-resolve="${escapeHtml(a.invoiceId)}">
                            ${icon('checkDouble')} تمت المعالجة
                          </button>
                        </div>
                      </div>`;
                  })
                  .join('')}
              </div>`
        }
      </div>
    `;
  }

  openModal({
    title: 'قائمة التنبيهات غير المعالجة',
    bodyHtml: `<div id="alerts-modal-content">${buildBody(activeFilter)}</div>`,
    footerHtml: `<button type="button" class="btn btn-secondary btn-block" data-modal-close>إغلاق</button>`,
    onMount(root) {
      const bindInner = () => {
        root.querySelectorAll('[data-alert-filter]').forEach((chip) => {
          chip.addEventListener('click', () => {
            activeFilter = chip.dataset.alertFilter;
            root.querySelector('#alerts-modal-content').innerHTML = buildBody(activeFilter);
            bindInner();
          });
        });
        root.querySelectorAll('[data-alert-open]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const id = btn.dataset.alertOpen;
            closeModal();
            onOpenInvoice?.(id);
          });
        });
        root.querySelectorAll('[data-alert-resolve]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const id = btn.dataset.alertResolve;
            const idx = invoices.findIndex((i) => i.id === id);
            if (idx >= 0) invoices[idx] = { ...invoices[idx], alertsResolved: true };
            await onResolveInvoice?.(id);
            const content = root.querySelector('#alerts-modal-content');
            if (content) {
              content.innerHTML = buildBody(activeFilter);
              bindInner();
            }
          });
        });
      };
      bindInner();
    },
  });
}

export function openQuickSearchModal({ invoices, onOpenInvoice }) {
  openModal({
    title: 'البحث السريع عن الأسعار',
    bodyHtml: `
      <div class="stack-sm">
        <div class="search-box">
          ${icon('search')}
          <input
            type="search"
            id="modal-price-search"
            class="input"
            placeholder="اكتب اسم الصنف، الوحدة، أو المورد..."
            autocomplete="off"
          />
        </div>
        <div id="modal-price-results" class="price-results-list">
          <div class="text-xs text-muted" style="text-align:center;padding:18px 8px;">
            يعرض أحدث سعر شراء لكل صنف مع وحدة الشراء والمورد ورقم الفاتورة والتاريخ.
          </div>
        </div>
      </div>
    `,
    onMount(root) {
      const inp = root.querySelector('#modal-price-search');
      const out = root.querySelector('#modal-price-results');
      setTimeout(() => inp?.focus(), 80);

      inp?.addEventListener('input', () => {
        const q = (inp.value || '').trim();
        if (!q) {
          out.innerHTML = `<div class="text-xs text-muted" style="text-align:center;padding:18px 8px;">اكتب للبحث الفوري في السجل المحلي.</div>`;
          return;
        }
        const rows = searchLatestPrices(invoices, q, { limit: 25 });
        if (rows.length === 0) {
          out.innerHTML = `<div class="text-xs text-muted" style="text-align:center;padding:18px 8px;">لا توجد نتائج مطابقة لـ "${escapeHtml(q)}".</div>`;
          return;
        }
        out.innerHTML = rows
          .map((row) => {
            const hasDelta = row.priceChangePct !== null && Math.abs(row.priceChangePct) >= 0.1;
            const deltaCls = row.priceChangePct > 0 ? 'badge-danger' : 'badge-ok';
            return `
              <button type="button" class="price-result-item" data-qs-open="${escapeHtml(row.invoiceId)}">
                <div class="row-between" style="align-items:flex-start;gap:8px;">
                  <strong class="price-item-name">${escapeHtml(row.name)}</strong>
                  <span class="price-item-value">${formatMoney(row.unitPrice, row.currency)} <span class="price-unit">/ ${escapeHtml(row.unit)}</span></span>
                </div>
                <div class="price-result-meta">
                  <span>${escapeHtml(row.supplierName)}</span>
                  ${row.invoiceNumber ? `• <span class="num">#${escapeHtml(row.invoiceNumber)}</span>` : ''}
                  • <span>${formatDateArabic(row.date)}</span>
                </div>
                ${
                  hasDelta
                    ? `<div class="mt-1"><span class="badge ${deltaCls}">السابق ${formatMoney(row.prevPrice, row.currency)} (<span class="num" dir="ltr">${row.priceChangePct > 0 ? '+' : ''}${row.priceChangePct}%</span>)</span></div>`
                    : ''
                }
              </button>
            `;
          })
          .join('');
        out.querySelectorAll('[data-qs-open]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const id = btn.dataset.qsOpen;
            closeModal();
            onOpenInvoice?.(id);
          });
        });
      });
    },
  });
}

export function openAddSupplierModal({ onAdd }) {
  openModal({
    title: 'إضافة مورد جديد',
    bodyHtml: `
      <form id="form-add-supplier" class="stack-sm">
        <div class="field">
          <label for="sup-name">اسم المورد *</label>
          <input id="sup-name" class="input" placeholder="مثال: شركة الخير لتجارة المواد الغذائية" required />
        </div>
        <div class="field">
          <label for="sup-phone">رقم الواتساب / الهاتف (اختياري)</label>
          <input id="sup-phone" type="tel" class="input" dir="ltr" placeholder="967771234567" />
        </div>
        <div class="field">
          <label for="sup-notes">ملاحظات (اختياري)</label>
          <input id="sup-notes" class="input" placeholder="مثال: قسم الجملة — دفع نقدي" />
        </div>
      </form>
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary flex-1" id="btn-save-new-sup">${icon('checkCircle')} حفظ المورد</button>
      <button type="button" class="btn btn-secondary" data-modal-close>إلغاء</button>
    `,
    onMount(root) {
      const nameEl = root.querySelector('#sup-name');
      setTimeout(() => nameEl?.focus(), 80);
      const submit = async () => {
        const name = (nameEl?.value || '').trim();
        if (!name) {
          showToast('يرجى إدخال اسم المورد', 'warn');
          nameEl?.focus();
          return;
        }
        const phone = (root.querySelector('#sup-phone')?.value || '').trim();
        const notes = (root.querySelector('#sup-notes')?.value || '').trim();
        await onAdd?.({ name, phone, notes });
        closeModal();
      };
      root.querySelector('#btn-save-new-sup')?.addEventListener('click', submit);
      root.querySelector('#form-add-supplier')?.addEventListener('submit', (e) => {
        e.preventDefault();
        submit();
      });
    },
  });
}
