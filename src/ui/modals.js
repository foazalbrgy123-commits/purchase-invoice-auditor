// Modals, Toast, Invoice Detail / Print Report, WhatsApp Dispute Sheet, & Lightbox
import { searchLatestPrices } from '../core/auditor.js';
import { icon } from '../core/icons.js';
import {
  bindInvoiceSearch,
  renderInvoiceSearchBarHtml,
  renderInvoiceSearchToggleHtml,
} from '../core/invoiceSearch.js';
import {
  BLE_CHUNK_DELAY_MS,
  BLE_CHUNK_SIZE,
  connectBluetoothPrinter,
  disconnectBluetoothPrinter,
  encodeCanvasToEscPosRasterWithStats,
  ensureBluetoothConnectionReady,
  getConnectedPrinterInfo,
  getPreferredChunkSize,
  sendEscPosBytes,
} from '../core/bluetoothPrinter.js';
import {
  CLASSIC_SPP_CHUNK_SIZE,
  disconnectClassicPrinter,
  getSavedClassicPrinter,
  isClassicSppAvailable,
  listPairedClassicPrinters,
  printEscPosViaClassicSpp,
  saveDefaultClassicPrinter,
} from '../core/nativeBluetoothPrinter.js';
import {
  cancelActivePrintJob,
  cancelAllPrintJobs,
  cancelPendingPrintJobs,
  enqueuePrintJob,
  getPrintQueueState,
} from '../core/printQueue.js';
import {
  buildSampleThermalInvoice,
  getThermalMetrics,
  getThermalSettings,
} from '../core/thermalSettings.js';
import {
  canSharePdfFile,
  downloadPdfBlob,
  generateInvoicePdfBlob,
  generateThermalImageBlob,
  generateThermalPdfBlob,
  shareBlobViaNativeOrWeb,
  printA4Report,
  renderThermalReceiptCanvas,
} from '../core/printer.js';
import { buildSupplierDisputeMessage, getUnresolvedAlerts } from '../core/suppliers.js';
import {
  buildDisputeMessage,
  copyToClipboard,
  escapeHtml,
  formatDateArabic,
  formatMoney,
  safeImageUrl,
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
  const msgKey = String(message ?? '');
  const existing = Array.from(host.children).find(
    (node) => node.dataset?.toastKey === msgKey && node.dataset?.toastType === type
  );
  const scheduleDismiss = (el) => {
    if (el.__dismissTimer) clearTimeout(el.__dismissTimer);
    if (el.__removeTimer) clearTimeout(el.__removeTimer);
    el.style.opacity = '1';
    el.style.transform = 'translateY(0)';
    el.__dismissTimer = setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(-8px)';
      el.style.transition = 'all 180ms ease';
      el.__removeTimer = setTimeout(() => el.remove(), 200);
    }, duration);
  };
  if (existing) {
    scheduleDismiss(existing);
    return;
  }
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.dataset.toastKey = msgKey;
  el.dataset.toastType = type;
  const ic = type === 'ok' ? 'checkCircle' : type === 'danger' ? 'alertOctagon' : type === 'warn' ? 'alertTriangle' : 'info';
  el.innerHTML = `${icon(ic)}<span>${escapeHtml(message)}</span>`;
  host.appendChild(el);
  scheduleDismiss(el);
}

// مكدس نوافذ: الافتراضي استبدال النافذة الحالية (سلوك قديم)، وخيار stack:true
// يدفع نافذة فوق الحالية فيعود الإغلاق إليها (نزاع/PDF/صورة من تفاصيل فاتورة).
const modalStack = []; // [{ backdrop, onClose, confirmClose, opener }]

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusFirstInModal(backdrop) {
  const sheet = backdrop?.querySelector('.modal-sheet');
  const target = sheet?.querySelector(FOCUSABLE_SELECTOR) || sheet;
  target?.focus?.({ preventScroll: true });
}

export function isModalOpen() {
  return modalStack.length > 0;
}

export function closeModal() {
  const top = modalStack.pop();
  if (!top) return false;
  top.backdrop.remove();
  activeModal = modalStack.length ? modalStack[modalStack.length - 1].backdrop : null;
  if (!modalStack.length) document.body.style.overflow = '';
  if (typeof top.onClose === 'function') top.onClose();
  // إعادة التركيز لعنصر الفتح، أو للنافذة التي تحتها في المكدس (المرحلة 4).
  if (modalStack.length) {
    focusFirstInModal(activeModal);
  } else if (top.opener?.isConnected && typeof top.opener.focus === 'function') {
    top.opener.focus({ preventScroll: true });
  }
  return true;
}

export function closeAllModals() {
  while (modalStack.length) closeModal();
}

/**
 * إغلاق النافذة العلوية فقط، مع تأكيد إذا كانت نموذج إدخال فيه نص
 * (confirmClose يعيد رسالة التأكيد أو null). يستخدمه زر الرجوع وEscape والخلفية.
 */
export function requestCloseTopModal() {
  const top = modalStack[modalStack.length - 1];
  if (!top) return false;
  if (typeof top.confirmClose === 'function') {
    const message = top.confirmClose(top.backdrop);
    if (message && !confirm(message)) return false;
  }
  return closeModal();
}

export function openModal({
  title,
  bodyHtml,
  footerHtml = '',
  onMount = null,
  onClose = null,
  stack = false,
  confirmClose = null,
}) {
  if (!stack) closeAllModals();
  ['cashier-floating-ac', 'cashier-ac-backdrop', 'cashier-floating-popover', 'scan-floating-ac', 'scan-ac-backdrop', 'scan-floating-popover'].forEach((id) => {
    document.getElementById(id)?.remove();
  });
  document.querySelectorAll('.ac-active-input').forEach((el) => el.classList.remove('ac-active-input'));
  document.querySelectorAll('.ac-active-wrap').forEach((el) => el.classList.remove('ac-active-wrap'));
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-sheet" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}" tabindex="-1">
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
    // فقط النافذة العلوية تستجيب؛ النقر على الخلفية أو زر إغلاقها يمر بالتأكيد.
    if (modalStack[modalStack.length - 1]?.backdrop !== backdrop) return;
    if (e.target === backdrop || e.target.closest('[data-modal-close]')) {
      requestCloseTopModal();
    }
  });

  // حبس التركيز داخل النافذة العلوية + Escape يغلقها فقط (المرحلة 4).
  backdrop.addEventListener('keydown', (e) => {
    if (modalStack[modalStack.length - 1]?.backdrop !== backdrop) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      requestCloseTopModal();
      return;
    }
    if (e.key !== 'Tab') return;
    const focusables = Array.from(backdrop.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
      (el) => el.getClientRects().length > 0 || el === document.activeElement
    );
    if (!focusables.length) {
      e.preventDefault();
      focusFirstInModal(backdrop);
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && (document.activeElement === first || !backdrop.contains(document.activeElement))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (document.activeElement === last || !backdrop.contains(document.activeElement))) {
      e.preventDefault();
      first.focus();
    }
  });

  const opener =
    document.activeElement && document.activeElement !== document.body
      ? document.activeElement
      : null;
  document.body.appendChild(backdrop);
  document.body.style.overflow = 'hidden';
  modalStack.push({ backdrop, onClose, confirmClose, opener });
  activeModal = backdrop;
  if (typeof onMount === 'function') onMount(backdrop);
  if (!backdrop.contains(document.activeElement)) focusFirstInModal(backdrop);
  return backdrop;
}

