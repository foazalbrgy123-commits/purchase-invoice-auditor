// «الكاشير السريع» — Offline-First POS Sales Invoices & Daily Sales Log
// Strictly separate from supplier purchase invoices (read-only access to purchase catalog for autocomplete & faint "آخر شراء" hint).
import { buildItemCatalog } from '../core/auditor.js';
import { parseSalesOrderWithAI } from '../core/cashierAi.js';
import {
  addCustomItemsBulk,
  deleteSale,
  getAllSalePricesSync,
  getCustomItemsSync,
  getItemPackSync,
  getLatestSavedSalePriceSync,
  getNextSaleNumber,
  getSalePriceSync,
  getSalesByDateSync,
  saveSale,
  saveSalePricesBulk,
} from '../core/db.js';
import {
  getItemSpecificUnits,
  resolveCashierUnitPrice,
  resolveItemPackInfo,
} from '../core/packUtils.js';
import { icon } from '../core/icons.js';
import {
  buildEditableSaleDraft,
  confirmLeaveIfDirty,
  isCashierDirty,
  isSaleSavedAndClean,
} from '../core/leaveGuard.js';
import {
  bindInvoiceSearch,
  renderInvoiceSearchBarHtml,
  renderInvoiceSearchToggleHtml,
} from '../core/invoiceSearch.js';
import { buildSalesReceiptHtml } from '../core/printer.js';
import { tafqeetYemeni } from '../core/tafqeet.js';
import {
  COMMON_UNITS,
  compressInvoiceImage,
  escapeHtml,
  formatDateArabic,
  formatItemsCount,
  formatMoney,
  formatMoneyPlain,
  normalizeArabic,
  normalizeUnit,
  roundMoney,
  todayISO,
  toLatinDigits,
  toNumber,
  uid,
} from '../core/utils.js';
import {
  closeModal,
  handleThermalBluetoothPrint,
  openModal,
  openShareInvoiceWhatsAppModal,
  openThermalPdfModal,
  openThermalPreviewModal,
  showToast,
} from './modals.js';

const PREFERRED_CASHIER_UNITS = [
  'حبة',
  'كرتون',
  'باكت',
  'شدة',
  'كيلو',
  'عروسة',
  'درزن',
  'علبة',
  'كيس',
  'رول',
];
const BASE_CASHIER_UNITS = [
  ...PREFERRED_CASHIER_UNITS,
  ...COMMON_UNITS.filter(
    (u) => !PREFERRED_CASHIER_UNITS.some((p) => normalizeUnit(p) === normalizeUnit(u))
  ),
];
const NO_AUTOFILL_ATTRS =
  'autocomplete="new-password" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" aria-autocomplete="none"';

const FREE_SUGGEST_STORAGE_KEY = 'pia_free_mode_suggest_items';

