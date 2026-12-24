// Modals, Toast, Invoice Detail / Print Report, WhatsApp Dispute Sheet, & Lightbox
import { icon } from '../core/icons.js';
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
      ? `<div class="alert-item ok">${icon('checkCircle')}<div><div class="alert-title">الفاتورة سليمة 100%</div><div class="alert-desc">جميع البنود والضرائب والإجمالي النهائي مطابقة تماماً دون أي تكرار أو قفزة سعرية.</div></div></div>`
      : `<div class="stack-sm">${a.issues
          .map(
            (iss) => `
          <div class="alert-item ${iss.severity === 'danger' ? 'danger' : 'warn'}">
            ${icon(iss.severity === 'danger' ? 'alertOctagon' : 'alertTriangle')}
            <div>
              <div class="alert-title">${escapeHtml(iss.title)}</div>
              <div class="alert-desc">${escapeHtml(iss.detail)}</div>
            </div>
          </div>`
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
      const isCriticalSpike =
        res.priceChangePct !== null &&
        res.priceChangePct >= Math.max((settings.priceSpikeThreshold || 10) * 2, 20);
      const isSpike =
        res.priceChangePct !== null &&
        res.priceChangePct >= (settings.priceSpikeThreshold || 10);
      return `
        <tr class="${rowCls}">
          <td>
            <div class="fw-semi">${escapeHtml(item.name || `بند #${idx + 1}`)}</div>
            ${
              isSpike
                ? `<div class="text-xs" style="color:${isCriticalSpike ? 'var(--danger)' : 'var(--warn)'};">
                    السابق ${formatMoney(res.lastPrice, cur, { showSymbol: false })} ← الجديد ${formatMoney(item.unitPrice, cur, { showSymbol: false })} (+${res.priceChangePct}%)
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

      ${invoice.notes ? `<div class="card-subtle text-sm"><strong>ملاحظات:</strong> ${escapeHtml(invoice.notes)}</div>` : ''}
    </div>
  `;

  const footerHtml = `
    ${a.status !== 'verified' ? `<button type="button" class="btn btn-whatsapp flex-1" id="btn-detail-dispute">${icon('whatsapp')} مخاطبة المورد</button>` : ''}
    <button type="button" class="btn btn-primary" id="btn-detail-edit">${icon('edit')} تعديل</button>
    <button type="button" class="btn btn-secondary" id="btn-detail-print" aria-label="طباعة">${icon('printer')}</button>
    <button type="button" class="btn btn-secondary" id="btn-detail-dup" aria-label="تكرار" title="نسخ كفاتورة جديدة">${icon('copy')}</button>
    <button type="button" class="btn btn-danger" id="btn-detail-delete" aria-label="حذف">${icon('trash')}</button>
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
      root.querySelector('#btn-detail-dispute')?.addEventListener('click', () => {
        openDisputeModal(invoice, settings);
      });
      root.querySelector('#btn-detail-edit')?.addEventListener('click', () => {
        closeModal();
        onEdit?.(invoice);
      });
      root.querySelector('#btn-detail-print')?.addEventListener('click', () => {
        window.print();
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
