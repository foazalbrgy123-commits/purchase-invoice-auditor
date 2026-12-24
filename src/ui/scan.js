// Scan & Live Audit View — Multi-Part Thermal Receipt Capture, AI Vision (404 fallback), Smart Text Paste, & Real-Time Price Alerts
import { extractInvoice, extractMultiPartInvoice } from '../core/ai.js';
import { auditInvoice, buildItemCatalog, findSimilarItem } from '../core/auditor.js';
import { icon } from '../core/icons.js';
import {
  COMMON_UNITS,
  CURRENCIES,
  compressInvoiceImage,
  escapeHtml,
  formatBytes,
  formatMoney,
  normalizeArabic,
  normalizeUnit,
  todayISO,
  toNumber,
  uid,
} from '../core/utils.js';
import { openDisputeModal, openImageLightbox, showToast } from './modals.js';

const ADD_UNIT_SENTINEL = '__ADD_CUSTOM_UNIT__';

const SAMPLE_TEXT = `المورد: مؤسسة البركة للجملة
رقم الفاتورة: BRK-9021
التاريخ: ${todayISO()}
أرز بسمتي 10 كيلو | 5 | 9200 | 48000
زيت طبخ 4 لتر | 4 | 3500 | 14000
سكر أبيض 5 كيلو | 3 | 3000 | 9000
الإجمالي: 71000 ر.ي`;

export function createEmptyDraft(settings) {
  return {
    id: uid('inv'),
    isEditing: false,
    supplierName: '',
    invoiceNumber: '',
    date: todayISO(),
    currency: settings.defaultCurrency || 'YER',
    discount: 0,
    taxRate: settings.defaultTaxRate || 0,
    taxInclusive: Boolean(settings.taxInclusive),
    statedSubtotal: '',
    statedTax: '',
    statedTotal: '',
    notes: '',
    source: 'manual',
    imageUrl: '',
    imageBytes: 0,
    imageParts: [], // [{ id, dataUrl, base64, mimeType, bytes, file }]
    aiSummary: '',
    items: [
      { name: '', qty: 1, unit: 'حبة', unitPrice: '', discount: 0, lineTotal: '' },
    ],
  };
}

