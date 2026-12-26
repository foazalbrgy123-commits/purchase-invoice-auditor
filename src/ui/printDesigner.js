// «تصميم وإعدادات الطباعة» — Professional Sticky Live Preview & Print Template Designer
import { icon } from '../core/icons.js';
import { buildSalesReceiptHtml, buildThermalReceiptHtml } from '../core/printer.js';
import {
  DEFAULT_THERMAL_SETTINGS,
  THERMAL_FONT_FAMILIES,
  buildSampleSalesReceipt,
  buildSampleThermalInvoice,
  compressLogoToBase64,
  getThermalMetrics,
  getThermalSettings,
  resetThermalSettings,
  trySaveThermalSettings,
} from '../core/thermalSettings.js';
import { escapeHtml } from '../core/utils.js';
import { handleThermalBluetoothPrint, showToast } from './modals.js';

const TEMPLATE_LABELS = {
  classic: 'كلاسيكي',
  compact: 'مضغوط',
  dashed: 'خطوط متقطعة',
};

const PAPER_LABELS = {
  '80': '80mm',
  '58': '58mm',
  a4: 'A4',
};

function renderStepperRow({ id, label, value, displayValue, hint = '', min, max, step = 1 }) {
  return `
    <div class="pd-stepper-row">
      <div class="pd-stepper-meta">
        <div class="pd-stepper-label">${escapeHtml(label)}</div>
        ${hint ? `<div class="text-xs text-muted">${escapeHtml(hint)}</div>` : ''}
      </div>
      <div class="pd-stepper" data-stepper="${id}" data-min="${min}" data-max="${max}" data-step="${step}">
        <button type="button" class="pd-step-btn" data-step-dir="-1" aria-label="تقليل ${escapeHtml(label)}">−</button>
        <span class="pd-step-val num" data-step-val="${id}">${escapeHtml(displayValue ?? String(value))}</span>
        <button type="button" class="pd-step-btn" data-step-dir="1" aria-label="زيادة ${escapeHtml(label)}">+</button>
      </div>
    </div>
  `;
}

function renderSwitchInput(id, checked, ariaLabel) {
  return `
    <label class="switch" aria-label="${escapeHtml(ariaLabel)}">
      <input type="checkbox" id="${id}" ${checked ? 'checked' : ''} />
      <span class="switch-track"></span>
    </label>
  `;
}

