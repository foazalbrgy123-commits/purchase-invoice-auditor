// «تصميم المستندات والمعاينة» — Complete Document Designer with Sticky Live Preview, Image/PDF tabs, Fixed Bottom Bar & 6 Accordions
import { ensureAllDocFontsLoaded } from '../core/fontLoader.js';
import { icon } from '../core/icons.js';
import { buildSalesReceiptHtml, buildThermalReceiptHtml } from '../core/printer.js';
import {
  DEFAULT_THERMAL_SETTINGS,
  DOC_FONT_OPTIONS,
  buildSampleSalesReceipt,
  buildSampleThermalInvoice,
  compressLogoToBase64,
  getDocFontMeta,
  getThermalMetrics,
  getThermalSettings,
  resetThermalSettings,
  trySaveThermalSettings,
} from '../core/thermalSettings.js';
import { escapeHtml } from '../core/utils.js';
import { handleThermalBluetoothPrint, openThermalPdfModal, showToast } from './modals.js';

const ROLL_TEMPLATE_CHOICES = [
  { id: 'classic', label: 'كلاسيكي' },
  { id: 'compact', label: 'مضغوط' },
  { id: 'receipt', label: 'إيصال (خطوط متقطعة)' },
];

const CELL_SHAPE_CHOICES = [
  { id: 'sharp', label: 'حادة' },
  { id: 'rounded', label: 'حواف ناعمة' },
  { id: 'separated', label: 'منفصلة' },
  { id: 'separated-rounded', label: 'منفصلة بحواف ناعمة' },
];

const DOC_LAYOUT_CHOICES = [
  { id: 'classic', label: 'كلاسيكي' },
  { id: 'cards', label: 'بطاقات' },
  { id: 'bar', label: 'شريط' },
  { id: 'formal', label: 'رسمي' },
  { id: 'two-col', label: 'عمودان' },
  { id: 'simple', label: 'بسيط' },
];

const PAGE_FRAME_CHOICES = [
  { id: 'none', label: 'بلا' },
  { id: 'line', label: 'خط' },
  { id: 'double', label: 'مزدوج' },
  { id: 'dashed', label: 'متقطع' },
  { id: 'dotted', label: 'منقط' },
  { id: 'rounded', label: 'بحواف ناعمة' },
];

const HEADER_MODEL_CHOICES = [
  { id: 'logo-side', label: 'الشعار بجانب البيانات' },
  { id: 'logo-top', label: 'الشعار أعلى البيانات بالوسط' },
  { id: 'data-only', label: 'بيانات فقط بالوسط' },
  { id: 'logo-only', label: 'الشعار فقط' },
  { id: 'logo-right', label: 'الشعار يميناً والبيانات يساراً' },
  { id: 'logo-left', label: 'الشعار يساراً والبيانات يميناً' },
  { id: 'logo-bottom', label: 'البيانات بالوسط والشعار تحتها' },
];

function formatDecimal(val, decimals = 1) {
  const n = Number(val);
  if (!Number.isFinite(n)) return (0).toFixed(decimals);
  return decimals === 0 ? String(Math.round(n)) : n.toFixed(decimals);
}

function renderChips(attr, choices, currentVal, colsClass = 'pd-chips-wrap') {
  return `
    <div class="${colsClass}" role="radiogroup">
      ${choices
        .map((c) => {
          const active = String(c.id) === String(currentVal);
          return `<button type="button" class="pd-chip ${active ? 'active' : ''}" data-${attr}="${c.id}" aria-pressed="${active}">${escapeHtml(c.label)}</button>`;
        })
        .join('')}
    </div>
  `;
}

function renderStepperRow({ id, label, value, decimals = 1, min, max, step = 0.5, hint = '' }) {
  return `
    <div class="pd-stepper-row">
      <div class="pd-stepper-meta">
        <div class="pd-stepper-label">${escapeHtml(label)}</div>
        ${hint ? `<div class="text-xs text-muted">${escapeHtml(hint)}</div>` : ''}
      </div>
      <div class="pd-stepper" data-stepper="${id}" data-min="${min}" data-max="${max}" data-step="${step}" data-decimals="${decimals}">
        <button type="button" class="pd-step-btn" data-step-dir="-1" aria-label="تقليل ${escapeHtml(label)}">−</button>
        <span class="pd-step-val num" data-step-val="${id}">${formatDecimal(value, decimals)}</span>
        <button type="button" class="pd-step-btn" data-step-dir="1" aria-label="زيادة ${escapeHtml(label)}">+</button>
      </div>
    </div>
  `;
}