export function renderScanView({
  draft,
  mode = 'image',
  existingInvoices,
  suppliers,
  customUnits = [],
  settings,
  onAddUnit,
  onSave,
  onChangeMode,
  onResetDraft,
}) {
  let activeUnits = [...COMMON_UNITS];
  for (const u of customUnits || []) {
    if (u && !activeUnits.includes(u)) activeUnits.push(u);
  }
  const itemCatalog = buildItemCatalog(existingInvoices, draft.id);
  let activeMode = mode;
  let aiBusy = false;
  let aiProgressText = '';
  let aiError = '';
  let aiNotice = '';
  let rawText = '';
  let enhanceContrast = false;

  // Normalize imageParts if editing an older single-image invoice
  if (!Array.isArray(draft.imageParts)) {
    draft.imageParts = [];
  }
  if (draft.imageParts.length === 0 && draft.imageUrl) {
    draft.imageParts.push({
      id: uid('part'),
      dataUrl: draft.imageUrl,
      base64: draft.imageUrl.split(',')[1] || '',
      mimeType: 'image/jpeg',
      bytes: draft.imageBytes || 0,
      file: null,
    });
  }

  const getAudit = () => auditInvoice(draft, existingInvoices, settings);

  function renderPriceSpikeBannerHtml(lr, cur) {
    if (!lr || lr.unitPriceDiff === null || Math.abs(lr.unitPriceDiff) < 0.01) return '';
    const newPrice = toNumber(draft.items[lr.index]?.unitPrice);
    const prevSupText = lr.prevSupplier
      ? `${lr.isOtherSupplier ? 'مورد آخر: ' : 'نفس المورد: '}${escapeHtml(lr.prevSupplier)}`
      : '';
    const prevRef = `${lr.prevInvoiceNumber ? `#${escapeHtml(lr.prevInvoiceNumber)} ` : ''}${lr.prevDate || ''}`.trim();

    if (lr.unitPriceDiff > 0) {
      const pctLabel = Math.abs(lr.priceChangePct) > 0 ? `+${lr.priceChangePct}%` : '+<0.1%';
      return `
        <div class="price-alert-pill danger">
          ${icon('alertOctagon')}
          <div class="price-alert-grid">
            <span>السابق: <strong>${formatMoney(lr.lastPrice, cur)}</strong></span>
            <span>الجديد: <strong>${formatMoney(newPrice, cur)}</strong></span>
            <span>ارتفاع: <strong>${formatMoney(lr.unitPriceDiff, cur, { signed: true })}</strong> (<span class="num" dir="ltr">${pctLabel}</span>)</span>
            ${prevSupText ? `<span style="width:100%;">المورد السابق: <strong>${prevSupText}</strong>${prevRef ? ` • ${prevRef}` : ''}</span>` : ''}
          </div>
        </div>
      `;
    }

    const absSaving = Math.abs(lr.unitPriceDiff);
    const compareText = lr.isOtherSupplier
      ? `مقارنة بمورد آخر (${escapeHtml(lr.prevSupplier)})`
      : `مقارنة بسعر سابق من نفس المورد (${escapeHtml(lr.prevSupplier || '')})`;
    return `
      <div class="price-alert-pill ok">
        ${icon('checkCircle')}
        <div class="price-alert-grid">
          <span><strong>وفر قدره ${formatMoney(absSaving, cur)}</strong> للوحدة (<span class="num" dir="ltr">${lr.priceChangePct}%</span>)</span>
          <span>السابق: <strong>${formatMoney(lr.lastPrice, cur)}</strong> ← الجديد: <strong>${formatMoney(newPrice, cur)}</strong></span>
          <span style="width:100%;">${compareText}${prevRef ? ` • ${prevRef}` : ''}</span>
        </div>
      </div>
    `;
  }

  function renderScoreBarHtml(audit) {
    const cur = draft.currency || 'YER';
    const stCls = audit.status === 'discrepancy' ? 'danger' : audit.status === 'warning' ? 'warn' : 'ok';
    const problemIssues = audit.issues.filter((i) => i.severity !== 'ok');
    const stLabel =
      audit.status === 'discrepancy'
        ? `${audit.dangerCount} تنبيه/فرق مكتشف`
        : audit.status === 'warning'
          ? `${audit.warnCount} تنبيه للمراجعة`
          : 'الفاتورة مطابقة حسابياً';

    return `
      <div class="audit-score-bar ${stCls}" id="live-audit-bar">
        <div class="row">
          <div class="score-ring ${stCls}"><span class="num">${audit.score}</span></div>
          <div class="flex-1" style="min-width:0;">
            <div class="fw-bold" style="font-size:0.92rem;">${stLabel}</div>
            <div class="text-xs text-muted">${
              problemIssues.length
                ? escapeHtml(problemIssues[0].title)
                : audit.issues.length
                  ? escapeHtml(audit.issues[0].title)
                  : 'جميع الأسطر والضرائب والأسعار مطابقة تماماً'
            }</div>
          </div>
          ${
            audit.status !== 'verified'
              ? `<button type="button" class="btn btn-whatsapp btn-sm" id="btn-live-dispute" title="مخاطبة المورد">${icon('whatsapp')}</button>`
              : ''
          }
        </div>
        <div class="recon-grid">
          <div class="recon-cell">
            <span>الصحيح المحسوب</span>
            <strong style="color:var(--brand);">${formatMoney(audit.computedTotal, cur)}</strong>
          </div>
          <div class="recon-cell">
            <span>المسجل بالفاتورة</span>
            <strong>${formatMoney(draft.statedTotal !== '' ? draft.statedTotal : audit.computedTotal, cur)}</strong>
          </div>
          <div class="recon-cell">
            <span>صافي الفرق</span>
            <strong style="color:${Math.abs(audit.totalDiff) > (settings.roundingTolerance || 5) ? 'var(--danger)' : 'var(--ok)'};">
              ${Math.abs(audit.totalDiff) > 0.01 ? formatMoney(audit.totalDiff, cur, { signed: true }) : '0'}
            </strong>
          </div>
        </div>
        ${
          audit.issues.length > 0
            ? `<div class="stack-sm mt-2">
                ${audit.issues
                  .slice(0, 6)
                  .map(
                    (iss) => {
                      const cls = iss.severity === 'danger' ? 'danger' : iss.severity === 'ok' ? 'ok' : 'warn';
                      const ic = iss.severity === 'danger' ? 'alertOctagon' : iss.severity === 'ok' ? 'checkCircle' : 'alertTriangle';
                      return `
                  <div class="alert-item ${cls}" style="padding:8px 10px;">
                    ${icon(ic)}
                    <div>
                      <div class="alert-title text-xs">${escapeHtml(iss.title)}</div>
                      <div class="alert-desc">${escapeHtml(iss.detail)}</div>
                    </div>
                  </div>`;
                    }
                  )
                  .join('')}
                ${audit.issues.length > 6 ? `<div class="text-xs text-muted">+ ${audit.issues.length - 6} تنبيهات/ملاحظات إضافية بعد الحفظ</div>` : ''}
              </div>`
            : ''
        }
      </div>
    `;
  }

  function renderUnitOptionsHtml(selectedUnit) {
    const curVal = String(selectedUnit || 'حبة').trim() || 'حبة';
    const curCanon = normalizeUnit(curVal);
    const list = [...activeUnits];
    const hasExact = list.includes(curVal);
    const hasSyn = list.some((u) => normalizeUnit(u) === curCanon);
    if (!hasExact && !hasSyn) {
      list.unshift(curVal);
    }
    const matchedVal = hasExact ? curVal : list.find((u) => normalizeUnit(u) === curCanon) || curVal;

    return `
      ${list
        .map((u) => `<option value="${escapeHtml(u)}" ${u === matchedVal ? 'selected' : ''}>${escapeHtml(u)}</option>`)
        .join('')}
      <option value="${ADD_UNIT_SENTINEL}">+ إضافة وحدة جديدة...</option>
    `;
  }

  function renderAutocompleteHtml(query, idx) {
    const nq = normalizeArabic(query || '');
    if (!nq) return '';
    const matches = itemCatalog
      .filter((entry) => entry.normName.includes(nq) && entry.normName !== nq)
      .slice(0, 6);
    if (matches.length === 0) return '';

    return `
      <div class="ac-dropdown" role="listbox" aria-label="مقترحات الأصناف">
        ${matches
          .map(
            (m) => `
          <button
            type="button"
            class="ac-option"
            role="option"
            data-ac-pick="${idx}"
            data-ac-name="${escapeHtml(m.name)}"
            data-ac-unit="${escapeHtml(m.unit)}"
          >
            <span class="ac-name">${escapeHtml(m.name)}</span>
            <span class="ac-meta">
              ${m.unitPrice > 0 ? formatMoney(m.unitPrice, m.currency) : '—'}
              <span class="ac-unit">/ ${escapeHtml(m.unit)}</span>
            </span>
          </button>`
          )
          .join('')}
      </div>
    `;
  }

  function renderSimilarHintHtml(typedName, idx) {
    const sim = findSimilarItem(typedName, itemCatalog, 0.8);
    if (!sim) return '';
    return `
      <button
        type="button"
        class="similar-item-hint"
        data-ac-pick="${idx}"
        data-ac-name="${escapeHtml(sim.name)}"
        data-ac-unit="${escapeHtml(sim.unit)}"
      >
        ${icon('info')}
        <span>يوجد صنف مشابه: <strong>${escapeHtml(sim.name)}</strong> (${sim.unit}) — <u>اضغط للربط</u></span>
      </button>
    `;
  }

  function renderLineItemHtml(item, idx, lineResult) {
    const cur = draft.currency || 'YER';
    const cardCls = lineResult?.hasError
      ? 'has-error'
      : lineResult?.hasWarn
        ? 'has-warn'
        : lineResult?.hasSaving
          ? 'has-saving'
          : '';
    const expected = lineResult?.expectedLine ?? toNumber(item.qty) * toNumber(item.unitPrice) - toNumber(item.discount);
    const hasDiff = lineResult && Math.abs(lineResult.lineDiff) > (settings.roundingTolerance || 5);

    return `
      <div class="line-item-card ${cardCls}" data-line-idx="${idx}">
        <div class="line-item-head">
          <span class="line-num num">${idx + 1}</span>
          <div class="ac-wrap flex-1">
            <input
              type="text"
              class="input"
              data-field="name"
              autocomplete="off"
              placeholder="اسم الصنف (مثال: أرز بسمتي 10 كيلو)"
              value="${escapeHtml(item.name)}"
            />
            <div class="ac-slot"></div>
          </div>
          <button type="button" class="icon-btn" style="width:34px;height:34px;color:var(--danger);" data-remove-line="${idx}" aria-label="حذف البند">
            ${icon('trash')}
          </button>
        </div>
        <div class="similar-slot">${renderSimilarHintHtml(item.name, idx)}</div>
        <div class="form-grid-4">
          <div class="field">
            <label>الكمية</label>
            <input type="number" step="any" inputmode="decimal" class="input" data-field="qty" value="${escapeHtml(item.qty)}" />
          </div>
          <div class="field">
            <label>الوحدة</label>
            <select class="select" data-field="unit" style="min-height:38px;padding:6px 8px;font-size:0.84rem;">
              ${renderUnitOptionsHtml(item.unit)}
            </select>
          </div>
          <div class="field">
            <label>سعر الوحدة</label>
            <input type="number" step="any" inputmode="decimal" class="input" data-field="unitPrice" placeholder="0" value="${escapeHtml(item.unitPrice)}" />
          </div>
          <div class="field">
            <label>المسجل</label>
            <input type="number" step="any" inputmode="decimal" class="input" data-field="lineTotal" placeholder="${Math.round(expected)}" value="${escapeHtml(item.lineTotal)}" />
          </div>
        </div>
        <div class="line-spike-slot">${renderPriceSpikeBannerHtml(lineResult, cur)}</div>
        <div class="line-item-hint ${hasDiff ? 'danger' : 'ok'}">
          <span>المحسوب: ${formatMoney(expected, cur)}</span>
          ${hasDiff ? `<span>فرق ${formatMoney(lineResult.lineDiff, cur, { signed: true })}</span>` : `<span>مطابق حسابياً</span>`}
        </div>
      </div>
    `;
  }

  function renderCaptureSectionHtml() {
    const parts = draft.imageParts || [];
    const totalBytes = parts.reduce((sum, p) => sum + (p.bytes || 0), 0);

    if (parts.length === 0) {
      return `
        <div class="capture-zone">
          <div class="capture-icon">${icon('camera')}</div>
          <div>
            <div class="fw-bold">صوّر فاتورة المشتريات (أو الجزء الأول من فاتورة حرارية طويلة)</div>
            <div class="text-xs text-muted mt-1">يمكنك إضافة عدة أجزاء متتالية لنفس الفاتورة ليتم دمجها وحذف البنود المكررة تلقائياً عند الحواف</div>
          </div>
          <div class="row wrap" style="justify-content:center;">
            <label class="btn btn-primary" for="input-camera">
              ${icon('camera')} فتح الكاميرا
            </label>
            <label class="btn btn-secondary" for="input-gallery">
              ${icon('image')} اختيار صورة
            </label>
          </div>
          <input id="input-camera" type="file" accept="image/*" capture="environment" class="sr-only" />
          <input id="input-gallery" type="file" accept="image/*" multiple class="sr-only" />
        </div>
      `;
    }

    return `
      <div class="row-between wrap">
        <span class="badge badge-info">${icon('image')} أجزاء الفاتورة: <span class="num">${parts.length}</span></span>
        <span class="text-xs text-muted">الإجمالي المضغوط: <strong class="num">${formatBytes(totalBytes)}</strong></span>
      </div>

      <div class="parts-grid">
        ${parts
          .map(
            (part, idx) => `
          <div class="part-card">
            <img src="${part.dataUrl}" alt="جزء ${idx + 1} من الفاتورة" data-zoom-part="${idx}" />
            <span class="part-label">جزء <span class="num">${idx + 1}</span></span>
            <div class="part-actions">
              <button type="button" class="icon-btn" data-zoom-part="${idx}" aria-label="تكبير جزء ${idx + 1}">${icon('search')}</button>
              <button type="button" class="icon-btn" data-remove-part="${idx}" aria-label="حذف جزء ${idx + 1}">${icon('close')}</button>
            </div>
          </div>`
          )
          .join('')}
      </div>

      <div class="form-grid-2">
        <label class="btn btn-soft" for="input-add-part-cam" style="cursor:pointer;">
          ${icon('camera')} + إضافة جزء آخر للفاتورة
        </label>
        <label class="btn btn-secondary" for="input-add-part-gal" style="cursor:pointer;">
          ${icon('image')} رفع أجزاء من المعرض
        </label>
        <input id="input-add-part-cam" type="file" accept="image/*" capture="environment" class="sr-only" />
        <input id="input-add-part-gal" type="file" accept="image/*" multiple class="sr-only" />
      </div>

      <label class="row text-xs text-muted" style="gap:6px;cursor:pointer;">
        <input type="checkbox" id="chk-enhance" ${enhanceContrast ? 'checked' : ''} />
        <span>تحسين التباين للفواتير الحرارية الباهتة</span>
      </label>

      <button type="button" class="btn btn-primary btn-block" id="btn-run-ai-image" ${aiBusy ? 'disabled' : ''}>
        ${
          aiBusy
            ? `<span class="spinner"></span> ${escapeHtml(aiProgressText || 'جاري التحليل بالذكاء الاصطناعي...')}`
            : `${icon('sparkles')} ${
                parts.length > 1
                  ? `تحليل ودمج ${parts.length} أجزاء بـ Gemini AI`
                  : 'استخراج البيانات والتدقيق بـ Gemini AI'
              }`
        }
      </button>
    `;
  }

  function buildHtml() {
    const audit = getAudit();
    const datalistOpts = suppliers.map((s) => `<option value="${escapeHtml(s)}"></option>`).join('');

    return `
      <div class="stack view-enter" id="scan-root">

        <div class="row-between">
          <div>
            <h2 class="section-title" style="font-size:1.08rem;">${draft.isEditing ? 'تعديل وتدقيق فاتورة' : 'تدقيق فاتورة جديدة'}</h2>
            <p class="text-xs text-muted" style="margin:2px 0 0;">يتحقق المحرك المحلي فوراً من كل رقم وضريبة وأي ارتفاع في السعر لنفس الصنف والوحدة.</p>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-reset-draft">
            ${icon('refresh')} تفريغ
          </button>
        </div>

        ${
          !draft.isEditing
            ? `
          <div class="segmented" role="tablist" aria-label="طريقة الإدخال">
            <button type="button" class="seg-btn ${activeMode === 'image' ? 'active' : ''}" data-mode="image" role="tab">
              ${icon('camera')} صورة / AI
            </button>
            <button type="button" class="seg-btn ${activeMode === 'text' ? 'active' : ''}" data-mode="text" role="tab">
              ${icon('fileText')} لصق نص
            </button>
            <button type="button" class="seg-btn ${activeMode === 'manual' ? 'active' : ''}" data-mode="manual" role="tab">
              ${icon('edit')} إدخال يدوي
            </button>
          </div>`
            : ''
        }

        ${
          activeMode === 'image' && !draft.isEditing
            ? `<section class="card stack-sm">${renderCaptureSectionHtml()}</section>`
            : ''
        }

        ${
          activeMode === 'text' && !draft.isEditing
            ? `
          <section class="card stack-sm">
            <div class="row-between">
              <label for="raw-invoice-text" class="fw-bold text-sm">الصق نص الفاتورة (واتساب / SMS / OCR)</label>
              <button type="button" class="link-btn" id="btn-fill-sample">تجربة نص نموذجي</button>
            </div>
            <textarea
              id="raw-invoice-text"
              class="textarea"
              placeholder="مثال:&#10;المورد: شركة الروضة&#10;أرز بسمتي | 5 | 9200 | 48000&#10;زيت طبخ 4 × 3500 = 14000&#10;الإجمالي: 62000"
            >${escapeHtml(rawText)}</textarea>
            <button type="button" class="btn btn-primary btn-block" id="btn-run-text" ${aiBusy ? 'disabled' : ''}>
              ${aiBusy ? '<span class="spinner"></span> جاري استخراج البنود...' : `${icon('sparkles')} تحليل النص وتعبئة البنود تلقائياً`}
            </button>
          </section>`
            : ''
        }

        ${aiBusy ? `<div class="ai-progress"><span class="spinner"></span><span>${escapeHtml(aiProgressText || 'جاري قراءة الفاتورة واستخراج الأرقام بدقة...')}</span></div>` : ''}
        ${
          aiError
            ? `<div class="alert-item danger">${icon('alertOctagon')}<div style="min-width:0;flex:1;"><div class="alert-title">تفاصيل خطأ الاستخراج</div><div class="alert-desc" style="white-space:pre-wrap;unicode-bidi:plaintext;text-align:start;word-break:break-word;margin-top:4px;font-size:0.78rem;line-height:1.55;">${escapeHtml(aiError)}</div></div></div>`
            : ''
        }
        ${aiNotice ? `<div class="alert-item info">${icon('info')}<div><div class="alert-title">ملاحظة المحلل</div><div class="alert-desc">${escapeHtml(aiNotice)}</div></div></div>` : ''}
        ${draft.aiSummary ? `<div class="alert-item ok">${icon('sparkles')}<div><div class="alert-title">ملخص الاستخراج والدمج</div><div class="alert-desc">${escapeHtml(draft.aiSummary)}</div></div></div>` : ''}

        <!-- Header Fields -->
        <section class="card stack-sm">
          <h3 class="section-title">${icon('fileText')} بيانات الفاتورة</h3>
          <div class="field">
            <label for="f-supplier">اسم المورد *</label>
            <input id="f-supplier" list="suppliers-list" class="input" placeholder="مثال: شركة الروضة التجارية" value="${escapeHtml(draft.supplierName)}" />
            <datalist id="suppliers-list">${datalistOpts}</datalist>
          </div>
          <div class="form-grid-2">
            <div class="field">
              <label for="f-inv-num">رقم الفاتورة</label>
              <input id="f-inv-num" class="input" placeholder="INV-102" value="${escapeHtml(draft.invoiceNumber)}" />
            </div>
            <div class="field">
              <label for="f-date">التاريخ</label>
              <input id="f-date" type="date" class="input" value="${escapeHtml(draft.date)}" />
            </div>
          </div>
          <div class="field">
            <label for="f-currency">العملة</label>
            <select id="f-currency" class="select">
              ${Object.values(CURRENCIES)
                .map((c) => `<option value="${c.code}" ${draft.currency === c.code ? 'selected' : ''}>${c.name} — ${c.code} (${c.symbol})</option>`)
                .join('')}
            </select>
          </div>
        </section>

        <!-- Line Items -->
        <section class="card stack-sm">
          <div class="row-between">
            <h3 class="section-title">${icon('list')} بنود الفاتورة (<span class="num" id="items-count">${draft.items.length}</span>)</h3>
            <button type="button" class="btn btn-soft btn-sm" id="btn-add-line">${icon('plus')} إضافة بند</button>
          </div>
          <div class="stack-sm" id="lines-container">
            ${draft.items.map((it, idx) => renderLineItemHtml(it, idx, audit.lineResults[idx])).join('')}
          </div>
        </section>

        <!-- Totals & Tax -->
        <section class="card stack-sm">
          <h3 class="section-title">${icon('chart')} الإجمالي والخصم والضريبة</h3>
          <div class="form-grid-3">
            <div class="field">
              <label for="f-discount">خصم عام</label>
              <input id="f-discount" type="number" step="any" inputmode="decimal" class="input" value="${escapeHtml(draft.discount)}" />
            </div>
            <div class="field">
              <label for="f-tax-rate">الضريبة %</label>
              <input id="f-tax-rate" type="number" step="any" inputmode="decimal" class="input" value="${escapeHtml(draft.taxRate)}" />
            </div>
            <div class="field">
              <label for="f-stated-tax">الضريبة المسجلة</label>
              <input id="f-stated-tax" type="number" step="any" inputmode="decimal" class="input" placeholder="اختياري" value="${escapeHtml(draft.statedTax)}" />
            </div>
          </div>
          <div class="form-grid-2">
            <div class="field">
              <label for="f-stated-total">الإجمالي المطبوع في الفاتورة *</label>
              <input id="f-stated-total" type="number" step="any" inputmode="decimal" class="input fw-bold" placeholder="${Math.round(audit.computedTotal)}" value="${escapeHtml(draft.statedTotal)}" />
            </div>
            <div class="field" style="justify-content:flex-end;">
              <label class="row" style="gap:8px;min-height:44px;padding-inline:10px;background:var(--surface-subtle);border-radius:var(--r-sm);border:1px solid var(--border);cursor:pointer;">
                <input type="checkbox" id="f-tax-inc" ${draft.taxInclusive ? 'checked' : ''} />
                <span class="text-xs fw-semi">الأسعار شاملة الضريبة</span>
              </label>
            </div>
          </div>
          <div class="field">
            <label for="f-notes">ملاحظات داخلية</label>
            <input id="f-notes" class="input" placeholder="مثال: رقم سند الاستلام أو اسم المندوب" value="${escapeHtml(draft.notes)}" />
          </div>
        </section>

        <!-- Live Audit Bar -->
        <div id="live-audit-slot">${renderScoreBarHtml(audit)}</div>

        <button type="button" class="btn btn-primary btn-block" id="btn-save-invoice" style="min-height:50px;font-size:0.95rem;">
          ${icon('checkCircle')} ${draft.isEditing ? 'حفظ التعديلات وتحديث التدقيق' : 'حفظ الفاتورة في السجل المحلي'}
        </button>
      </div>
    `;
  }

  function syncDraftPrimaryImage() {
    if (draft.imageParts.length > 0) {
      draft.imageUrl = draft.imageParts[0].dataUrl;
      draft.imageBytes = draft.imageParts.reduce((s, p) => s + (p.bytes || 0), 0);
    } else {
      draft.imageUrl = '';
      draft.imageBytes = 0;
    }
  }

  function refreshLiveAuditOnly(root) {
    const audit = getAudit();
    const cur = draft.currency || 'YER';
    const slot = root.querySelector('#live-audit-slot');
    if (slot) {
      slot.innerHTML = renderScoreBarHtml(audit);
      slot.querySelector('#btn-live-dispute')?.addEventListener('click', () => {
        openDisputeModal(
          { ...draft, statedTotal: draft.statedTotal !== '' ? toNumber(draft.statedTotal) : audit.computedTotal, audit },
          settings
        );
      });
    }
    const itemsContainer = root.querySelector('#lines-container');
    if (itemsContainer) {
      draft.items.forEach((item, idx) => {
        const card = itemsContainer.querySelector(`[data-line-idx="${idx}"]`);
        if (!card) return;
        const lr = audit.lineResults[idx];
        card.classList.toggle('has-error', Boolean(lr?.hasError));
        card.classList.toggle('has-warn', Boolean(!lr?.hasError && lr?.hasWarn));
        card.classList.toggle('has-saving', Boolean(!lr?.hasError && !lr?.hasWarn && lr?.hasSaving));

        const spikeSlot = card.querySelector('.line-spike-slot');
        if (spikeSlot) {
          spikeSlot.innerHTML = renderPriceSpikeBannerHtml(lr, cur);
        }

        const hint = card.querySelector('.line-item-hint');
        if (hint) {
          const hasDiff = lr && Math.abs(lr.lineDiff) > (settings.roundingTolerance || 5);
          hint.className = `line-item-hint ${hasDiff ? 'danger' : 'ok'}`;
          hint.innerHTML = `
            <span>المحسوب: ${formatMoney(lr?.expectedLine ?? 0, cur)}</span>
            ${hasDiff ? `<span>فرق ${formatMoney(lr.lineDiff, cur, { signed: true })}</span>` : `<span>مطابق حسابياً</span>`}
          `;
        }
        const ltInput = card.querySelector('[data-field="lineTotal"]');
        if (ltInput && document.activeElement !== ltInput) {
          ltInput.placeholder = String(Math.round(lr?.expectedLine ?? 0));
        }
      });
    }
    const stTotal = root.querySelector('#f-stated-total');
    if (stTotal) stTotal.placeholder = String(Math.round(audit.computedTotal));
  }

  function applyExtractedToDraft(extracted, source) {
    draft.supplierName = extracted.supplierName || draft.supplierName;
    draft.invoiceNumber = extracted.invoiceNumber || draft.invoiceNumber;
    draft.date = extracted.date || draft.date;
    draft.currency = extracted.currency || draft.currency;
    draft.discount = extracted.discount ?? draft.discount;
    draft.taxRate = extracted.taxRate ?? draft.taxRate;
    draft.statedTax = extracted.statedTax !== '' && extracted.statedTax !== undefined ? extracted.statedTax : '';
    draft.statedSubtotal = extracted.statedSubtotal !== '' && extracted.statedSubtotal !== undefined ? extracted.statedSubtotal : '';
    draft.statedTotal = extracted.statedTotal !== '' && extracted.statedTotal !== undefined ? extracted.statedTotal : '';
    draft.aiSummary = extracted.aiSummary || '';
    draft.source = source;
    if (Array.isArray(extracted.items) && extracted.items.length > 0) {
      draft.items = extracted.items;
    }
  }

  function rerender(root) {
    const parent = root?.parentElement;
    if (!parent) return;
    parent.innerHTML = buildHtml();
    bind(parent);
  }

  function bind(root) {
    root.querySelectorAll('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeMode = btn.dataset.mode;
        aiError = '';
        aiNotice = '';
        onChangeMode?.(activeMode);
        rerender(root.querySelector('#scan-root'));
      });
    });

    root.querySelector('#btn-reset-draft')?.addEventListener('click', () => {
      onResetDraft?.();
    });

    // Multi-part camera / gallery file pickers
    const handleFiles = async (fileList) => {
      const files = Array.from(fileList || []).filter(Boolean);
      if (files.length === 0) return;
      aiError = '';
      aiNotice = '';
      try {
        for (const file of files) {
          const res = await compressInvoiceImage(file, { enhanceContrast });
          draft.imageParts.push({
            id: uid('part'),
            dataUrl: res.dataUrl,
            base64: res.base64,
            mimeType: res.mimeType,
            bytes: res.bytes,
            file,
          });
        }
        syncDraftPrimaryImage();
        rerender(root.querySelector('#scan-root'));
        showToast(
          draft.imageParts.length > 1
            ? `تمت إضافة الصورة (إجمالي الأجزاء: ${draft.imageParts.length})`
            : 'تم ضغط الصورة بنجاح وجاهزة للتحليل',
          'ok'
        );
      } catch (err) {
        showToast(err.message || 'تعذر تحميل الصورة', 'danger');
      }
    };

    root.querySelector('#input-camera')?.addEventListener('change', (e) => {
      handleFiles(e.target.files);
      e.target.value = '';
    });
    root.querySelector('#input-gallery')?.addEventListener('change', (e) => {
      handleFiles(e.target.files);
      e.target.value = '';
    });
    root.querySelector('#input-add-part-cam')?.addEventListener('change', (e) => {
      handleFiles(e.target.files);
      e.target.value = '';
    });
    root.querySelector('#input-add-part-gal')?.addEventListener('change', (e) => {
      handleFiles(e.target.files);
      e.target.value = '';
    });

    root.querySelector('#chk-enhance')?.addEventListener('change', async (e) => {
      enhanceContrast = e.target.checked;
      for (const part of draft.imageParts) {
        if (!part.file) continue;
        const res = await compressInvoiceImage(part.file, { enhanceContrast });
        part.dataUrl = res.dataUrl;
        part.base64 = res.base64;
        part.bytes = res.bytes;
      }
      syncDraftPrimaryImage();
      rerender(root.querySelector('#scan-root'));
    });

    root.querySelectorAll('[data-remove-part]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.removePart);
        draft.imageParts.splice(idx, 1);
        syncDraftPrimaryImage();
        rerender(root.querySelector('#scan-root'));
      });
    });

    root.querySelectorAll('[data-zoom-part]').forEach((el) => {
      el.addEventListener('click', () => {
        const idx = Number(el.dataset.zoomPart);
        const part = draft.imageParts[idx];
        if (part?.dataUrl) openImageLightbox(part.dataUrl, `جزء ${idx + 1} من الفاتورة`);
      });
    });

    // Run Multi-Part AI Vision extraction
    root.querySelector('#btn-run-ai-image')?.addEventListener('click', async () => {
      if (!draft.imageParts.length) return;
      aiBusy = true;
      aiError = '';
      aiNotice = '';
      aiProgressText =
        draft.imageParts.length > 1
          ? `جاري تحليل الجزء 1 من ${draft.imageParts.length}...`
          : 'جاري التحليل عبر Gemini API...';
      rerender(root.querySelector('#scan-root'));

      const res = await extractMultiPartInvoice({
        parts: draft.imageParts,
        settings,
        onProgress({ current, total }) {
          aiProgressText =
            total > 1
              ? `جاري تحليل الجزء ${current} من ${total}...`
              : 'جاري التحليل عبر Gemini API...';
          const p = root.querySelector('.ai-progress span:last-child');
          if (p) p.textContent = aiProgressText;
        },
      });

      aiBusy = false;
      aiProgressText = '';

      if (res.ok) {
        applyExtractedToDraft(res.invoice, res.source);
        const modelInfo = res.models?.length ? ` (النموذج: ${res.models.join(' / ')})` : '';
        if (res.removedDuplicatesCount > 0) {
          aiNotice = `تم دمج ${res.partsCount} أجزاء وحذف ${res.removedDuplicatesCount} بند مكرر تلقائياً عند حواف التقاء الصور${modelInfo}.`;
        } else if (res.models?.length) {
          aiNotice = `تم الاستخراج بنجاح عبر ${res.models.join(' / ')}.`;
        }
        showToast(
          res.removedDuplicatesCount > 0
            ? `تم الدمج وحذف ${res.removedDuplicatesCount} بند مكرر`
            : `تم استخراج ${draft.items.length} بنود بنجاح`,
          'ok'
        );
      } else {
        aiError = res.error;
      }
      rerender(root.querySelector('#scan-root'));
    });

    // Smart text extraction
    const textEl = root.querySelector('#raw-invoice-text');
    textEl?.addEventListener('input', (e) => {
      rawText = e.target.value;
    });
    root.querySelector('#btn-fill-sample')?.addEventListener('click', () => {
      rawText = SAMPLE_TEXT;
      if (textEl) textEl.value = SAMPLE_TEXT;
    });
    root.querySelector('#btn-run-text')?.addEventListener('click', async () => {
      const txt = (textEl?.value || rawText).trim();
      if (!txt) {
        showToast('الصق نص الفاتورة أولاً', 'warn');
        return;
      }
      rawText = txt;
      aiBusy = true;
      aiError = '';
      aiNotice = '';
      aiProgressText = 'جاري تحليل النص واستخراج البنود...';
      rerender(root.querySelector('#scan-root'));
      const res = await extractInvoice({ rawText: txt, settings });
      aiBusy = false;
      aiProgressText = '';
      if (res.ok) {
        applyExtractedToDraft(res.invoice, res.source);
        if (res.fallbackNotice) aiNotice = res.fallbackNotice;
        showToast(`تم استخراج ${draft.items.length} بنود`, 'ok');
      } else {
        aiError = res.error;
      }
      rerender(root.querySelector('#scan-root'));
    });

    // Header field bindings
    const bindInput = (id, key) => {
      root.querySelector(`#${id}`)?.addEventListener('input', (e) => {
        draft[key] = e.target.value;
        refreshLiveAuditOnly(root);
      });
    };
    bindInput('f-supplier', 'supplierName');
    bindInput('f-inv-num', 'invoiceNumber');
    bindInput('f-date', 'date');
    bindInput('f-currency', 'currency');
    bindInput('f-discount', 'discount');
    bindInput('f-tax-rate', 'taxRate');
    bindInput('f-stated-tax', 'statedTax');
    bindInput('f-stated-total', 'statedTotal');
    bindInput('f-notes', 'notes');

    root.querySelector('#f-tax-inc')?.addEventListener('change', (e) => {
      draft.taxInclusive = e.target.checked;
      refreshLiveAuditOnly(root);
    });

    // Line item bindings (Autocomplete + >80% Similar Item Hint + Unified Unit Dropdown)
    const linesContainer = root.querySelector('#lines-container');

    const closeAllAc = () => {
      linesContainer?.querySelectorAll('.ac-slot').forEach((s) => (s.innerHTML = ''));
    };

    linesContainer?.addEventListener('input', (e) => {
      const card = e.target.closest('[data-line-idx]');
      const field = e.target.dataset?.field;
      if (!card || !field) return;
      const idx = Number(card.dataset.lineIdx);
      draft.items[idx][field] = e.target.value;

      if (field === 'name') {
        const acSlot = card.querySelector('.ac-slot');
        if (acSlot) acSlot.innerHTML = renderAutocompleteHtml(e.target.value, idx);
        const simSlot = card.querySelector('.similar-slot');
        if (simSlot) simSlot.innerHTML = renderSimilarHintHtml(e.target.value, idx);
      }

      refreshLiveAuditOnly(root);
    });

    linesContainer?.addEventListener('focusin', (e) => {
      if (e.target.dataset?.field !== 'name') return;
      const card = e.target.closest('[data-line-idx]');
      if (!card) return;
      const idx = Number(card.dataset.lineIdx);
      closeAllAc();
      const acSlot = card.querySelector('.ac-slot');
      if (acSlot && e.target.value.trim()) {
        acSlot.innerHTML = renderAutocompleteHtml(e.target.value, idx);
      }
    });

    linesContainer?.addEventListener('change', async (e) => {
      if (e.target.dataset?.field !== 'unit') return;
      const card = e.target.closest('[data-line-idx]');
      if (!card) return;
      const idx = Number(card.dataset.lineIdx);
      const val = e.target.value;

      if (val === ADD_UNIT_SENTINEL) {
        const newUnit = (window.prompt('أدخل اسم الوحدة الجديدة (مثال: ربطة، طقم، جركل):') || '').trim();
        if (newUnit) {
          try {
            const saved = onAddUnit ? await onAddUnit(newUnit) : newUnit;
            if (!activeUnits.includes(saved)) activeUnits.push(saved);
            draft.items[idx].unit = saved;
            showToast(`تمت إضافة الوحدة "${saved}"`, 'ok');
          } catch (err) {
            showToast(err?.message || 'تعذر إضافة الوحدة', 'warn');
          }
        }
        rerender(root.querySelector('#scan-root'));
        return;
      }

      draft.items[idx].unit = val;
      refreshLiveAuditOnly(root);
    });

    linesContainer?.addEventListener('click', (e) => {
      // Pick from Autocomplete OR click "يوجد صنف مشابه - اضغط للربط"
      const pick = e.target.closest('[data-ac-pick]');
      if (pick) {
        const idx = Number(pick.dataset.acPick);
        const chosenName = pick.dataset.acName;
        const chosenUnit = pick.dataset.acUnit;
        draft.items[idx].name = chosenName;
        if (chosenUnit) {
          const canon = normalizeUnit(chosenUnit);
          const unified = activeUnits.find((u) => normalizeUnit(u) === canon) || chosenUnit;
          draft.items[idx].unit = unified;
        }
        closeAllAc();
        const card = linesContainer.querySelector(`[data-line-idx="${idx}"]`);
        if (card) {
          const nameInp = card.querySelector('[data-field="name"]');
          const unitSel = card.querySelector('[data-field="unit"]');
          if (nameInp) nameInp.value = draft.items[idx].name;
          if (unitSel) {
            unitSel.innerHTML = renderUnitOptionsHtml(draft.items[idx].unit);
          }
          const simSlot = card.querySelector('.similar-slot');
          if (simSlot) simSlot.innerHTML = '';
        }
        refreshLiveAuditOnly(root);
        showToast(`تم ربط الصنف "${chosenName}" (${draft.items[idx].unit})`, 'ok');
        return;
      }

      const rm = e.target.closest('[data-remove-line]');
      if (!rm) return;
      const idx = Number(rm.dataset.removeLine);
      draft.items.splice(idx, 1);
      if (draft.items.length === 0) {
        draft.items.push({ name: '', qty: 1, unit: 'حبة', unitPrice: '', discount: 0, lineTotal: '' });
      }
      rerender(root.querySelector('#scan-root'));
    });

    root.addEventListener('click', (e) => {
      if (!e.target.closest('.ac-wrap')) {
        closeAllAc();
      }
    });

    root.querySelector('#btn-add-line')?.addEventListener('click', () => {
      draft.items.push({ name: '', qty: 1, unit: 'حبة', unitPrice: '', discount: 0, lineTotal: '' });
      rerender(root.querySelector('#scan-root'));
      const cards = root.querySelectorAll('.line-item-card input[data-field="name"]');
      cards[cards.length - 1]?.focus();
    });

    root.querySelector('#btn-live-dispute')?.addEventListener('click', () => {
      const audit = getAudit();
      openDisputeModal(
        { ...draft, statedTotal: draft.statedTotal !== '' ? toNumber(draft.statedTotal) : audit.computedTotal, audit },
        settings
      );
    });

    // Save invoice
    root.querySelector('#btn-save-invoice')?.addEventListener('click', () => {
      const cleanItems = draft.items
        .map((it) => ({
          name: String(it.name || '').trim(),
          qty: toNumber(it.qty, 0),
          unit: String(it.unit || 'وحدة').trim() || 'وحدة',
          unitPrice: toNumber(it.unitPrice, 0),
          discount: Math.max(0, toNumber(it.discount, 0)),
          lineTotal: it.lineTotal !== '' && it.lineTotal !== null && it.lineTotal !== undefined ? toNumber(it.lineTotal) : '',
        }))
        .filter((it) => it.name || it.unitPrice > 0);

      if (!draft.supplierName.trim()) {
        showToast('يرجى إدخال اسم المورد', 'warn');
        root.querySelector('#f-supplier')?.focus();
        return;
      }

      const preRecord = {
        id: draft.id,
        createdAt: draft.createdAt || undefined,
        supplierName: draft.supplierName.trim(),
        invoiceNumber: draft.invoiceNumber.trim(),
        date: draft.date || todayISO(),
        currency: draft.currency || settings.defaultCurrency || 'YER',
        discount: Math.max(0, toNumber(draft.discount, 0)),
        taxRate: Math.max(0, toNumber(draft.taxRate, 0)),
        taxInclusive: Boolean(draft.taxInclusive),
        statedSubtotal: draft.statedSubtotal !== '' ? toNumber(draft.statedSubtotal) : null,
        statedTax: draft.statedTax !== '' ? toNumber(draft.statedTax) : null,
        statedTotal: draft.statedTotal !== '' ? toNumber(draft.statedTotal) : undefined,
        notes: draft.notes.trim(),
        source: draft.source || 'manual',
        imageUrl: draft.imageParts[0]?.dataUrl || draft.imageUrl || '',
        imageBytes: draft.imageParts.reduce((s, p) => s + (p.bytes || 0), 0) || draft.imageBytes || 0,
        imagePartsCount: draft.imageParts.length || (draft.imageUrl ? 1 : 0),
        // Persist extra parts' dataUrls cleanly (stripped of non-serializable File object)
        extraImages: draft.imageParts.slice(1).map((p) => p.dataUrl),
        items: cleanItems,
      };

      const audit = auditInvoice(preRecord, existingInvoices, settings);
      const finalRecord = {
        ...preRecord,
        statedTotal: preRecord.statedTotal !== undefined ? preRecord.statedTotal : audit.computedTotal,
        audit,
      };
      onSave?.(finalRecord);
    });
  }

  return {
    html: buildHtml(),
    bind,
  };
}
