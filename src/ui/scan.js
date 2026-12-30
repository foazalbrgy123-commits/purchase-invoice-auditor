// Scan & Live Audit View — Multi-Part Thermal Receipt Capture, AI Vision (404 fallback), Smart Text Paste,
// Rapid-Entry UX (Floating Autocomplete + 1–50 Qty Grid + Custom Unit Popover + Enter/Next Chain + Free-Entry Mode), & Real-Time Price Alerts
// Strictly isolated from «الكاشير السريع» — reads suggestions ONLY from purchase invoices & saves ONLY to purchase IndexedDB store.
import { EMPTY_EXTRACTION_ERROR, extractInvoice, extractMultiPartInvoice, isEmptyExtraction } from '../core/ai.js';
import { auditInvoice, buildItemCatalog, findSimilarItem, validateInvoiceForSave } from '../core/auditor.js';
import { snapshotInvoice } from '../core/leaveGuard.js';
import { icon } from '../core/icons.js';
import {
  bindInvoiceSearch,
  renderInvoiceSearchBarHtml,
  renderInvoiceSearchToggleHtml,
} from '../core/invoiceSearch.js';
import {
  COMMON_UNITS,
  CURRENCIES,
  compressInvoiceImage,
  escapeHtml,
  formatBytes,
  formatMoney,
  formatMoneyPlain,
  normalizeArabic,
  normalizeUnit,
  todayISO,
  toNumber,
  uid,
} from '../core/utils.js';
import { openDisputeModal, openImageLightbox, showToast } from './modals.js';

const ADD_UNIT_SENTINEL = '__ADD_CUSTOM_UNIT__';
const NO_AUTOFILL_ATTRS =
  'autocomplete="new-password" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" aria-autocomplete="none"';