export function openImageLightbox(dataUrl, title = 'صورة الفاتورة') {
  // Restored image URLs are untrusted: only data:image or https may render.
  const safeUrl = safeImageUrl(dataUrl);
  openModal({
    title,
    stack: true,
    bodyHtml: safeUrl
      ? `<img src="${escapeHtml(safeUrl)}" alt="${escapeHtml(title)}" class="lightbox-img" />`
      : `<div class="alert-item warn">${icon('alertTriangle')}<div><div class="alert-title">تعذر عرض الصورة</div><div class="alert-desc">رابط الصورة غير صالح أو غير آمن.</div></div></div>`,
    footerHtml: `<button type="button" class="btn btn-secondary btn-block" data-modal-close>إغلاق</button>`,
  });
}

export function openDisputeModal(invoice, settings) {
  const msg = buildDisputeMessage(invoice, settings.storeName || 'متجرنا');
  openModal({
    title: 'رسالة مراجعة للمورد',
    stack: true,
    confirmClose: (root) =>
      root.querySelector('#dispute-text')?.value !== msg
        ? 'عدّلت نص الرسالة ولم ترسله بعد. إغلاق وفقدان التعديل؟'
        : null,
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
  ]
    .map((url) => safeImageUrl(url))
    .filter(Boolean);

  const linesHtml = (invoice.items || [])
    .map((item, idx) => {
      const res = (a.lineResults || [])[idx] || {};
      const rowCls = res.hasError ? 'row-danger' : res.hasWarn ? 'row-warn' : '';
      const hasDiffPrice = res.unitPriceDiff !== null && res.unitPriceDiff !== undefined && Math.abs(res.unitPriceDiff) >= 0.01;
      const isIncrease = hasDiffPrice && res.unitPriceDiff > 0;
      const prevSup = res.prevSupplier ? ` (${escapeHtml(res.prevSupplier)})` : '';
      return `
        <tr class="${rowCls}" data-detail-row-idx="${idx}">
          <td>
            <div class="fw-semi">${escapeHtml(item.name || `بند #${idx + 1}`)}</div>
            ${
              hasDiffPrice
                ? isIncrease
                  ? `<div class="text-xs" style="color:var(--danger);">
                      ارتفاع: السابق ${formatMoney(res.lastPrice, cur, { showSymbol: false })}${prevSup} ← الجديد ${formatMoney(item.unitPrice, cur, { showSymbol: false })} (+${escapeHtml(res.priceChangePct ?? '')}%)
                    </div>`
                  : `<div class="text-xs" style="color:var(--ok);">
                      وفر ${formatMoney(Math.abs(res.unitPriceDiff), cur)} ${res.isOtherSupplier ? `مقارنة بـ ${escapeHtml(res.prevSupplier || 'مورد آخر')}` : `عن السابق${prevSup}`} (${escapeHtml(res.priceChangePct ?? '')}%)
                    </div>`
                : ''
            }
          </td>
          <td><span class="num">${escapeHtml(item.qty ?? '')}</span> ${escapeHtml(item.unit || '')}</td>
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
                <img src="${escapeHtml(url)}" alt="جزء ${i + 1} من الفاتورة" />
                <span class="part-label">${allImages.length > 1 ? `جزء ${i + 1}` : 'صورة الفاتورة'}</span>
              </button>`
              )
              .join('')}
          </div>
        </div>
      ` : ''}

      <div>
        <div class="section-head">
          <h3 class="section-title">${icon('shield')} نتائج التدقيق (الدرجة: <span class="num">${escapeHtml(a.score ?? 100)}</span>/100)</h3>
        </div>
        ${issuesHtml}
      </div>

      ${(invoice.items || []).length ? `
        <div>
          <div class="section-head">
            <div class="inv-search-head-group">
              <h3 class="section-title">${icon('list')} تفاصيل البنود (<span class="num">${invoice.items.length}</span>)</h3>
              ${renderInvoiceSearchToggleHtml({
                id: 'detail-inv-search-toggle',
                open: false,
                hasQuery: false,
                visible: invoice.items.length >= 1,
                label: 'بحث داخل بنود الفاتورة',
              })}
            </div>
          </div>
          ${renderInvoiceSearchBarHtml({ idPrefix: 'detail-inv-search', open: false, query: '' })}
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
              <tbody id="detail-inv-lines-body">${linesHtml}</tbody>
            </table>
          </div>
          <div class="card-subtle mt-2 stack-sm text-sm">
            <div class="row-between"><span>المجموع الفرعي الصحيح</span><strong>${formatMoney(a.computedSubtotal, cur)}</strong></div>
            ${invoice.discount > 0 ? `<div class="row-between"><span>الخصم العام</span><strong>- ${formatMoney(invoice.discount, cur)}</strong></div>` : ''}
            ${invoice.taxRate > 0 ? `<div class="row-between"><span>الضريبة (${escapeHtml(invoice.taxRate)}%${invoice.taxInclusive ? ' شاملة' : ''})</span><strong>${formatMoney(a.computedTax, cur)}</strong></div>` : ''}
            <div class="divider"></div>
            <div class="row-between fw-bold"><span>الإجمالي النهائي الصحيح</span><span style="color:var(--brand);">${formatMoney(a.computedTotal, cur)}</span></div>
          </div>
        </div>
      ` : ''}

      <!-- Quick Print & PDF Export Actions -->
      <div class="no-print stack-sm" style="gap:6px;">
        <div class="form-grid-2">
          <button type="button" class="btn btn-secondary" id="btn-detail-thermal">
            ${icon('printer')} طباعة حرارية
          </button>
          <button type="button" class="btn btn-soft" id="btn-detail-pdf">
            ${icon('download')} تصدير PDF
          </button>
        </div>
        <button type="button" class="btn btn-whatsapp btn-block" id="btn-detail-share-wa">
          ${icon('whatsapp')} <span>مشاركة عبر واتساب (PDF / صورة)</span>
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
      let detailSearchState = { open: false, query: '' };
      const detailBodyEl = root.querySelector('#detail-inv-lines-body');
      if (detailBodyEl) {
        bindInvoiceSearch({
          root,
          idPrefix: 'detail-inv-search',
          getItems: () => invoice.items || [],
          getRowElements: (idx) => [detailBodyEl.querySelector(`[data-detail-row-idx="${idx}"]`)],
          tbodyEl: detailBodyEl,
          colSpan: 5,
          getState: () => detailSearchState,
          setState: (next) => {
            detailSearchState = { ...detailSearchState, ...next };
          },
        });
      }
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
        handleThermalBluetoothPrint(invoice, settings);
      });
      root.querySelector('#btn-detail-pdf')?.addEventListener('click', () => {
        openPdfExportModal(invoice, settings);
      });
      root.querySelector('#btn-detail-share-wa')?.addEventListener('click', () => {
        openShareInvoiceWhatsAppModal(invoice, settings, { preferA4Pdf: true });
      });
      root.querySelector('#btn-detail-dispute')?.addEventListener('click', () => {
        openDisputeModal(invoice, settings);
      });
      root.querySelector('#btn-detail-edit')?.addEventListener('click', async () => {
        try {
          // onEdit قد يرفض بسبب مسودة غير محفوظة؛ عندها تبقى التفاصيل مفتوحة.
          if ((await onEdit?.(invoice)) !== false) closeAllModals();
        } catch (err) {
          showToast(`تعذر فتح الفاتورة للتعديل: ${err?.message || 'خطأ غير متوقع'}`, 'danger', 4200);
        }
      });
      root.querySelector('#btn-detail-dup')?.addEventListener('click', async () => {
        try {
          if ((await onDuplicate?.(invoice)) !== false) closeAllModals();
        } catch (err) {
          showToast(`تعذر نسخ الفاتورة: ${err?.message || 'خطأ غير متوقع'}`, 'danger', 4200);
        }
      });
      root.querySelector('#btn-detail-delete')?.addEventListener('click', () => {
        if (confirm('هل أنت متأكد من حذف هذه الفاتورة نهائياً من السجل المحلي؟')) {
          closeAllModals();
          onDelete?.(invoice.id);
        }
      });
    },
  });
}