export function getFreeModeSuggestItems() {
  try {
    return localStorage.getItem(FREE_SUGGEST_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setFreeModeSuggestItems(enabled) {
  try {
    localStorage.setItem(FREE_SUGGEST_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage quota errors
  }
}

// Android-compatible cursor/caret placement helpers
function scheduleTextCaretAtEnd(el) {
  if (!el) return;
  setTimeout(() => {
    if (document.activeElement !== el) return;
    try {
      const len = String(el.value || '').length;
      el.setSelectionRange(len, len);
      // Scroll long Arabic RTL text cleanly to its visual end (left edge)
      el.scrollLeft = el.scrollWidth;
      if (el.scrollLeft === 0 && el.scrollWidth > el.clientWidth) {
        el.scrollLeft = -el.scrollWidth;
      }
    } catch {
      // ignore
    }
  }, 10);
}

function scheduleSelectAll(el, delayMs = 10) {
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

function scheduleNumericFocusCaret(el) {
  scheduleSelectAll(el, 30);
}

export function createEmptySaleDraft(settings = {}) {
  return {
    id: uid('sale'),
    seq: null,
    invoiceNumber: '',
    isEditing: false,
    createdAt: null,
    date: todayISO(),
    customerName: '', // optional: prints as "السيد / [الاسم] المحترم", or "عميل نقدي" if empty
    paymentType: 'cash', // 'cash' | 'credit'
    previousBalance: '', // optional numeric field for "الرصيد السابق (اختياري)"
    currency: settings.defaultCurrency || 'YER',
    discount: 0,
    freeEntryMode: false,
    items: [{ name: '', unit: 'حبة', qty: 1, unitPrice: '' }],
  };
}

function getSalesPrintOptions(sale) {
  const numLabel = sale?.invoiceNumber ? `#${sale.invoiceNumber}` : '';
  return {
    htmlBuilder: (doc, s, p) => buildSalesReceiptHtml(doc, s, p),
    title: `معاينة فاتورة مبيعات ${numLabel}`.trim(),
    pdfTitle: `PDF حراري — فاتورة مبيعات ${numLabel}`.trim(),
    filename: `sales-${sale?.invoiceNumber || 'receipt'}.pdf`,
    showPrintActions: true,
  };
}

function buildMergedSuggestions(purchaseCatalog, customItems, salePrices) {
  const byNormName = new Map();

  // 1. Purchase invoice items (read-only)
  for (const entry of purchaseCatalog) {
    const norm = entry.normName || normalizeArabic(entry.name);
    if (!norm) continue;
    if (!byNormName.has(norm)) {
      byNormName.set(norm, {
        name: entry.name,
        normName: norm,
        defaultUnit: entry.unit || 'حبة',
        lastPurchasePrice: entry.unitPrice > 0 ? entry.unitPrice : null,
        lastPurchaseUnit: entry.unit || 'حبة',
        lastSalePrice: null,
        lastSaleUnit: null,
        currency: entry.currency || 'YER',
        source: 'purchase',
      });
    }
  }

  // 2. Saved sale prices (enrich or add)
  for (const sp of salePrices) {
    const norm = normalizeArabic(sp.name);
    if (!norm) continue;
    const existing = byNormName.get(norm);
    if (existing) {
      if (existing.lastSalePrice === null && sp.price > 0) {
        existing.lastSalePrice = sp.price;
        existing.lastSaleUnit = sp.unit || 'حبة';
        existing.defaultUnit = sp.unit || existing.defaultUnit;
      }
    } else {
      byNormName.set(norm, {
        name: sp.name,
        normName: norm,
        defaultUnit: sp.unit || 'حبة',
        lastPurchasePrice: null,
        lastPurchaseUnit: null,
        lastSalePrice: sp.price > 0 ? sp.price : null,
        lastSaleUnit: sp.unit || 'حبة',
        currency: 'YER',
        source: 'sale',
      });
    }
  }

  // 3. Manually added or Excel-imported cashier items
  for (const ci of customItems) {
    const norm = normalizeArabic(ci.name);
    if (!norm) continue;
    const existing = byNormName.get(norm);
    if (existing) {
      if (!existing.barcode && ci.barcode) existing.barcode = ci.barcode;
      if (existing.lastPurchasePrice === null && Number(ci.purchasePrice) > 0) {
        existing.lastPurchasePrice = Number(ci.purchasePrice);
        existing.lastPurchaseUnit = ci.defaultUnit || existing.defaultUnit;
        existing.currency = ci.purchaseCurrency || existing.currency || 'YER';
      }
    } else {
      byNormName.set(norm, {
        name: ci.name,
        normName: norm,
        barcode: ci.barcode || '',
        defaultUnit: ci.defaultUnit || 'حبة',
        lastPurchasePrice: Number(ci.purchasePrice) > 0 ? Number(ci.purchasePrice) : null,
        lastPurchaseUnit: Number(ci.purchasePrice) > 0 ? (ci.defaultUnit || 'حبة') : null,
        lastSalePrice: null,
        lastSaleUnit: null,
        currency: ci.purchaseCurrency || 'YER',
        source: ci.source === 'excel' ? 'excel' : 'custom',
      });
    }
  }

  return Array.from(byNormName.values());
}

/**
 * Finds the latest recorded supplier purchase price for an item (screen-only hint).
 * Prefers exact normalized (name + unit) match from real supplier invoices,
 * falls back to same normalized name, then optionally falls back to Excel-imported
 * customItem.purchasePrice (NO fake supplier invoices created!).
 */
function findLatestPurchaseHint(name, unit, purchaseCatalog, customItems = []) {
  const nName = normalizeArabic(name || '');
  if (!nName) return null;
  const nUnit = normalizeUnit(unit || 'حبة');

  let anyUnitMatch = null;
  for (const entry of purchaseCatalog) {
    if ((entry.normName || normalizeArabic(entry.name)) !== nName) continue;
    if (!entry.unitPrice || entry.unitPrice <= 0) continue;
    if ((entry.canonicalUnit || normalizeUnit(entry.unit)) === nUnit) {
      return { price: entry.unitPrice, unit: entry.unit, currency: entry.currency || 'YER', exactUnit: true };
    }
    if (!anyUnitMatch) {
      anyUnitMatch = {
        price: entry.unitPrice,
        unit: entry.unit,
        currency: entry.currency || 'YER',
        exactUnit: false,
      };
    }
  }
  if (anyUnitMatch) return anyUnitMatch;

  // Screen-only fallback from imported catalog purchase price (no fake purchase invoice)
  const items = Array.isArray(customItems) ? customItems : [];
  for (const ci of items) {
    if ((ci.key || normalizeArabic(ci.name)) !== nName) continue;
    if (Number(ci.purchasePrice) > 0) {
      const ciUnit = ci.defaultUnit || 'حبة';
      return {
        price: Number(ci.purchasePrice),
        unit: ciUnit,
        currency: ci.purchaseCurrency || 'YER',
        exactUnit: normalizeUnit(ciUnit) === nUnit,
        fromCatalog: true,
      };
    }
  }
  return null;
}

function formatPurchaseHintText(hint, fallbackCur = 'YER', itemName = '', selectedUnit = '') {
  if (!hint || !hint.price) return '';
  const cur = hint.currency || fallbackCur;
  const numOnly = formatMoneyPlain(hint.price, cur).replace(/\s+\S+$/, '');
  const labelPrefix = hint.fromCatalog ? 'شراء (دليل):' : 'آخر شراء:';
  if (!hint.exactUnit && itemName && selectedUnit) {
    const pack = resolveItemPackInfo(itemName, getItemPackSync);
    if (
      pack &&
      pack.packSize >= 2 &&
      normalizeUnit(pack.subUnit || 'حبة') === normalizeUnit(selectedUnit)
    ) {
      const unitCost = roundMoney(hint.price / pack.packSize, 2);
      const costNum = formatMoneyPlain(unitCost, cur).replace(/\s+\S+$/, '');
      return `${labelPrefix} ${numOnly}/${hint.unit} (≈ ${costNum}/${pack.subUnit || selectedUnit})`;
    }
  }
  return `${labelPrefix} ${numOnly} / ${hint.unit}`;
}

function calcSaleTotals(draft) {
  const items = Array.isArray(draft.items) ? draft.items : [];
  let subtotal = 0;
  let totalQty = 0;
  for (const it of items) {
    const qty = Math.max(0, toNumber(it.qty, 0));
    const price = Math.max(0, toNumber(it.unitPrice, 0));
    if (String(it.name || '').trim()) {
      totalQty = roundMoney(totalQty + qty, 3);
    }
    subtotal = roundMoney(subtotal + qty * price, 2);
  }
  const discount = Math.max(0, toNumber(draft.discount, 0));
  const total = Math.max(0, roundMoney(subtotal - discount, 2));
  const previousBalance = Math.max(0, toNumber(draft.previousBalance, 0));
  const isCredit = draft.paymentType === 'credit' || draft.paymentType === 'آجل';
  const balanceDue =
    previousBalance > 0
      ? roundMoney(isCredit ? previousBalance + total : previousBalance, 2)
      : 0;
  return { subtotal, discount, total, totalQty, previousBalance, balanceDue, isCredit };
}

function formatSaleTime(ts) {
  if (!ts) return '';
  try {
    return toLatinDigits(
      new Date(ts).toLocaleTimeString('ar-YE-u-nu-latn', {
        hour: '2-digit',
        minute: '2-digit',
        numberingSystem: 'latn',
      })
    );
  } catch {
    return '';
  }
}

export function renderCashierView({
  saleDraft,
  subTab = 'new',
  logDate,
  purchaseInvoices = [],
  customUnits = [],
  settings = {},
  autoOpenWhatsapp = false,
  onOpenAssistant,
  onAddUnit,
  onChangeSubTab,
  onChangeLogDate,
  onReplaceDraft,
  onSaleSaved,
  onBack,
}) {
  const cur = saleDraft.currency || settings.defaultCurrency || 'YER';
  const activeLogDate = logDate || todayISO();
  const todayCount = getSalesByDateSync(todayISO()).length;

  let activeUnits = [...BASE_CASHIER_UNITS];
  for (const u of customUnits || []) {
    if (u && !activeUnits.includes(u)) activeUnits.push(u);
  }
  // Include any unit already present on the draft items so selects stay in sync
  for (const it of saleDraft.items || []) {
    const u = String(it?.unit || '').trim();
    if (u && !activeUnits.includes(u)) activeUnits.push(u);
  }

  const purchaseCatalog = buildItemCatalog(purchaseInvoices);
  const customItems = getCustomItemsSync();
  const salePrices = getAllSalePricesSync();
  const suggestions = buildMergedSuggestions(purchaseCatalog, customItems, salePrices);

  let aiBusy = false;
  let aiStatusText = '';
  let metaExpanded = false;
  let pendingAutoWa = Boolean(autoOpenWhatsapp);
  let itemSearchState = { open: false, query: '' };

  function formatShortDate(iso) {
    const clean = String(iso || todayISO()).trim();
    return clean.replaceAll('-', '/');
  }

  function buildMetaSummaryHtml() {
    const isCredit = saleDraft.paymentType === 'credit' || saleDraft.paymentType === 'آجل';
    const payLabel = isCredit ? 'آجل' : 'نقدي';
    const cust = String(saleDraft.customerName || '').trim() || 'عميل نقدي';
    const dateStr = formatShortDate(saleDraft.date || todayISO());
    const disc = Math.max(0, toNumber(saleDraft.discount, 0));
    const prevBal = Math.max(0, toNumber(saleDraft.previousBalance, 0));
    const extras = [];
    if (disc > 0) extras.push(`خصم <span class="num">${escapeHtml(formatMoneyPlain(disc, cur).replace(/\s+\S+$/, ''))}</span>`);
    if (prevBal > 0) extras.push(`سابق <span class="num">${escapeHtml(formatMoneyPlain(prevBal, cur).replace(/\s+\S+$/, ''))}</span>`);
    return `
      <span class="cmeta-dot ${isCredit ? 'credit' : 'cash'}" aria-hidden="true"></span>
      <span class="cmeta-pay">${payLabel}</span>
      <span class="cmeta-sep">•</span>
      <span class="cmeta-cust">${escapeHtml(cust)}</span>
      <span class="cmeta-sep">•</span>
      <span class="cmeta-date num">${escapeHtml(dateStr)}</span>
      ${extras.length ? `<span class="cmeta-sep">•</span><span class="cmeta-extra">${extras.join(' • ')}</span>` : ''}
    `;
  }

  function updateMetaSummaryDom(root) {
    const el = root.querySelector('#c-meta-summary-text');
    if (el) el.innerHTML = buildMetaSummaryHtml();
  }

  function getUnitDisplayLabel(selectedUnit) {
    const clean = String(selectedUnit || 'حبة').trim() || 'حبة';
    const selNorm = normalizeUnit(clean);
    return activeUnits.find((u) => normalizeUnit(u) === selNorm) || clean;
  }

  function renderSubTabsHtml() {
    return `
      <div class="cashier-top-bar">
        <div class="cashier-subtabs" role="tablist" aria-label="أقسام الكاشير السريع">
          <button
            type="button"
            class="cashier-subtab ${subTab === 'new' ? 'active' : ''}"
            data-cashier-tab="new"
            role="tab"
            aria-selected="${subTab === 'new' ? 'true' : 'false'}"
          >
            ${icon('receipt')}
            <span>${saleDraft.isEditing ? `تعديل #${escapeHtml(saleDraft.invoiceNumber)}` : 'فاتورة جديدة'}</span>
          </button>
          <button
            type="button"
            class="cashier-subtab ${subTab === 'log' ? 'active' : ''}"
            data-cashier-tab="log"
            role="tab"
            aria-selected="${subTab === 'log' ? 'true' : 'false'}"
          >
            ${icon('list')}
            <span>سجل المبيعات</span>
            ${todayCount > 0 ? `<span class="cashier-count-pill num">${todayCount}</span>` : ''}
          </button>
        </div>
      </div>
    `;
  }

  function renderItemRowHtml(it, idx) {
    const freeMode = Boolean(saleDraft.freeEntryMode);
    const qty = Math.max(0, toNumber(it.qty, 0));
    const price = Math.max(0, toNumber(it.unitPrice, 0));
    const lineTotal = roundMoney(qty * price, 2);
    const hint = freeMode ? null : findLatestPurchaseHint(it.name, it.unit, purchaseCatalog, customItems);
    const hintText = hint ? formatPurchaseHintText(hint, cur, it.name, it.unit) : '';
    const numTotal = formatMoneyPlain(lineTotal, cur).replace(/\s+\S+$/, '');
    const unitLabel = getUnitDisplayLabel(it.unit);

    const unitCellHtml = freeMode
      ? `<input
            type="text"
            dir="rtl"
            class="cashier-input cashier-unit-input"
            data-cfield="unit"
            data-kb-label="الوحدة"
            data-idx="${idx}"
            value="${escapeHtml(it.unit || '')}"
            placeholder="الوحدة..."
            aria-label="الوحدة"
            enterkeyhint="next"
            ${NO_AUTOFILL_ATTRS}
          />`
      : `<button
            type="button"
            class="cashier-unit-btn"
            data-unit-popover="${idx}"
            tabindex="-1"
            aria-haspopup="listbox"
            aria-expanded="false"
            aria-label="اختيار الوحدة"
          >
            <span class="cashier-unit-label" data-unit-label="${idx}">${escapeHtml(unitLabel)}</span>
            <span class="cashier-chevron" aria-hidden="true">▾</span>
          </button>`;

    const qtyCellHtml = freeMode
      ? `<input
            type="text"
            inputmode="decimal"
            class="cashier-input cashier-qty-input-free num"
            data-cfield="qty"
            data-kb-label="الكمية"
            data-idx="${idx}"
            value="${escapeHtml(it.qty ?? 1)}"
            aria-label="الكمية"
            enterkeyhint="next"
            ${NO_AUTOFILL_ATTRS}
          />`
      : `<div class="cashier-qty-combo">
            <input
              type="text"
              inputmode="decimal"
              class="cashier-input cashier-qty-input num"
              data-cfield="qty"
              data-kb-label="الكمية"
              data-idx="${idx}"
              value="${escapeHtml(it.qty ?? 1)}"
              aria-label="الكمية"
              enterkeyhint="next"
              ${NO_AUTOFILL_ATTRS}
            />
            <button
              type="button"
              class="cashier-qty-arrow"
              data-qty-popover="${idx}"
              tabindex="-1"
              aria-haspopup="grid"
              aria-expanded="false"
              aria-label="قائمة الكميات السريعة"
              title="اختر الكمية من 1 إلى 50"
            >▾</button>
          </div>`;

    return `
      <article class="cashier-item-card" data-row-idx="${idx}" role="listitem">
        <div class="cic-head">
          <span class="cic-idx num">${idx + 1}</span>
          <div class="ac-wrap cic-name-wrap">
            <input
              type="text"
              dir="rtl"
              class="cashier-input cashier-name-input"
              data-cfield="name"
              data-kb-label="اسم الصنف"
              data-idx="${idx}"
              value="${escapeHtml(it.name || '')}"
              placeholder="اسم الصنف..."
              aria-label="اسم الصنف ${idx + 1}"
              enterkeyhint="next"
              ${NO_AUTOFILL_ATTRS}
            />
            ${freeMode && !getFreeModeSuggestItems() ? '' : `<div class="ac-slot" data-ac-slot="${idx}"></div>`}
          </div>
          <button
            type="button"
            class="cashier-del-btn cic-del-btn"
            data-remove-row="${idx}"
            tabindex="-1"
            title="حذف الصنف"
            aria-label="حذف الصنف ${idx + 1}"
          >${icon('trash')}</button>
        </div>

        <div class="cic-fields-grid">
          <div class="cic-field">
            <span class="cic-field-lbl">الوحدة</span>
            ${unitCellHtml}
          </div>
          <div class="cic-field">
            <span class="cic-field-lbl">الكمية</span>
            ${qtyCellHtml}
          </div>
          <div class="cic-field">
            <span class="cic-field-lbl">السعر</span>
            <input
              type="text"
              inputmode="decimal"
              class="cashier-input cic-price-input num"
              data-cfield="unitPrice"
              data-kb-label="السعر"
              data-idx="${idx}"
              value="${escapeHtml(it.unitPrice ?? '')}"
              placeholder="0"
              aria-label="السعر"
              enterkeyhint="next"
              ${NO_AUTOFILL_ATTRS}
            />
          </div>
        </div>

        <div class="cic-foot">
          <div class="cashier-purchase-hint cic-hint" data-hint-slot="${idx}">${escapeHtml(hintText)}</div>
          <div class="cic-total-wrap">
            <span class="cic-total-lbl">الإجمالي:</span>
            <strong class="cic-total-val num" data-total-slot="${idx}">${escapeHtml(numTotal)}</strong>
          </div>
        </div>
      </article>
    `;
  }

  function renderNewSaleHtml() {
    const freeMode = Boolean(saleDraft.freeEntryMode);
    const totals = calcSaleTotals(saleDraft);
    const items = Array.isArray(saleDraft.items) ? saleDraft.items : [];

    return `
      <div class="stack" id="cashier-new-view">
        ${
          saleDraft.isEditing
            ? (() => {
                const isCleanSaved = Boolean(saleDraft._justSaved) && isSaleSavedAndClean(saleDraft);
                return `
          <div class="cashier-edit-banner${isCleanSaved ? ' saved' : ''}">
            <div class="row" style="gap:8px;min-width:0;flex:1;align-items:center;flex-wrap:nowrap;">
              <span style="display:inline-flex;flex-shrink:0;">${icon(isCleanSaved ? 'checkCircle' : 'edit')}</span>
              <span style="min-width:0;line-height:1.35;">${isCleanSaved ? 'محفوظة — فاتورة' : 'تعديل فاتورة'} <strong class="num">#${escapeHtml(saleDraft.invoiceNumber)}</strong> <span class="num" style="white-space:nowrap;">(${escapeHtml(saleDraft.date)})</span></span>
            </div>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-cancel-sale-edit" style="flex-shrink:0;">${isCleanSaved ? 'فاتورة جديدة' : 'إلغاء'}</button>
          </div>`;
              })()
            : ''
        }

        <!-- Collapsible Single-Line Invoice Meta Header (expands on tap) -->
        <div class="card cashier-meta-accordion ${metaExpanded ? 'open' : ''}" id="cashier-meta-accordion">
          <button
            type="button"
            class="cashier-meta-toggle"
            id="btn-toggle-cashier-meta"
            aria-expanded="${metaExpanded ? 'true' : 'false'}"
            aria-controls="cashier-meta-panel"
          >
            <span class="cashier-meta-summary" id="c-meta-summary-text">${buildMetaSummaryHtml()}</span>
            <span class="cashier-meta-edit-pill">
              <span>تعديل</span>
              <span class="cmeta-chevron" aria-hidden="true">${icon('chevronDown')}</span>
            </span>
          </button>

          <div class="cashier-meta-panel" id="cashier-meta-panel">
            <div class="stack-sm">
              <div class="field">
                <label>نوع الفاتورة</label>
                <div class="segmented cashier-pay-seg">
                  <button type="button" class="pay-cash ${saleDraft.paymentType === 'cash' ? 'active' : ''}" data-pay-type="cash">فاتورة بيع نقد</button>
                  <button type="button" class="pay-credit ${saleDraft.paymentType === 'credit' ? 'active' : ''}" data-pay-type="credit">فاتورة بيع آجل</button>
                </div>
              </div>

              <div class="form-grid-2">
                <div class="field">
                  <label for="c-customer">اسم العميل (اختياري)</label>
                  <input
                    type="text"
                    id="c-customer"
                    class="input"
                    dir="rtl"
                    data-kb-label="اسم العميل"
                    enterkeyhint="next"
                    value="${escapeHtml(saleDraft.customerName ?? '')}"
                    placeholder="عميل نقدي"
                    ${NO_AUTOFILL_ATTRS}
                  />
                </div>
                <div class="field">
                  <label for="c-prev-balance">الرصيد السابق (اختياري)</label>
                  <input
                    type="text"
                    inputmode="decimal"
                    id="c-prev-balance"
                    class="input num"
                    data-kb-label="الرصيد السابق"
                    enterkeyhint="next"
                    value="${toNumber(saleDraft.previousBalance, 0) > 0 ? escapeHtml(saleDraft.previousBalance) : ''}"
                    placeholder="0"
                    ${NO_AUTOFILL_ATTRS}
                  />
                </div>
              </div>

              <div class="form-grid-2">
                <div class="field">
                  <label for="c-discount">الخصم (اختياري)</label>
                  <input
                    type="text"
                    inputmode="decimal"
                    id="c-discount"
                    class="input num"
                    data-kb-label="الخصم"
                    enterkeyhint="next"
                    value="${saleDraft.discount > 0 ? escapeHtml(saleDraft.discount) : ''}"
                    placeholder="0"
                    ${NO_AUTOFILL_ATTRS}
                  />
                </div>
                <div class="field">
                  <label for="c-date">التاريخ</label>
                  <input type="date" id="c-date" class="input" value="${escapeHtml(saleDraft.date || todayISO())}" />
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- Slim Horizontal Icon Toolbar directly above the table (collapses while typing inside table) -->
        <div class="cashier-entry-actions cashier-mini-toolbar" role="toolbar" aria-label="أدوات إضافة الأصناف">
          <button type="button" class="cashier-tool-btn" id="btn-cashier-wa" ${aiBusy ? 'disabled' : ''} title="لصق طلب من واتساب">
            <span class="ctb-icon wa">${icon('whatsapp')}</span>
            <span>واتساب</span>
          </button>
          <button type="button" class="cashier-tool-btn" id="btn-cashier-photo" ${aiBusy ? 'disabled' : ''} title="تصوير ورقة طلبات">
            <span class="ctb-icon blue">${icon('camera')}</span>
            <span>تصوير</span>
          </button>
          <button
            type="button"
            class="cashier-tool-btn cashier-free-btn ${freeMode ? 'active' : ''}"
            id="btn-cashier-free-entry"
            aria-pressed="${freeMode ? 'true' : 'false'}"
            title="وضع إدخال حر سريع"
          >
            <span class="ctb-icon ${freeMode ? 'on' : 'blue'}">${icon('zap')}</span>
            <span>إدخال حر</span>
          </button>
          <button type="button" class="cashier-tool-btn add-tonal" id="btn-cashier-add-row" title="إضافة صف صنف جديد">
            <span class="ctb-icon blue">${icon('plus')}</span>
            <span>صنف</span>
          </button>
          <input type="file" id="input-cashier-order-photo" accept="image/*" capture="environment" class="sr-only" />
        </div>

        ${
          aiBusy
            ? `<div class="ai-progress"><span class="spinner"></span><span>${escapeHtml(aiStatusText || 'جاري قراءة الطلب بالذكاء الاصطناعي...')}</span></div>`
            : ''
        }

        <!-- Expansive 5-Column Sales Table -->
        <div class="card cashier-table-card ${freeMode ? 'free-entry-active' : ''}">
          <div class="cashier-table-header">
            <div class="inv-search-head-group">
              <h3 class="cashier-table-title">${icon('list')} <span>أصناف الفاتورة (<span class="num" id="cashier-items-count">${items.length}</span>)</span></h3>
              ${renderInvoiceSearchToggleHtml({
                id: 'cashier-inv-search-toggle',
                open: itemSearchState.open,
                hasQuery: Boolean(itemSearchState.query.trim()),
                visible: items.length >= 1,
                label: 'بحث داخل أصناف الفاتورة',
              })}
            </div>
          </div>
          ${renderInvoiceSearchBarHtml({
            idPrefix: 'cashier-inv-search',
            open: itemSearchState.open,
            query: itemSearchState.query,
          })}
          <div class="cashier-items-cards" id="cashier-items-body" role="list" aria-label="أصناف فاتورة المبيعات">
            ${items.map((it, idx) => renderItemRowHtml(it, idx)).join('')}
          </div>
          ${
            freeMode
              ? (() => {
                  const suggestOn = getFreeModeSuggestItems();
                  return `<div class="cashier-hint-note cashier-free-note cashier-free-note-wrap">
                  <div class="cashier-free-note-text">
                    ${icon('zap')}
                    <span>وضع <strong>إدخال حر سريع</strong> نشط — تُجلب التسعيرة تلقائياً حسب (الصنف + الوحدة) وتُحفظ فقط إذا كانت جديدة أو متغيرة.</span>
                  </div>
                  <button
                    type="button"
                    class="free-suggest-pill ${suggestOn ? 'active' : ''}"
                    id="btn-cashier-free-suggest"
                    aria-pressed="${suggestOn ? 'true' : 'false'}"
                  >
                    ${icon(suggestOn ? 'checkCircle' : 'list')}
                    <span>الأصناف بدون وحدات: <strong>${suggestOn ? 'مفعّل' : 'متوقف'}</strong></span>
                  </button>
                </div>`;
                })()
              : `<div class="cashier-hint-note">
                  ${icon('info')}
                  <span>تلميح «آخر شراء» للشاشة فقط ولا يُطبع أبداً.</span>
                </div>`
          }
        </div>

        <!-- Compact Supplementary Summary Card (Tafqeet / Discount / Previous Balance) -->
        <div class="card cashier-totals-card stack-sm">
          <div class="row-between text-xs">
            <span class="text-muted">المجموع الفرعي</span>
            <strong id="c-subtotal" class="num">${formatMoney(totals.subtotal, cur)}</strong>
          </div>
          <div class="row-between text-xs" id="c-discount-row" style="${totals.discount > 0 ? '' : 'display:none;'}">
            <span class="text-muted">الخصم</span>
            <strong id="c-discount-display" class="num" style="color:var(--danger);">- ${formatMoney(totals.discount, cur)}</strong>
          </div>
          <div class="card-subtle text-xs" id="c-tafqeet-box" style="text-align:center;font-weight:700;padding:7px 10px;color:var(--ink);">
            ${escapeHtml(tafqeetYemeni(totals.total))}
          </div>
          <div
            class="card-subtle stack-sm text-xs"
            id="c-balance-box"
            style="${totals.previousBalance > 0 ? '' : 'display:none;'}border:1px solid #fdba74;background:rgba(229,125,0,0.06);padding:8px 10px;"
          >
            <div class="row-between">
              <strong style="color:#b45309;">الرصيد عليكم ${totals.isCredit ? '(السابق + الفاتورة)' : '(الرصيد السابق)'}</strong>
              <strong id="c-balance-due" class="num" style="color:#b45309;">${formatMoney(totals.balanceDue, cur)}</strong>
            </div>
            <div id="c-balance-tafqeet" style="color:var(--ink-muted);text-align:center;font-weight:600;">
              ${totals.previousBalance > 0 ? escapeHtml(tafqeetYemeni(totals.balanceDue)) : ''}
            </div>
          </div>
        </div>

        <!-- Sticky Bottom Checkout Bar (two rows: summary + icons, and 3 separate 44px+ actions) -->
        <div class="cashier-sticky-checkout" id="cashier-sticky-checkout" role="region" aria-label="ملخص الفاتورة وحفظها وطباعتها">
          <div class="csc-top-row">
            <div class="csc-total-col">
              <span class="csc-label">الإجمالي النهائي <span id="c-total-qty-badge" class="csc-qty">(الكمية: <span class="num">${totals.totalQty}</span>)</span></span>
              <strong id="c-grand-total" class="csc-amount num">${formatMoney(totals.total, cur)}</strong>
            </div>
            <div class="csc-util-actions">
              <button type="button" class="btn btn-outlined csc-preview-btn" id="btn-cashier-preview" title="معاينة حرارية / PDF" aria-label="معاينة الفاتورة">
                ${icon('eye')}
              </button>
              <button type="button" class="btn btn-whatsapp csc-preview-btn" id="btn-cashier-share-wa" title="مشاركة واتساب (PDF / صورة)" aria-label="مشاركة الفاتورة عبر واتساب">
                ${icon('whatsapp')}
              </button>
            </div>
          </div>
          <div class="csc-actions csc-main-actions">
            <button type="button" class="btn btn-primary csc-action-btn csc-save-only-btn" id="btn-cashier-save" aria-label="حفظ الفاتورة فقط دون طباعة">
              ${icon('save')}
              <span>حفظ</span>
            </button>
            <button type="button" class="btn btn-outlined csc-action-btn csc-print-only-btn" id="btn-cashier-print" aria-label="طباعة الفاتورة فقط دون إعادة حفظ">
              ${icon('printer')}
              <span>طباعة</span>
            </button>
            <button type="button" class="btn btn-cta csc-action-btn csc-save-btn cashier-save-print-btn" id="btn-cashier-save-print" aria-label="حفظ الفاتورة ثم طباعتها">
              ${icon('printer')}
              <span>حفظ وطباعة</span>
            </button>
          </div>
        </div>
      </div>
    `;
  }

  function renderDailyLogHtml() {
    const daySales = getSalesByDateSync(activeLogDate);
    let cashTotal = 0;
    let creditTotal = 0;
    for (const s of daySales) {
      const val = Number(s.total) || 0;
      if (s.paymentType === 'credit' || s.paymentType === 'آجل') {
        creditTotal = roundMoney(creditTotal + val, 2);
      } else {
        cashTotal = roundMoney(cashTotal + val, 2);
      }
    }
    const grandTotal = roundMoney(cashTotal + creditTotal, 2);

    return `
      <div class="stack" id="cashier-log-view">
        <div class="card row-between wrap" style="gap:10px;padding:12px 14px;">
          <div class="row" style="gap:8px;">
            <strong class="text-sm">تاريخ السجل:</strong>
            <input type="date" id="c-log-date" class="input" style="width:auto;min-height:38px;padding:0 10px;" value="${escapeHtml(activeLogDate)}" />
          </div>
          <span class="badge badge-ok">${daySales.length} فاتورة</span>
        </div>

        <div class="cashier-log-kpis">
          <div class="cashier-kpi cash">
            <span>نقدي</span>
            <strong>${formatMoney(cashTotal, cur)}</strong>
          </div>
          <div class="cashier-kpi credit">
            <span>آجل</span>
            <strong>${formatMoney(creditTotal, cur)}</strong>
          </div>
          <div class="cashier-kpi total">
            <span>الإجمالي الكلي</span>
            <strong>${formatMoney(grandTotal, cur)}</strong>
          </div>
        </div>

        ${
          daySales.length === 0
            ? `
          <div class="card empty-state">
            ${icon('receipt')}
            <h3>لا توجد مبيعات في ${escapeHtml(formatDateArabic(activeLogDate))}</h3>
            <p>ابدأ بإصدار فاتورة مبيعات جديدة من تبويب «فاتورة مبيعات جديدة» وسيتم حفظها هنا تلقائياً.</p>
          </div>`
            : `
          <div class="stack-sm">
            ${daySales
              .map((s) => {
                const isCredit = s.paymentType === 'credit' || s.paymentType === 'آجل';
                const itemCount = Array.isArray(s.items) ? s.items.length : 0;
                return `
                  <article class="card cashier-sale-card">
                    <div class="row-between" style="align-items:flex-start;gap:10px;">
                      <div style="min-width:0;">
                        <div class="row" style="gap:6px;flex-wrap:wrap;">
                          <span class="cashier-seq-badge num">#${escapeHtml(s.invoiceNumber || s.seq || '—')}</span>
                          <strong class="cashier-cust-name">${escapeHtml(s.customerName || 'عميل نقدي')}</strong>
                          <span class="badge ${isCredit ? 'badge-warn' : 'badge-ok'}">${isCredit ? 'آجل' : 'نقد'}</span>
                        </div>
                        <div class="text-xs text-muted mt-1">
                          <span dir="ltr" class="num">${escapeHtml(formatSaleTime(s.updatedAt || s.createdAt))}</span> • ${escapeHtml(formatItemsCount(itemCount))}${Number(s.discount) > 0 ? ` • خصم: ${escapeHtml(formatMoneyPlain(s.discount, s.currency || cur))}` : ''}${Number(s.previousBalance) > 0 ? ` • <strong style="color:#c2410c;">الرصيد عليكم: ${escapeHtml(formatMoneyPlain(isCredit ? Number(s.previousBalance) + Number(s.total || 0) : Number(s.previousBalance), s.currency || cur))}</strong>` : ''}
                        </div>
                      </div>
                      <div class="cashier-sale-amount">
                        <strong>${formatMoney(s.total, s.currency || cur)}</strong>
                      </div>
                    </div>
                    <div class="cashier-sale-actions mt-2">
                      <button type="button" class="btn btn-secondary btn-sm cashier-sale-text-btn" data-edit-sale="${escapeHtml(s.id)}">
                        ${icon('edit')} <span>تعديل</span>
                      </button>
                      <button type="button" class="btn btn-primary btn-sm cashier-sale-text-btn" data-reprint-sale="${escapeHtml(s.id)}">
                        ${icon('printer')} <span>إعادة طباعة</span>
                      </button>
                      <button type="button" class="btn btn-whatsapp btn-sm cashier-sale-icon-btn" data-share-sale="${escapeHtml(s.id)}" title="مشاركة واتساب (PDF / صورة)" aria-label="مشاركة عبر واتساب">
                        ${icon('whatsapp')}
                      </button>
                      <button type="button" class="btn btn-soft btn-sm cashier-sale-icon-btn" data-pdf-sale="${escapeHtml(s.id)}" title="تصدير PDF حراري" aria-label="PDF حراري">
                        ${icon('download')}
                      </button>
                      <button type="button" class="btn btn-danger btn-sm cashier-sale-icon-btn" data-delete-sale="${escapeHtml(s.id)}" title="حذف الفاتورة" aria-label="حذف الفاتورة">
                        ${icon('trash')}
                      </button>
                    </div>
                  </article>
                `;
              })
              .join('')}
          </div>`
        }
      </div>
    `;
  }

  function buildHtml() {
    return `
      <div class="stack" id="cashier-root">
        ${renderSubTabsHtml()}
        ${subTab === 'log' ? renderDailyLogHtml() : renderNewSaleHtml()}
      </div>
    `;
  }

  function rerender(root) {
    closeAllAutocomplete(root);
    const parent = root?.parentElement;
    if (!parent) return;
    parent.innerHTML = buildHtml();
    bind(parent);
  }

  function updateTotalsDom(root) {
    const totals = calcSaleTotals(saleDraft);
    const subEl = root.querySelector('#c-subtotal');
    if (subEl) subEl.innerHTML = formatMoney(totals.subtotal, cur);
    const discRow = root.querySelector('#c-discount-row');
    const discDisp = root.querySelector('#c-discount-display');
    if (discRow) discRow.style.display = totals.discount > 0 ? '' : 'none';
    if (discDisp) discDisp.innerHTML = `- ${formatMoney(totals.discount, cur)}`;
    const qtyBadge = root.querySelector('#c-total-qty-badge');
    if (qtyBadge) qtyBadge.innerHTML = `(الكمية: <span class="num">${totals.totalQty}</span>)`;
    const grandEl = root.querySelector('#c-grand-total');
    if (grandEl) grandEl.innerHTML = formatMoney(totals.total, cur);
    const tafqeetEl = root.querySelector('#c-tafqeet-box');
    if (tafqeetEl) tafqeetEl.textContent = tafqeetYemeni(totals.total);

    const balBox = root.querySelector('#c-balance-box');
    const balEl = root.querySelector('#c-balance-due');
    const balTaf = root.querySelector('#c-balance-tafqeet');
    if (balBox) {
      balBox.style.display = totals.previousBalance > 0 ? '' : 'none';
      const labelEl = balBox.querySelector('strong');
      if (labelEl) {
        labelEl.textContent = `الرصيد عليكم ${totals.isCredit ? '(السابق + الفاتورة)' : '(الرصيد السابق)'}`;
      }
    }
    if (balEl) balEl.innerHTML = formatMoney(totals.balanceDue, cur);
    if (balTaf) balTaf.textContent = totals.previousBalance > 0 ? tafqeetYemeni(totals.balanceDue) : '';
  }

  function updateRowDom(root, idx) {
    const it = saleDraft.items[idx];
    if (!it) return;
    const qty = Math.max(0, toNumber(it.qty, 0));
    const price = Math.max(0, toNumber(it.unitPrice, 0));
    const lineTotal = roundMoney(qty * price, 2);
    const totalSlot = root.querySelector(`[data-total-slot="${idx}"]`);
    if (totalSlot) {
      totalSlot.textContent = formatMoneyPlain(lineTotal, cur).replace(/\s+\S+$/, '');
    }
    const hintSlot = root.querySelector(`[data-hint-slot="${idx}"]`);
    if (hintSlot) {
      if (saleDraft.freeEntryMode) {
        hintSlot.textContent = '';
      } else {
        const hint = findLatestPurchaseHint(it.name, it.unit, purchaseCatalog, customItems);
        hintSlot.textContent = formatPurchaseHintText(hint, cur, it.name, it.unit);
      }
    }
    updateTotalsDom(root);
  }

  function applyAutoSalePrice(
    idx,
    root,
    { prevUnit = '', prevPrice = 0, forceResetOnMissing = false, showDerivedToast = false } = {}
  ) {
    const it = saleDraft.items[idx];
    if (!it || !String(it.name || '').trim()) return;
    const liveSalePrices = getAllSalePricesSync();
    const liveCustomItems = getCustomItemsSync();
    const resolved = resolveCashierUnitPrice(it.name, it.unit || 'حبة', {
      salePrices: liveSalePrices,
      purchaseCatalog,
      customItems: liveCustomItems,
      getSavedPackFn: getItemPackSync,
      prevUnit,
      prevPrice,
    });

    const priceInput = root.querySelector(`[data-cfield="unitPrice"][data-idx="${idx}"]`);
    if (resolved.price !== null && resolved.price > 0) {
      it.unitPrice = resolved.price;
      if (priceInput) priceInput.value = String(resolved.price);
      updateRowDom(root, idx);
      if (showDerivedToast && resolved.source === 'derived') {
        showToast(
          `تم حساب سعر ال${resolved.subUnit} تلقائياً (${resolved.fromUnit} ÷ ${resolved.packSize}) — يمكنك تعديله وسيُحفظ عند حفظ الفاتورة`,
          'ok',
          3200
        );
      }
    } else if (
      forceResetOnMissing &&
      prevUnit &&
      normalizeUnit(prevUnit) !== normalizeUnit(it.unit || 'حبة')
    ) {
      it.unitPrice = '';
      if (priceInput) priceInput.value = '';
      updateRowDom(root, idx);
    }
  }

  function applyFreeModeAutoPrice(idx, root) {
    const it = saleDraft.items[idx];
    if (!it) return;
    const priceInput = root.querySelector(`[data-cfield="unitPrice"][data-idx="${idx}"]`);
    const name = String(it.name || '').trim();
    const unit = String(it.unit || '').trim();
    if (!name || !unit) {
      it.unitPrice = '';
      if (priceInput) priceInput.value = '';
      updateRowDom(root, idx);
      return;
    }
    const found = getLatestSavedSalePriceSync(name, unit);
    if (found && Number(found.price) > 0) {
      it.unitPrice = found.price;
      if (priceInput) priceInput.value = String(found.price);
    } else {
      it.unitPrice = '';
      if (priceInput) priceInput.value = '';
    }
    updateRowDom(root, idx);
  }

  let popoverDocListener = null;

  function closeFloatingPopover(root) {
    document.getElementById('cashier-floating-popover')?.remove();
    if (popoverDocListener) {
      document.removeEventListener('pointerdown', popoverDocListener, true);
      popoverDocListener = null;
    }
    root?.querySelectorAll?.('[data-qty-popover],[data-unit-popover]').forEach((b) => {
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

  function openQtyPopover(root, idx, anchorEl) {
    const wasOpen =
      anchorEl.getAttribute('aria-expanded') === 'true' &&
      document.getElementById('cashier-floating-popover');
    closeAllAutocomplete(root);
    closeFloatingPopover(root);
    if (wasOpen) return;

    const currentQty = toNumber(saleDraft.items[idx]?.qty, 1);
    const popover = document.createElement('div');
    popover.id = 'cashier-floating-popover';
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
      if (!saleDraft.items[idx]) return;
      saleDraft.items[idx].qty = qtyVal;
      const qtyInput = root.querySelector(`[data-cfield="qty"][data-idx="${idx}"]`);
      if (qtyInput) qtyInput.value = String(qtyVal);
      updateRowDom(root, idx);
      closeFloatingPopover(root);
    });

    document.body.appendChild(popover);
    bindPopoverOutsideClose(root, anchorEl, popover);

    // Gently bring active qty into view if > 15
    const activeCell = popover.querySelector('.cashier-qty-cell.active');
    if (activeCell && currentQty > 15) {
      activeCell.scrollIntoView({ block: 'center' });
    }
  }

  function openUnitPopover(root, idx, anchorEl) {
    const wasOpen =
      anchorEl.getAttribute('aria-expanded') === 'true' &&
      document.getElementById('cashier-floating-popover');
    closeAllAutocomplete(root);
    closeFloatingPopover(root);
    if (wasOpen) return;

    const currentItem = saleDraft.items[idx] || {};
    const currentLabel = getUnitDisplayLabel(currentItem.unit);
    const currentNorm = normalizeUnit(currentLabel);

    const liveSalePrices = getAllSalePricesSync();
    const liveCustomItems = getCustomItemsSync();
    const itemUnitInfo = getItemSpecificUnits(currentItem.name, {
      salePrices: liveSalePrices,
      purchaseCatalog,
      customItems: liveCustomItems,
      getSavedPackFn: getItemPackSync,
      currentUnit: currentItem.unit,
    });

    const popover = document.createElement('div');
    popover.id = 'cashier-floating-popover';
    popover.className = 'cashier-floating-popover';
    popover.setAttribute('role', 'listbox');
    popover.setAttribute('aria-label', 'اختيار الوحدة');

    const formatHintNum = (val) =>
      formatMoneyPlain(roundMoney(Number(val) || 0, 2), cur).replace(/\s+\S+$/, '');

    const renderPopoverList = (showAllUnits) => {
      const restricted = itemUnitInfo.isRegistered && !showAllUnits && itemUnitInfo.units.length > 0;
      const unitsToShow = restricted ? itemUnitInfo.units : activeUnits;

      const unitOptionsHtml = unitsToShow
        .map((u) => {
          const canon = normalizeUnit(u);
          const isActive = canon === currentNorm;
          const pInfo = itemUnitInfo.unitPriceMap.get(canon);
          let priceBadge = '';
          if (itemUnitInfo.isRegistered && pInfo) {
            if (pInfo.salePrice > 0) {
              priceBadge = `<span class="cashier-unit-price-hint num">${escapeHtml(formatHintNum(pInfo.salePrice))}</span>`;
            } else if (pInfo.derivedSalePrice > 0) {
              priceBadge = `<span class="cashier-unit-price-hint derived num">≈ ${escapeHtml(formatHintNum(pInfo.derivedSalePrice))}</span>`;
            }
          }
          return `
            <button type="button" class="cashier-unit-opt ${isActive ? 'active' : ''}" data-pick-unit="${escapeHtml(u)}" role="option" aria-selected="${isActive ? 'true' : 'false'}">
              <span>${escapeHtml(u)}</span>
              <span class="cashier-unit-opt-meta">
                ${priceBadge}
                ${isActive ? '<span class="cashier-unit-check" aria-hidden="true">✓</span>' : ''}
              </span>
            </button>
          `;
        })
        .join('');

      const packNoteHtml =
        restricted && itemUnitInfo.packSize >= 2
          ? `<div class="cashier-unit-pack-note">العبوة محفوظة: <strong class="num">${itemUnitInfo.packSize}</strong> ${escapeHtml(itemUnitInfo.subUnit || 'حبة')}</div>`
          : '';

      const footerBtnHtml = restricted
        ? `<button type="button" class="cashier-unit-opt add-new" data-pick-unit="__SHOW_OTHER_UNITS__">
            <span>+ وحدة أخرى</span>
          </button>`
        : `<button type="button" class="cashier-unit-opt add-new" data-pick-unit="__ADD_UNIT__">
            <span>+ إضافة وحدة جديدة...</span>
          </button>`;

      popover.innerHTML = `
        <div class="cashier-popover-head">${restricted ? 'وحدات الصنف' : showAllUnits ? 'جميع الوحدات العامة' : 'اختر الوحدة'}</div>
        ${packNoteHtml}
        <div class="cashier-unit-list">
          ${unitOptionsHtml}
          ${footerBtnHtml}
        </div>
      `;

      positionPopover(popover, anchorEl, { preferredWidth: restricted ? 196 : 182, maxHeight: 280 });
    };

    renderPopoverList(false);
    anchorEl.setAttribute('aria-expanded', 'true');

    popover.addEventListener('click', async (e) => {
      const pickBtn = e.target.closest('[data-pick-unit]');
      if (!pickBtn) return;
      const val = pickBtn.dataset.pickUnit;

      if (val === '__SHOW_OTHER_UNITS__') {
        e.stopPropagation();
        renderPopoverList(true);
        return;
      }

      closeFloatingPopover(root);
      if (!saleDraft.items[idx]) return;

      let chosen = val;
      if (val === '__ADD_UNIT__') {
        const newUnit = (window.prompt('أدخل اسم الوحدة الجديدة (مثال: ربطة، جوال، تنكة):') || '').trim();
        if (!newUnit) return;
        chosen = newUnit;
        if (!activeUnits.includes(newUnit)) activeUnits.push(newUnit);
        try {
          await onAddUnit?.(newUnit);
        } catch {
          // ignore duplicate
        }
      }

      const prevUnit = saleDraft.items[idx].unit || '';
      const prevPrice = toNumber(saleDraft.items[idx].unitPrice, 0);
      saleDraft.items[idx].unit = chosen;
      if (!activeUnits.includes(chosen)) activeUnits.push(chosen);
      const labelEl = root.querySelector(`[data-unit-label="${idx}"]`);
      if (labelEl) labelEl.textContent = getUnitDisplayLabel(chosen);

      // Smart pricing: pull saved sale price from IndexedDB or divide large unit by packSize!
      applyAutoSalePrice(idx, root, {
        prevUnit,
        prevPrice,
        forceResetOnMissing: itemUnitInfo.isRegistered,
        showDerivedToast: true,
      });
      updateRowDom(root, idx);
    });

    document.body.appendChild(popover);
    bindPopoverOutsideClose(root, anchorEl, popover);
  }

  let acState = {
    idx: null,
    inputEl: null,
    backdropEl: null,
    portalEl: null,
    repositionFn: null,
  };
  let acBaselineHeight = typeof window !== 'undefined' ? window.innerHeight || 0 : 0;

  function closeAllAutocomplete(root) {
    if (acState.repositionFn) {
      window.visualViewport?.removeEventListener('resize', acState.repositionFn);
      window.visualViewport?.removeEventListener('scroll', acState.repositionFn);
      window.removeEventListener('resize', acState.repositionFn);
      window.removeEventListener('scroll', acState.repositionFn, true);
      acState.repositionFn = null;
    }
    document.getElementById('cashier-floating-ac')?.remove();
    document.getElementById('cashier-ac-backdrop')?.remove();
    document.querySelectorAll('.ac-active-input').forEach((el) => el.classList.remove('ac-active-input'));
    document.querySelectorAll('.ac-active-wrap').forEach((el) => el.classList.remove('ac-active-wrap'));
    root?.querySelectorAll?.('.ac-slot').forEach((slot) => {
      slot.innerHTML = '';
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
      (window.innerHeight - vvHeight > 120) ||
      (acBaselineHeight > 0 && acBaselineHeight - vvHeight > 120);

    const kbBarClearance = document.body.classList.contains('pia-kb-bar-open') ? 40 : 0;
    const spaceBelow = vvOffsetTop + vvHeight - kbBarClearance - rect.bottom - 10;
    const spaceAbove = rect.top - vvOffsetTop - 10;
    const openAbove = keyboardOpen || spaceBelow < 220;

    // Smart width matching mobile card proportions without leaving viewport
    const cardWidth = Math.min(Math.max(rect.width + 180, 300), vvWidth - 20);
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

  function renderAutocomplete(root, idx, queryText) {
    closeFloatingPopover(root);
    const inputEl = root.querySelector(`[data-cfield="name"][data-idx="${idx}"]`);
    if (!inputEl) return;

    const nq = normalizeArabic(queryText || '');
    const rawQ = String(queryText || '').trim().toLowerCase();
    const rawMatches = nq || rawQ
      ? suggestions.filter(
          (s) => (nq && s.normName.includes(nq)) || (s.barcode && s.barcode.toLowerCase().includes(rawQ))
        )
      : suggestions;
    const seenNames = new Set();
    const matches = [];
    for (const m of rawMatches) {
      const key = m.normName || normalizeArabic(m.name);
      if (!key || seenNames.has(key)) continue;
      seenNames.add(key);
      matches.push(m);
      if (matches.length >= 20) break;
    }

    // Ensure backdrop + portal exist (reuse when filtering same row to eliminate flicker)
    let backdrop = acState.backdropEl;
    let portal = acState.portalEl;

    if (!backdrop || !portal || acState.idx !== idx || !portal.isConnected) {
      closeAllAutocomplete(root);

      backdrop = document.createElement('div');
      backdrop.id = 'cashier-ac-backdrop';
      backdrop.className = 'cashier-ac-backdrop';
      backdrop.setAttribute('aria-hidden', 'true');
      const onBackdropDismiss = (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeAllAutocomplete(root);
        inputEl.blur();
      };
      backdrop.addEventListener('pointerdown', onBackdropDismiss);
      backdrop.addEventListener('click', onBackdropDismiss);
      document.body.appendChild(backdrop);

      portal = document.createElement('div');
      portal.id = 'cashier-floating-ac';
      portal.className = 'cashier-floating-ac cashier-ac-card';
      portal.setAttribute('role', 'listbox');
      portal.setAttribute('aria-label', 'مقترحات الأصناف');
      document.body.appendChild(portal);

      // Elevate the active input & wrapper cleanly above the focus backdrop
      inputEl.classList.add('ac-active-input');
      inputEl.closest('.ac-wrap')?.classList.add('ac-active-wrap');

      const reposition = () => positionAutocompleteCard(portal, inputEl);
      window.visualViewport?.addEventListener('resize', reposition);
      window.visualViewport?.addEventListener('scroll', reposition);
      window.addEventListener('resize', reposition);
      window.addEventListener('scroll', reposition, true);

      acState = { idx, inputEl, backdropEl: backdrop, portalEl: portal, repositionFn: reposition };
    }

    const isUnitlessFree = Boolean(saleDraft.freeEntryMode);

    if (!matches.length) {
      portal.innerHTML = `
        <div class="cashier-ac-empty">
          لا توجد نتائج مطابقة — اضغط خارج القائمة للاحتفاظ بالاسم كصنف جديد
        </div>
      `;
    } else {
      portal.innerHTML = matches
        .map((m, mi) => {
          let priceHintHtml = '';
          if (!isUnitlessFree) {
            if (m.lastSalePrice) {
              const sNum = formatMoneyPlain(m.lastSalePrice, cur).replace(/\s+\S+$/, '');
              const sUnit = m.lastSaleUnit || m.defaultUnit || 'حبة';
              priceHintHtml = `<span class="ac-row-price sale" dir="rtl"><span class="num">${escapeHtml(sNum)}</span> / ${escapeHtml(sUnit)}</span>`;
            } else if (m.lastPurchasePrice) {
              const pNum = formatMoneyPlain(m.lastPurchasePrice, m.currency || cur).replace(/\s+\S+$/, '');
              const pUnit = m.lastPurchaseUnit || m.defaultUnit || 'حبة';
              priceHintHtml = `<span class="ac-row-price purchase" dir="rtl">شراء: <span class="num">${escapeHtml(pNum)}</span> / ${escapeHtml(pUnit)}</span>`;
            } else {
              priceHintHtml = `<span class="ac-row-price purchase">${escapeHtml(m.defaultUnit || 'حبة')}</span>`;
            }
          }

          return `
            <button
              type="button"
              class="cashier-ac-row ${isUnitlessFree ? 'free-unitless-row' : ''}"
              role="option"
              data-ac-pick="${idx}"
              data-ac-mi="${mi}"
              data-ac-name="${escapeHtml(m.name)}"
              data-ac-unit="${escapeHtml(m.defaultUnit)}"
            >
              <span class="ac-row-name">${escapeHtml(m.name)}</span>
              ${priceHintHtml}
            </button>
          `;
        })
        .join('');

      portal.querySelectorAll('[data-ac-pick]').forEach((btn) => {
        const pickHandler = (e) => {
          e.preventDefault();
          e.stopPropagation();
          const pickedName = btn.dataset.acName;
          const pickedUnit = btn.dataset.acUnit || 'حبة';
          const it = saleDraft.items[idx];
          if (!it) return;
          it.name = pickedName;

          const nameInput = root.querySelector(`[data-cfield="name"][data-idx="${idx}"]`);
          if (nameInput) nameInput.value = pickedName;

          if (saleDraft.freeEntryMode) {
            // Free mode with unitless suggestions: populate item NAME only, clear Unit (and Price), focus Unit for manual entry
            it.freeEntry = true;
            it.unit = '';
            it.unitPrice = '';
            const unitInput = root.querySelector(`input[data-cfield="unit"][data-idx="${idx}"]`);
            if (unitInput) unitInput.value = '';
            const priceInput = root.querySelector(`[data-cfield="unitPrice"][data-idx="${idx}"]`);
            if (priceInput) priceInput.value = '';
            closeAllAutocomplete(root);
            updateRowDom(root, idx);
            if (unitInput) {
              unitInput.focus();
            } else {
              const qtyInput = root.querySelector(`[data-cfield="qty"][data-idx="${idx}"]`);
              if (qtyInput) {
                qtyInput.focus();
                scheduleNumericFocusCaret(qtyInput);
              }
            }
            return;
          }

          it.unit = pickedUnit;
          if (!activeUnits.includes(pickedUnit)) activeUnits.push(pickedUnit);

          const labelEl = root.querySelector(`[data-unit-label="${idx}"]`);
          if (labelEl) labelEl.textContent = getUnitDisplayLabel(pickedUnit);

          // Auto-fill last saved or derived sale price for (name, unit)
          const resolvedPick = resolveCashierUnitPrice(pickedName, pickedUnit, {
            salePrices: getAllSalePricesSync(),
            purchaseCatalog,
            customItems: getCustomItemsSync(),
            getSavedPackFn: getItemPackSync,
          });
          const priceInput = root.querySelector(`[data-cfield="unitPrice"][data-idx="${idx}"]`);
          if (resolvedPick.price !== null && resolvedPick.price > 0) {
            it.unitPrice = resolvedPick.price;
            if (priceInput) priceInput.value = String(resolvedPick.price);
          } else {
            it.unitPrice = '';
            if (priceInput) priceInput.value = '';
          }

          closeAllAutocomplete(root);
          updateRowDom(root, idx);
          // Keep soft keyboard open and jump straight to Quantity with smart caret/select
          const qtyInput = root.querySelector(`[data-cfield="qty"][data-idx="${idx}"]`);
          if (qtyInput) {
            qtyInput.focus();
            scheduleNumericFocusCaret(qtyInput);
          }
        };
        btn.addEventListener('pointerdown', pickHandler);
        btn.addEventListener('mousedown', (e) => e.preventDefault());
      });
    }

    positionAutocompleteCard(portal, inputEl);
  }

  function appendParsedOrderItems(parsedItems, customerName, root) {
    if (customerName && (!saleDraft.customerName || saleDraft.customerName.trim() === 'عميل نقدي')) {
      saleDraft.customerName = customerName.trim();
    }
    // Remove trailing completely empty starter row before appending
    saleDraft.items = (saleDraft.items || []).filter(
      (it) => String(it.name || '').trim() || toNumber(it.unitPrice, 0) > 0
    );
    for (const raw of parsedItems) {
      const name = String(raw.name || '').trim();
      if (!name) continue;
      const unit = String(raw.unit || 'حبة').trim() || 'حبة';
      const qty = toNumber(raw.qty, 1) || 1;
      const saved = getSalePriceSync(name, unit);
      if (!activeUnits.includes(unit)) activeUnits.push(unit);
      saleDraft.items.push({
        name,
        unit,
        qty,
        unitPrice: saved && saved.price > 0 ? saved.price : '',
      });
    }
    if (saleDraft.items.length === 0) {
      saleDraft.items.push({ name: '', unit: 'حبة', qty: 1, unitPrice: '' });
    }
    rerender(root.querySelector('#cashier-root'));
  }

  function buildValidatedSaleObject(overrideMeta = {}) {
    const validItems = (saleDraft.items || [])
      .map((it) => {
        const name = String(it.name || '').trim();
        const unit = String(it.unit || 'حبة').trim() || 'حبة';
        const qty = Math.max(0, toNumber(it.qty, 0));
        const unitPrice = Math.max(0, toNumber(it.unitPrice, 0));
        return { name, unit, qty, unitPrice, lineTotal: roundMoney(qty * unitPrice, 2) };
      })
      .filter((it) => it.name && it.qty > 0);

    if (validItems.length === 0) return null;

    const subtotal = roundMoney(
      validItems.reduce((sum, it) => sum + it.lineTotal, 0),
      2
    );
    const discount = Math.max(0, toNumber(saleDraft.discount, 0));
    const total = Math.max(0, roundMoney(subtotal - discount, 2));
    const previousBalance = Math.max(0, toNumber(saleDraft.previousBalance, 0));
    const isCredit = saleDraft.paymentType === 'credit' || saleDraft.paymentType === 'آجل';
    const balanceDue =
      previousBalance > 0
        ? roundMoney(isCredit ? previousBalance + total : previousBalance, 2)
        : 0;

    return {
      id: saleDraft.id || uid('sale'),
      seq: overrideMeta.seq ?? saleDraft.seq,
      invoiceNumber: overrideMeta.invoiceNumber ?? (saleDraft.invoiceNumber || 'معاينة'),
      date: saleDraft.date || todayISO(),
      customerName: String(saleDraft.customerName || '').trim() || 'عميل نقدي',
      paymentType: isCredit ? 'credit' : 'cash',
      previousBalance,
      balanceDue,
      currency: cur,
      subtotal,
      discount,
      total,
      items: validItems,
      createdAt: saleDraft.createdAt || Date.now(),
    };
  }

  function openWhatsappOrderModal(root) {
    openModal({
      title: 'لصق طلب عميل (واتساب)',
      bodyHtml: `
        <div class="stack-sm">
          <p class="text-xs text-muted" style="margin:0;line-height:1.55;">
            الصق رسالة طلب العميل من واتساب ليتم فرزها تلقائياً وإسقاط الأصناف في الجدول (مع استرجاع آخر سعر بيع إن كان محفوظاً). يعمل بالذكاء الاصطناعي ومع محلل عربي محلي أوفلاين.
          </p>
          <div class="field">
            <label for="wa-order-text">نص رسالة الطلب</label>
            <textarea
              id="wa-order-text"
              class="textarea"
              rows="7"
              placeholder="مثال:&#10;العميل: بقالة الأمل&#10;2 كرتون ماء شملان&#10;3 شدة عصير راني&#10;1 كيس سكر أبيض"
            ></textarea>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-wa-fill-sample" style="align-self:flex-start;">
            ${icon('sparkles')} إدراج مثال تجريبي
          </button>
        </div>
      `,
      footerHtml: `
        <button type="button" class="btn btn-whatsapp flex-1" id="btn-wa-parse-now">
          ${icon('sparkles')} <span>تحليل وإسقاط في الجدول</span>
        </button>
      `,
      onMount(modalRoot) {
        const ta = modalRoot.querySelector('#wa-order-text');
        const parseBtn = modalRoot.querySelector('#btn-wa-parse-now');
        modalRoot.querySelector('#btn-wa-fill-sample')?.addEventListener('click', () => {
          if (ta) {
            ta.value = `السلام عليكم\nالعميل: بقالة الأمل\n2 كرتون ماء شملان\n3 شدة عصير راني\n1 كيس سكر أبيض`;
          }
        });
        parseBtn?.addEventListener('click', async () => {
          const text = ta?.value?.trim() || '';
          if (!text) {
            showToast('يرجى لصق نص طلب العميل أولاً', 'warn');
            return;
          }
          parseBtn.disabled = true;
          parseBtn.innerHTML = `<span class="spinner"></span><span>جاري التحليل...</span>`;
          const res = await parseSalesOrderWithAI({ text, settings });
          if (!res.ok) {
            parseBtn.disabled = false;
            parseBtn.innerHTML = `${icon('sparkles')}<span>تحليل وإسقاط في الجدول</span>`;
            showToast(res.error || 'تعذر استخراج أصناف واضحة', 'danger', 4200);
            return;
          }
          closeModal();
          appendParsedOrderItems(res.items, res.customerName, root);
          showToast(
            res.source === 'ai_gemini'
              ? `تم استخراج ${res.items.length} أصناف بالذكاء الاصطناعي (${res.model})`
              : `تم استخراج ${res.items.length} أصناف بالمحلل المحلي`,
            'ok',
            3200
          );
          if (res.fallbackNotice && res.source !== 'ai_gemini') {
            console.info(res.fallbackNotice);
          }
        });
      },
    });
  }

  function bind(root) {
    root.querySelector('#btn-cashier-back')?.addEventListener('click', () => onBack?.());

    // Inner 2-tab switch
    root.querySelectorAll('[data-cashier-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        onChangeSubTab?.(btn.dataset.cashierTab);
      });
    });

    // Compact fixed AI Chat shortcut inside Cashier header bar
    root.querySelector('#btn-cashier-ai-shortcut')?.addEventListener('click', () => {
      onOpenAssistant?.({ startVoice: false });
    });

    if (pendingAutoWa && subTab === 'new') {
      pendingAutoWa = false;
      setTimeout(() => {
        openWhatsappOrderModal(root);
      }, 40);
    }

    // ----- Daily Log View bindings -----
    if (subTab === 'log') {
      root.querySelector('#c-log-date')?.addEventListener('change', (e) => {
        onChangeLogDate?.(e.target.value || todayISO());
      });

      root.querySelectorAll('[data-edit-sale]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            const saleId = btn.dataset.editSale;
            const sale = getSalesByDateSync(activeLogDate).find((s) => s.id === saleId);
            if (!sale) {
              showToast('لم يتم العثور على الفاتورة في سجل هذا اليوم', 'warn');
              return;
            }
            // فتح بيع للتعديل يستبدل مسودة الكاشير الحالية؛ أكّد إن كانت غير محفوظة.
            const proceed = await confirmLeaveIfDirty(
              () => isCashierDirty(saleDraft),
              'لديك مسودة بيع غير محفوظة في الكاشير. فتح هذه الفاتورة للتعديل سيمسح المسودة الحالية. متابعة؟'
            );
            if (!proceed) return;
            const nextDraft = buildEditableSaleDraft(sale, {
              fallbackCurrency: cur,
              fallbackDate: todayISO(),
            });
            onReplaceDraft?.(nextDraft);
            onChangeSubTab?.('new');
            showToast(`تم فتح الفاتورة #${sale.invoiceNumber || '—'} للتعديل`, 'default');
          } catch (err) {
            showToast(`تعذر فتح الفاتورة للتعديل: ${err?.message || 'خطأ غير متوقع'}`, 'danger', 4200);
          }
        });
      });

      root.querySelectorAll('[data-reprint-sale]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const sale = getSalesByDateSync(activeLogDate).find((s) => s.id === btn.dataset.reprintSale);
          if (!sale) return;
          handleThermalBluetoothPrint(sale, settings, getSalesPrintOptions(sale));
        });
      });

      root.querySelectorAll('[data-share-sale]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const sale = getSalesByDateSync(activeLogDate).find((s) => s.id === btn.dataset.shareSale);
          if (!sale) return;
          openShareInvoiceWhatsAppModal(sale, settings, getSalesPrintOptions(sale));
        });
      });

      root.querySelectorAll('[data-pdf-sale]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const sale = getSalesByDateSync(activeLogDate).find((s) => s.id === btn.dataset.pdfSale);
          if (!sale) return;
          openThermalPdfModal(sale, settings, getSalesPrintOptions(sale));
        });
      });

      root.querySelectorAll('[data-delete-sale]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const sale = getSalesByDateSync(activeLogDate).find((s) => s.id === btn.dataset.deleteSale);
          if (!sale) return;
          if (!confirm(`هل تريد حذف فاتورة المبيعات #${sale.invoiceNumber}؟`)) return;
          await deleteSale(sale.id);
          showToast(`تم حذف الفاتورة #${sale.invoiceNumber}`, 'ok');
          rerender(root.querySelector('#cashier-root'));
        });
      });
      return;
    }

    // ----- New Sale View bindings -----
    root.querySelector('#btn-cancel-sale-edit')?.addEventListener('click', async () => {
      const wasCleanSaved = Boolean(saleDraft._justSaved) && isSaleSavedAndClean(saleDraft);
      const proceed = await confirmLeaveIfDirty(
        () => isCashierDirty(saleDraft),
        'لديك تعديلات غير محفوظة على هذه الفاتورة. إلغاء التعديل وفقدانها؟'
      );
      if (!proceed) return;
      onReplaceDraft?.(createEmptySaleDraft(settings));
      onChangeSubTab?.('new');
      showToast(wasCleanSaved ? 'بدأت فاتورة مبيعات جديدة' : 'تم إلغاء التعديل وبدء فاتورة جديدة', 'default');
    });

    // Cleanly dismiss open autocomplete/popovers when floating keyboard toolbar buttons are tapped
    if (window.__piaCashierDismissHandler) {
      document.removeEventListener('pia:kb-nav-dismiss-popups', window.__piaCashierDismissHandler);
    }
    window.__piaCashierDismissHandler = () => {
      closeAllAutocomplete(root);
      closeFloatingPopover(root);
    };
    document.addEventListener('pia:kb-nav-dismiss-popups', window.__piaCashierDismissHandler);

    // Collapsible single-line meta header toggle
    const metaAcc = root.querySelector('#cashier-meta-accordion');
    const metaToggle = root.querySelector('#btn-toggle-cashier-meta');
    metaToggle?.addEventListener('click', () => {
      metaExpanded = !metaExpanded;
      metaAcc?.classList.toggle('open', metaExpanded);
      metaToggle.setAttribute('aria-expanded', metaExpanded ? 'true' : 'false');
    });

    const isHeaderNextKey = (e) =>
      e.key === 'Enter' || e.keyCode === 13 || (e.key === 'Tab' && !e.shiftKey);

    const cCustomer = root.querySelector('#c-customer');
    const cPrevBalance = root.querySelector('#c-prev-balance');
    const cDiscount = root.querySelector('#c-discount');

    cCustomer?.addEventListener('input', (e) => {
      saleDraft.customerName = e.target.value;
      updateMetaSummaryDom(root);
    });
    cCustomer?.addEventListener('focus', (e) => {
      scheduleTextCaretAtEnd(e.target);
    });
    cCustomer?.addEventListener('keydown', (e) => {
      if (isHeaderNextKey(e) && cPrevBalance) {
        e.preventDefault();
        cPrevBalance.focus();
        scheduleSelectAll(cPrevBalance, 30);
      }
    });

    cPrevBalance?.addEventListener('input', (e) => {
      saleDraft.previousBalance = e.target.value;
      updateTotalsDom(root);
      updateMetaSummaryDom(root);
    });
    cPrevBalance?.addEventListener('focus', (e) => {
      scheduleSelectAll(e.target, 30);
    });
    cPrevBalance?.addEventListener('keydown', (e) => {
      if (isHeaderNextKey(e) && cDiscount) {
        e.preventDefault();
        cDiscount.focus();
        scheduleSelectAll(cDiscount, 30);
      }
    });

    root.querySelector('#c-date')?.addEventListener('change', (e) => {
      saleDraft.date = e.target.value || todayISO();
      updateMetaSummaryDom(root);
    });

    cDiscount?.addEventListener('input', (e) => {
      saleDraft.discount = Math.max(0, toNumber(e.target.value, 0));
      updateTotalsDom(root);
      updateMetaSummaryDom(root);
    });
    cDiscount?.addEventListener('focus', (e) => {
      scheduleSelectAll(e.target, 30);
    });
    cDiscount?.addEventListener('keydown', (e) => {
      if (isHeaderNextKey(e)) {
        const firstItemInput = root.querySelector('[data-cfield="name"][data-idx="0"]');
        if (firstItemInput) {
          e.preventDefault();
          firstItemInput.focus();
          scheduleTextCaretAtEnd(firstItemInput);
        }
      }
    });
    root.querySelectorAll('[data-pay-type]').forEach((btn) => {
      btn.addEventListener('click', () => {
        saleDraft.paymentType = btn.dataset.payType;
        root.querySelectorAll('[data-pay-type]').forEach((b) =>
          b.classList.toggle('active', b.dataset.payType === saleDraft.paymentType)
        );
        updateTotalsDom(root);
        updateMetaSummaryDom(root);
      });
    });

    // Entry Method B: WhatsApp Paste
    root.querySelector('#btn-cashier-wa')?.addEventListener('click', () => {
      openWhatsappOrderModal(root);
    });

    // Entry Method C: Order Sheet Photo
    const photoInput = root.querySelector('#input-cashier-order-photo');
    root.querySelector('#btn-cashier-photo')?.addEventListener('click', () => {
      photoInput?.click();
    });
    photoInput?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      aiBusy = true;
      aiStatusText = 'جاري ضغط الصورة وقراءة ورقة الطلبات بالذكاء الاصطناعي...';
      rerender(root.querySelector('#cashier-root'));
      try {
        const compressed = await compressInvoiceImage(file, { enhanceContrast: true });
        const res = await parseSalesOrderWithAI({
          imageBase64: compressed.base64,
          mimeType: compressed.mimeType,
          settings,
        });
        aiBusy = false;
        if (!res.ok) {
          rerender(root.querySelector('#cashier-root'));
          showToast(res.error || 'تعذر قراءة ورقة الطلبات', 'danger', 4500);
          return;
        }
        appendParsedOrderItems(res.items, res.customerName, root);
        showToast(
          `تم استخراج ${res.items.length} أصناف من الصورة (${res.model || 'AI'}) — راجع الأسعار قبل الحفظ`,
          'ok',
          3800
        );
      } catch (err) {
        aiBusy = false;
        rerender(root.querySelector('#cashier-root'));
        showToast(err?.message || 'تعذر تحليل الصورة', 'danger');
      }
    });

    // Free-Entry Quick Toggle Button («إدخال حر سريع»)
    root.querySelector('#btn-cashier-free-entry')?.addEventListener('click', () => {
      closeAllAutocomplete(root);
      closeFloatingPopover(root);
      saleDraft.freeEntryMode = !saleDraft.freeEntryMode;
      if (saleDraft.freeEntryMode) {
        // Clear untouched default "حبة" on empty rows so user types unit manually
        for (const it of saleDraft.items || []) {
          if (!String(it.name || '').trim() && !toNumber(it.unitPrice, 0) && it.unit === 'حبة') {
            it.unit = '';
          }
        }
      }
      rerender(root.querySelector('#cashier-root'));
      showToast(
        saleDraft.freeEntryMode
          ? getFreeModeSuggestItems()
            ? 'تم تفعيل «إدخال حر سريع» — اختر الصنف ثم اكتب الوحدة لجلب آخر سعر تلقائياً'
            : 'تم تفعيل وضع «إدخال حر سريع»'
          : 'تم الرجوع للوضع العادي بالمقترحات وقائمة الوحدات',
        'default',
        2400
      );
    });

    // Free-Entry sub-toggle: show item name suggestions WITHOUT unit options
    root.querySelector('#btn-cashier-free-suggest')?.addEventListener('click', () => {
      closeAllAutocomplete(root);
      const next = !getFreeModeSuggestItems();
      setFreeModeSuggestItems(next);
      rerender(root.querySelector('#cashier-root'));
      showToast(
        next
          ? 'تم تفعيل ظهور أسماء الأصناف بدون خيارات الوحدات في الفاتورة الحرة'
          : 'تم إيقاف مقترحات الأصناف في الوضع الحر',
        'default',
        2400
      );
    });

    const cashierItemsBody = root.querySelector('#cashier-items-body');
    if (cashierItemsBody) {
      bindInvoiceSearch({
        root,
        idPrefix: 'cashier-inv-search',
        getItems: () => saleDraft.items || [],
        getRowElements: (idx) => [cashierItemsBody.querySelector(`[data-row-idx="${idx}"]`)],
        tbodyEl: cashierItemsBody,
        colSpan: 5,
        getState: () => itemSearchState,
        setState: (next) => {
          itemSearchState = { ...itemSearchState, ...next };
        },
      });
    }

    // Entry Method D: Quick Manual Row Add
    root.querySelector('#btn-cashier-add-row')?.addEventListener('click', () => {
      itemSearchState = { open: false, query: '' };
      const freeModeNow = Boolean(saleDraft.freeEntryMode);
      saleDraft.items.push({
        name: '',
        unit: freeModeNow ? '' : 'حبة',
        qty: 1,
        unitPrice: '',
        ...(freeModeNow ? { freeEntry: true } : {}),
      });
      const newIdx = saleDraft.items.length - 1;
      rerender(root.querySelector('#cashier-root'));
      setTimeout(() => {
        root.querySelector(`[data-cfield="name"][data-idx="${newIdx}"]`)?.focus();
      }, 30);
    });

    const isNextKey = (e) =>
      e.key === 'Enter' || e.keyCode === 13 || (e.key === 'Tab' && !e.shiftKey);

    const focusTextAtEnd = (el) => {
      if (!el) return;
      el.focus();
      scheduleTextCaretAtEnd(el);
    };

    const focusNumericSmart = (el) => {
      if (!el) return;
      el.focus();
      scheduleNumericFocusCaret(el);
    };

    const focusNameRowWithScroll = (targetIdx) => {
      const targetInput = root.querySelector(`[data-cfield="name"][data-idx="${targetIdx}"]`);
      if (!targetInput) return;
      // Scroll smoothly so the row appears clearly above the soft keyboard
      try {
        targetInput.closest('.cashier-item-card, tr')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch {
        targetInput.scrollIntoView();
      }
      targetInput.focus({ preventScroll: true });
      scheduleTextCaretAtEnd(targetInput);
      // Keep floating autocomplete card aligned once smooth scroll settles
      if (!saleDraft.freeEntryMode || getFreeModeSuggestItems()) {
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
    };

    const advanceFromPriceRow = (idx) => {
      const nextIdx = idx + 1;
      if (nextIdx < saleDraft.items.length) {
        focusNameRowWithScroll(nextIdx);
        return;
      }
      // Last row: auto-append a brand-new empty row (same as "+ إضافة صنف")
      const freeModeNow = Boolean(saleDraft.freeEntryMode);
      saleDraft.items.push({
        name: '',
        unit: freeModeNow ? '' : 'حبة',
        qty: 1,
        unitPrice: '',
        ...(freeModeNow ? { freeEntry: true } : {}),
      });
      rerender(root.querySelector('#cashier-root'));
      // Focus synchronously so Android keeps the soft keyboard open smoothly
      focusNameRowWithScroll(saleDraft.items.length - 1);
    };

    // Row bindings
    root.querySelectorAll('[data-remove-row]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.removeRow);
        if (saleDraft.items.length <= 1) {
          saleDraft.items = [{ name: '', unit: saleDraft.freeEntryMode ? '' : 'حبة', qty: 1, unitPrice: '' }];
        } else {
          saleDraft.items.splice(idx, 1);
        }
        rerender(root.querySelector('#cashier-root'));
      });
    });

    root.querySelectorAll('[data-cfield="name"]').forEach((input) => {
      const idx = Number(input.dataset.idx);
      const canSuggestNow = () => !saleDraft.freeEntryMode || getFreeModeSuggestItems();
      input.addEventListener('focus', () => {
        scheduleTextCaretAtEnd(input);
        if (canSuggestNow()) {
          renderAutocomplete(root, idx, input.value);
        }
      });
      input.addEventListener('input', () => {
        if (!saleDraft.items[idx]) return;
        saleDraft.items[idx].name = input.value;
        if (saleDraft.freeEntryMode) {
          saleDraft.items[idx].freeEntry = true;
        }
        if (canSuggestNow()) {
          renderAutocomplete(root, idx, input.value);
        }
        updateRowDom(root, idx);
      });
      input.addEventListener('keydown', (e) => {
        if (isNextKey(e)) {
          e.preventDefault();
          if (saleDraft.items[idx]) {
            saleDraft.items[idx].name = input.value;
            if (saleDraft.freeEntryMode) {
              saleDraft.items[idx].freeEntry = true;
            } else if (String(input.value || '').trim() && !toNumber(saleDraft.items[idx].unitPrice, 0)) {
              applyAutoSalePrice(idx, root);
            }
          }
          closeAllAutocomplete(root);
          if (saleDraft.freeEntryMode) {
            // Free-entry chain: الصنف -> الوحدة (محدّدة بالكامل) -> الكمية -> السعر -> صف جديد
            const unitInput = root.querySelector(`[data-cfield="unit"][data-idx="${idx}"]`);
            if (unitInput) {
              unitInput.focus();
              scheduleSelectAll(unitInput);
            }
          } else {
            // Normal mode: close autocomplete & keep manual text, jump straight to الكمية
            const qtyInput = root.querySelector(`[data-cfield="qty"][data-idx="${idx}"]`);
            focusNumericSmart(qtyInput);
          }
        }
      });
      input.addEventListener('blur', () => {
        if (saleDraft.freeEntryMode && !getFreeModeSuggestItems()) return;
        setTimeout(() => {
          if (document.activeElement !== input && acState.inputEl === input) {
            closeAllAutocomplete(root);
          }
        }, 160);
        if (saleDraft.freeEntryMode) return;
        // Check if exact name matches saved sale price and price is empty
        const it = saleDraft.items[idx];
        if (it && String(it.name || '').trim() && !toNumber(it.unitPrice, 0)) {
          applyAutoSalePrice(idx, root);
        }
      });
    });

    // Free-entry direct text input for Unit (auto-fetches last saved price matching item name + unit)
    root.querySelectorAll('input[data-cfield="unit"]').forEach((input) => {
      const idx = Number(input.dataset.idx);
      let lastLookupKey = `${normalizeArabic(saleDraft.items[idx]?.name || '')}__${normalizeUnit(input.value || '')}`;
      const runAutoLookup = (force = false) => {
        const it = saleDraft.items[idx];
        if (!it) return;
        const curKey = `${normalizeArabic(it.name || '')}__${normalizeUnit(it.unit || '')}`;
        if (!force && curKey === lastLookupKey) return;
        lastLookupKey = curKey;
        applyFreeModeAutoPrice(idx, root);
      };
      input.addEventListener('focus', () => {
        if (input.value) scheduleSelectAll(input);
      });
      input.addEventListener('input', () => {
        if (!saleDraft.items[idx]) return;
        saleDraft.items[idx].unit = input.value;
        saleDraft.items[idx].freeEntry = true;
        runAutoLookup(true);
      });
      input.addEventListener('keydown', (e) => {
        if (isNextKey(e)) {
          e.preventDefault();
          if (saleDraft.items[idx]) {
            saleDraft.items[idx].unit = input.value;
            saleDraft.items[idx].freeEntry = true;
            runAutoLookup(false);
          }
          const qtyInput = root.querySelector(`[data-cfield="qty"][data-idx="${idx}"]`);
          focusNumericSmart(qtyInput);
        }
      });
      input.addEventListener('blur', () => {
        if (!saleDraft.items[idx]) return;
        saleDraft.items[idx].unit = input.value;
        runAutoLookup(false);
      });
    });

    root.querySelectorAll('[data-unit-popover]').forEach((btn) => {
      const idx = Number(btn.dataset.unitPopover);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openUnitPopover(root, idx, btn);
      });
    });

    root.querySelectorAll('[data-qty-popover]').forEach((btn) => {
      const idx = Number(btn.dataset.qtyPopover);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openQtyPopover(root, idx, btn);
      });
    });

    root.querySelectorAll('[data-cfield="qty"]').forEach((input) => {
      const idx = Number(input.dataset.idx);
      input.addEventListener('focus', () => {
        scheduleNumericFocusCaret(input);
      });
      input.addEventListener('input', () => {
        if (!saleDraft.items[idx]) return;
        saleDraft.items[idx].qty = input.value;
        if (saleDraft.freeEntryMode) {
          saleDraft.items[idx].freeEntry = true;
        }
        updateRowDom(root, idx);
      });
      input.addEventListener('keydown', (e) => {
        if (isNextKey(e)) {
          e.preventDefault();
          const priceInput = root.querySelector(`[data-cfield="unitPrice"][data-idx="${idx}"]`);
          if (priceInput) {
            priceInput.focus();
            scheduleSelectAll(priceInput, 30);
          }
        }
      });
    });

    root.querySelectorAll('[data-cfield="unitPrice"]').forEach((input) => {
      const idx = Number(input.dataset.idx);
      input.addEventListener('focus', () => {
        scheduleSelectAll(input, 30);
      });
      input.addEventListener('input', () => {
        if (!saleDraft.items[idx]) return;
        saleDraft.items[idx].unitPrice = input.value;
        if (saleDraft.freeEntryMode) {
          saleDraft.items[idx].freeEntry = true;
        }
        updateRowDom(root, idx);
      });
      input.addEventListener('keydown', (e) => {
        if (isNextKey(e)) {
          e.preventDefault();
          if (saleDraft.items[idx]) {
            saleDraft.items[idx].unitPrice = input.value;
            if (saleDraft.freeEntryMode) saleDraft.items[idx].freeEntry = true;
          }
          advanceFromPriceRow(idx);
        }
      });
    });

    // Click outside closes autocomplete dropdown and floating qty/unit popover
    root.addEventListener('click', (e) => {
      if (!e.target.closest('.ac-wrap') && !e.target.closest('#cashier-floating-ac')) {
        closeAllAutocomplete(root);
      }
      if (
        !e.target.closest('[data-unit-popover]') &&
        !e.target.closest('[data-qty-popover]') &&
        !e.target.closest('#cashier-floating-popover')
      ) {
        closeFloatingPopover(root);
      }
    });

    // Preview button (without saving)
    root.querySelector('#btn-cashier-preview')?.addEventListener('click', () => {
      const previewSale = buildValidatedSaleObject({
        invoiceNumber: saleDraft.invoiceNumber || 'معاينة',
      });
      if (!previewSale) {
        showToast('أضف صنفاً واحداً على الأقل للمعاينة', 'warn');
        return;
      }
      openThermalPreviewModal(previewSale, settings, null, getSalesPrintOptions(previewSale));
    });

    // Share via WhatsApp button (PDF or PNG image, without forcing save)
    root.querySelector('#btn-cashier-share-wa')?.addEventListener('click', () => {
      const shareSale = buildValidatedSaleObject({
        invoiceNumber: saleDraft.invoiceNumber || 'مسودة',
      });
      if (!shareSale) {
        showToast('أضف صنفاً واحداً على الأقل للمشاركة', 'warn');
        return;
      }
      openShareInvoiceWhatsAppModal(shareSale, settings, getSalesPrintOptions(shareSale));
    });

    let isSavingSale = false;
    const setCheckoutButtonsDisabled = (disabled) => {
      ['#btn-cashier-save', '#btn-cashier-print', '#btn-cashier-save-print'].forEach((sel) => {
        const el = root.querySelector(sel);
        if (el) el.disabled = Boolean(disabled);
      });
    };

    async function persistCurrentSale({ keepDraft = true } = {}) {
      if (isSavingSale) return { ok: false, skipped: true };
      const candidate = buildValidatedSaleObject({
        invoiceNumber: saleDraft.invoiceNumber || '',
      });
      if (!candidate) {
        showToast('يرجى إدخال اسم صنف وكمية أكبر من صفر', 'warn');
        return { ok: false, invalid: true };
      }

      // If this invoice is already saved with the exact same content, reuse it without duplicating or rewriting.
      if (isSaleSavedAndClean(saleDraft)) {
        return {
          ok: true,
          sale: {
            ...candidate,
            seq: saleDraft.seq,
            invoiceNumber: saleDraft.invoiceNumber,
          },
          alreadySaved: true,
          wasEditing: true,
        };
      }

      isSavingSale = true;
      setCheckoutButtonsDisabled(true);
      try {
        // Collect non-free-entry items for permanent customItems catalog storage
        const persistableCustomItems = (saleDraft.items || [])
          .filter((raw) => !raw.freeEntry)
          .map((raw) => ({
            name: String(raw.name || '').trim(),
            unit: String(raw.unit || 'حبة').trim() || 'حبة',
            qty: Math.max(0, toNumber(raw.qty, 0)),
          }))
          .filter((it) => it.name && it.qty > 0);

        // Collect all items with a valid price for smart non-duplicate pricing storage
        const priceEntriesToCheck = (candidate.items || [])
          .filter((it) => it.name && it.qty > 0 && it.unitPrice > 0)
          .map((it) => ({
            name: it.name,
            unit: it.unit,
            price: it.unitPrice,
          }));

        const wasEditing = Boolean(saleDraft.isEditing && saleDraft.invoiceNumber);
        let seq = candidate.seq;
        let invoiceNumber = candidate.invoiceNumber;
        if (!wasEditing) {
          const next = await getNextSaleNumber();
          seq = next.seq;
          invoiceNumber = next.invoiceNumber;
        }

        const savedSale = await saveSale({
          ...candidate,
          seq,
          invoiceNumber,
        });

        const persistTasks = [];
        if (priceEntriesToCheck.length > 0) {
          persistTasks.push(saveSalePricesBulk(priceEntriesToCheck));
        }
        if (persistableCustomItems.length > 0) {
          persistTasks.push(
            addCustomItemsBulk(
              persistableCustomItems.map((it) => ({
                name: it.name,
                unit: it.unit,
              }))
            )
          );
        }
        if (persistTasks.length > 0) {
          await Promise.all(persistTasks);
        }

        const nextDraft = keepDraft
          ? {
              ...buildEditableSaleDraft(savedSale, {
                fallbackCurrency: cur,
                fallbackDate: todayISO(),
              }),
              _justSaved: true,
            }
          : null;

        onSaleSaved?.(savedSale, { keepDraft, nextDraft });
        return { ok: true, sale: savedSale, alreadySaved: false, wasEditing };
      } catch (err) {
        showToast(`تعذر حفظ الفاتورة: ${err?.message || 'خطأ غير متوقع'}`, 'danger', 4200);
        return { ok: false, error: err };
      } finally {
        isSavingSale = false;
        setCheckoutButtonsDisabled(false);
      }
    }

    async function printSaleWithFeedback(saleObj, { label = '', isDraft = false, afterSave = false } = {}) {
      const printRes = await handleThermalBluetoothPrint(saleObj, settings, {
        ...getSalesPrintOptions(saleObj),
        silentSuccessToast: true,
      });
      const numTag = saleObj?.invoiceNumber && saleObj.invoiceNumber !== 'مسودة' ? ` #${saleObj.invoiceNumber}` : '';

      if (afterSave) {
        if (printRes?.ok && printRes.mode !== 'a4') {
          showToast(`تم الحفظ والطباعة${numTag}`, 'ok', 3200);
        } else if (printRes?.ok && printRes.mode === 'a4') {
          showToast(`تم الحفظ${numTag} — جاري تجهيز PDF للطباعة`, 'ok', 3200);
        } else if (printRes?.pendingPicker) {
          showToast(`تم الحفظ${numTag} — اختر الطابعة لإكمال الطباعة`, 'default', 3400);
        } else if (printRes?.cancelled) {
          showToast(`تم الحفظ${numTag}، وأُلغيت الطباعة`, 'warn', 3600);
        } else {
          showToast(
            `تم الحفظ${numTag}، لكن تعذرت الطباعة: ${printRes?.error || 'تحقق من اتصال الطابعة'}`,
            'danger',
            4600
          );
        }
        return printRes;
      }

      if (printRes?.ok && printRes.mode !== 'a4') {
        showToast(isDraft ? 'تمت الطباعة (مسودة غير محفوظة)' : `تمت الطباعة${label || numTag}`, 'ok', 3000);
      } else if (printRes?.ok && printRes.mode === 'a4') {
        showToast(isDraft ? 'تجهيز PDF للمسودة غير المحفوظة' : `تجهيز PDF للفاتورة${label || numTag}`, 'default', 2600);
      } else if (printRes?.cancelled) {
        showToast('أُلغيت الطباعة', 'warn', 2600);
      } else if (!printRes?.pendingPicker) {
        showToast(`تعذرت الطباعة: ${printRes?.error || 'تحقق من اتصال الطابعة'}`, 'danger', 4200);
      }
      return printRes;
    }

    async function runSaveAndPrintFlow() {
      const saveRes = await persistCurrentSale({ keepDraft: true });
      if (!saveRes?.ok) return;
      await printSaleWithFeedback(saveRes.sale, { afterSave: true });
    }

    // 1) Save ONLY (no printing)
    root.querySelector('#btn-cashier-save')?.addEventListener('click', async () => {
      const res = await persistCurrentSale({ keepDraft: true });
      if (!res?.ok) return;
      if (res.alreadySaved) {
        showToast(`الفاتورة #${res.sale.invoiceNumber} محفوظة بالفعل دون تعديلات`, 'default', 2600);
      } else if (res.wasEditing) {
        showToast(`تم الحفظ — تحديث الفاتورة #${res.sale.invoiceNumber}`, 'ok', 3000);
      } else {
        showToast(`تم الحفظ — فاتورة #${res.sale.invoiceNumber}`, 'ok', 3000);
      }
    });

    // 2) Print ONLY (never silently saves or duplicates)
    root.querySelector('#btn-cashier-print')?.addEventListener('click', async () => {
      try {
        const isCleanSaved = isSaleSavedAndClean(saleDraft);
        const candidate = buildValidatedSaleObject({
          invoiceNumber: isCleanSaved ? saleDraft.invoiceNumber : saleDraft.invoiceNumber || 'مسودة',
        });
        if (!candidate) {
          showToast('أضف صنفاً واحداً على الأقل للطباعة', 'warn');
          return;
        }

        if (isCleanSaved) {
          await printSaleWithFeedback(candidate, { isDraft: false });
          return;
        }

        const isEditedExisting = Boolean(saleDraft.isEditing && saleDraft.invoiceNumber);
        openModal({
          title: isEditedExisting ? 'توجد تعديلات غير محفوظة' : 'الفاتورة غير محفوظة بعد',
          bodyHtml: `
            <div class="stack-sm text-sm" style="line-height:1.6;">
              <p style="margin:0;">
                ${
                  isEditedExisting
                    ? `أجريت تعديلات على الفاتورة <strong>#${escapeHtml(saleDraft.invoiceNumber)}</strong> ولم تُحفظ بعد. الطباعة بدون حفظ ستطبع النسخة الحالية كمسودة دون تحديث السجل.`
                    : 'هذه الفاتورة مسودة غير محفوظة في سجل المبيعات. هل تريد حفظها أولاً قبل الطباعة، أم طباعة المسودة الحالية فقط؟'
                }
              </p>
            </div>
          `,
          footerHtml: `
            <div class="stack-sm" style="width:100%;gap:8px;">
              <button type="button" class="btn btn-cta btn-block" id="btn-print-modal-save-print">${icon('save')} حفظ وطباعة الآن</button>
              <div class="row" style="gap:8px;width:100%;">
                <button type="button" class="btn btn-outlined flex-1" id="btn-print-modal-draft-only">${icon('printer')} طباعة المسودة فقط</button>
                <button type="button" class="btn btn-secondary" data-modal-close>إلغاء</button>
              </div>
            </div>
          `,
          onMount(wrap) {
            wrap.querySelector('#btn-print-modal-save-print')?.addEventListener('click', async () => {
              closeModal();
              await runSaveAndPrintFlow();
            });
            wrap.querySelector('#btn-print-modal-draft-only')?.addEventListener('click', async () => {
              closeModal();
              await printSaleWithFeedback(candidate, { isDraft: true });
            });
          },
        });
      } catch (err) {
        showToast(`تعذرت الطباعة: ${err?.message || 'خطأ غير متوقع'}`, 'danger', 4200);
      }
    });

    // 3) Save & Print together (reuses existing saved record if unchanged — zero duplicates)
    root.querySelector('#btn-cashier-save-print')?.addEventListener('click', async () => {
      try {
        await runSaveAndPrintFlow();
      } catch (err) {
        showToast(`تعذر الحفظ أو الطباعة: ${err?.message || 'خطأ غير متوقع'}`, 'danger', 4200);
      }
    });
  }

  return { html: buildHtml(), bind };
}