const FREE_SUGGEST_STORAGE_KEY = 'pia_free_mode_suggest_items';
function getFreeModeSuggestItems() {
  try {
    return localStorage.getItem(FREE_SUGGEST_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}
function setFreeModeSuggestItems(enabled) {
  try {
    localStorage.setItem(FREE_SUGGEST_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
}

const SAMPLE_TEXT = `المورد: مؤسسة البركة للجملة
رقم الفاتورة: BRK-9021
التاريخ: ${todayISO()}
أرز بسمتي 10 كيلو | 5 | 9200 | 48000
زيت طبخ 4 لتر | 4 | 3500 | 14000
سكر أبيض 5 كيلو | 3 | 3000 | 9000
الإجمالي: 71000 ر.ي`;

// Android-compatible cursor/caret placement helpers
function scheduleTextCaretAtEnd(el) {
  if (!el) return;
  setTimeout(() => {
    if (document.activeElement !== el) return;
    try {
      const len = String(el.value || '').length;
      el.setSelectionRange(len, len);
      el.scrollLeft = el.scrollWidth;
      if (el.scrollLeft === 0 && el.scrollWidth > el.clientWidth) {
        el.scrollLeft = -el.scrollWidth;
      }
    } catch {
      // ignore
    }
  }, 10);
}

function scheduleSelectAll(el, delayMs = 30) {
  if (!el) return;
  setTimeout(() => {
    if (document.activeElement !== el) return;
    try {
      el.select();
      if (el.setSelectionRange) {
        el.setSelectionRange(0, String(el.value || '').length);
      }
    } catch {
      // ignore
    }
  }, delayMs);
}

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
    freeEntryMode: false, // transient UI flag — never persisted in saved invoice
    items: [
      { name: '', qty: 1, unit: 'حبة', unitPrice: '', discount: 0, lineTotal: '' },
    ],
  };
}

// النص الملصوق في وضع النص يبقى على مستوى الوحدة عبر تبديل التبويبات (المرحلة 4).
let persistedRawText = '';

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
  onBack,
}) {
  let activeUnits = [...COMMON_UNITS];
  for (const u of customUnits || []) {
    if (u && !activeUnits.includes(u)) activeUnits.push(u);
  }
  // Read strictly from purchase invoices database
  const itemCatalog = buildItemCatalog(existingInvoices, draft.id);
  let activeMode = mode;
  let aiBusy = false;
  let aiAbortController = null;
  let aiGeneration = 0; // token: stale AI results never overwrite a changed/cleared draft
  let saving = false;
  let aiProgressText = '';
  let aiError = '';
  let aiNotice = '';
  let rawText = persistedRawText; // يبقى النص الملصوق بعد تبديل التبويبات
  let enhanceContrast = false;
  let itemSearchState = { open: false, query: '' };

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

  function getUnitDisplayLabel(u) {
    const curVal = String(u || 'حبة').trim() || 'حبة';
    const canon = normalizeUnit(curVal);
    return activeUnits.find((x) => normalizeUnit(x) === canon) || curVal;
  }

  function renderPriceSpikeBannerHtml(lr, cur) {
    if (!lr || lr.unitPriceDiff === null || Math.abs(lr.unitPriceDiff) < 0.01) return '';
    const newPrice = toNumber(draft.items[lr.index]?.unitPrice);
    const prevSupText = lr.prevSupplier
      ? `${lr.isOtherSupplier ? 'مورد آخر: ' : 'نفس المورد: '}${escapeHtml(lr.prevSupplier)}`
      : '';
    const prevRef = `${lr.prevInvoiceNumber ? `#${escapeHtml(lr.prevInvoiceNumber)} ` : ''}${lr.prevDate || ''}`.trim();

    if (lr.unitPriceDiff > 0) {
      const pctLabel = Math.abs(lr.priceChangePct) > 0 ? `+${lr.priceChangePct}%` : '+<0.1%';
      const sev = lr.priceSpikeSeverity || 'danger';
      const pillCls = sev === 'danger' ? 'danger' : 'warn';
      return `
        <div class="price-alert-pill ${pillCls}">
          ${icon(sev === 'danger' ? 'alertOctagon' : 'alertTriangle')}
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
            <strong>${draft.statedTotal === '' || draft.statedTotal === null || draft.statedTotal === undefined ? '—' : formatMoney(draft.statedTotal, cur)}</strong>
          </div>
          <div class="recon-cell">
            <span>صافي الفرق</span>
            <strong style="color:${audit.totalDiff !== null && Math.abs(audit.totalDiff) > (settings.roundingTolerance || 5) ? 'var(--danger)' : 'var(--ok)'};">
              ${audit.totalDiff === null ? '—' : Math.abs(audit.totalDiff) > 0.01 ? formatMoney(audit.totalDiff, cur, { signed: true }) : '0'}
            </strong>
          </div>
        </div>
        ${
          audit.issues.length > 0
            ? `<div class="stack-sm mt-2">
                ${audit.issues
                  .slice(0, 6)
                  .map((iss) => {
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
                  })
                  .join('')}
                ${audit.issues.length > 6 ? `<div class="text-xs text-muted">+ ${audit.issues.length - 6} تنبيهات/ملاحظات إضافية بعد الحفظ</div>` : ''}
              </div>`
            : ''
        }
      </div>
    `;
  }

  function renderSimilarHintHtml(typedName, idx) {
    if (draft.freeEntryMode) return '';
    const sim = findSimilarItem(typedName, itemCatalog, 0.8);
    if (!sim) return '';
    return `
      <button
        type="button"
        class="similar-item-hint"
        tabindex="-1"
        data-sim-pick="${idx}"
        data-sim-name="${escapeHtml(sim.name)}"
        data-sim-unit="${escapeHtml(sim.unit)}"
      >
        ${icon('info')}
        <span>يوجد صنف مشابه: <strong>${escapeHtml(sim.name)}</strong> (${escapeHtml(sim.unit)}) — <u>اضغط للربط</u></span>
      </button>
    `;
  }

  function renderMiniStatusHtml(lr, expected, hasDiff, cur) {
    const expText = formatMoneyPlain(expected, cur);
    if (hasDiff) {
      const diffText = formatMoneyPlain(lr.lineDiff, cur, { signed: true });
      return `<span class="scan-mini-exp">المحسوب: <strong>${escapeHtml(expText)}</strong></span><span class="scan-mini-sep">|</span><span class="scan-mini-diff danger">فرق: <strong>${escapeHtml(diffText)}</strong></span>`;
    }
    return `<span class="scan-mini-exp">المحسوب: <strong>${escapeHtml(expText)}</strong></span><span class="scan-mini-sep">|</span><span class="scan-mini-diff ok">مطابق حسابياً</span>`;
  }

  function renderLineItemHtml(item, idx, lineResult, isLast) {
    const cur = draft.currency || 'YER';
    const freeMode = Boolean(draft.freeEntryMode);
    const rowStateCls = lineResult?.hasError
      ? 'has-error'
      : lineResult?.hasWarn
        ? 'has-warn'
        : lineResult?.hasSaving
          ? 'has-saving'
          : '';
    const expected =
      lineResult?.expectedLine ??
      toNumber(item.qty) * toNumber(item.unitPrice) - toNumber(item.discount);
    const hasDiff = Boolean(lineResult && Math.abs(lineResult.lineDiff) > (settings.roundingTolerance || 5));
    const unitLabel = getUnitDisplayLabel(item.unit);

    const unitCellHtml = freeMode
      ? `<input
            type="text"
            dir="rtl"
            class="cashier-input cashier-unit-input"
            data-field="unit"
            data-idx="${idx}"
            value="${escapeHtml(item.unit || '')}"
            placeholder="حبة"
            aria-label="الوحدة"
            enterkeyhint="next"
            ${NO_AUTOFILL_ATTRS}
          />`
      : `<button
            type="button"
            class="cashier-unit-btn"
            tabindex="-1"
            data-scan-unit-popover="${idx}"
            aria-haspopup="listbox"
            aria-expanded="false"
            aria-label="اختيار الوحدة"
          >
            <span class="cashier-unit-label" data-scan-unit-label="${idx}">${escapeHtml(unitLabel)}</span>
            <span class="cashier-chevron" aria-hidden="true">▾</span>
          </button>`;

    const qtyCellHtml = freeMode
      ? `<input
            type="text"
            inputmode="decimal"
            class="cashier-input cashier-qty-input-free num"
            data-field="qty"
            data-idx="${idx}"
            value="${escapeHtml(item.qty)}"
            aria-label="الكمية"
            enterkeyhint="next"
            ${NO_AUTOFILL_ATTRS}
          />`
      : `<div class="cashier-qty-combo">
            <input
              type="text"
              inputmode="decimal"
              class="cashier-input cashier-qty-input num"
              data-field="qty"
              data-idx="${idx}"
              value="${escapeHtml(item.qty)}"
              aria-label="الكمية"
              enterkeyhint="next"
              ${NO_AUTOFILL_ATTRS}
            />
            <button
              type="button"
              class="cashier-qty-arrow"
              tabindex="-1"
              data-scan-qty-popover="${idx}"
              aria-haspopup="grid"
              aria-expanded="false"
              aria-label="قائمة الكميات السريعة"
              title="اختر الكمية من 1 إلى 50"
            >▾</button>
          </div>`;

    const simHtml = renderSimilarHintHtml(item.name, idx);
    const spikeHtml = renderPriceSpikeBannerHtml(lineResult, cur);

    return `
      <tr class="cashier-row scan-row ${freeMode ? 'scan-free-row' : ''} ${rowStateCls}" data-line-idx="${idx}">
        <td class="s-col-item">
          <div class="ac-wrap">
            <input
              type="text"
              dir="rtl"
              class="cashier-input cashier-name-input"
              data-field="name"
              data-idx="${idx}"
              placeholder="اسم الصنف..."
              value="${escapeHtml(item.name)}"
              enterkeyhint="next"
              ${NO_AUTOFILL_ATTRS}
            />
          </div>
        </td>
        <td class="s-col-unit">${unitCellHtml}</td>
        <td class="s-col-qty">${qtyCellHtml}</td>
        <td class="s-col-price">
          <input
            type="text"
            inputmode="decimal"
            enterkeyhint="next"
            class="cashier-input num scan-num-input"
            data-field="unitPrice"
            data-idx="${idx}"
            placeholder="0"
            aria-label="سعر الشراء"
            value="${escapeHtml(item.unitPrice)}"
            ${NO_AUTOFILL_ATTRS}
          />
        </td>
        <td class="s-col-stated">
          <input
            type="text"
            inputmode="decimal"
            enterkeyhint="next"
            class="cashier-input num scan-num-input scan-stated-input"
            data-field="lineTotal"
            data-idx="${idx}"
            placeholder="${Math.round(expected)}"
            aria-label="المسجل"
            value="${escapeHtml(item.lineTotal)}"
            ${NO_AUTOFILL_ATTRS}
          />
          ${
            isLast
              ? `<div class="scan-focus-sentinel" tabindex="0" data-kb-skip="true" data-sentinel-idx="${idx}" aria-hidden="true"></div>`
              : ''
          }
        </td>
        <td class="s-col-del">
          <button
            type="button"
            class="cashier-del-btn scan-del-btn"
            tabindex="-1"
            data-remove-line="${idx}"
            title="حذف البند"
            aria-label="حذف البند"
          >${icon('close')}</button>
        </td>
      </tr>
      <tr class="scan-subrow ${rowStateCls} ${isLast ? 'is-last-row' : ''}" data-subrow-idx="${idx}">
        <td colspan="6">
          <div class="scan-mini-status ${hasDiff ? 'danger' : 'ok'}">${renderMiniStatusHtml(lineResult, expected, hasDiff, cur)}</div>
          <div class="similar-slot">${simHtml}</div>
          <div class="line-spike-slot">${spikeHtml}</div>
        </td>
      </tr>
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
    const freeMode = Boolean(draft.freeEntryMode);
    const datalistOpts = suppliers.map((s) => `<option value="${escapeHtml(s)}"></option>`).join('');

    return `
      <div class="stack view-enter" id="scan-root" ${aiBusy ? 'aria-busy="true"' : ''} style="position:relative;">

        <div class="row-between">
          <div class="row" style="gap:8px;min-width:0;align-items:flex-start;">
            <button type="button" class="btn btn-secondary btn-sm" id="btn-scan-back" aria-label="رجوع" style="flex-shrink:0;">
              ${icon('arrowRight')} رجوع
            </button>
            <div style="min-width:0;">
            <h2 class="section-title" style="font-size:1.08rem;">${draft.isEditing ? 'تعديل وتدقيق فاتورة' : 'تدقيق فاتورة جديدة'}</h2>
            <p class="text-xs text-muted" style="margin:2px 0 0;">يتحقق المحرك المحلي فوراً من كل رقم وضريبة وأي ارتفاع في السعر لنفس الصنف والوحدة.</p>
            </div>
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

        ${aiBusy ? `<div class="ai-progress"><span class="spinner"></span><span>${escapeHtml(aiProgressText || 'جاري قراءة الفاتورة واستخراج الأرقام بدقة...')}</span><button type="button" class="btn btn-secondary btn-sm" id="btn-cancel-ai">إلغاء التحليل</button></div>` : ''}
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
            <input id="f-supplier" list="suppliers-list" class="input" placeholder="مثال: شركة الروضة التجارية" value="${escapeHtml(draft.supplierName)}" ${NO_AUTOFILL_ATTRS} />
            <datalist id="suppliers-list">${datalistOpts}</datalist>
          </div>
          <div class="form-grid-2">
            <div class="field">
              <label for="f-inv-num">رقم الفاتورة</label>
              <input id="f-inv-num" class="input" placeholder="INV-102" value="${escapeHtml(draft.invoiceNumber)}" ${NO_AUTOFILL_ATTRS} />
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

        <!-- Compact Horizontal Line Items Table (matching Quick Cashier, no <form> wrapper) -->
        <section class="card cashier-table-card scan-table-card ${freeMode ? 'free-entry-active' : ''}">
          <div class="row-between wrap scan-table-toolbar">
            <div class="inv-search-head-group">
              <h3 class="section-title">${icon('list')} بنود الفاتورة (<span class="num" id="items-count">${draft.items.length}</span>)</h3>
              ${renderInvoiceSearchToggleHtml({
                id: 'scan-inv-search-toggle',
                open: itemSearchState.open,
                hasQuery: Boolean(itemSearchState.query.trim()),
                visible: draft.items.length >= 1,
                label: 'بحث داخل بنود الفاتورة',
              })}
            </div>
            <div class="row" style="gap:6px;flex-wrap:wrap;">
              <button
                type="button"
                class="btn btn-sm cashier-free-btn scan-free-btn ${freeMode ? 'active' : ''}"
                id="btn-scan-free-entry"
                aria-pressed="${freeMode ? 'true' : 'false'}"
              >
                ${icon('zap')} <span>إدخال حر سريع</span>
              </button>
              <button type="button" class="btn btn-soft btn-sm" id="btn-add-line">${icon('plus')} إضافة بند</button>
            </div>
          </div>
          ${renderInvoiceSearchBarHtml({
            idPrefix: 'scan-inv-search',
            open: itemSearchState.open,
            query: itemSearchState.query,
          })}
          ${
            freeMode
              ? (() => {
                  const suggestOn = getFreeModeSuggestItems();
                  return `<div class="cashier-hint-note cashier-free-note cashier-free-note-wrap">
                  <div class="cashier-free-note-text">
                    ${icon('zap')}
                    <span>وضع <strong>إدخال حر سريع</strong> نشط — تسلسل سريع: <strong>الصنف ← الوحدة ← الكمية ← السعر ← المسجل ← صف جديد</strong>.</span>
                  </div>
                  <button
                    type="button"
                    class="free-suggest-pill ${suggestOn ? 'active' : ''}"
                    id="btn-scan-free-suggest"
                    aria-pressed="${suggestOn ? 'true' : 'false'}"
                  >
                    ${icon(suggestOn ? 'checkCircle' : 'list')}
                    <span>الأصناف بدون وحدات: <strong>${suggestOn ? 'مفعّل' : 'متوقف'}</strong></span>
                  </button>
                </div>`;
                })()
              : ''
          }
          <div class="cashier-table-wrap">
            <table class="cashier-table scan-table" aria-label="بنود فاتورة المشتريات">
              <colgroup>
                <col class="s-col-item" />
                <col class="s-col-unit" />
                <col class="s-col-qty" />
                <col class="s-col-price" />
                <col class="s-col-stated" />
                <col class="s-col-del" />
              </colgroup>
              <thead>
                <tr>
                  <th>الصنف</th>
                  <th>الوحدة</th>
                  <th>الكمية</th>
                  <th>السعر</th>
                  <th>المسجل</th>
                  <th aria-label="حذف">×</th>
                </tr>
              </thead>
              <tbody id="lines-container">
                ${draft.items
                  .map((it, idx) =>
                    renderLineItemHtml(it, idx, audit.lineResults[idx], idx === draft.items.length - 1)
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        </section>

        <!-- Totals & Tax -->
        <section class="card stack-sm">
          <h3 class="section-title">${icon('chart')} الإجمالي والخصم والضريبة</h3>
          <div class="form-grid-3">
            <div class="field">
              <label for="f-discount">خصم عام</label>
              <input id="f-discount" type="text" inputmode="decimal" class="input num" value="${escapeHtml(draft.discount)}" ${NO_AUTOFILL_ATTRS} />
            </div>
            <div class="field">
              <label for="f-tax-rate">الضريبة %</label>
              <input id="f-tax-rate" type="text" inputmode="decimal" class="input num" value="${escapeHtml(draft.taxRate)}" ${NO_AUTOFILL_ATTRS} />
            </div>
            <div class="field">
              <label for="f-stated-tax">الضريبة المسجلة</label>
              <input id="f-stated-tax" type="text" inputmode="decimal" class="input num" placeholder="اختياري" value="${escapeHtml(draft.statedTax)}" ${NO_AUTOFILL_ATTRS} />
            </div>
          </div>
          <div class="form-grid-2">
            <div class="field">
              <label for="f-stated-total">الإجمالي المطبوع في الفاتورة (اختياري)</label>
              <input id="f-stated-total" type="text" inputmode="decimal" class="input num fw-bold" placeholder="${Math.round(audit.computedTotal)}" value="${escapeHtml(draft.statedTotal)}" ${NO_AUTOFILL_ATTRS} />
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
            <input id="f-notes" class="input" placeholder="مثال: رقم سند الاستلام أو اسم المندوب" value="${escapeHtml(draft.notes)}" ${NO_AUTOFILL_ATTRS} />
          </div>
        </section>

        <!-- Live Audit Bar -->
        <div id="live-audit-slot">${renderScoreBarHtml(audit)}</div>

        <button type="button" class="btn btn-primary btn-block" id="btn-save-invoice" style="min-height:50px;font-size:0.95rem;" ${saving || aiBusy ? 'disabled' : ''}>
          ${saving ? '<span class="spinner"></span> جاري الحفظ...' : `${icon('checkCircle')} ${draft.isEditing ? 'حفظ التعديلات وتحديث التدقيق' : 'حفظ الفاتورة في السجل المحلي'}`}
        </button>
        ${aiBusy ? '<div class="ai-busy-overlay" aria-hidden="true"></div>' : ''}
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
          { ...draft, statedTotal: draft.statedTotal !== '' && draft.statedTotal !== null && draft.statedTotal !== undefined ? toNumber(draft.statedTotal, null) : null, audit },
          settings
        );
      });
    }
    const itemsContainer = root.querySelector('#lines-container');
    if (itemsContainer) {
      draft.items.forEach((item, idx) => {
        const row = itemsContainer.querySelector(`[data-line-idx="${idx}"]`);
        const subrow = itemsContainer.querySelector(`[data-subrow-idx="${idx}"]`);
        if (!row && !subrow) return;
        const lr = audit.lineResults[idx];
        const isErr = Boolean(lr?.hasError);
        const isWarn = Boolean(!lr?.hasError && lr?.hasWarn);
        const isSaving = Boolean(!lr?.hasError && !lr?.hasWarn && lr?.hasSaving);

        [row, subrow].forEach((tr) => {
          if (!tr) return;
          tr.classList.toggle('has-error', isErr);
          tr.classList.toggle('has-warn', isWarn);
          tr.classList.toggle('has-saving', isSaving);
        });

        if (subrow) {
          const spikeSlot = subrow.querySelector('.line-spike-slot');
          if (spikeSlot) {
            spikeSlot.innerHTML = renderPriceSpikeBannerHtml(lr, cur);
          }

          const miniStatus = subrow.querySelector('.scan-mini-status');
          if (miniStatus) {
            const expected =
              lr?.expectedLine ??
              toNumber(item.qty) * toNumber(item.unitPrice) - toNumber(item.discount);
            const hasDiff = Boolean(lr && Math.abs(lr.lineDiff) > (settings.roundingTolerance || 5));
            miniStatus.className = `scan-mini-status ${hasDiff ? 'danger' : 'ok'}`;
            miniStatus.innerHTML = renderMiniStatusHtml(lr, expected, hasDiff, cur);
          }
        }

        const ltInput = row?.querySelector('[data-field="lineTotal"]');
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
    draft.statedTax = extracted.statedTax !== '' && extracted.statedTax !== null && extracted.statedTax !== undefined ? extracted.statedTax : '';
    draft.statedSubtotal = extracted.statedSubtotal !== '' && extracted.statedSubtotal !== null && extracted.statedSubtotal !== undefined ? extracted.statedSubtotal : '';
    draft.statedTotal = extracted.statedTotal !== '' && extracted.statedTotal !== null && extracted.statedTotal !== undefined ? extracted.statedTotal : '';
    draft.aiSummary = extracted.aiSummary || '';
    draft.source = source;
    if (Array.isArray(extracted.items) && extracted.items.length > 0) {
      draft.items = extracted.items;
    }
  }


  // ===== Phase 2: AI re-analysis guard, busy blocking, save validation =====

  // Manual edits worth protecting before re-analysis replaces the draft.
  // Attached images alone (first analysis) and a prefilled supplier do not
  // count; typed items/totals/notes do.
  function hasManualEdits() {
    const hasText = (v) => String(v ?? '').trim() !== '';
    if (hasText(draft.invoiceNumber) || hasText(draft.notes)) return true;
    if (hasText(draft.statedTotal) || hasText(draft.statedSubtotal) || hasText(draft.statedTax)) return true;
    if (toNumber(draft.discount, 0) !== 0) return true;
    return (draft.items || []).some(
      (it) =>
        hasText(it?.name) ||
        toNumber(it?.unitPrice, 0) !== 0 ||
        hasText(it?.lineTotal) ||
        toNumber(it?.discount, 0) !== 0
    );
  }

  function confirmReanalysis() {
    if (!hasManualEdits()) return true;
    return window.confirm(
      'لديك تعديلات يدوية على هذه المسودة. إعادة التحليل ستستبدل البنود والأرقام الحالية بنتيجة التحليل. متابعة؟'
    );
  }

  // Blocks the whole form while AI is busy (overlay + disabled controls),
  // leaving only the cancel button usable.
  function applyBusyState(root) {
    if (!aiBusy && !saving) return;
    root.querySelectorAll('input, select, textarea, button').forEach((el) => {
      if (el.id === 'btn-cancel-ai') return;
      el.disabled = true;
      el.setAttribute('aria-disabled', 'true');
    });
  }

  async function runAiExtraction(root, extractFn, { progressText }) {
    if (aiBusy || saving) return;
    if (!confirmReanalysis()) return;
    const generation = ++aiGeneration;
    const draftIdAtStart = draft.id;
    const snapshotAtStart = snapshotInvoice(draft);
    aiAbortController = new AbortController();
    const { signal } = aiAbortController;
    aiBusy = true;
    aiError = '';
    aiNotice = '';
    aiProgressText = progressText;
    rerender(root.querySelector('#scan-root'));
    // Capture AFTER the busy rerender: if the user navigates away meanwhile
    // this element disconnects and the late result is discarded.
    const scanRootAtStart = root.querySelector('#scan-root');

    let res;
    try {
      res = await extractFn(signal);
    } catch (err) {
      res = { ok: false, aborted: signal.aborted, error: err?.message || 'تعذر التحليل.' };
    }

    const stale =
      generation !== aiGeneration ||
      draft.id !== draftIdAtStart ||
      snapshotInvoice(draft) !== snapshotAtStart ||
      (scanRootAtStart && !scanRootAtStart.isConnected);
    aiBusy = false;
    aiAbortController = null;
    aiProgressText = '';

    if (res?.aborted || signal.aborted) {
      aiNotice = 'تم إلغاء التحليل. لم يتم تغيير المسودة.';
      if (scanRootAtStart?.isConnected) rerender(scanRootAtStart);
      return;
    }
    if (stale) {
      // Draft was cleared/changed or the user navigated away meanwhile:
      // never apply a late result over the current draft.
      showToast('تم تجاهل نتيجة التحليل لأن المسودة تغيّرت أثناء التحليل', 'warn');
      if (scanRootAtStart?.isConnected) rerender(scanRootAtStart);
      return;
    }
    if (res?.ok && !isEmptyExtraction(res.invoice)) {
      applyExtractedToDraft(res.invoice, res.source);
      if (res.fallbackNotice) aiNotice = res.fallbackNotice;
      else if (res.removedDuplicatesCount > 0) {
        aiNotice = `تم دمج ${res.partsCount} أجزاء وحذف ${res.removedDuplicatesCount} بند مكرر تلقائياً عند حواف التقاء الصور${res.models?.length ? ` (النموذج: ${res.models.join(' / ')})` : ''}.`;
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
      // Empty extraction is a failure: draft is left exactly as it was.
      aiError = res?.error || EMPTY_EXTRACTION_ERROR;
      showToast('لم يتم التعرف على بنود — لم يتم تغيير المسودة الحالية', 'danger');
    }
    rerender(root.querySelector('#scan-root'));
  }

  const FIELD_SELECTORS = {
    supplierName: '#f-supplier',
    discount: '#f-discount',
    taxRate: '#f-tax-rate',
    statedTax: '#f-stated-tax',
    statedTotal: '#f-stated-total',
    items: '[data-field="name"][data-idx="0"]',
  };

  function highlightValidationErrors(root, errors) {
    root.querySelectorAll('.input-invalid').forEach((el) => {
      el.classList.remove('input-invalid');
      el.removeAttribute('aria-invalid');
    });
    let firstEl = null;
    for (const err of errors) {
      let el = null;
      if (err.field === 'itemName') el = root.querySelector(`[data-field="name"][data-idx="${err.index}"]`);
      else if (err.field === 'itemQty') el = root.querySelector(`[data-field="qty"][data-idx="${err.index}"]`);
      else if (err.field === 'itemPrice') el = root.querySelector(`[data-field="unitPrice"][data-idx="${err.index}"]`);
      else if (err.field === 'itemLineTotal' || err.field === 'itemDiscount') {
        el = root.querySelector(`[data-field="lineTotal"][data-idx="${err.index}"]`);
      } else if (FIELD_SELECTORS[err.field]) {
        el = root.querySelector(FIELD_SELECTORS[err.field]);
      }
      if (el) {
        el.classList.add('input-invalid');
        el.setAttribute('aria-invalid', 'true');
        if (!firstEl) firstEl = el;
      }
    }
    if (firstEl) {
      try { firstEl.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch { /* ignore */ }
      firstEl.focus({ preventScroll: true });
    }
  }

  // ===== Floating Popover & Autocomplete Portal State (strictly scoped to scan) =====
  let popoverDocListener = null;
  let acState = {
    idx: null,
    inputEl: null,
    backdropEl: null,
    portalEl: null,
    repositionFn: null,
  };
  let acBaselineHeight = typeof window !== 'undefined' ? window.innerHeight || 0 : 0;
  let isAdvancing = false;

  function closeFloatingPopover(root) {
    document.getElementById('scan-floating-popover')?.remove();
    if (popoverDocListener) {
      document.removeEventListener('pointerdown', popoverDocListener, true);
      popoverDocListener = null;
    }
    root?.querySelectorAll?.('[data-scan-qty-popover],[data-scan-unit-popover]').forEach((b) => {
      b.setAttribute('aria-expanded', 'false');
    });
  }

  function bindPopoverOutsideClose(root, anchorEl, popover) {
    if (popoverDocListener) {
      document.removeEventListener('pointerdown', popoverDocListener, true);
    }
    popoverDocListener = (ev) => {
      if (popover.contains(ev.target) || anchorEl.contains(ev.target)) return;
      closeFloatingPopover(root);
    };
    document.addEventListener('pointerdown', popoverDocListener, true);
  }

  function positionPopover(popover, anchorEl, { preferredWidth = 220, maxHeight = 250 } = {}) {
    const rect = anchorEl.getBoundingClientRect();
    const width = Math.min(preferredWidth, window.innerWidth - 20);
    const idealLeft = rect.left + rect.width / 2 - width / 2;
    const left = Math.max(10, Math.min(idealLeft, window.innerWidth - width - 10));
    const spaceBelow = window.innerHeight - rect.bottom - 10;
    const spaceAbove = rect.top - 10;
    const openAbove = spaceBelow < 180 && spaceAbove > spaceBelow;
    const effMaxH = Math.max(140, Math.min(maxHeight, openAbove ? spaceAbove : spaceBelow));

    popover.style.width = `${Math.round(width)}px`;
    popover.style.left = `${Math.round(left)}px`;
    popover.style.maxHeight = `${Math.round(effMaxH)}px`;
    if (openAbove) {
      popover.style.bottom = `${Math.round(window.innerHeight - rect.top + 4)}px`;
    } else {
      popover.style.top = `${Math.round(rect.bottom + 4)}px`;
    }
  }

  function closeAllAc(root) {
    if (acState.repositionFn) {
      window.visualViewport?.removeEventListener('resize', acState.repositionFn);
      window.visualViewport?.removeEventListener('scroll', acState.repositionFn);
      window.removeEventListener('resize', acState.repositionFn);
      window.removeEventListener('scroll', acState.repositionFn, true);
      acState.repositionFn = null;
    }
    document.getElementById('scan-floating-ac')?.remove();
    document.getElementById('scan-ac-backdrop')?.remove();
    document.querySelectorAll('.ac-active-input').forEach((el) => el.classList.remove('ac-active-input'));
    document.querySelectorAll('.ac-active-wrap').forEach((el) => el.classList.remove('ac-active-wrap'));
    root?.querySelectorAll?.('.ac-slot').forEach((s) => {
      s.innerHTML = '';
    });
    acState = { idx: null, inputEl: null, backdropEl: null, portalEl: null, repositionFn: null };
  }

  function positionAutocompleteCard(portal, inputEl) {
    if (!portal || !inputEl || !inputEl.isConnected) return;
    const rect = inputEl.getBoundingClientRect();
    const vv = window.visualViewport;
    const vvHeight = vv ? vv.height : window.innerHeight;
    const vvOffsetTop = vv ? vv.offsetTop : 0;
    const vvWidth = vv ? vv.width : window.innerWidth;

    if ((window.innerHeight || 0) > acBaselineHeight) {
      acBaselineHeight = window.innerHeight || acBaselineHeight;
    }

    const keyboardOpen =
      window.innerHeight - vvHeight > 120 ||
      (acBaselineHeight > 0 && acBaselineHeight - vvHeight > 120);

    const spaceBelow = vvOffsetTop + vvHeight - rect.bottom - 10;
    const spaceAbove = rect.top - vvOffsetTop - 10;
    const openAbove = keyboardOpen || spaceBelow < 220;

    const cardWidth = Math.min(Math.max(rect.width + 60, 300), vvWidth - 20);
    const rightEdge = Math.min(vvWidth - 10, Math.max(cardWidth + 10, rect.right + 4));
    const leftPos = Math.max(10, rightEdge - cardWidth);

    portal.style.width = `${Math.round(cardWidth)}px`;
    portal.style.left = `${Math.round(leftPos)}px`;

    if (openAbove) {
      const maxH = Math.max(110, Math.min(340, spaceAbove - 6));
      portal.style.top = 'auto';
      portal.style.bottom = `${Math.round(Math.max(8, window.innerHeight - rect.top + 8))}px`;
      portal.style.maxHeight = `${Math.round(maxH)}px`;
      portal.dataset.placement = 'above';
    } else {
      const maxH = Math.max(140, Math.min(340, spaceBelow - 6));
      portal.style.bottom = 'auto';
      portal.style.top = `${Math.round(Math.max(8, rect.bottom + 8))}px`;
      portal.style.maxHeight = `${Math.round(maxH)}px`;
      portal.dataset.placement = 'below';
    }
  }

  function pickCatalogItem(root, idx, chosenName, chosenUnit) {
    if (!draft.items[idx]) return;
    draft.items[idx].name = chosenName;
    if (chosenUnit) {
      const canon = normalizeUnit(chosenUnit);
      const unified = activeUnits.find((u) => normalizeUnit(u) === canon) || chosenUnit;
      draft.items[idx].unit = unified;
    }
    closeAllAc(root);
    const row = root.querySelector(`[data-line-idx="${idx}"]`);
    const subrow = root.querySelector(`[data-subrow-idx="${idx}"]`);
    if (row) {
      const nameInp = row.querySelector('[data-field="name"]');
      if (nameInp) nameInp.value = draft.items[idx].name;
      const unitLabel = row.querySelector(`[data-scan-unit-label="${idx}"]`);
      if (unitLabel) unitLabel.textContent = getUnitDisplayLabel(draft.items[idx].unit);
      const unitInp = row.querySelector('input[data-field="unit"]');
      if (unitInp) unitInp.value = draft.items[idx].unit;
    }
    const simSlot = subrow?.querySelector('.similar-slot');
    if (simSlot) simSlot.innerHTML = '';
    refreshLiveAuditOnly(root);

    // Move focus immediately to Quantity WITHOUT closing keyboard & select all (30ms)
    const qtyInp = row?.querySelector('[data-field="qty"]');
    if (qtyInp) {
      qtyInp.focus({ preventScroll: true });
      scheduleSelectAll(qtyInp, 30);
    }
  }

  function renderFloatingAutocomplete(root, idx, queryText) {
    const isUnitlessFree = Boolean(draft.freeEntryMode);
    if (isUnitlessFree && !getFreeModeSuggestItems()) return;
    closeFloatingPopover(root);
    const inputEl = root.querySelector(`[data-field="name"][data-idx="${idx}"]`);
    if (!inputEl) return;

    const nq = normalizeArabic(queryText || '');
    const matches = nq
      ? itemCatalog.filter((entry) => entry.normName.includes(nq)).slice(0, 20)
      : itemCatalog.slice(0, 20);

    let backdrop = acState.backdropEl;
    let portal = acState.portalEl;

    if (!backdrop || !portal || acState.idx !== idx || !portal.isConnected) {
      closeAllAc(root);

      backdrop = document.createElement('div');
      backdrop.id = 'scan-ac-backdrop';
      backdrop.className = 'cashier-ac-backdrop';
      backdrop.setAttribute('aria-hidden', 'true');
      const onBackdropDismiss = (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeAllAc(root);
        inputEl.blur();
      };
      backdrop.addEventListener('pointerdown', onBackdropDismiss);
      backdrop.addEventListener('click', onBackdropDismiss);
      document.body.appendChild(backdrop);

      portal = document.createElement('div');
      portal.id = 'scan-floating-ac';
      portal.className = 'cashier-floating-ac cashier-ac-card';
      portal.setAttribute('role', 'listbox');
      portal.setAttribute('aria-label', 'مقترحات أصناف المشتريات');
      document.body.appendChild(portal);

      inputEl.classList.add('ac-active-input');
      inputEl.closest('.ac-wrap')?.classList.add('ac-active-wrap');

      const reposition = () => positionAutocompleteCard(portal, inputEl);
      window.visualViewport?.addEventListener('resize', reposition);
      window.visualViewport?.addEventListener('scroll', reposition);
      window.addEventListener('resize', reposition);
      window.addEventListener('scroll', reposition, true);

      acState = { idx, inputEl, backdropEl: backdrop, portalEl: portal, repositionFn: reposition };
    }

    if (!matches.length) {
      portal.innerHTML = `
        <div class="cashier-ac-empty">
          لا توجد نتائج مطابقة في سجل المشتريات — اضغط خارج القائمة للاحتفاظ بالاسم كصنف جديد
        </div>
      `;
    } else {
      portal.innerHTML = matches
        .map((m, mi) => {
          if (isUnitlessFree) {
            return `
              <button
                type="button"
                class="cashier-ac-row scan-ac-row free-unitless-row"
                role="option"
                data-scan-ac-idx="${mi}"
              >
                <span class="ac-row-name">${escapeHtml(m.name)}</span>
              </button>
            `;
          }
          const pNum =
            m.unitPrice > 0
              ? formatMoneyPlain(m.unitPrice, m.currency || draft.currency || 'YER').replace(/\s+\S+$/, '')
              : '';
          const supText = m.supplierName ? escapeHtml(m.supplierName) : '';
          return `
            <button
              type="button"
              class="cashier-ac-row scan-ac-row"
              role="option"
              data-scan-ac-idx="${mi}"
            >
              <span class="ac-row-name">${escapeHtml(m.name)}</span>
              <span class="scan-ac-meta-col">
                <span class="ac-row-price sale" dir="rtl">${pNum ? `<span class="num">${escapeHtml(pNum)}</span> / ` : ''}${escapeHtml(m.unit)}</span>
                ${supText ? `<span class="scan-ac-supplier">${supText}</span>` : ''}
              </span>
            </button>
          `;
        })
        .join('');

      portal.querySelectorAll('[data-scan-ac-idx]').forEach((btn) => {
        // Use pointerdown preventDefault so Android keeps keyboard open on tap
        btn.addEventListener('pointerdown', (e) => {
          e.preventDefault();
        });
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const chosen = matches[Number(btn.dataset.scanAcIdx)];
          if (!chosen) return;
          if (draft.freeEntryMode) {
            // Free mode with unitless suggestions: insert item NAME only without forcing unit options
            if (draft.items[idx]) draft.items[idx].name = chosen.name;
            const nameInp = root.querySelector(`[data-field="name"][data-idx="${idx}"]`);
            if (nameInp) nameInp.value = chosen.name;
            closeAllAc(root);
            refreshLiveAuditOnly(root);
            const unitInp = root.querySelector(`input[data-field="unit"][data-idx="${idx}"]`);
            if (unitInp) {
              unitInp.focus({ preventScroll: true });
              scheduleSelectAll(unitInp, 30);
            }
            return;
          }
          pickCatalogItem(root, idx, chosen.name, chosen.unit);
        });
      });
    }

    positionAutocompleteCard(portal, inputEl);
  }

  function openScanQtyPopover(root, idx, anchorEl) {
    const wasOpen =
      anchorEl.getAttribute('aria-expanded') === 'true' &&
      document.getElementById('scan-floating-popover');
    closeAllAc(root);
    closeFloatingPopover(root);
    if (wasOpen) return;

    const currentQty = toNumber(draft.items[idx]?.qty, 1);
    const popover = document.createElement('div');
    popover.id = 'scan-floating-popover';
    popover.className = 'cashier-floating-popover';
    popover.setAttribute('role', 'grid');
    popover.setAttribute('aria-label', 'اختيار الكمية من 1 إلى 50');

    const cells = Array.from({ length: 50 }, (_, i) => {
      const n = i + 1;
      return `<button type="button" class="cashier-qty-cell num ${currentQty === n ? 'active' : ''}" data-pick-qty="${n}">${n}</button>`;
    }).join('');

    popover.innerHTML = `
      <div class="cashier-popover-head">اختر الكمية (1 – 50)</div>
      <div class="cashier-qty-grid">${cells}</div>
    `;

    positionPopover(popover, anchorEl, { preferredWidth: 236, maxHeight: 248 });
    anchorEl.setAttribute('aria-expanded', 'true');

    popover.addEventListener('click', (e) => {
      const pickBtn = e.target.closest('[data-pick-qty]');
      if (!pickBtn) return;
      const qtyVal = Number(pickBtn.dataset.pickQty);
      if (!draft.items[idx]) return;
      draft.items[idx].qty = qtyVal;
      const qtyInp = root.querySelector(`[data-field="qty"][data-idx="${idx}"]`);
      if (qtyInp) qtyInp.value = String(qtyVal);
      refreshLiveAuditOnly(root);
      closeFloatingPopover(root);
    });

    document.body.appendChild(popover);
    bindPopoverOutsideClose(root, anchorEl, popover);

    const activeCell = popover.querySelector('.cashier-qty-cell.active');
    if (activeCell && currentQty > 15) {
      activeCell.scrollIntoView({ block: 'center' });
    }
  }

  function openScanUnitPopover(root, idx, anchorEl) {
    const wasOpen =
      anchorEl.getAttribute('aria-expanded') === 'true' &&
      document.getElementById('scan-floating-popover');
    closeAllAc(root);
    closeFloatingPopover(root);
    if (wasOpen) return;

    const currentLabel = getUnitDisplayLabel(draft.items[idx]?.unit);
    const currentNorm = normalizeUnit(currentLabel);
    const popover = document.createElement('div');
    popover.id = 'scan-floating-popover';
    popover.className = 'cashier-floating-popover';
    popover.setAttribute('role', 'listbox');
    popover.setAttribute('aria-label', 'اختيار الوحدة');

    const unitOptionsHtml = activeUnits
      .map((u) => {
        const isActive = normalizeUnit(u) === currentNorm;
        return `
          <button type="button" class="cashier-unit-opt ${isActive ? 'active' : ''}" data-pick-unit="${escapeHtml(u)}" role="option" aria-selected="${isActive ? 'true' : 'false'}">
            <span>${escapeHtml(u)}</span>
            ${isActive ? '<span class="cashier-unit-check" aria-hidden="true">✓</span>' : ''}
          </button>
        `;
      })
      .join('');

    popover.innerHTML = `
      <div class="cashier-popover-head">اختر الوحدة (إدارة الوحدات)</div>
      <div class="cashier-unit-list">
        ${unitOptionsHtml}
        <button type="button" class="cashier-unit-opt add-new" data-pick-unit="${ADD_UNIT_SENTINEL}">
          <span>+ إضافة وحدة جديدة...</span>
        </button>
      </div>
    `;

    positionPopover(popover, anchorEl, { preferredWidth: 180, maxHeight: 270 });
    anchorEl.setAttribute('aria-expanded', 'true');

    popover.addEventListener('click', async (e) => {
      const pickBtn = e.target.closest('[data-pick-unit]');
      if (!pickBtn) return;
      const val = pickBtn.dataset.pickUnit;
      closeFloatingPopover(root);
      if (!draft.items[idx]) return;

      let chosen = val;
      if (val === ADD_UNIT_SENTINEL) {
        const newUnit = (window.prompt('أدخل اسم الوحدة الجديدة (مثال: ربطة، طقم، جركل):') || '').trim();
        if (!newUnit) return;
        try {
          const saved = onAddUnit ? await onAddUnit(newUnit) : newUnit;
          chosen = saved;
          if (!activeUnits.includes(saved)) activeUnits.push(saved);
          showToast(`تمت إضافة الوحدة "${saved}"`, 'ok');
        } catch (err) {
          showToast(err?.message || 'تعذر إضافة الوحدة', 'warn');
          return;
        }
      }

      draft.items[idx].unit = chosen;
      const labelEl = root.querySelector(`[data-scan-unit-label="${idx}"]`);
      if (labelEl) labelEl.textContent = getUnitDisplayLabel(chosen);
      refreshLiveAuditOnly(root);
    });

    document.body.appendChild(popover);
    bindPopoverOutsideClose(root, anchorEl, popover);
  }

  function rerender(root) {
    closeAllAc(root);
    closeFloatingPopover(root);
    const parent = root?.parentElement;
    if (!parent) return;
    parent.innerHTML = buildHtml();
    bind(parent);
  }

  function focusNameRowWithScroll(root, targetIdx) {
    const targetInput = root.querySelector(`[data-field="name"][data-idx="${targetIdx}"]`);
    if (!targetInput) return;
    try {
      targetInput.closest('tr')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch {
      targetInput.scrollIntoView();
    }
    targetInput.focus({ preventScroll: true });
    scheduleTextCaretAtEnd(targetInput);
    if (!draft.freeEntryMode) {
      requestAnimationFrame(() => {
        if (acState.portalEl && acState.inputEl === targetInput) {
          positionAutocompleteCard(acState.portalEl, targetInput);
        }
      });
      setTimeout(() => {
        if (acState.portalEl && acState.inputEl === targetInput) {
          positionAutocompleteCard(acState.portalEl, targetInput);
        }
      }, 280);
    }
  }

  function advanceFromPriceRow(root, idx) {
    if (isAdvancing) return;
    isAdvancing = true;
    setTimeout(() => {
      isAdvancing = false;
    }, 180);

    const nextIdx = idx + 1;
    if (nextIdx < draft.items.length) {
      focusNameRowWithScroll(root, nextIdx);
      return;
    }

    // Last row: auto-create new row & scroll smoothly into view
    draft.items.push({ name: '', qty: 1, unit: 'حبة', unitPrice: '', discount: 0, lineTotal: '' });
    rerender(root.querySelector('#scan-root'));
    focusNameRowWithScroll(root, draft.items.length - 1);
  }

  function bind(root) {
    applyBusyState(root);
    root.querySelector('#btn-cancel-ai')?.addEventListener('click', () => {
      // Aborting is enough: runAiExtraction discards any late result when
      // the signal is aborted, even if a fetch ignores the abort.
      aiAbortController?.abort();
    });
    root.querySelectorAll('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeMode = btn.dataset.mode;
        aiError = '';
        aiNotice = '';
        onChangeMode?.(activeMode);
        rerender(root.querySelector('#scan-root'));
      });
    });

    root.querySelector('#btn-scan-back')?.addEventListener('click', () => {
      closeAllAc(root);
      closeFloatingPopover(root);
      onBack?.();
    });

    root.querySelector('#btn-reset-draft')?.addEventListener('click', () => {
      closeAllAc(root);
      closeFloatingPopover(root);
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

    // Run Multi-Part AI Vision extraction (guarded: confirm re-analysis,
    // form blocked while busy, cancel + generation token in runAiExtraction)
    root.querySelector('#btn-run-ai-image')?.addEventListener('click', () => {
      if (!draft.imageParts.length) return;
      runAiExtraction(
        root,
        (signal) =>
          extractMultiPartInvoice({
            parts: draft.imageParts,
            settings,
            signal,
            onProgress({ current, total }) {
              aiProgressText =
                total > 1
                  ? `جاري تحليل الجزء ${current} من ${total}...`
                  : 'جاري التحليل عبر Gemini API...';
              const p = root.querySelector('.ai-progress span:nth-child(2)');
              if (p) p.textContent = aiProgressText;
            },
          }),
        {
          progressText:
            draft.imageParts.length > 1
              ? `جاري تحليل الجزء 1 من ${draft.imageParts.length}...`
              : 'جاري التحليل عبر Gemini API...',
        }
      );
    });

    // Smart text extraction
    const textEl = root.querySelector('#raw-invoice-text');
    textEl?.addEventListener('input', (e) => {
      rawText = e.target.value;
      persistedRawText = rawText;
    });
    root.querySelector('#btn-fill-sample')?.addEventListener('click', () => {
      rawText = SAMPLE_TEXT;
      persistedRawText = rawText;
      if (textEl) textEl.value = SAMPLE_TEXT;
    });
    root.querySelector('#btn-run-text')?.addEventListener('click', () => {
      const txt = (textEl?.value || rawText).trim();
      if (!txt) {
        showToast('الصق نص الفاتورة أولاً', 'warn');
        return;
      }
      rawText = txt;
      persistedRawText = rawText;
      runAiExtraction(root, (signal) => extractInvoice({ rawText: txt, settings, signal }), {
        progressText: 'جاري تحليل النص واستخراج البنود...',
      });
    });

    // Header field bindings
    const bindInput = (id, key) => {
      root.querySelector(`#${id}`)?.addEventListener('input', (e) => {
        e.target.classList.remove('input-invalid');
        e.target.removeAttribute('aria-invalid');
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

    // Always select all text on focus for header numeric inputs in scan view
    ['#f-discount', '#f-tax-rate', '#f-stated-tax', '#f-stated-total'].forEach((sel) => {
      const el = root.querySelector(sel);
      el?.addEventListener('focus', () => scheduleSelectAll(el, 30));
    });

    // Cleanly dismiss open autocomplete/popovers when floating keyboard toolbar buttons are tapped
    if (window.__piaScanDismissHandler) {
      document.removeEventListener('pia:kb-nav-dismiss-popups', window.__piaScanDismissHandler);
    }
    window.__piaScanDismissHandler = () => {
      closeAllAc(root);
      closeFloatingPopover(root);
    };
    document.addEventListener('pia:kb-nav-dismiss-popups', window.__piaScanDismissHandler);

    root.querySelector('#f-tax-inc')?.addEventListener('change', (e) => {
      draft.taxInclusive = e.target.checked;
      refreshLiveAuditOnly(root);
    });

    // Free-Entry Quick Mode toggle
    root.querySelector('#btn-scan-free-entry')?.addEventListener('click', () => {
      draft.freeEntryMode = !draft.freeEntryMode;
      closeAllAc(root);
      closeFloatingPopover(root);
      rerender(root.querySelector('#scan-root'));
      showToast(
        draft.freeEntryMode
          ? getFreeModeSuggestItems()
            ? 'تم تفعيل «إدخال حر» مع إظهار الأصناف بدون خيارات الوحدات'
            : 'تم تفعيل وضع «إدخال حر سريع» (الصنف ← الوحدة ← الكمية ← سعر الشراء ← صف جديد)'
          : 'تم الرجوع للوضع العادي بالمقترحات وقائمة الوحدات',
        'default',
        2400
      );
    });

    root.querySelector('#btn-scan-free-suggest')?.addEventListener('click', () => {
      closeAllAc(root);
      const next = !getFreeModeSuggestItems();
      setFreeModeSuggestItems(next);
      rerender(root.querySelector('#scan-root'));
      showToast(
        next
          ? 'تم تفعيل ظهور أسماء الأصناف بدون خيارات الوحدات في الفاتورة الحرة'
          : 'تم إيقاف مقترحات الأصناف في الوضع الحر',
        'default',
        2400
      );
    });

    // Line item bindings (Floating Autocomplete + Popovers + Rapid Enter/Next + Focus Sentinel)
    const linesContainer = root.querySelector('#lines-container');
    const isNextKey = (e) =>
      e.key === 'Enter' || e.keyCode === 13 || (e.key === 'Tab' && !e.shiftKey);
    const canSuggestNow = () => !draft.freeEntryMode || getFreeModeSuggestItems();

    linesContainer?.addEventListener('input', (e) => {
      const row = e.target.closest('[data-line-idx]');
      const field = e.target.dataset?.field;
      if (!row || !field) return;
      const idx = Number(row.dataset.lineIdx);
      if (!draft.items[idx]) return;
      e.target.classList?.remove('input-invalid');
      e.target.removeAttribute?.('aria-invalid');
      draft.items[idx][field] = e.target.value;

      if (field === 'name' && canSuggestNow()) {
        renderFloatingAutocomplete(root, idx, e.target.value);
        if (!draft.freeEntryMode) {
          const subrow = linesContainer.querySelector(`[data-subrow-idx="${idx}"]`);
          const simSlot = subrow?.querySelector('.similar-slot');
          if (simSlot) simSlot.innerHTML = renderSimilarHintHtml(e.target.value, idx);
        }
      }

      refreshLiveAuditOnly(root);
    });

    linesContainer?.addEventListener('focusin', (e) => {
      const el = e.target;
      if (el.classList?.contains('scan-focus-sentinel')) {
        const sIdx = Number(el.dataset.sentinelIdx);
        advanceFromPriceRow(root, sIdx);
        return;
      }

      const field = el.dataset?.field;
      const row = el.closest('[data-line-idx]');
      if (!row || !field) return;
      const idx = Number(row.dataset.lineIdx);

      if (field === 'name') {
        scheduleTextCaretAtEnd(el);
        if (canSuggestNow()) {
          renderFloatingAutocomplete(root, idx, el.value);
        }
      } else if (field === 'qty' || field === 'unitPrice' || field === 'lineTotal') {
        scheduleSelectAll(el, 30);
      } else if (field === 'unit' && el.tagName === 'INPUT') {
        scheduleSelectAll(el, 30);
      }
    });

    linesContainer?.addEventListener('focusout', (e) => {
      const el = e.target;
      if (el.dataset?.field === 'name' && canSuggestNow()) {
        setTimeout(() => {
          if (document.activeElement !== el && acState.inputEl === el) {
            closeAllAc(root);
          }
        }, 160);
      }
    });

    let lastUnitPriceEnterAt = 0;

    const handleLineEnter = (e) => {
      if (!isNextKey(e)) return;
      const el = e.target;
      const field = el.dataset?.field;
      const row = el.closest('[data-line-idx]');
      if (!row || !field) return;
      const idx = Number(row.dataset.lineIdx);

      e.preventDefault();
      if (draft.items[idx]) {
        draft.items[idx][field] = el.value;
      }

      if (field === 'name') {
        closeAllAc(root);
        if (draft.freeEntryMode) {
          const unitInp = row.querySelector('input[data-field="unit"]');
          if (unitInp) {
            unitInp.focus();
            scheduleSelectAll(unitInp, 30);
          }
        } else {
          const qtyInp = row.querySelector('[data-field="qty"]');
          if (qtyInp) {
            qtyInp.focus();
            scheduleSelectAll(qtyInp, 30);
          }
        }
      } else if (field === 'unit') {
        const qtyInp = row.querySelector('[data-field="qty"]');
        if (qtyInp) {
          qtyInp.focus();
          scheduleSelectAll(qtyInp, 30);
        }
      } else if (field === 'qty') {
        const priceInp = row.querySelector('[data-field="unitPrice"]');
        if (priceInp) {
          priceInp.focus();
          scheduleSelectAll(priceInp, 30);
        }
      } else if (field === 'unitPrice') {
        lastUnitPriceEnterAt = Date.now();
        const ltInp = row.querySelector('[data-field="lineTotal"]');
        if (ltInp) {
          ltInp.focus();
          scheduleSelectAll(ltInp, 30);
        } else {
          advanceFromPriceRow(root, idx);
        }
      } else if (field === 'lineTotal') {
        advanceFromPriceRow(root, idx);
      }
    };

    linesContainer?.addEventListener('keydown', handleLineEnter);
    linesContainer?.addEventListener('keyup', (e) => {
      if (e.key === 'Enter' || e.keyCode === 13) {
        if (Date.now() - lastUnitPriceEnterAt < 250) return;
        const el = e.target;
        if (el.dataset?.field === 'lineTotal' && el.closest('[data-line-idx]')) {
          const idx = Number(el.closest('[data-line-idx]').dataset.lineIdx);
          if (idx === draft.items.length - 1) {
            advanceFromPriceRow(root, idx);
          }
        }
      }
    });

    linesContainer?.addEventListener('click', (e) => {
      const qtyPopBtn = e.target.closest('[data-scan-qty-popover]');
      if (qtyPopBtn) {
        e.stopPropagation();
        openScanQtyPopover(root, Number(qtyPopBtn.dataset.scanQtyPopover), qtyPopBtn);
        return;
      }

      const unitPopBtn = e.target.closest('[data-scan-unit-popover]');
      if (unitPopBtn) {
        e.stopPropagation();
        openScanUnitPopover(root, Number(unitPopBtn.dataset.scanUnitPopover), unitPopBtn);
        return;
      }

      const simPick = e.target.closest('[data-sim-pick]');
      if (simPick) {
        const idx = Number(simPick.dataset.simPick);
        pickCatalogItem(root, idx, simPick.dataset.simName, simPick.dataset.simUnit);
        showToast(`تم ربط الصنف "${simPick.dataset.simName}"`, 'ok');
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
      if (!e.target.closest('.ac-wrap') && !e.target.closest('#scan-floating-ac')) {
        closeAllAc(root);
      }
      if (
        !e.target.closest('[data-scan-qty-popover]') &&
        !e.target.closest('[data-scan-unit-popover]') &&
        !e.target.closest('#scan-floating-popover')
      ) {
        closeFloatingPopover(root);
      }
    });

    if (linesContainer) {
      bindInvoiceSearch({
        root,
        idPrefix: 'scan-inv-search',
        getItems: () => draft.items || [],
        getRowElements: (idx) => [
          linesContainer.querySelector(`[data-line-idx="${idx}"]`),
          linesContainer.querySelector(`[data-subrow-idx="${idx}"]`),
        ],
        tbodyEl: linesContainer,
        colSpan: 6,
        getState: () => itemSearchState,
        setState: (next) => {
          itemSearchState = { ...itemSearchState, ...next };
        },
      });
    }

    root.querySelector('#btn-add-line')?.addEventListener('click', () => {
      itemSearchState = { open: false, query: '' };
      draft.items.push({ name: '', qty: 1, unit: 'حبة', unitPrice: '', discount: 0, lineTotal: '' });
      rerender(root.querySelector('#scan-root'));
      focusNameRowWithScroll(root, draft.items.length - 1);
    });

    root.querySelector('#btn-live-dispute')?.addEventListener('click', () => {
      const audit = getAudit();
      openDisputeModal(
        { ...draft, statedTotal: draft.statedTotal !== '' && draft.statedTotal !== null && draft.statedTotal !== undefined ? toNumber(draft.statedTotal, null) : null, audit },
        settings
      );
    });

    // Save invoice (strictly to purchase invoices IndexedDB store!)
    root.querySelector('#btn-save-invoice')?.addEventListener('click', async () => {
      if (saving || aiBusy) return; // in-flight guard: no double-save
      closeAllAc(root);
      closeFloatingPopover(root);

      const cleanItems = draft.items
        .map((it) => ({
          name: String(it.name || '').trim(),
          qty: toNumber(it.qty, 0),
          unit: String(it.unit || 'وحدة').trim() || 'وحدة',
          unitPrice: toNumber(it.unitPrice, 0),
          discount: toNumber(it.discount, 0),
          lineTotal:
            it.lineTotal !== '' && it.lineTotal !== null && it.lineTotal !== undefined
              ? toNumber(it.lineTotal, null)
              : '',
        }))
        .filter(
          (it) =>
            it.name || it.unitPrice > 0 || it.lineTotal !== '' || it.discount !== 0
        );

      // Validate the RAW draft (so negative/non-numeric typed values are
      // caught, not silently clamped) with Arabic messages + highlighting.
      const errors = validateInvoiceForSave({
        supplierName: draft.supplierName,
        items: draft.items,
        discount: draft.discount,
        taxRate: draft.taxRate,
        taxInclusive: draft.taxInclusive,
        statedSubtotal: draft.statedSubtotal,
        statedTax: draft.statedTax,
        statedTotal: draft.statedTotal,
      });
      if (errors.length > 0) {
        highlightValidationErrors(root, errors);
        showToast(errors[0].message, 'warn', 3600);
        return;
      }

      // Empty stated values stay null (unknown) — never fabricated from the
      // computed total, and null from an edited invoice is preserved.
      const optionalAmount = (v) =>
        v === '' || v === null || v === undefined ? null : toNumber(v, null);
      const preRecord = {
        id: draft.id,
        createdAt: draft.createdAt || undefined,
        supplierName: draft.supplierName.trim(),
        invoiceNumber: String(draft.invoiceNumber || '').trim(),
        date: draft.date || todayISO(),
        currency: draft.currency || settings.defaultCurrency || 'YER',
        discount: Math.max(0, toNumber(draft.discount, 0)),
        taxRate: Math.min(100, Math.max(0, toNumber(draft.taxRate, 0))),
        taxInclusive: Boolean(draft.taxInclusive),
        statedSubtotal: optionalAmount(draft.statedSubtotal),
        statedTax: optionalAmount(draft.statedTax),
        statedTotal: optionalAmount(draft.statedTotal),
        notes: String(draft.notes || '').trim(),
        source: draft.source || 'manual',
        imageUrl: draft.imageParts[0]?.dataUrl || draft.imageUrl || '',
        imageBytes: draft.imageParts.reduce((s, p) => s + (p.bytes || 0), 0) || draft.imageBytes || 0,
        imagePartsCount: draft.imageParts.length || (draft.imageUrl ? 1 : 0),
        extraImages: draft.imageParts.slice(1).map((p) => p.dataUrl),
        items: cleanItems,
      };

      const audit = auditInvoice(preRecord, existingInvoices, settings);
      const finalRecord = { ...preRecord, audit };

      saving = true;
      rerender(root.querySelector('#scan-root'));
      const scanRootEl = root.querySelector('#scan-root');
      try {
        await onSave?.(finalRecord);
      } catch (err) {
        // Draft is untouched; tell the user in Arabic and let them retry.
        showToast(err?.message || 'تعذر حفظ الفاتورة. أعد المحاولة.', 'danger', 4600);
      } finally {
        saving = false;
        // Only rerender if this scan view is still on screen (on success
        // main.js navigates away and this element is disconnected).
        if (scanRootEl?.isConnected) rerender(scanRootEl);
      }
    });

    return () => {
      closeAllAc(root);
      closeFloatingPopover(root);
    };
  }

  return {
    html: buildHtml(),
    bind,
  };
}