function showBleErrorModal(err, invoice, settings, options = {}) {
  const isNotFound = err?.code === 'not_found';
  const title = isNotFound ? 'لم تظهر الطابعة في البلوتوث (BLE)' : 'تعذرت الطباعة عبر البلوتوث';
  const message =
    err?.message || 'حدث خطأ أثناء الاتصال بالطابعة عبر البلوتوث (Web Bluetooth).';
  const pdfLabel = options.filename || 'receipt.pdf';

  openModal({
    stack: true,
    title,
    bodyHtml: `
      <div class="stack-sm">
        <div class="alert-item danger">
          ${icon('alertOctagon')}
          <div>
            <div class="alert-title">${escapeHtml(isNotFound ? 'الطابعة لا تدعم BLE أو غير ظاهرة' : 'تعذر الاتصال بالطابعة')}</div>
            <div class="alert-desc">${escapeHtml(message)}</div>
          </div>
        </div>
        <div class="card-subtle text-xs text-muted" style="line-height:1.65;">
          • تأكد من تشغيل طابعة <strong>RONGTA RPP300</strong> واقترابها من الجوال، ومن استخدام <strong>Google Chrome</strong> على أندرويد.<br />
          • إذا لم تظهر الطابعة أبداً في القائمة، فإصدارها غالباً <strong>Bluetooth Classic</strong> فقط ولا يدعم <strong>BLE</strong> — يمكنك عندها استخدام زر <strong>تنزيل ${escapeHtml(pdfLabel)}</strong> أدناه كبديل فوري.
        </div>
      </div>
    `,
    footerHtml: `
      <div style="display:flex;flex-wrap:wrap;gap:6px;width:100%;">
        <button type="button" class="btn btn-primary flex-1" id="btn-ble-retry">
          ${icon('printer')} <span>إعادة المحاولة (BLE)</span>
        </button>
        <button type="button" class="btn btn-secondary flex-1" id="btn-ble-pdf-fallback">
          ${icon('download')} <span>تنزيل ${escapeHtml(pdfLabel)}</span>
        </button>
      </div>
    `,
    onMount(root) {
      root.querySelector('#btn-ble-retry')?.addEventListener('click', () => {
        handleThermalBluetoothPrint(invoice, settings, options);
      });
      root.querySelector('#btn-ble-pdf-fallback')?.addEventListener('click', () => {
        openThermalPdfModal(invoice, settings, options);
      });
    },
  });
}

export function openClassicPrinterPickerModal({ onSelect, title = 'اختيار الطابعة الحرارية المقترنة (SPP)' } = {}) {
  openModal({
    title,
    bodyHtml: `
      <div class="stack-sm" id="classic-bt-picker-body">
        <div class="ai-progress">
          <span class="spinner"></span>
          <span>جاري قراءة الأجهزة المقترنة من إعدادات البلوتوث...</span>
        </div>
      </div>
    `,
    footerHtml: `<button type="button" class="btn btn-secondary btn-block" data-modal-close>إغلاق</button>`,
    async onMount(root) {
      const bodyEl = root.querySelector('#classic-bt-picker-body');
      try {
        const [pairedRes, currentSaved] = await Promise.all([
          listPairedClassicPrinters(),
          getSavedClassicPrinter(),
        ]);
        if (!bodyEl) return;

        if (!pairedRes?.enabled) {
          bodyEl.innerHTML = `
            <div class="alert-item warn">
              ${icon('alertTriangle')}
              <div>
                <div class="alert-title">البلوتوث مغلق على الهاتف</div>
                <div class="alert-desc">فعّل البلوتوث من شريط الإشعارات وتأكد من اقتران الطابعة (مثل RPP300 / فواز 2)، ثم أعد المحاولة.</div>
              </div>
            </div>
          `;
          return;
        }

        const devices = Array.isArray(pairedRes.devices) ? pairedRes.devices : [];
        if (devices.length === 0) {
          bodyEl.innerHTML = `
            <div class="alert-item warn">
              ${icon('info')}
              <div>
                <div class="alert-title">لا توجد أجهزة بلوتوث مقترنة</div>
                <div class="alert-desc">افتح إعدادات البلوتوث في الهاتف واقترن بالطابعة الحرارية أولاً (رمز الاقتران المعتاد 0000 أو 1234)، ثم ارجع لاختيارها هنا.</div>
              </div>
            </div>
          `;
          return;
        }

        bodyEl.innerHTML = `
          <div class="text-xs text-muted">اختر الطابعة لحفظ عنوانها (MAC Address) للاتصال الفوري التلقائي:</div>
          <div class="stack-sm" id="classic-bt-devices-list">
            ${devices
              .map((d, i) => {
                const isDef =
                  currentSaved?.address &&
                  currentSaved.address.toLowerCase() === String(d.address || '').toLowerCase();
                return `
              <button type="button" class="btn ${isDef ? 'btn-soft' : 'btn-secondary'} btn-block" data-pick-spp="${i}" style="justify-content:space-between;min-height:52px;text-align:right;">
                <span style="display:flex;flex-direction:column;align-items:flex-start;min-width:0;">
                  <strong style="font-size:0.88rem;">${escapeHtml(d.name || 'جهاز بلوتوث')}</strong>
                  <span class="text-xs text-muted num" dir="ltr">${escapeHtml(d.address || '')}</span>
                </span>
                ${isDef ? `<span class="badge badge-ok">افتراضية ✓</span>` : `<span class="text-xs fw-semi" style="color:var(--brand);">اختيار</span>`}
              </button>`;
              })
              .join('')}
          </div>
        `;

        bodyEl.querySelectorAll('[data-pick-spp]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const dev = devices[Number(btn.dataset.pickSpp)];
            if (!dev?.address) return;
            try {
              const saved = await saveDefaultClassicPrinter({
                name: dev.name || dev.address,
                address: dev.address,
              });
              closeModal();
              onSelect?.(saved);
            } catch (err) {
              showToast(err?.message || 'تعذر حفظ الطابعة', 'danger');
            }
          });
        });
      } catch (err) {
        if (!bodyEl) return;
        bodyEl.innerHTML = `
          <div class="alert-item danger">
            ${icon('alertOctagon')}
            <div>
              <div class="alert-title">تعذر قراءة الطابعات المقترنة</div>
              <div class="alert-desc">${escapeHtml(err?.message || 'تأكد من منح صلاحية الأجهزة القريبة للبلوتوث.')}</div>
            </div>
          </div>
        `;
      }
    },
  });
}