function renderToggleRow({ id, label, checked, desc = '' }) {
  return `
    <div class="toggle-row pd-toggle-row">
      <div class="toggle-info">
        <div class="toggle-title">${escapeHtml(label)}</div>
        ${desc ? `<div class="toggle-desc">${escapeHtml(desc)}</div>` : ''}
      </div>
      <label class="switch" aria-label="${escapeHtml(label)}">
        <input type="checkbox" id="${id}" ${checked ? 'checked' : ''} />
        <span class="switch-track"></span>
      </label>
    </div>
  `;
}

function renderFontOptions(selectedId) {
  return DOC_FONT_OPTIONS.map(
    (f) => `<option value="${f.id}" ${f.id === selectedId ? 'selected' : ''}>${escapeHtml(f.label)}</option>`
  ).join('');
}

export function renderPrintDesignerView({
  settings = {},
  sampleInvoice = null,
  sampleSale = null,
  onBack,
  onSaved,
}) {
  const initialDraft = getThermalSettings();

  const html = `
    <div class="pd-root pd-has-fixed-bar view-enter" id="print-designer-root">
      <!-- Top Bar -->
      <div class="pd-topbar">
        <button type="button" class="btn btn-soft pd-back-btn pd-exit-btn" id="btn-pd-top-back" aria-label="خروج من مصمم المستندات والعودة للإعدادات">
          ${icon('arrowRight')} <span>خروج للإعدادات</span>
        </button>
        <div class="pd-topbar-title">
          <h2 class="section-title" style="font-size:1.02rem;margin:0;">تصميم المستندات والمعاينة</h2>
          <span class="text-xs text-muted" id="pd-dirty-status">متطابق مع الإعدادات المحفوظة</span>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-pd-reset-top" title="استعادة الافتراضي" style="padding-inline:8px;">
          ${icon('refresh')}
        </button>
      </div>

      <!-- Sticky Live Preview -->
      <section class="pd-sticky-preview" aria-label="المعاينة الحية المثبتة">
        <div class="pd-preview-stage" id="pd-preview-stage">
          <div class="pd-preview-canvas-wrap" id="pd-preview-scale-box">
            <div class="pd-preview-paper" id="pd-preview-paper"></div>
          </div>
        </div>

        <div class="pd-preview-meta-bar">
          <span class="pd-preview-meta-pill" id="pd-preview-meta-pill" dir="ltr">576px • كلاسيكي • خط رقم 1</span>
          <span class="text-xs text-muted" id="pd-preview-mode-hint">معاينة صورة حرارية (B&amp;W)</span>
        </div>

        <!-- Tabs underneath preview: Doc Type + View Mode (صورة | PDF) -->
        <div class="pd-tabs-row">
          <div class="segmented segmented-2 flex-1" role="tablist" aria-label="نوع المستند">
            <button type="button" role="tab" class="seg-btn active" data-pd-tab="sales" aria-selected="true">فاتورة المبيعات</button>
            <button type="button" role="tab" class="seg-btn" data-pd-tab="audit" aria-selected="false">سند مدقق المشتريات</button>
          </div>
          <div class="segmented segmented-2 pd-mode-switch" role="tablist" aria-label="وضع العرض">
            <button type="button" role="tab" class="seg-btn active" data-pd-viewmode="image" aria-selected="true">صورة</button>
            <button type="button" role="tab" class="seg-btn" data-pd-viewmode="pdf" aria-selected="false">PDF</button>
          </div>
        </div>
      </section>

      <!-- Collapsible Accordions (Exact Required Order) -->
      <div class="pd-sections">
        <!-- 2. قسم: الطباعة الحرارية (البكرة) -->
        <details class="card pd-accordion" open>
          <summary class="pd-accordion-head">
            <span class="pd-acc-title">${icon('printer')} <span>الطباعة الحرارية (البكرة)</span></span>
            <span class="pd-acc-badge" id="pd-badge-roll">كلاسيكي • عمودان</span>
            <span class="pd-acc-chevron">${icon('chevronDown')}</span>
          </summary>
          <div class="pd-accordion-body stack-sm">
            <div class="field">
              <label>قالب البكرة</label>
              ${renderChips('pd-template', ROLL_TEMPLATE_CHOICES, initialDraft.templateStyle)}
            </div>

            <div class="field">
              <label>شكل الخلايا</label>
              ${renderChips('pd-cellshape', CELL_SHAPE_CHOICES, initialDraft.cellShape)}
            </div>

            ${renderStepperRow({ id: 'cellGap', label: 'الهامش بين الخلايا', value: initialDraft.cellGap, decimals: 1, min: 0, max: 14, step: 0.5 })}

            <div class="field">
              <label>تخطيط المستند</label>
              ${renderChips('pd-layout', DOC_LAYOUT_CHOICES, initialDraft.docLayout, 'pd-chips-grid-3')}
            </div>

            <div class="field">
              <label>إطار الصفحة</label>
              ${renderChips('pd-frame', PAGE_FRAME_CHOICES, initialDraft.pageFrame, 'pd-chips-grid-3')}
            </div>

            <div class="field">
              <label>نموذج رأس البكرة</label>
              ${renderChips('pd-hdrmodel', HEADER_MODEL_CHOICES, initialDraft.headerModel, 'pd-chips-wrap')}
            </div>

            <div class="divider"></div>

            ${renderStepperRow({ id: 'headerLineHeight', label: 'تباعد أسطر الرأس', value: initialDraft.headerLineHeight, decimals: 1, min: 1.0, max: 2.6, step: 0.1 })}
            ${renderStepperRow({ id: 'nameFontScale', label: 'حجم خط الاسم', value: initialDraft.nameFontScale, decimals: 1, min: 1.0, max: 6.0, step: 0.5 })}
            ${renderStepperRow({ id: 'contactFontScale', label: 'حجم خط العنوان والهاتف', value: initialDraft.contactFontScale, decimals: 1, min: 1.0, max: 6.0, step: 0.5 })}

            <div class="divider"></div>

            ${renderToggleRow({ id: 'pd-show-address', label: 'إظهار العنوان', checked: initialDraft.showAddress })}
            ${renderToggleRow({ id: 'pd-show-phones', label: 'إظهار الهواتف', checked: initialDraft.showPhones })}
            ${renderToggleRow({ id: 'pd-show-hdr-divider', label: 'خط فاصل تحت الرأس', checked: initialDraft.showHeaderDivider })}

            <div class="divider"></div>

            <div class="text-xs fw-bold text-muted">المسافات</div>
            ${renderStepperRow({ id: 'headerBottomSpace', label: 'المسافة تحت الرأس', value: initialDraft.headerBottomSpace, decimals: 1, min: 0, max: 24, step: 0.5 })}
            ${renderStepperRow({ id: 'rowSpacing', label: 'المسافة بين الصفوف', value: initialDraft.rowSpacing, decimals: 1, min: 0, max: 12, step: 0.5 })}
            ${renderStepperRow({ id: 'signatureSpace', label: 'مساحة التوقيع', value: initialDraft.signatureSpace, decimals: 1, min: 0, max: 40, step: 0.5 })}
            ${renderStepperRow({ id: 'bottomPaperMargin', label: 'هامش أسفل الورقة', value: initialDraft.bottomPaperMargin, decimals: 1, min: 0, max: 40, step: 0.5 })}
          </div>
        </details>

        <!-- 3. قسم: الرأس والشعار -->
        <details class="card pd-accordion">
          <summary class="pd-accordion-head">
            <span class="pd-acc-title">${icon('store')} <span>الرأس والشعار</span></span>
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
                    ${icon('upload')} <span>من المعرض</span>
                    <input type="file" id="pd-logo-input" accept="image/*" hidden />
                  </label>
                  <button
                    type="button"
                    class="btn btn-danger btn-sm"
                    id="btn-pd-logo-remove"
                    ${initialDraft.logoBase64 ? '' : 'hidden'}
                  >
                    ${icon('trash')} <span>حذف</span>
                  </button>
                </div>
                <span class="text-xs text-muted">يُحفظ الشعار محلياً بصيغة Base64 ويُحوّل تلقائياً للأبيض والأسود عند الطباعة.</span>
              </div>
            </div>

            <div class="field">
              <label for="pd-shop-name">الإسم باللغة العربية</label>
              <input type="text" id="pd-shop-name" class="input" dir="rtl" value="${escapeHtml(initialDraft.shopName)}" placeholder="تموينات التعاون للمواد الغذائية والبهارات" />
            </div>

            <div class="field">
              <label for="pd-address">العنوان باللغة العربية</label>
              <input type="text" id="pd-address" class="input" dir="rtl" value="${escapeHtml(initialDraft.address)}" placeholder="العنوان: جولة مصعب هاتف: 772258489" />
            </div>

            <div class="field">
              <label for="pd-phones">أرقام التواصل</label>
              <input type="text" id="pd-phones" class="input" dir="ltr" style="text-align:left;" value="${escapeHtml(initialDraft.phones)}" placeholder="772258489" />
            </div>
          </div>
        </details>

        <!-- 4. قسم: الخطوط -->
        <details class="card pd-accordion">
          <summary class="pd-accordion-head">
            <span class="pd-acc-title">${icon('edit')} <span>الخطوط</span></span>
            <span class="pd-acc-badge" id="pd-badge-font">${escapeHtml(getDocFontMeta(initialDraft.bodyFont).label)}</span>
            <span class="pd-acc-chevron">${icon('chevronDown')}</span>
          </summary>
          <div class="pd-accordion-body stack-sm">
            <div class="field">
              <label for="pd-body-font">خط المتن</label>
              <select id="pd-body-font" class="select">
                ${renderFontOptions(initialDraft.bodyFont)}
              </select>
            </div>

            ${renderStepperRow({ id: 'bodyFontScale', label: 'حجم الخط', value: initialDraft.bodyFontScale, decimals: 1, min: 1.0, max: 5.0, step: 0.5 })}
            ${renderStepperRow({ id: 'lineHeight', label: 'المسافة بين السطور في نصوص وجداول المستند', value: initialDraft.lineHeight, decimals: 1, min: 1.0, max: 2.5, step: 0.1 })}

            <div class="field">
              <label for="pd-header-font">خط الترويسة</label>
              <select id="pd-header-font" class="select">
                ${renderFontOptions(initialDraft.headerFont)}
              </select>
            </div>
          </div>
        </details>

        <!-- 5. قسم: عرض البيانات -->
        <details class="card pd-accordion">
          <summary class="pd-accordion-head">
            <span class="pd-acc-title">${icon('eye')} <span>عرض البيانات</span></span>
            <span class="pd-acc-badge" id="pd-badge-data">صفوف ثابتة: ${initialDraft.fixedHeaderRows}</span>
            <span class="pd-acc-chevron">${icon('chevronDown')}</span>
          </summary>
          <div class="pd-accordion-body stack-sm">
            ${renderToggleRow({ id: 'pd-show-time', label: 'عرض الوقت في الطباعة', checked: initialDraft.showTime })}
            ${renderToggleRow({ id: 'pd-show-print-date', label: 'عرض تاريخ الطباعة', checked: initialDraft.showPrintDate })}
            ${renderToggleRow({ id: 'pd-show-items-stmt', label: 'عرض أصناف الفاتورة في البيان', checked: initialDraft.showItemsInStatement })}
            ${renderToggleRow({ id: 'pd-show-balance', label: 'إضافة الرصيد المتبقي في السند', checked: initialDraft.showBalanceInReceipt })}
            ${renderToggleRow({ id: 'pd-show-total-qty', label: 'عرض إجمالي الكمية في الفاتورة عند الطباعة', checked: initialDraft.showTotalQty })}

            <div class="divider"></div>
            ${renderStepperRow({ id: 'fixedHeaderRows', label: 'عدد الصفوف الثابتة في رأس الفواتير', value: initialDraft.fixedHeaderRows, decimals: 0, min: 1, max: 4, step: 1 })}
          </div>
        </details>

        <!-- 6. قسم: الكلمات الدلالية والنصوص -->
        <details class="card pd-accordion">
          <summary class="pd-accordion-head">
            <span class="pd-acc-title">${icon('fileText')} <span>الكلمات الدلالية والنصوص</span></span>
            <span class="pd-acc-badge">تخصيص المسميات</span>
            <span class="pd-acc-chevron">${icon('chevronDown')}</span>
          </summary>
          <div class="pd-accordion-body stack-sm">
            <div class="form-grid-2">
              <div class="field">
                <label for="pd-lbl-cash">عنوان فاتورة النقد</label>
                <input type="text" id="pd-lbl-cash" class="input" dir="rtl" value="${escapeHtml(initialDraft.labelCashTitle)}" />
              </div>
              <div class="field">
                <label for="pd-lbl-credit">عنوان فاتورة الآجل</label>
                <input type="text" id="pd-lbl-credit" class="input" dir="rtl" value="${escapeHtml(initialDraft.labelCreditTitle)}" />
              </div>
            </div>
            <div class="field">
              <label for="pd-lbl-audit">عنوان سند مدقق المشتريات</label>
              <input type="text" id="pd-lbl-audit" class="input" dir="rtl" value="${escapeHtml(initialDraft.labelAuditTitle)}" />
            </div>
            <div class="form-grid-2">
              <div class="field">
                <label for="pd-lbl-cprefix">بادئة اسم العميل</label>
                <input type="text" id="pd-lbl-cprefix" class="input" dir="rtl" value="${escapeHtml(initialDraft.labelCustomerPrefix)}" />
              </div>
              <div class="field">
                <label for="pd-lbl-csuffix">لاحقة اسم العميل</label>
                <input type="text" id="pd-lbl-csuffix" class="input" dir="rtl" value="${escapeHtml(initialDraft.labelCustomerSuffix)}" />
              </div>
            </div>
            <div class="form-grid-2">
              <div class="field">
                <label for="pd-lbl-balance">مسمى الرصيد</label>
                <input type="text" id="pd-lbl-balance" class="input" dir="rtl" value="${escapeHtml(initialDraft.labelBalance)}" />
              </div>
              <div class="field">
                <label for="pd-lbl-currency">العملة</label>
                <input type="text" id="pd-lbl-currency" class="input" dir="rtl" value="${escapeHtml(initialDraft.labelCurrency)}" />
              </div>
            </div>
          </div>
        </details>

        <!-- 7. قسم: التواقيع والختم والملاحظات -->
        <details class="card pd-accordion">
          <summary class="pd-accordion-head">
            <span class="pd-acc-title">${icon('shield')} <span>التواقيع والختم والملاحظات</span></span>
            <span class="pd-acc-badge" id="pd-badge-sig">${initialDraft.showSignature ? 'مع توقيع' : 'بدون توقيع'}</span>
            <span class="pd-acc-chevron">${icon('chevronDown')}</span>
          </summary>
          <div class="pd-accordion-body stack-sm">
            <div class="field">
              <label for="pd-footer-note">ملاحظة أسفل الفاتورة</label>
              <textarea
                id="pd-footer-note"
                class="textarea"
                rows="2"
                dir="rtl"
                placeholder="البضاعة المباعة لا ترد ولا تستبدل بعد خروجها من المحل."
              >${escapeHtml(initialDraft.footerNote)}</textarea>
            </div>
            ${renderToggleRow({ id: 'pd-show-signature', label: 'إظهار خانة التوقيع والختم', checked: initialDraft.showSignature, desc: 'صندوق التوقيع أسفل الفاتورة (يتأثر بمساحة التوقيع)' })}
          </div>
        </details>
      </div>

      <!-- Fixed Bottom 3-Button Action Bar -->
      <div class="pd-fixed-bottom-bar" role="region" aria-label="إجراءات تصميم المستندات">
        <button type="button" class="btn btn-primary pd-fbb-save" id="btn-pd-save">
          ${icon('checkCircle')} <span>حفظ</span>
        </button>
        <button type="button" class="btn btn-soft pd-fbb-print" id="btn-pd-test-print">
          ${icon('printer')} <span>فتح PDF / تجربة طباعة</span>
        </button>
        <button type="button" class="btn btn-secondary pd-fbb-cancel" id="btn-pd-cancel" aria-label="خروج من مصمم المستندات دون حفظ">
          ${icon('close')} <span>خروج</span>
        </button>
      </div>
    </div>
  `;

  return {
    html,
    bind(root) {
      let draft = getThermalSettings();
      let savedSnapshot = JSON.stringify(draft);
      let activeTab = 'sales'; // 'sales' | 'audit'
      let viewMode = 'image'; // 'image' | 'pdf'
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
        const availWidth = Math.max(180, stageEl.clientWidth - (viewMode === 'pdf' ? 28 : 16));
        const maxScale = m.is58 ? Math.min(0.68, availWidth / rawWidth) : availWidth / rawWidth;
        const scale = Math.max(0.28, Math.min(1, maxScale));

        paperEl.style.width = `${rawWidth}px`;
        paperEl.style.transform = `scale(${scale})`;
        paperEl.style.transformOrigin = 'top center';

        const rawHeight = paperEl.scrollHeight || paperEl.offsetHeight || 200;
        scaleBoxEl.style.width = `${Math.round(rawWidth * scale)}px`;
        scaleBoxEl.style.height = `${Math.round(rawHeight * scale)}px`;
      };

      const renderLivePreview = () => {
        if (!paperEl || !stageEl) return;
        const m = getThermalMetrics(draft);
        stageEl.classList.toggle('is-pdf-mode', viewMode === 'pdf');

        const receiptHtml =
          activeTab === 'sales'
            ? buildSalesReceiptHtml(previewSale, settings, draft)
            : buildThermalReceiptHtml(previewInvoice, settings, draft);
        paperEl.innerHTML = receiptHtml;

        const tplLabel = ROLL_TEMPLATE_CHOICES.find((c) => c.id === draft.templateStyle)?.label || 'كلاسيكي';
        const fontLabel = getDocFontMeta(draft.bodyFont).label;
        const metaPill = root.querySelector('#pd-preview-meta-pill');
        if (metaPill) {
          metaPill.textContent = `${m.widthPx}px • ${tplLabel} • ${fontLabel}`;
        }
        const modeHint = root.querySelector('#pd-preview-mode-hint');
        if (modeHint) {
          modeHint.textContent =
            viewMode === 'pdf'
              ? `معاينة مستند PDF (${m.pageWidthMm}mm)`
              : 'معاينة صورة حرارية (B&W)';
        }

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

        const tplLabel = ROLL_TEMPLATE_CHOICES.find((c) => c.id === draft.templateStyle)?.label || '';
        const layoutLabel = DOC_LAYOUT_CHOICES.find((c) => c.id === draft.docLayout)?.label || '';
        const bRoll = root.querySelector('#pd-badge-roll');
        if (bRoll) bRoll.textContent = `${tplLabel} • ${layoutLabel}`;
        const bHdr = root.querySelector('#pd-badge-header');
        if (bHdr) bHdr.textContent = draft.logoBase64 ? 'مع شعار' : 'بدون شعار';
        const bFont = root.querySelector('#pd-badge-font');
        if (bFont) bFont.textContent = getDocFontMeta(draft.bodyFont).label;
        const bData = root.querySelector('#pd-badge-data');
        if (bData) bData.textContent = `صفوف ثابتة: ${draft.fixedHeaderRows}`;
        const bSig = root.querySelector('#pd-badge-sig');
        if (bSig) bSig.textContent = draft.showSignature ? 'مع توقيع' : 'بدون توقيع';

        const syncChipGroup = (attr, value) => {
          const datasetKey = attr.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          root.querySelectorAll(`[data-${attr}]`).forEach((b) => {
            const active = String(b.dataset[datasetKey]) === String(value);
            b.classList.toggle('active', active);
            b.setAttribute('aria-pressed', String(active));
          });
        };

        syncChipGroup('pd-template', draft.templateStyle);
        syncChipGroup('pd-cellshape', draft.cellShape);
        syncChipGroup('pd-layout', draft.docLayout);
        syncChipGroup('pd-frame', draft.pageFrame);
        syncChipGroup('pd-hdrmodel', draft.headerModel);

        root.querySelectorAll('[data-stepper]').forEach((wrap) => {
          const key = wrap.dataset.stepper;
          const decimals = Number(wrap.dataset.decimals ?? 1);
          const valEl = wrap.querySelector(`[data-step-val="${key}"]`);
          if (valEl) valEl.textContent = formatDecimal(draft[key], decimals);
        });

        const thumbWrap = root.querySelector('#pd-logo-thumb-wrap');
        const removeBtn = root.querySelector('#btn-pd-logo-remove');
        if (thumbWrap) {
          thumbWrap.innerHTML = draft.logoBase64
            ? `<img src="${draft.logoBase64}" alt="شعار المحل" class="pd-logo-thumb" />`
            : `<span class="text-xs text-muted">${icon('image')}<span>لا يوجد شعار</span></span>`;
        }
        if (removeBtn) removeBtn.hidden = !draft.logoBase64;
      };

      const syncAllInputs = () => {
        const setVal = (sel, v) => {
          const el = root.querySelector(sel);
          if (el) el.value = v;
        };
        const setChk = (sel, v) => {
          const el = root.querySelector(sel);
          if (el) el.checked = Boolean(v);
        };
        setChk('#pd-show-address', draft.showAddress);
        setChk('#pd-show-phones', draft.showPhones);
        setChk('#pd-show-hdr-divider', draft.showHeaderDivider);
        setVal('#pd-shop-name', draft.shopName);
        setVal('#pd-address', draft.address);
        setVal('#pd-phones', draft.phones);
        setVal('#pd-body-font', draft.bodyFont);
        setVal('#pd-header-font', draft.headerFont);
        setChk('#pd-show-time', draft.showTime);
        setChk('#pd-show-print-date', draft.showPrintDate);
        setChk('#pd-show-items-stmt', draft.showItemsInStatement);
        setChk('#pd-show-balance', draft.showBalanceInReceipt);
        setChk('#pd-show-total-qty', draft.showTotalQty);
        setVal('#pd-lbl-cash', draft.labelCashTitle);
        setVal('#pd-lbl-credit', draft.labelCreditTitle);
        setVal('#pd-lbl-audit', draft.labelAuditTitle);
        setVal('#pd-lbl-cprefix', draft.labelCustomerPrefix);
        setVal('#pd-lbl-csuffix', draft.labelCustomerSuffix);
        setVal('#pd-lbl-balance', draft.labelBalance);
        setVal('#pd-lbl-currency', draft.labelCurrency);
        setVal('#pd-footer-note', draft.footerNote);
        setChk('#pd-show-signature', draft.showSignature);
      };

      const updateDraft = (patch) => {
        draft = { ...draft, ...patch };
        syncBadgesAndControls();
        renderLivePreview();
      };

      const confirmLeave = () => {
        if (isDirty()) {
          const ok = confirm('لديك تعديلات غير محفوظة. هل تريد الإلغاء والمغادرة دون حفظ؟');
          if (!ok) return;
        }
        onBack?.();
      };

      root.querySelector('#btn-pd-top-back')?.addEventListener('click', confirmLeave);
      root.querySelector('#btn-pd-cancel')?.addEventListener('click', confirmLeave);

      root.querySelector('#btn-pd-reset-top')?.addEventListener('click', () => {
        if (!confirm('هل تريد استعادة جميع إعدادات «تصميم المستندات والمعاينة» إلى القيم الافتراضية؟')) return;
        draft = resetThermalSettings();
        savedSnapshot = JSON.stringify(draft);
        syncAllInputs();
        syncBadgesAndControls();
        renderLivePreview();
        showToast('تمت استعادة الإعدادات الافتراضية بنجاح', 'ok');
        onSaved?.(draft);
      });

      // Preview doc type tabs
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

      // Preview view mode tabs (صورة | PDF)
      root.querySelectorAll('[data-pd-viewmode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          viewMode = btn.dataset.pdViewmode === 'pdf' ? 'pdf' : 'image';
          root.querySelectorAll('[data-pd-viewmode]').forEach((b) => {
            const active = b.dataset.pdViewmode === viewMode;
            b.classList.toggle('active', active);
            b.setAttribute('aria-selected', String(active));
          });
          renderLivePreview();
        });
      });

      // Fixed bottom bar actions
      root.querySelector('#btn-pd-save')?.addEventListener('click', () => {
        const res = trySaveThermalSettings(draft, { replace: true });
        if (res.ok) {
          draft = res.settings;
          savedSnapshot = JSON.stringify(draft);
          syncBadgesAndControls();
          renderLivePreview();
          showToast('تم حفظ تصميم المستندات بنجاح', 'ok');
          onSaved?.(draft);
        } else {
          showToast('تعذر الحفظ — ربما حجم الشعار تجاوز سعة التخزين المحلي.', 'danger', 4000);
        }
      });

      root.querySelector('#btn-pd-test-print')?.addEventListener('click', () => {
        const isSales = activeTab === 'sales';
        const target = isSales ? previewSale : previewInvoice;
        const opts = {
          thermalSettings: draft,
          htmlBuilder: isSales ? buildSalesReceiptHtml : buildThermalReceiptHtml,
          filename: isSales ? 'test-sales-receipt.pdf' : 'test-audit-receipt.pdf',
          pdfTitle: isSales ? 'PDF — فاتورة المبيعات' : 'PDF — سند مدقق المشتريات',
        };
        if (viewMode === 'pdf') {
          openThermalPdfModal(target, settings, opts);
        } else {
          handleThermalBluetoothPrint(target, settings, opts);
        }
      });

      // Chip selectors
      const bindChipGroup = (attr, key) => {
        const datasetKey = attr.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        root.querySelectorAll(`[data-${attr}]`).forEach((b) => {
          b.addEventListener('click', () => updateDraft({ [key]: b.dataset[datasetKey] }));
        });
      };
      bindChipGroup('pd-template', 'templateStyle');
      bindChipGroup('pd-cellshape', 'cellShape');
      bindChipGroup('pd-layout', 'docLayout');
      bindChipGroup('pd-frame', 'pageFrame');
      bindChipGroup('pd-hdrmodel', 'headerModel');

      // Steppers
      root.querySelectorAll('[data-stepper]').forEach((wrap) => {
        const key = wrap.dataset.stepper;
        const min = Number(wrap.dataset.min);
        const max = Number(wrap.dataset.max);
        const step = Number(wrap.dataset.step) || 1;
        const decimals = Number(wrap.dataset.decimals ?? 1);
        wrap.querySelectorAll('[data-step-dir]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const dir = Number(btn.dataset.stepDir) || 1;
            const curVal = Number(draft[key]) || 0;
            const clamped = Math.min(max, Math.max(min, curVal + dir * step));
            const value = decimals === 0 ? Math.round(clamped) : Number(clamped.toFixed(decimals));
            updateDraft({ [key]: value });
          });
        });
      });

      // Toggle inputs
      const bindToggle = (sel, key) => {
        root.querySelector(sel)?.addEventListener('change', (e) => {
          updateDraft({ [key]: e.target.checked });
        });
      };
      bindToggle('#pd-show-address', 'showAddress');
      bindToggle('#pd-show-phones', 'showPhones');
      bindToggle('#pd-show-hdr-divider', 'showHeaderDivider');
      bindToggle('#pd-show-time', 'showTime');
      bindToggle('#pd-show-print-date', 'showPrintDate');
      bindToggle('#pd-show-items-stmt', 'showItemsInStatement');
      bindToggle('#pd-show-balance', 'showBalanceInReceipt');
      bindToggle('#pd-show-total-qty', 'showTotalQty');
      bindToggle('#pd-show-signature', 'showSignature');

      // Text inputs
      const bindText = (sel, key) => {
        root.querySelector(sel)?.addEventListener('input', (e) => {
          updateDraft({ [key]: e.target.value });
        });
      };
      bindText('#pd-shop-name', 'shopName');
      bindText('#pd-address', 'address');
      bindText('#pd-phones', 'phones');
      bindText('#pd-lbl-cash', 'labelCashTitle');
      bindText('#pd-lbl-credit', 'labelCreditTitle');
      bindText('#pd-lbl-audit', 'labelAuditTitle');
      bindText('#pd-lbl-cprefix', 'labelCustomerPrefix');
      bindText('#pd-lbl-csuffix', 'labelCustomerSuffix');
      bindText('#pd-lbl-balance', 'labelBalance');
      bindText('#pd-lbl-currency', 'labelCurrency');
      bindText('#pd-footer-note', 'footerNote');

      // Font dropdowns
      root.querySelector('#pd-body-font')?.addEventListener('change', (e) =>
        updateDraft({ bodyFont: e.target.value })
      );
      root.querySelector('#pd-header-font')?.addEventListener('change', (e) =>
        updateDraft({ headerFont: e.target.value })
      );

      // Logo upload/remove
      root.querySelector('#pd-logo-input')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const base64 = await compressLogoToBase64(file);
          updateDraft({ logoBase64: base64 });
          showToast('تم رفع الشعار ومعالجته بالأبيض والأسود — اضغط «حفظ» لتثبيته.', 'ok', 2800);
        } catch (err) {
          showToast(err?.message || 'تعذر تحميل صورة الشعار', 'danger');
        } finally {
          e.target.value = '';
        }
      });
      root.querySelector('#btn-pd-logo-remove')?.addEventListener('click', () => {
        updateDraft({ logoBase64: '' });
      });

      const onResize = () => updatePreviewScale();
      window.addEventListener('resize', onResize);

      syncBadgesAndControls();
      renderLivePreview();

      ensureAllDocFontsLoaded()
        .then(() => {
          if (document.fonts?.ready) {
            return document.fonts.ready.then(() => updatePreviewScale());
          }
          updatePreviewScale();
        })
        .catch(() => {});

      if (document.fonts?.ready) {
        document.fonts.ready.then(() => updatePreviewScale()).catch(() => {});
      }

      // Ensure default font value check exported properly
      void DEFAULT_THERMAL_SETTINGS;

      return () => window.removeEventListener('resize', onResize);
    },
  };
}