export function renderPrintDesignerView({
  settings = {},
  sampleInvoice = null,
  sampleSale = null,
  onBack,
  onSaved,
}) {
  const initialDraft = getThermalSettings();
  const initialTab = 'sales'; // 'sales' | 'audit'

  const html = `
    <div class="pd-root view-enter" id="print-designer-root">
      <!-- Top Screen Header -->
      <div class="pd-topbar">
        <button type="button" class="btn btn-secondary btn-sm pd-back-btn" id="btn-pd-back">
          ${icon('arrowRight')} <span>الإعدادات</span>
        </button>
        <div class="pd-topbar-title">
          <h2 class="section-title" style="font-size:1.02rem;margin:0;">تصميم وإعدادات الطباعة</h2>
          <span class="text-xs text-muted" id="pd-dirty-status">متطابق مع الإعدادات المحفوظة</span>
        </div>
      </div>

      <!-- 1. Sticky Live Preview Stage -->
      <section class="pd-sticky-preview" aria-label="المعاينة الحية المثبتة">
        <div class="pd-preview-tabs segmented segmented-2" role="tablist" aria-label="نوع الفاتورة للمعاينة">
          <button
            type="button"
            role="tab"
            class="seg-btn active"
            data-pd-tab="sales"
            aria-selected="true"
          >فاتورة المبيعات</button>
          <button
            type="button"
            role="tab"
            class="seg-btn"
            data-pd-tab="audit"
            aria-selected="false"
          >سند مدقق المشتريات</button>
        </div>

        <div class="pd-preview-stage" id="pd-preview-stage">
          <div class="pd-preview-canvas-wrap" id="pd-preview-scale-box">
            <div class="pd-preview-paper" id="pd-preview-paper"></div>
          </div>
        </div>

        <div class="pd-preview-meta-bar">
          <span class="pd-preview-meta-pill" id="pd-preview-meta-pill" dir="ltr">80mm • كلاسيكي • Cairo</span>
          <span class="text-xs text-muted">تحديث فوري</span>
        </div>

        <div class="pd-action-bar">
          <button type="button" class="btn btn-primary btn-sm pd-act-save" id="btn-pd-save">
            ${icon('checkCircle')} <span>حفظ الإعدادات</span>
          </button>
          <button type="button" class="btn btn-soft btn-sm pd-act-print" id="btn-pd-test-print">
            ${icon('printer')} <span>تجربة طباعة</span>
          </button>
          <button type="button" class="btn btn-secondary btn-sm pd-act-reset" id="btn-pd-reset">
            ${icon('refresh')} <span>استعادة الافتراضي</span>
          </button>
        </div>
      </section>

      <!-- 2. Four Scrollable Collapsible Sections -->
      <div class="pd-sections">
        <!-- أ) الورق والقالب الحراري -->
        <details class="card pd-accordion" open>
          <summary class="pd-accordion-head">
            <span class="pd-acc-title">${icon('receipt')} <span>أ) الورق والقالب الحراري</span></span>
            <span class="pd-acc-badge" id="pd-badge-paper">${PAPER_LABELS[initialDraft.paperSize]} • ${TEMPLATE_LABELS[initialDraft.templateStyle]}</span>
            <span class="pd-acc-chevron">${icon('chevronDown')}</span>
          </summary>
          <div class="pd-accordion-body stack-sm">
            <div class="field">
              <label>مقاس الورق</label>
              <div class="segmented segmented-3" role="radiogroup" aria-label="مقاس الورق">
                <button type="button" class="seg-btn ${initialDraft.paperSize === '80' ? 'active' : ''}" data-pd-paper="80" aria-pressed="${initialDraft.paperSize === '80'}">رول 80 مم</button>
                <button type="button" class="seg-btn ${initialDraft.paperSize === '58' ? 'active' : ''}" data-pd-paper="58" aria-pressed="${initialDraft.paperSize === '58'}">رول 58 مم</button>
                <button type="button" class="seg-btn ${initialDraft.paperSize === 'a4' ? 'active' : ''}" data-pd-paper="a4" aria-pressed="${initialDraft.paperSize === 'a4'}">A4</button>
              </div>
              <span class="text-xs text-muted" id="pd-paper-hint">رول 80 مم — عرض الطباعة الفعلي 576px (72mm)</span>
            </div>

            <div class="field">
              <label>قالب البكرة</label>
              <div class="segmented segmented-3" role="radiogroup" aria-label="قالب البكرة">
                <button type="button" class="seg-btn ${initialDraft.templateStyle === 'classic' ? 'active' : ''}" data-pd-template="classic" aria-pressed="${initialDraft.templateStyle === 'classic'}">كلاسيكي</button>
                <button type="button" class="seg-btn ${initialDraft.templateStyle === 'compact' ? 'active' : ''}" data-pd-template="compact" aria-pressed="${initialDraft.templateStyle === 'compact'}">مضغوط</button>
                <button type="button" class="seg-btn ${initialDraft.templateStyle === 'dashed' ? 'active' : ''}" data-pd-template="dashed" aria-pressed="${initialDraft.templateStyle === 'dashed'}">خطوط متقطعة</button>
              </div>
            </div>

            <div class="field">
              <label>شكل الجدول والإطارات</label>
              <div class="segmented segmented-2" role="radiogroup" aria-label="شكل الجدول والإطارات">
                <button type="button" class="seg-btn ${initialDraft.borderStyle === 'sharp' ? 'active' : ''}" data-pd-border="sharp" aria-pressed="${initialDraft.borderStyle === 'sharp'}">حواف حادة</button>
                <button type="button" class="seg-btn ${initialDraft.borderStyle === 'rounded' ? 'active' : ''}" data-pd-border="rounded" aria-pressed="${initialDraft.borderStyle === 'rounded'}">حواف ناعمة</button>
              </div>
            </div>

            <div class="divider"></div>

            ${renderStepperRow({
              id: 'rowSpacing',
              label: 'المسافة بين صفوف الجدول',
              hint: 'حشوة رأسية لكل بند',
              value: initialDraft.rowSpacing,
              displayValue: `${initialDraft.rowSpacing}px`,
              min: 2,
              max: 18,
              step: 1,
            })}

            ${renderStepperRow({
              id: 'headerSpacing',
              label: 'المسافة أسفل الرأس',
              hint: 'الفراغ بين الترويسة وبيانات الفاتورة',
              value: initialDraft.headerSpacing,
              displayValue: `${initialDraft.headerSpacing}px`,
              min: 2,
              max: 24,
              step: 1,
            })}
          </div>
        </details>

        <!-- ب) الرأس والشعار -->
        <details class="card pd-accordion">
          <summary class="pd-accordion-head">
            <span class="pd-acc-title">${icon('store')} <span>ب) الرأس والشعار</span></span>
            <span class="pd-acc-badge" id="pd-badge-header">${initialDraft.logoBase64 ? 'مع شعار' : 'بدون شعار'}</span>
            <span class="pd-acc-chevron">${icon('chevronDown')}</span>
          </summary>
          <div class="pd-accordion-body stack-sm">
            <div class="pd-logo-box">
              <div class="pd-logo-thumb-wrap" id="pd-logo-thumb-wrap">
                ${
                  initialDraft.logoBase64
                    ? `<img src="${initialDraft.logoBase64}" alt="شعار المحل" class="pd-logo-thumb" />`
                    : `<span class="text-xs text-muted">${icon('image')}<span>لا يوجد شعار</span></span>`
                }
              </div>
              <div class="stack-sm flex-1" style="min-width:0;">
                <div class="row" style="gap:6px;flex-wrap:wrap;">
                  <label class="btn btn-soft btn-sm" style="cursor:pointer;">
                    ${icon('upload')} <span>رفع شعار</span>
                    <input type="file" id="pd-logo-input" accept="image/*" hidden />
                  </label>
                  <button
                    type="button"
                    class="btn btn-danger btn-sm"
                    id="btn-pd-logo-remove"
                    ${initialDraft.logoBase64 ? '' : 'hidden'}
                  >
                    ${icon('trash')} <span>حذف الشعار</span>
                  </button>
                </div>
                <span class="text-xs text-muted">يُحفظ محلياً بصيغة Base64 ويُحوّل تلقائياً للأبيض والأسود عند الطباعة.</span>
              </div>
            </div>

            <div class="field">
              <label>موضع الشعار</label>
              <div class="segmented segmented-2" role="radiogroup" aria-label="موضع الشعار">
                <button type="button" class="seg-btn ${initialDraft.logoPosition === 'top' ? 'active' : ''}" data-pd-logopos="top" aria-pressed="${initialDraft.logoPosition === 'top'}">أعلى الوسط</button>
                <button type="button" class="seg-btn ${initialDraft.logoPosition === 'side' ? 'active' : ''}" data-pd-logopos="side" aria-pressed="${initialDraft.logoPosition === 'side'}">بجانب البيانات</button>
              </div>
            </div>

            <div class="divider"></div>

            <!-- اسم المحل -->
            <div class="pd-field-toggle">
              <div class="row-between">
                <label for="pd-shop-name" class="fw-semi text-sm">اسم المحل</label>
                ${renderSwitchInput('pd-show-shop', initialDraft.showShopName, 'إظهار اسم المحل')}
              </div>
              <input type="text" id="pd-shop-name" class="input" dir="rtl" value="${escapeHtml(initialDraft.shopName)}" placeholder="تموينات التعاون للمواد الغذائية والبهارات" />
            </div>

            <!-- العنوان -->
            <div class="pd-field-toggle">
              <div class="row-between">
                <label for="pd-address" class="fw-semi text-sm">العنوان</label>
                ${renderSwitchInput('pd-show-address', initialDraft.showAddress, 'إظهار العنوان')}
              </div>
              <input type="text" id="pd-address" class="input" dir="rtl" value="${escapeHtml(initialDraft.address)}" placeholder="صنعاء – جولة مصعب – شارع فلسطين" />
            </div>

            <!-- أرقام التواصل -->
            <div class="pd-field-toggle">
              <div class="row-between">
                <label for="pd-phones" class="fw-semi text-sm">أرقام التواصل</label>
                ${renderSwitchInput('pd-show-phones', initialDraft.showPhones, 'إظهار أرقام التواصل')}
              </div>
              <input type="text" id="pd-phones" class="input" dir="ltr" style="text-align:left;" value="${escapeHtml(initialDraft.phones)}" placeholder="772258489 - 771805942" />
            </div>
          </div>
        </details>

        <!-- ج) الخطوط والمقاسات -->
        <details class="card pd-accordion">
          <summary class="pd-accordion-head">
            <span class="pd-acc-title">${icon('edit')} <span>ج) الخطوط والمقاسات</span></span>
            <span class="pd-acc-badge" id="pd-badge-font">${escapeHtml(initialDraft.fontFamily)} • ${initialDraft.fontSize}px</span>
            <span class="pd-acc-chevron">${icon('chevronDown')}</span>
          </summary>
          <div class="pd-accordion-body stack-sm">
            <div class="field">
              <label for="pd-font-family">نوع الخط العربي</label>
              <select id="pd-font-family" class="select">
                ${THERMAL_FONT_FAMILIES.map(
                  (f) => `<option value="${f}" ${initialDraft.fontFamily === f ? 'selected' : ''}>${f}</option>`
                ).join('')}
              </select>
            </div>

            <div class="field">
              <label>سماكة الخط</label>
              <div class="segmented segmented-2" role="radiogroup" aria-label="سماكة الخط">
                <button type="button" class="seg-btn ${initialDraft.fontWeight === 600 ? 'active' : ''}" data-pd-weight="600" aria-pressed="${initialDraft.fontWeight === 600}">متوسط (600)</button>
                <button type="button" class="seg-btn ${initialDraft.fontWeight === 800 ? 'active' : ''}" data-pd-weight="800" aria-pressed="${initialDraft.fontWeight === 800}">عريض (800)</button>
              </div>
            </div>

            <div class="divider"></div>

            ${renderStepperRow({
              id: 'brandFontSize',
              label: 'حجم خط اسم المحل',
              value: initialDraft.brandFontSize,
              displayValue: `${initialDraft.brandFontSize}px`,
              min: 16,
              max: 36,
              step: 1,
            })}

            ${renderStepperRow({
              id: 'fontSize',
              label: 'حجم خط جدول الأصناف',
              hint: 'الافتراضي 20px (يتناسب العنوان والتذييل تلقائياً)',
              value: initialDraft.fontSize,
              displayValue: `${initialDraft.fontSize}px`,
              min: 14,
              max: 28,
              step: 1,
            })}

            ${renderStepperRow({
              id: 'lineHeight',
              label: 'تباعد الأسطر',
              value: initialDraft.lineHeight,
              displayValue: initialDraft.lineHeight.toFixed(2),
              min: 1.15,
              max: 2.0,
              step: 0.05,
            })}
          </div>
        </details>

        <!-- د) عرض البيانات والتذييل -->
        <details class="card pd-accordion">
          <summary class="pd-accordion-head">
            <span class="pd-acc-title">${icon('fileText')} <span>د) عرض البيانات والتذييل</span></span>
            <span class="pd-acc-badge" id="pd-badge-footer">${initialDraft.showSignature ? 'مع توقيع' : 'مختصر'}</span>
            <span class="pd-acc-chevron">${icon('chevronDown')}</span>
          </summary>
          <div class="pd-accordion-body stack-sm">
            <div class="toggle-row">
              <div class="toggle-info">
                <div class="toggle-title">إظهار الوقت</div>
                <div class="toggle-desc">طباعة ساعة ودقيقة الإصدار أسفل الفاتورة</div>
              </div>
              ${renderSwitchInput('pd-show-time', initialDraft.showTime, 'إظهار الوقت')}
            </div>

            <div class="toggle-row">
              <div class="toggle-info">
                <div class="toggle-title">إظهار التاريخ</div>
                <div class="toggle-desc">إظهار تاريخ الفاتورة وتاريخ الطباعة</div>
              </div>
              ${renderSwitchInput('pd-show-date', initialDraft.showDate, 'إظهار التاريخ')}
            </div>

            <div class="toggle-row">
              <div class="toggle-info">
                <div class="toggle-title">إظهار خانة التوقيع</div>
                <div class="toggle-desc">صندوق «توقيع المستلم / الختم» أسفل الإجماليات</div>
              </div>
              ${renderSwitchInput('pd-show-signature', initialDraft.showSignature, 'إظهار خانة التوقيع')}
            </div>

            <div class="divider"></div>

            <div class="field">
              <label for="pd-footer-note">ملاحظة أسفل الفاتورة</label>
              <textarea
                id="pd-footer-note"
                class="textarea"
                rows="2"
                dir="rtl"
                placeholder="شكراً لتسوقكم من تموينات التعاون"
              >${escapeHtml(initialDraft.footerNote)}</textarea>
            </div>
          </div>
        </details>
      </div>
    </div>
  `;

  return {
    html,
    bind(root) {
      let draft = getThermalSettings();
      let savedSnapshot = JSON.stringify(draft);
      let activeTab = initialTab; // 'sales' | 'audit'
      const previewInvoice = sampleInvoice || buildSampleThermalInvoice(settings);
      const previewSale = sampleSale || buildSampleSalesReceipt(settings);

      const stageEl = root.querySelector('#pd-preview-stage');
      const scaleBoxEl = root.querySelector('#pd-preview-scale-box');
      const paperEl = root.querySelector('#pd-preview-paper');

      const isDirty = () => JSON.stringify(draft) !== savedSnapshot;

      const updatePreviewScale = () => {
        if (!stageEl || !scaleBoxEl || !paperEl) return;
        const m = getThermalMetrics(draft);
        const rawWidth = m.widthPx;
        const availWidth = Math.max(180, stageEl.clientWidth - 20);
        // Scale down naturally to fit the sticky preview viewport cleanly; keep 58mm noticeably narrower than 80mm/A4
        const maxScale = m.is58 ? Math.min(0.68, availWidth / rawWidth) : availWidth / rawWidth;
        const scale = Math.max(0.28, Math.min(1, maxScale));

        paperEl.style.width = `${rawWidth}px`;
        paperEl.style.transform = `scale(${scale})`;
        paperEl.style.transformOrigin = 'top center';

        // Measure actual unscaled height so the scaled box fits snugly with zero dead space
        const rawHeight = paperEl.scrollHeight || paperEl.offsetHeight || 200;
        scaleBoxEl.style.width = `${Math.round(rawWidth * scale)}px`;
        scaleBoxEl.style.height = `${Math.round(rawHeight * scale)}px`;
      };

      const renderLivePreview = () => {
        if (!paperEl) return;
        const m = getThermalMetrics(draft);
        const receiptHtml =
          activeTab === 'sales'
            ? buildSalesReceiptHtml(previewSale, settings, draft)
            : buildThermalReceiptHtml(previewInvoice, settings, draft);
        paperEl.innerHTML = receiptHtml;

        const metaPill = root.querySelector('#pd-preview-meta-pill');
        if (metaPill) {
          metaPill.textContent = `${PAPER_LABELS[m.prefs.paperSize]} • ${TEMPLATE_LABELS[m.prefs.templateStyle]} • ${m.fontFamily}`;
        }

        // Measure cleanly right after DOM layout
        requestAnimationFrame(() => updatePreviewScale());
      };

      const syncBadgesAndControls = () => {
        const dirtyEl = root.querySelector('#pd-dirty-status');
        if (dirtyEl) {
          const dirty = isDirty();
          dirtyEl.textContent = dirty ? 'لديك تعديلات غير محفوظة' : 'متطابق مع الإعدادات المحفوظة';
          dirtyEl.style.color = dirty ? '#ea580c' : '';
          dirtyEl.style.fontWeight = dirty ? '700' : '';
        }

        const paperHint = root.querySelector('#pd-paper-hint');
        if (paperHint) {
          paperHint.textContent =
            draft.paperSize === '58'
              ? 'رول 58 مم — عرض الطباعة الفعلي 384px (48mm)'
              : draft.paperSize === 'a4'
                ? 'مقاس A4 — عرض المستند 794px (210mm) للتصدير كـ PDF'
                : 'رول 80 مم — عرض الطباعة الفعلي 576px (72mm)';
        }

        const bPaper = root.querySelector('#pd-badge-paper');
        if (bPaper) bPaper.textContent = `${PAPER_LABELS[draft.paperSize]} • ${TEMPLATE_LABELS[draft.templateStyle]}`;
        const bHeader = root.querySelector('#pd-badge-header');
        if (bHeader) bHeader.textContent = draft.logoBase64 ? 'مع شعار' : 'بدون شعار';
        const bFont = root.querySelector('#pd-badge-font');
        if (bFont) bFont.textContent = `${draft.fontFamily} • ${draft.fontSize}px`;
        const bFooter = root.querySelector('#pd-badge-footer');
        if (bFooter) bFooter.textContent = draft.showSignature ? 'مع توقيع' : 'مختصر';

        // Segmented groups
        const syncGroup = (attr, value) => {
          root.querySelectorAll(`[data-${attr}]`).forEach((b) => {
            const key = attr.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            const active = String(b.dataset[key]) === String(value);
            b.classList.toggle('active', active);
            b.setAttribute('aria-pressed', String(active));
          });
        };
        syncGroup('pd-paper', draft.paperSize);
        syncGroup('pd-template', draft.templateStyle);
        syncGroup('pd-border', draft.borderStyle);
        syncGroup('pd-logopos', draft.logoPosition);
        syncGroup('pd-weight', draft.fontWeight);

        // Steppers
        const setVal = (id, text) => {
          const el = root.querySelector(`[data-step-val="${id}"]`);
          if (el) el.textContent = text;
        };
        setVal('rowSpacing', `${draft.rowSpacing}px`);
        setVal('headerSpacing', `${draft.headerSpacing}px`);
        setVal('brandFontSize', `${draft.brandFontSize}px`);
        setVal('fontSize', `${draft.fontSize}px`);
        setVal('lineHeight', Number(draft.lineHeight).toFixed(2));

        // Logo thumbnail & remove button
        const thumbWrap = root.querySelector('#pd-logo-thumb-wrap');
        const removeBtn = root.querySelector('#btn-pd-logo-remove');
        if (thumbWrap) {
          thumbWrap.innerHTML = draft.logoBase64
            ? `<img src="${draft.logoBase64}" alt="شعار المحل" class="pd-logo-thumb" />`
            : `<span class="text-xs text-muted">${icon('image')}<span>لا يوجد شعار</span></span>`;
        }
        if (removeBtn) removeBtn.hidden = !draft.logoBase64;
      };

      const syncAllInputsFromDraft = () => {
        const setInput = (sel, val) => {
          const el = root.querySelector(sel);
          if (el) el.value = val;
        };
        const setCheck = (sel, val) => {
          const el = root.querySelector(sel);
          if (el) el.checked = Boolean(val);
        };
        setInput('#pd-shop-name', draft.shopName);
        setCheck('#pd-show-shop', draft.showShopName);
        setInput('#pd-address', draft.address);
        setCheck('#pd-show-address', draft.showAddress);
        setInput('#pd-phones', draft.phones);
        setCheck('#pd-show-phones', draft.showPhones);
        setInput('#pd-font-family', draft.fontFamily);
        setCheck('#pd-show-time', draft.showTime);
        setCheck('#pd-show-date', draft.showDate);
        setCheck('#pd-show-signature', draft.showSignature);
        setInput('#pd-footer-note', draft.footerNote);
      };

      const updateDraft = (patch, { skipPreview = false } = {}) => {
        draft = { ...draft, ...patch };
        syncBadgesAndControls();
        if (!skipPreview) renderLivePreview();
      };

      // Back button
      root.querySelector('#btn-pd-back')?.addEventListener('click', () => {
        if (isDirty()) {
          const ok = confirm('لديك تعديلات غير محفوظة على تصميم الطباعة. هل تريد المغادرة دون حفظ؟');
          if (!ok) return;
        }
        onBack?.();
      });

      // Preview tabs
      root.querySelectorAll('[data-pd-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          activeTab = btn.dataset.pdTab === 'audit' ? 'audit' : 'sales';
          root.querySelectorAll('[data-pd-tab]').forEach((b) => {
            const active = b.dataset.pdTab === activeTab;
            b.classList.toggle('active', active);
            b.setAttribute('aria-selected', String(active));
          });
          renderLivePreview();
        });
      });

      // Action bar: Save / Test Print / Reset
      root.querySelector('#btn-pd-save')?.addEventListener('click', () => {
        const res = trySaveThermalSettings(draft, { replace: true });
        if (res.ok) {
          draft = res.settings;
          savedSnapshot = JSON.stringify(draft);
          syncBadgesAndControls();
          renderLivePreview();
          showToast('تم حفظ تصميم وإعدادات الطباعة بنجاح', 'ok');
          onSaved?.(draft);
        } else {
          showToast('تعذر الحفظ — ربما حجم الشعار تجاوز سعة التخزين المحلي، جرّب شعاراً أصغر.', 'danger', 4000);
        }
      });

      root.querySelector('#btn-pd-test-print')?.addEventListener('click', () => {
        const isSales = activeTab === 'sales';
        const target = isSales ? previewSale : previewInvoice;
        handleThermalBluetoothPrint(target, settings, {
          thermalSettings: draft,
          htmlBuilder: isSales ? buildSalesReceiptHtml : buildThermalReceiptHtml,
          filename: isSales ? 'test-sales-receipt.pdf' : 'test-audit-receipt.pdf',
          pdfTitle: isSales ? 'تجربة طباعة — فاتورة المبيعات' : 'تجربة طباعة — سند مدقق المشتريات',
        });
      });

      root.querySelector('#btn-pd-reset')?.addEventListener('click', () => {
        if (!confirm('هل تريد استعادة جميع إعدادات تصميم الطباعة إلى القيم الافتراضية؟')) return;
        draft = resetThermalSettings();
        savedSnapshot = JSON.stringify(draft);
        syncAllInputsFromDraft();
        syncBadgesAndControls();
        renderLivePreview();
        showToast(
          `تمت استعادة الافتراضي (${DEFAULT_THERMAL_SETTINGS.paperSize}mm • ${DEFAULT_THERMAL_SETTINGS.fontFamily} • ${DEFAULT_THERMAL_SETTINGS.fontSize}px)`,
          'ok'
        );
        onSaved?.(draft);
      });

      // Section A: Paper & template
      root.querySelectorAll('[data-pd-paper]').forEach((b) => {
        b.addEventListener('click', () => updateDraft({ paperSize: b.dataset.pdPaper }));
      });
      root.querySelectorAll('[data-pd-template]').forEach((b) => {
        b.addEventListener('click', () => updateDraft({ templateStyle: b.dataset.pdTemplate }));
      });
      root.querySelectorAll('[data-pd-border]').forEach((b) => {
        b.addEventListener('click', () => updateDraft({ borderStyle: b.dataset.pdBorder }));
      });

      // Steppers (+ / -)
      root.querySelectorAll('[data-stepper]').forEach((wrap) => {
        const key = wrap.dataset.stepper;
        const min = Number(wrap.dataset.min);
        const max = Number(wrap.dataset.max);
        const step = Number(wrap.dataset.step) || 1;
        wrap.querySelectorAll('[data-step-dir]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const dir = Number(btn.dataset.stepDir) || 1;
            const current = Number(draft[key]) || 0;
            const nextRaw = current + dir * step;
            const clamped = Math.min(max, Math.max(min, nextRaw));
            const value = step < 1 ? Number(clamped.toFixed(2)) : Math.round(clamped);
            updateDraft({ [key]: value });
          });
        });
      });

      // Section B: Logo upload / delete / position + shop/address/phones
      root.querySelector('#pd-logo-input')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const base64 = await compressLogoToBase64(file);
          updateDraft({ logoBase64: base64 });
          showToast('تم تحميل الشعار ومعالجته بالأبيض والأسود — اضغط «حفظ الإعدادات» لتثبيته.', 'ok', 2800);
        } catch (err) {
          showToast(err?.message || 'تعذر تحميل صورة الشعار', 'danger');
        } finally {
          e.target.value = '';
        }
      });
      root.querySelector('#btn-pd-logo-remove')?.addEventListener('click', () => {
        updateDraft({ logoBase64: '' });
        showToast('تمت إزالة الشعار من المعاينة', 'default', 1800);
      });
      root.querySelectorAll('[data-pd-logopos]').forEach((b) => {
        b.addEventListener('click', () => updateDraft({ logoPosition: b.dataset.pdLogopos }));
      });

      root.querySelector('#pd-show-shop')?.addEventListener('change', (e) =>
        updateDraft({ showShopName: e.target.checked })
      );
      root.querySelector('#pd-shop-name')?.addEventListener('input', (e) =>
        updateDraft({ shopName: e.target.value })
      );
      root.querySelector('#pd-show-address')?.addEventListener('change', (e) =>
        updateDraft({ showAddress: e.target.checked })
      );
      root.querySelector('#pd-address')?.addEventListener('input', (e) =>
        updateDraft({ address: e.target.value })
      );
      root.querySelector('#pd-show-phones')?.addEventListener('change', (e) =>
        updateDraft({ showPhones: e.target.checked })
      );
      root.querySelector('#pd-phones')?.addEventListener('input', (e) =>
        updateDraft({ phones: e.target.value })
      );

      // Section C: Typography
      root.querySelector('#pd-font-family')?.addEventListener('change', (e) =>
        updateDraft({ fontFamily: e.target.value })
      );
      root.querySelectorAll('[data-pd-weight]').forEach((b) => {
        b.addEventListener('click', () => updateDraft({ fontWeight: Number(b.dataset.pdWeight) }));
      });

      // Section D: Data visibility & footer
      root.querySelector('#pd-show-time')?.addEventListener('change', (e) =>
        updateDraft({ showTime: e.target.checked })
      );
      root.querySelector('#pd-show-date')?.addEventListener('change', (e) =>
        updateDraft({ showDate: e.target.checked })
      );
      root.querySelector('#pd-show-signature')?.addEventListener('change', (e) =>
        updateDraft({ showSignature: e.target.checked })
      );
      root.querySelector('#pd-footer-note')?.addEventListener('input', (e) =>
        updateDraft({ footerNote: e.target.value })
      );

      // Keep scale responsive on viewport resize/orientation change
      const onResize = () => updatePreviewScale();
      window.addEventListener('resize', onResize);

      // Initial render of live preview
      syncBadgesAndControls();
      renderLivePreview();

      // Re-scale once webfont finishes loading so height is exact
      if (document.fonts?.ready) {
        document.fonts.ready.then(() => updatePreviewScale()).catch(() => {});
      }

      return () => window.removeEventListener('resize', onResize);
    },
  };
}