async function handleClassicSppPrint(invoice, settings, options = {}) {
  const effectivePrefs = options.thermalSettings || getThermalSettings();
  let targetPrinter = options.classicPrinter || (await getSavedClassicPrinter());

  if (!targetPrinter?.address) {
    openClassicPrinterPickerModal({
      title: 'اختر الطابعة الحرارية للطباعة السريعة (SPP)',
      onSelect(picked) {
        handleClassicSppPrint(invoice, settings, {
          ...options,
          thermalSettings: effectivePrefs,
          classicPrinter: picked,
        });
      },
    });
    return { ok: false, mode: 'spp', pendingPicker: true, error: 'لم يتم اختيار طابعة افتراضية بعد' };
  }

  const printerName = targetPrinter.name || targetPrinter.address;
  const invLabel = invoice?.invoiceNumber ? `#${invoice.invoiceNumber}` : 'فاتورة حرارية';
  const qBefore = getPrintQueueState();
  const isQueuedBehind = qBefore.printing;

  let modalClosed = false;
  let statusEl = null;
  let barEl = null;
  let metaEl = null;
  let stateEl = null;
  let footerEl = null;

  openModal({
    title: `طباعة SPP سريعة — ${printerName}`,
    bodyHtml: `
      <div class="stack-sm" id="ble-print-state">
        <div class="ai-progress">
          <span class="spinner"></span>
          <span id="ble-status-text">${
            isQueuedBehind
              ? `تمت إضافة الفاتورة للطابور (#${qBefore.totalPendingIncludingActive + 1})...`
              : 'جاري تجهيز الفاتورة وإرسالها في الخلفية عبر SPP...'
          }</span>
        </div>
        <div style="width:100%;height:10px;background:#e5e7eb;border-radius:999px;overflow:hidden;">
          <div id="ble-progress-bar" style="width:0%;height:100%;background:var(--brand,#0b6e4f);transition:width 80ms linear;"></div>
        </div>
        <div class="text-xs text-muted" id="ble-meta-text" style="text-align:center;">
          Classic Bluetooth SPP • دفعات <span class="num">${CLASSIC_SPP_CHUNK_SIZE}B</span> مباشرة • خدمة أمامية + WakeLock
        </div>
      </div>
    `,
    footerHtml: `
      <div style="display:flex;gap:6px;width:100%;">
        <button type="button" class="btn btn-secondary flex-1" id="btn-spp-change-printer">تغيير الطابعة</button>
        <button type="button" class="btn btn-danger flex-1" id="btn-spp-cancel-print">إلغاء الطباعة</button>
        <button type="button" class="btn btn-secondary flex-1" data-modal-close>إخفاء (يستمر بالخلفية)</button>
      </div>
    `,
    onMount(root) {
      stateEl = root.querySelector('#ble-print-state');
      statusEl = root.querySelector('#ble-status-text');
      barEl = root.querySelector('#ble-progress-bar');
      metaEl = root.querySelector('#ble-meta-text');
      footerEl = root.querySelector('.modal-footer');

      root.querySelector('#btn-spp-cancel-print')?.addEventListener('click', () => {
        cancelAllPrintJobs();
        showToast('جاري إلغاء الطباعة...', 'warn');
      });
      root.querySelector('#btn-spp-change-printer')?.addEventListener('click', () => {
        openClassicPrinterPickerModal({
          onSelect(picked) {
            showToast(`تم اختيار "${picked.name}" كطابعة افتراضية`, 'ok');
          },
        });
      });
    },
    onClose() {
      modalClosed = true;
    },
  });

  const { promise } = enqueuePrintJob(
    async ({ setProgress, signal }) => {
      setProgress(5, 'جاري طباعة الفاتورة...');

      const canvas = await renderThermalReceiptCanvas(invoice, settings, {
        threshold: 190,
        thermalSettings: effectivePrefs,
        htmlBuilder: options.htmlBuilder || null,
      });

      const raster = encodeCanvasToEscPosRasterWithStats(canvas, {
        threshold: 190,
        feedLines: 3,
      });
      const kb = (raster.bytes.length / 1024).toFixed(1);

      if (!modalClosed && metaEl) {
        metaEl.textContent = `الحجم: ${kb} KB (${canvas.width}×${raster.encodedHeight}px) • SPP OutputStream ${CLASSIC_SPP_CHUNK_SIZE}B`;
      }

      const nativeRes = await printEscPosViaClassicSpp({
        bytes: raster.bytes,
        address: targetPrinter.address,
        name: printerName,
        signal,
        onProgress({ sent, percent }) {
          setProgress(percent, 'جاري طباعة الفاتورة...');
          if (!modalClosed) {
            if (barEl) barEl.style.width = `${percent}%`;
            if (statusEl) {
              statusEl.textContent = `جاري الطباعة عبر ${printerName}... ${percent}% (${(sent / 1024).toFixed(1)}/${kb} KB)`;
            }
          }
        },
      });

      return { kb, nativeRes, raster };
    },
    { label: invLabel, bannerText: 'جاري طباعة الفاتورة...' }
  );

  try {
    const res = await promise;
    const secs = ((Number(res.nativeRes?.durationMs) || 0) / 1000).toFixed(2);
    if (!options.silentSuccessToast) {
      showToast(`تمت الطباعة الفورية على ${printerName} (${secs} ث)`, 'ok');
    }

    if (!modalClosed && stateEl) {
      stateEl.innerHTML = `
        <div class="alert-item ok">
          ${icon('checkCircle')}
          <div>
            <div class="alert-title">تمت الطباعة عبر البلوتوث الكلاسيكي بنجاح</div>
            <div class="alert-desc">
              الطابعة: <strong>${escapeHtml(printerName)}</strong> • الحجم: <span class="num">${res.kb} KB</span> • الزمن: <span class="num">${secs} ث</span> • <span class="num">${CLASSIC_SPP_CHUNK_SIZE}B</span> OutputStream.
            </div>
          </div>
        </div>
        <div class="card-subtle text-xs text-muted">
          تمت الطباعة في خدمة خلفية مع <code>PARTIAL_WAKE_LOCK</code> حتى عند إطفاء الشاشة.
        </div>
      `;
    }

    if (!modalClosed && footerEl) {
      footerEl.innerHTML = `
        <div style="display:flex;flex-wrap:wrap;gap:6px;width:100%;">
          <button type="button" class="btn btn-primary flex-1" id="btn-spp-print-again">
            ${icon('printer')} <span>طباعة مرة أخرى</span>
          </button>
          <button type="button" class="btn btn-secondary flex-1" id="btn-spp-disconnect">
            <span>فصل / تغيير الطابعة</span>
          </button>
        </div>
      `;
      footerEl.querySelector('#btn-spp-print-again')?.addEventListener('click', () => {
        handleClassicSppPrint(invoice, settings, options);
      });
      footerEl.querySelector('#btn-spp-disconnect')?.addEventListener('click', async () => {
        await disconnectClassicPrinter();
        openClassicPrinterPickerModal({
          onSelect(picked) {
            showToast(`تم اختيار "${picked.name}" كطابعة افتراضية`, 'ok');
          },
        });
      });
    }
    return { ok: true, mode: 'spp', printerName, durationMs: Number(res.nativeRes?.durationMs) || 0 };
  } catch (err) {
    const msg = err?.message || 'تعذرت الطباعة عبر البلوتوث الكلاسيكي';
    if (msg === 'NO_DEFAULT_PRINTER') {
      openClassicPrinterPickerModal({
        onSelect(picked) {
          handleClassicSppPrint(invoice, settings, { ...options, classicPrinter: picked });
        },
      });
      return { ok: false, mode: 'spp', pendingPicker: true, error: 'لم يتم اختيار طابعة افتراضية بعد' };
    }
    if (!modalClosed && stateEl) {
      stateEl.innerHTML = `
        <div class="alert-item danger">
          ${icon('alertOctagon')}
          <div>
            <div class="alert-title">فشل الإرسال للطابعة المقترنة (SPP)</div>
            <div class="alert-desc">${escapeHtml(msg)}</div>
          </div>
        </div>
      `;
      if (footerEl) {
        footerEl.innerHTML = `
          <div style="display:flex;flex-wrap:wrap;gap:6px;width:100%;">
            <button type="button" class="btn btn-primary flex-1" id="btn-spp-retry">${icon('printer')} <span>إعادة المحاولة</span></button>
            <button type="button" class="btn btn-secondary flex-1" id="btn-spp-pick">تغيير الطابعة</button>
          </div>
        `;
        footerEl.querySelector('#btn-spp-retry')?.addEventListener('click', () => {
          handleClassicSppPrint(invoice, settings, options);
        });
        footerEl.querySelector('#btn-spp-pick')?.addEventListener('click', () => {
          openClassicPrinterPickerModal({
            onSelect(picked) {
              handleClassicSppPrint(invoice, settings, { ...options, classicPrinter: picked });
            },
          });
        });
      }
    } else if (!options.silentErrorToast) {
      showToast(msg, 'danger', 3800);
    }
    return { ok: false, mode: 'spp', error: msg };
  }
}

export async function handleThermalBluetoothPrint(invoice, settings, options = {}) {
  const effectivePrefs = options.thermalSettings || getThermalSettings();
  if (effectivePrefs.paperSize === 'a4') {
    if (!options.silentSuccessToast) {
      showToast('مقاس A4 مخصص للطباعة الورقية / PDF — جاري تجهيز الملف...', 'default', 2600);
    }
    openThermalPdfModal(invoice, settings, { ...options, thermalSettings: effectivePrefs });
    return { ok: true, mode: 'a4' };
  }

  // Smart Auto-Switch:
  // - Inside installed Android APK => Classic Bluetooth SPP (RFCOMM, 2048B OutputStream, Foreground Service)
  // - Inside Chrome / Web Browser => Web Bluetooth engine (100B / 20ms writeValueWithResponse)
  if (isClassicSppAvailable()) {
    return handleClassicSppPrint(invoice, settings, { ...options, thermalSettings: effectivePrefs });
  }

  const preInfo = getConnectedPrinterInfo();
  if (!preInfo.connected && !options.silentSuccessToast) {
    showToast('جاري البحث عن طابعة BLE حرارية...', 'default', 2200);
  }

  // Must run directly inside user gesture before any await/render!
  let connection;
  try {
    connection = await connectBluetoothPrinter();
  } catch (err) {
    showBleErrorModal(err, invoice, settings, { ...options, thermalSettings: effectivePrefs });
    return { ok: false, mode: 'ble', error: err?.message || 'تعذر الاتصال بالطابعة الحرارية' };
  }

  const printerName = connection.device?.name || 'طابعة حرارية BLE';
  const activeChunkHint = getPreferredChunkSize(connection.device, connection.characteristic) || BLE_CHUNK_SIZE;
  const invLabel = invoice?.invoiceNumber ? `#${invoice.invoiceNumber}` : 'فاتورة حرارية';
  const qBefore = getPrintQueueState();
  const isQueuedBehind = qBefore.printing;

  let modalClosed = false;
  let statusEl = null;
  let barEl = null;
  let metaEl = null;
  let stateEl = null;
  let footerEl = null;

  openModal({
    title: `طباعة حرارية — ${printerName}`,
    bodyHtml: `
      <div class="stack-sm" id="ble-print-state">
        <div class="ai-progress">
          <span class="spinner"></span>
          <span id="ble-status-text">${
            isQueuedBehind
              ? `تمت إضافة الفاتورة للطابور (#${qBefore.totalPendingIncludingActive + 1}) — ستُطبع فور انتهاء الفاتورة الحالية...`
              : connection.reused
                ? 'اتصال مفتوح! جاري تجهيز الفاتورة بأقصى سرعة...'
                : 'تم الاتصال! جاري تحويل الفاتورة إلى أوامر ESC/POS...'
          }</span>
        </div>
        <div style="width:100%;height:10px;background:#e5e7eb;border-radius:999px;overflow:hidden;">
          <div id="ble-progress-bar" style="width:0%;height:100%;background:var(--brand,#0b6e4f);transition:width 100ms linear;"></div>
        </div>
        <div class="text-xs text-muted" id="ble-meta-text" style="text-align:center;">
          صورة متصلة GS v 0 • دفعات <span class="num">${activeChunkHint}B</span> / <span class="num">${BLE_CHUNK_DELAY_MS}ms</span> • إرسال مؤكّد (With Response)
        </div>
      </div>
    `,
    footerHtml: `
      <div style="display:flex;gap:6px;width:100%;">
        <button type="button" class="btn btn-danger flex-1" id="btn-ble-cancel-print">إلغاء الطباعة</button>
        <button type="button" class="btn btn-secondary flex-1" id="btn-ble-disconnect">فصل الطابعة</button>
      </div>
    `,
    onMount(root) {
      stateEl = root.querySelector('#ble-print-state');
      statusEl = root.querySelector('#ble-status-text');
      barEl = root.querySelector('#ble-progress-bar');
      metaEl = root.querySelector('#ble-meta-text');
      footerEl = root.querySelector('.modal-footer');

      root.querySelector('#btn-ble-cancel-print')?.addEventListener('click', () => {
        cancelAllPrintJobs();
        showToast('جاري إلغاء الطباعة...', 'warn');
      });
      root.querySelector('#btn-ble-disconnect')?.addEventListener('click', () => {
        cancelAllPrintJobs();
        disconnectBluetoothPrinter();
        showToast('تم فصل الطابعة الحرارية وإلغاء الطلبات المعلّقة', 'default');
        closeModal();
      });
    },
    onClose() {
      modalClosed = true;
    },
  });

  if (isQueuedBehind) {
    showToast(`تمت إضافة ${invLabel} إلى طابور الطباعة`, 'default', 2200);
  }

  const { promise } = enqueuePrintJob(
    async ({ setProgress, signal }) => {
      setProgress(2, 'جاري الطباعة... لا تغلق الشاشة');

      // Re-verify persistent GATT connection right before sending (auto-reconnects only if dropped)
      const liveConn = await ensureBluetoothConnectionReady();

      const canvas = await renderThermalReceiptCanvas(invoice, settings, {
        threshold: 190,
        thermalSettings: effectivePrefs,
        htmlBuilder: options.htmlBuilder || null,
      });

      const raster = encodeCanvasToEscPosRasterWithStats(canvas, {
        threshold: 190,
        feedLines: 3,
      });
      const escPosBytes = raster.bytes;
      const kb = (escPosBytes.length / 1024).toFixed(1);
      const savedRows = (raster.trimmedTop || 0) + (raster.trimmedBottom || 0);
      const chunkStart = BLE_CHUNK_SIZE;

      if (!modalClosed) {
        if (statusEl) {
          statusEl.textContent = `جاري تهيئة الطابعة ثم الإرسال إلى ${printerName}... (0%)`;
        }
        if (metaEl) {
          const trimNote = savedRows > 0 ? ` • قُصّ ${savedRows}px هامش` : '';
          metaEl.textContent = `الحجم: ${kb} KB (${canvas.width}×${raster.encodedHeight}px)${trimNote} • ${chunkStart}B / ${BLE_CHUNK_DELAY_MS}ms مؤكّد`;
        }
      }

      const sendResult = await sendEscPosBytes(liveConn.characteristic, escPosBytes, {
        chunkSize: chunkStart,
        delayMs: BLE_CHUNK_DELAY_MS,
        initDelayMs: 100,
        signal,
        onProgress({ sent, percent, chunkSize: curChunk }) {
          setProgress(percent, 'جاري الطباعة... لا تغلق الشاشة');
          if (!modalClosed) {
            if (barEl) barEl.style.width = `${percent}%`;
            if (statusEl) {
              statusEl.textContent = `جاري الطباعة عبر ${printerName}... ${percent}% (${(sent / 1024).toFixed(1)}/${kb} KB — ${curChunk}B)`;
            }
          }
        },
      });

      return { kb, savedRows, sendResult, raster, width: canvas.width, height: raster.encodedHeight };
    },
    { label: invLabel, bannerText: 'جاري الطباعة... لا تغلق الشاشة' }
  );

  try {
    const res = await promise;
    if (!options.silentSuccessToast) {
      showToast(`تمت الطباعة على ${printerName} بنجاح`, 'ok');
    }

    if (!modalClosed && stateEl) {
      const trimInfo =
        res.savedRows > 0
          ? ` • تم قص <span class="num">${res.savedRows}px</span> من الهوامش البيضاء`
          : '';
      stateEl.innerHTML = `
        <div class="alert-item ok">
          ${icon('checkCircle')}
          <div>
            <div class="alert-title">تم إرسال الفاتورة للطابعة بنجاح</div>
            <div class="alert-desc">
              الطابعة: <strong>${escapeHtml(printerName)}</strong> • تم إرسال صورة متصلة <span class="num">${res.kb} KB</span> (<span class="num">${res.raster.widthBytes}B</span>/صف) بحزم <span class="num">${res.sendResult.chunkSizeUsed}B</span> / <span class="num">${BLE_CHUNK_DELAY_MS}ms</span> (إرسال مؤكّد)${trimInfo}.
            </div>
          </div>
        </div>
        <div class="card-subtle text-xs text-muted">
          الاتصال محفوظ ومفتوح — الفاتورة التالية ستُطبع فوراً بدون إعادة اقتران أو انطفاء للشاشة.
        </div>
      `;
    }

    if (!modalClosed && footerEl) {
      footerEl.innerHTML = `
        <div style="display:flex;flex-wrap:wrap;gap:6px;width:100%;">
          <button type="button" class="btn btn-primary flex-1" id="btn-ble-print-again">
            ${icon('printer')} <span>طباعة مرة أخرى</span>
          </button>
          <button type="button" class="btn btn-secondary flex-1" id="btn-ble-disconnect-done">
            <span>فصل الطابعة</span>
          </button>
        </div>
      `;
      footerEl.querySelector('#btn-ble-print-again')?.addEventListener('click', () => {
        handleThermalBluetoothPrint(invoice, settings, options);
      });
      footerEl.querySelector('#btn-ble-disconnect-done')?.addEventListener('click', () => {
        cancelPendingPrintJobs();
        disconnectBluetoothPrinter();
        showToast('تم فصل الطابعة الحرارية', 'default');
        closeModal();
      });
    }
    return { ok: true, mode: 'ble', printerName };
  } catch (err) {
    if (String(err?.message || '').includes('أُلغيت الطباعة')) {
      if (!options.silentSuccessToast) showToast('أُلغيت الطباعة', 'warn');
      if (!modalClosed) closeModal();
      return { ok: false, mode: 'ble', cancelled: true, error: 'أُلغيت الطباعة' };
    } else if (!modalClosed) {
      showBleErrorModal(err, invoice, settings, options);
    } else if (!options.silentErrorToast) {
      showToast(err?.message || 'تعذرت الطباعة عبر البلوتوث', 'danger', 3800);
    }
    return { ok: false, mode: 'ble', error: err?.message || 'تعذرت الطباعة عبر البلوتوث' };
  }
}

export function openThermalPreviewModal(
  invoice,
  settings = {},
  prefsOverride = null,
  options = {}
) {
  const targetInvoice = invoice || buildSampleThermalInvoice(settings);
  const m = getThermalMetrics(prefsOverride || getThermalSettings());
  const paperLabel = m.is58 ? '58mm (384px)' : m.isA4 ? 'A4 (794px)' : '80mm (576px)';
  const modalTitle = options.title || `معاينة سريعة — ${paperLabel}`;

  openModal({
    title: modalTitle,
    stack: true,
    bodyHtml: `
      <div class="stack-sm">
        <div class="card-subtle text-xs text-muted" style="text-align:center;line-height:1.5;">
          المقاس: <strong>${paperLabel}</strong> • الخط: <strong>${escapeHtml(m.fontFamily)}</strong> • الحجم: <strong>${m.sizes.fontSize}px</strong> • السماكة: <strong>${m.fontWeight}</strong><br />
          <span class="text-xs">(العنوان: ${m.base80.title}px • التذييل: ${m.base80.footer}px${m.is58 ? ' — متناسب تلقائياً لورق 58mm' : ''})</span>
        </div>
        <div class="thermal-preview-stage" id="quick-thermal-preview-stage">
          <div class="ai-progress" style="width:100%;">
            <span class="spinner"></span>
            <span>جاري تجهيز المعاينة السريعة...</span>
          </div>
        </div>
      </div>
    `,
    footerHtml: options.showPrintActions
      ? `<div style="display:flex;flex-wrap:wrap;gap:6px;width:100%;">
          <button type="button" class="btn btn-primary flex-1" id="btn-prev-ble-print">${icon('printer')} <span>طباعة BLE</span></button>
          <button type="button" class="btn btn-secondary flex-1" id="btn-prev-pdf-dl">${icon('download')} <span>PDF حراري</span></button>
          <button type="button" class="btn btn-whatsapp btn-block" id="btn-prev-share-wa">${icon('whatsapp')} <span>مشاركة واتساب (PDF / صورة)</span></button>
        </div>`
      : `<button type="button" class="btn btn-primary btn-block" data-modal-close>إغلاق المعاينة</button>`,
    async onMount(root) {
      root.querySelector('#btn-prev-ble-print')?.addEventListener('click', () => {
        handleThermalBluetoothPrint(targetInvoice, settings, { ...options, thermalSettings: m.prefs });
      });
      root.querySelector('#btn-prev-pdf-dl')?.addEventListener('click', () => {
        openThermalPdfModal(targetInvoice, settings, { ...options, thermalSettings: m.prefs });
      });
      root.querySelector('#btn-prev-share-wa')?.addEventListener('click', () => {
        openShareInvoiceWhatsAppModal(targetInvoice, settings, { ...options, thermalSettings: m.prefs });
      });

      const stage = root.querySelector('#quick-thermal-preview-stage');
      try {
        const canvas = await renderThermalReceiptCanvas(targetInvoice, settings, {
          threshold: 190,
          thermalSettings: m.prefs,
          htmlBuilder: options.htmlBuilder || null,
        });
        const dataUrl = canvas.toDataURL('image/png');
        if (stage) {
          stage.innerHTML = `
            <img
              src="${escapeHtml(safeImageUrl(dataUrl))}"
              alt="معاينة الفاتورة الحرارية ${escapeHtml(paperLabel)}"
              style="display:block;width:100%;max-width:${m.is58 ? '250px' : '340px'};height:auto;background:#ffffff;border:1px solid #000000;"
            />
          `;
        }
      } catch (err) {
        if (stage) {
          stage.innerHTML = `
            <div class="alert-item danger" style="width:100%;">
              ${icon('alertOctagon')}
              <div>
                <div class="alert-title">تعذر عرض المعاينة</div>
                <div class="alert-desc">${escapeHtml(err?.message || 'حدث خطأ غير متوقع.')}</div>
              </div>
            </div>
          `;
        }
      }
    },
  });
}

export function openThermalPdfModal(invoice, settings, options = {}) {
  const m = getThermalMetrics(options.thermalSettings || getThermalSettings());
  let generated = null;
  let blobUrl = '';

  openModal({
    stack: true,
    title: options.pdfTitle || (m.isA4 ? 'تصدير PDF — مقاس A4' : `طباعة حرارية — PDF مضغوط (${m.pageWidthMm}mm)`),
    bodyHtml: `
      <div class="stack-sm" id="thermal-pdf-state">
        <div class="ai-progress">
          <span class="spinner"></span>
          <span>جاري توليد ملف PDF ${m.isA4 ? 'بمقاس A4' : `حراري خفيف بمقاس ${m.pageWidthMm}mm`} (أبيض وأسود نقي)...</span>
        </div>
        <p class="text-xs text-muted" style="margin:0;text-align:center;">
          مصمّم بأقل حجم ممكن لطابعة <strong>RONGTA RPP300</strong> وخدمة <strong>ESCPrint Service</strong>.
        </p>
      </div>
    `,
    footerHtml: `<button type="button" class="btn btn-secondary btn-block" data-modal-close>إغلاق</button>`,
    async onMount(root) {
      const stateEl = root.querySelector('#thermal-pdf-state');
      const footerEl = root.querySelector('.modal-footer');
      try {
        generated = await generateThermalPdfBlob(invoice, settings, m.prefs, {
          htmlBuilder: options.htmlBuilder || null,
          filename: options.filename || 'receipt.pdf',
        });
        blobUrl = URL.createObjectURL(generated.blob);
        const canShare = canSharePdfFile(generated.file);
        const kb = (generated.blob.size / 1024).toFixed(1);

        // Auto-download immediately so the file is ready for ESCPrint Service
        downloadPdfBlob(generated.blob, generated.filename);
        showToast(`تم تنزيل PDF حراري (${kb} KB)`, 'ok');

        if (stateEl) {
          stateEl.innerHTML = `
            <div class="alert-item ok">
              ${icon('checkCircle')}
              <div>
                <div class="alert-title">تم تجهيز وتنزيل ملف PDF الحراري</div>
                <div class="alert-desc" style="word-break:break-word;">
                  ${escapeHtml(generated.filename)}<br />
                  المقاس: <span class="num">${generated.widthMm}mm × ${generated.heightMm}mm</span> • الحجم: <span class="num">${kb} KB</span> (أبيض وأسود نقي)
                </div>
              </div>
            </div>
            <div class="card-subtle text-xs text-muted" style="line-height:1.6;">
              افتح الملف أو شاركه مباشرةً مع <strong>ESCPrint Service</strong> للطباعة الفورية على طابعة <strong>RONGTA RPP300</strong> بدون امتلاء ذاكرة البلوتوث.
            </div>
          `;
        }

        if (footerEl) {
          footerEl.innerHTML = `
            <div style="display:flex;flex-wrap:wrap;gap:6px;width:100%;">
              <button type="button" class="btn btn-primary flex-1" id="btn-th-pdf-open">
                ${icon('printer')} <span>فتح PDF</span>
              </button>
              <button type="button" class="btn btn-secondary flex-1" id="btn-th-pdf-download">
                ${icon('download')} <span>تنزيل مجدداً</span>
              </button>
              <button type="button" class="btn btn-whatsapp flex-1" id="btn-th-pdf-share">
                ${icon('whatsapp')} <span>مشاركة PDF</span>
              </button>
              <button type="button" class="btn btn-soft flex-1" id="btn-th-img-share">
                ${icon('share')} <span>مشاركة كصورة</span>
              </button>
            </div>
          `;

          footerEl.querySelector('#btn-th-pdf-open')?.addEventListener('click', () => {
            if (!blobUrl) return;
            window.open(blobUrl, '_blank', 'noopener,noreferrer');
          });
          footerEl.querySelector('#btn-th-pdf-download')?.addEventListener('click', () => {
            downloadPdfBlob(generated.blob, generated.filename);
            showToast('تم تنزيل ملف PDF الحراري مجدداً', 'ok');
          });
          footerEl.querySelector('#btn-th-pdf-share')?.addEventListener('click', async () => {
            const label = invoice.customerName || invoice.supplierName || '';
            const num = invoice.invoiceNumber || '';
            try {
              const res = await shareBlobViaNativeOrWeb({
                blob: generated.blob,
                file: generated.file,
                filename: generated.filename,
                mimeType: 'application/pdf',
                title: `فاتورة ${num ? `#${num}` : ''}${label ? ` — ${label}` : ''}`.trim(),
                text: `فاتورة PDF ${num ? `#${num}` : ''}`.trim(),
                dialogTitle: 'مشاركة الفاتورة PDF عبر واتساب',
              });
              if (res.mode === 'downloaded') {
                showToast('تم تنزيل ملف PDF — يمكنك إرفاقه في واتساب', 'ok');
              }
            } catch (err) {
              downloadPdfBlob(generated.blob, generated.filename);
              showToast('تعذرت المشاركة المباشرة — تم تنزيل الملف بدلاً من ذلك', 'warn');
            }
          });
          footerEl.querySelector('#btn-th-img-share')?.addEventListener('click', async (ev) => {
            const btn = ev.currentTarget;
            btn.disabled = true;
            try {
              const imgRes = await generateThermalImageBlob(invoice, settings, m.prefs, {
                htmlBuilder: options.htmlBuilder || null,
                filename: String(options.filename || 'receipt.pdf').replace(/\.pdf$/i, '.png'),
              });
              const num = invoice.invoiceNumber || '';
              const shareRes = await shareBlobViaNativeOrWeb({
                blob: imgRes.blob,
                file: imgRes.file,
                filename: imgRes.filename,
                mimeType: 'image/png',
                title: `صورة فاتورة ${num ? `#${num}` : ''}`.trim(),
                text: `صورة الفاتورة ${num ? `#${num}` : ''}`.trim(),
                dialogTitle: 'مشاركة صورة الفاتورة عبر واتساب',
              });
              if (shareRes.mode === 'downloaded') {
                showToast('تم تنزيل صورة الفاتورة — يمكنك إرسالها عبر واتساب', 'ok');
              }
            } catch (err) {
              showToast(err?.message || 'تعذرت مشاركة صورة الفاتورة', 'danger');
            } finally {
              btn.disabled = false;
            }
          });
        }
      } catch (err) {
        if (stateEl) {
          stateEl.innerHTML = `
            <div class="alert-item danger">
              ${icon('alertOctagon')}
              <div>
                <div class="alert-title">تعذر توليد PDF الحراري</div>
                <div class="alert-desc">${escapeHtml(err?.message || 'حدث خطأ غير متوقع.')}</div>
              </div>
            </div>
          `;
        }
      }
    },
    onClose() {
      if (blobUrl) {
        const urlToRevoke = blobUrl;
        blobUrl = '';
        setTimeout(() => URL.revokeObjectURL(urlToRevoke), 60000);
      }
    },
  });
}

export function openPdfExportModal(invoice, settings) {
  let generated = null;

  openModal({
    title: 'تصدير تقرير PDF (A4 عربي)',
    stack: true,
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
              <button type="button" class="btn btn-whatsapp btn-block" id="btn-pdf-share">
                ${icon('whatsapp')} مشاركة PDF عبر واتساب
              </button>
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
              const res = await shareBlobViaNativeOrWeb({
                blob: generated.blob,
                file: generated.file,
                filename: generated.filename,
                mimeType: 'application/pdf',
                title: `تقرير تدقيق — ${invoice.supplierName || ''}`,
                text: `تقرير تدقيق فاتورة مشتريات #${invoice.invoiceNumber || ''}`,
                dialogTitle: 'مشاركة تقرير PDF عبر واتساب',
              });
              if (res.mode === 'downloaded') {
                showToast('تم تنزيل ملف PDF — يمكنك إرفاقه في واتساب', 'ok');
              }
            } catch {
              downloadPdfBlob(generated.blob, generated.filename);
              showToast('تعذرت المشاركة المباشرة — تم تنزيل الملف بدلاً من ذلك', 'warn');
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

/**
 * Clean chooser modal for sharing any sales or purchase invoice via WhatsApp
 * as either a PDF document or a crisp PNG image.
 * Works on Capacitor Android (native Share Sheet), mobile Web Share API, and
 * falls back gracefully to direct file download on desktop browsers.
 */
export function openShareInvoiceWhatsAppModal(invoice, settings = {}, options = {}) {
  if (!invoice) return;
  const m = getThermalMetrics(options.thermalSettings || getThermalSettings());
  const num = String(invoice.invoiceNumber || '').trim();
  const party = String(invoice.customerName || invoice.supplierName || '').trim();
  const isSales = Boolean(options.htmlBuilder);
  const titleLabel = num ? `مشاركة الفاتورة #${num} عبر واتساب` : 'مشاركة الفاتورة عبر واتساب';
  const baseFilename = options.filename || `invoice-${num || 'receipt'}.pdf`;
  const pdfFilename = /\.pdf$/i.test(baseFilename) ? baseFilename : `${baseFilename}.pdf`;
  const pngFilename = pdfFilename.replace(/\.pdf$/i, '.png');

  openModal({
    title: titleLabel,
    stack: true,
    bodyHtml: `
      <div class="stack-sm" id="share-wa-body">
        <div class="card-subtle text-sm" style="line-height:1.6;">
          ${party ? `<div><strong>${isSales ? 'العميل' : 'المورد'}:</strong> ${escapeHtml(party)}</div>` : ''}
          ${num ? `<div><strong>رقم الفاتورة:</strong> <span class="num">#${escapeHtml(num)}</span></div>` : ''}
          <div class="text-xs text-muted mt-1">اختر صيغة الملف لإرساله مباشرة عبر واتساب (أو أي تطبيق مشاركة):</div>
        </div>
        <div class="stack-sm" id="share-wa-actions">
          <button type="button" class="btn btn-whatsapp btn-block" id="btn-share-wa-pdf">
            ${icon('download')} <span>مشاركة كـ ملف PDF عبر واتساب</span>
          </button>
          <button type="button" class="btn btn-primary btn-block" id="btn-share-wa-img">
            ${icon('share')} <span>مشاركة كـ صورة (PNG) عبر واتساب</span>
          </button>
        </div>
        <div id="share-wa-status" class="text-xs text-muted" style="text-align:center;"></div>
      </div>
    `,
    footerHtml: `<button type="button" class="btn btn-secondary btn-block" data-modal-close>إغلاق</button>`,
    onMount(root) {
      const statusEl = root.querySelector('#share-wa-status');
      const pdfBtn = root.querySelector('#btn-share-wa-pdf');
      const imgBtn = root.querySelector('#btn-share-wa-img');

      const setBusy = (busy, message = '') => {
        if (pdfBtn) pdfBtn.disabled = busy;
        if (imgBtn) imgBtn.disabled = busy;
        if (statusEl) {
          statusEl.innerHTML = busy
            ? `<div class="ai-progress" style="justify-content:center;"><span class="spinner"></span><span>${escapeHtml(message)}</span></div>`
            : escapeHtml(message);
        }
      };

      pdfBtn?.addEventListener('click', async () => {
        setBusy(true, 'جاري تجهيز ملف PDF...');
        try {
          const generated = options.preferA4Pdf
            ? await generateInvoicePdfBlob(invoice, settings)
            : await generateThermalPdfBlob(invoice, settings, m.prefs, {
                htmlBuilder: options.htmlBuilder || null,
                filename: pdfFilename,
              });
          const res = await shareBlobViaNativeOrWeb({
            blob: generated.blob,
            file: generated.file,
            filename: generated.filename || pdfFilename,
            mimeType: 'application/pdf',
            title: `فاتورة ${num ? `#${num}` : ''}${party ? ` — ${party}` : ''}`.trim(),
            text: `فاتورة PDF ${num ? `#${num}` : ''}`.trim(),
            dialogTitle: 'مشاركة الفاتورة PDF عبر واتساب',
          });
          if (res.mode === 'downloaded') {
            setBusy(false, 'تم تنزيل ملف PDF — يمكنك إرفاقه في واتساب');
            showToast('تم تنزيل ملف PDF — يمكنك إرفاقه في واتساب', 'ok');
          } else if (res.mode === 'cancelled') {
            setBusy(false, '');
          } else {
            setBusy(false, 'تم فتح قائمة المشاركة بنجاح');
            showToast('تم تجهيز الفاتورة PDF للمشاركة', 'ok');
          }
        } catch (err) {
          setBusy(false, err?.message || 'تعذر تجهيز ملف PDF');
          showToast(err?.message || 'تعذر تجهيز ملف PDF', 'danger');
        }
      });

      imgBtn?.addEventListener('click', async () => {
        setBusy(true, 'جاري تجهيز صورة الفاتورة...');
        try {
          const generated = await generateThermalImageBlob(invoice, settings, m.prefs, {
            htmlBuilder: options.htmlBuilder || null,
            filename: pngFilename,
          });
          const res = await shareBlobViaNativeOrWeb({
            blob: generated.blob,
            file: generated.file,
            filename: generated.filename || pngFilename,
            mimeType: 'image/png',
            title: `صورة فاتورة ${num ? `#${num}` : ''}${party ? ` — ${party}` : ''}`.trim(),
            text: `صورة الفاتورة ${num ? `#${num}` : ''}`.trim(),
            dialogTitle: 'مشاركة صورة الفاتورة عبر واتساب',
          });
          if (res.mode === 'downloaded') {
            setBusy(false, 'تم تنزيل صورة الفاتورة — يمكنك إرسالها عبر واتساب');
            showToast('تم تنزيل صورة الفاتورة — يمكنك إرسالها عبر واتساب', 'ok');
          } else if (res.mode === 'cancelled') {
            setBusy(false, '');
          } else {
            setBusy(false, 'تم فتح قائمة المشاركة بنجاح');
            showToast('تم تجهيز صورة الفاتورة للمشاركة', 'ok');
          }
        } catch (err) {
          setBusy(false, err?.message || 'تعذر تجهيز صورة الفاتورة');
          showToast(err?.message || 'تعذر تجهيز صورة الفاتورة', 'danger');
        }
      });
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
                    ? `<div class="mt-1"><span class="badge ${deltaCls}">السابق ${formatMoney(row.prevPrice, row.currency)} (<span class="num" dir="ltr">${row.priceChangePct > 0 ? '+' : ''}${escapeHtml(row.priceChangePct ?? '')}%</span>)</span></div>`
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
    confirmClose: (root) => {
      const hasText = ['#sup-name', '#sup-phone', '#sup-notes'].some(
        (sel) => (root.querySelector(sel)?.value || '').trim() !== ''
      );
      return hasText ? 'أدخلت بيانات مورد ولم تحفظها بعد. إغلاق وفقدانها؟' : null;
    },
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
