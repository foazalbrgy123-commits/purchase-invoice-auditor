// «الأصناف» Management & Smart Accountant Pro Excel Import Screen
// Flat Cairo-styled sub-view under Settings matching «المحاسب الذكي برو» aesthetic.

import {
  addCustomItem,
  deleteCustomItem,
  deleteItemPack,
  deleteSalePrice,
  exportAllIndexedDBData,
  getAllItemPacksSync,
  getAllSalePricesSync,
  getCustomItemsSync,
  saveItemPack,
  saveSafetySnapshotToIdb,
  saveSalePrice,
} from '../core/db.js';
import { icon } from '../core/icons.js';
import {
  buildItemsTemplateWorkbook,
  cleanBarcode,
  cleanImportName,
  cleanImportPrice,
  cleanImportUnit,
  downloadWorkbook,
  exportItemsToExcelWorkbook,
  importParsedItemsToStore,
  parseExcelItemsBuffer,
} from '../core/itemsImport.js';
import { escapeHtml, formatMoneyPlain, normalizeArabic, normalizeUnit, toNumber } from '../core/utils.js';
import { closeModal, openModal, showToast } from './modals.js';

const PAGE_SIZE = 60;

function buildUnifiedItemsList() {
  const map = new Map();

  for (const ci of getCustomItemsSync()) {
    const key = ci.key || normalizeArabic(ci.name);
    if (!key) continue;
    map.set(key, {
      key,
      name: ci.name,
      unit: ci.defaultUnit || 'حبة',
      extraUnits: Array.isArray(ci.extraUnits) ? [...ci.extraUnits] : [],
      barcode: ci.barcode || '',
      purchasePrice: Number(ci.purchasePrice) > 0 ? Number(ci.purchasePrice) : 0,
      purchaseCurrency: ci.purchaseCurrency || 'YER',
      category: ci.category || '',
      source: ci.source || 'manual',
      salePrice: 0,
      salePricesList: [],
      packSize: 0,
      packSubUnit: 'حبة',
      packSource: '',
      updatedAt: ci.updatedAt || 0,
    });
  }

  for (const sp of getAllSalePricesSync()) {
    const key = normalizeArabic(sp.name);
    if (!key) continue;
    let rec = map.get(key);
    if (!rec) {
      rec = {
        key,
        name: sp.name,
        unit: sp.unit || 'حبة',
        extraUnits: [],
        barcode: '',
        purchasePrice: 0,
        purchaseCurrency: 'YER',
        category: '',
        source: 'sale',
        salePrice: 0,
        salePricesList: [],
        packSize: 0,
        packSubUnit: 'حبة',
        packSource: '',
        updatedAt: sp.updatedAt || 0,
      };
      map.set(key, rec);
    }
    if (Number(sp.price) > 0) {
      rec.salePricesList.push({ unit: sp.unit || 'حبة', price: Number(sp.price) });
      if (normalizeUnit(sp.unit || 'حبة') === normalizeUnit(rec.unit) || rec.salePrice === 0) {
        rec.salePrice = Number(sp.price);
        if (rec.salePricesList.length === 1 && rec.source === 'sale') {
          rec.unit = sp.unit || rec.unit;
        }
      }
      if (
        normalizeUnit(sp.unit || 'حبة') !== normalizeUnit(rec.unit) &&
        !rec.extraUnits.some((u) => normalizeUnit(u) === normalizeUnit(sp.unit || 'حبة'))
      ) {
        rec.extraUnits.push(sp.unit);
      }
    }
    rec.updatedAt = Math.max(rec.updatedAt, sp.updatedAt || 0);
  }

  for (const pk of getAllItemPacksSync()) {
    const key = pk.key || normalizeArabic(pk.name);
    if (!key) continue;
    const rec = map.get(key);
    if (rec && Number(pk.packSize) >= 2) {
      rec.packSize = Number(pk.packSize);
      rec.packSubUnit = pk.subUnit || 'حبة';
      rec.packSource = pk.source || 'manual';
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    const aHasPrice = a.salePrice > 0 ? 1 : 0;
    const bHasPrice = b.salePrice > 0 ? 1 : 0;
    if (aHasPrice !== bHasPrice) return bHasPrice - aHasPrice;
    return String(a.name || '').localeCompare(String(b.name || ''), 'ar');
  });
}

function formatShortNum(val, cur = 'YER') {
  if (!Number(val) || Number(val) <= 0) return '';
  return formatMoneyPlain(val, cur).replace(/\s+\S+$/, '');
}

function openItemEditModal({ item = null, defaultCurrency = 'YER', onSaved }) {
  const isEdit = Boolean(item);
  const body = `
    <div class="stack-sm">
      <div class="field">
        <label for="itm-name">اسم الصنف *</label>
        <input id="itm-name" class="input" value="${escapeHtml(item?.name || '')}" placeholder="مثال: حليب ممتاز 24×170 جم" />
      </div>
      <div class="form-grid-2">
        <div class="field">
          <label for="itm-unit">الوحدة الأساسية</label>
          <input id="itm-unit" class="input" list="itm-units-list" value="${escapeHtml(item?.unit || 'حبة')}" placeholder="حبة / كرتون / قرطاس" />
          <datalist id="itm-units-list">
            <option value="حبة"></option>
            <option value="كرتون"></option>
            <option value="شدة"></option>
            <option value="باكت"></option>
            <option value="كيلو"></option>
            <option value="علبة"></option>
            <option value="كيس"></option>
            <option value="دبة"></option>
            <option value="قرطاس"></option>
            <option value="وزن"></option>
            <option value="نص"></option>
            <option value="ربع"></option>
            <option value="قطمة"></option>
            <option value="سطل"></option>
            <option value="عروسة"></option>
          </datalist>
        </div>
        <div class="field">
          <label for="itm-barcode">الباركود (اختياري)</label>
          <input id="itm-barcode" class="input num" dir="ltr" value="${escapeHtml(item?.barcode || '')}" placeholder="6291102160103" />
        </div>
      </div>
      <div class="form-grid-2">
        <div class="field">
          <label for="itm-sale">سعر البيع</label>
          <input id="itm-sale" type="text" inputmode="decimal" class="input num" value="${escapeHtml(item?.salePrice > 0 ? item.salePrice : '')}" placeholder="0" />
        </div>
        <div class="field">
          <label for="itm-purchase">سعر الشراء (تلميح)</label>
          <input id="itm-purchase" type="text" inputmode="decimal" class="input num" value="${escapeHtml(item?.purchasePrice > 0 ? item.purchasePrice : '')}" placeholder="0" />
        </div>
      </div>
      <div class="form-grid-2">
        <div class="field">
          <label for="itm-pack">عدد الوحدات داخل العبوة</label>
          <input id="itm-pack" type="text" inputmode="numeric" class="input num" value="${escapeHtml(item?.packSize >= 2 ? item.packSize : '')}" placeholder="مثال: 24" />
        </div>
        <div class="field">
          <label for="itm-subunit">اسم الوحدة الصغرى</label>
          <input id="itm-subunit" class="input" value="${escapeHtml(item?.packSubUnit || 'حبة')}" placeholder="حبة / علبة / كيلو" />
        </div>
      </div>
      <p class="text-xs text-muted" style="margin:0;">
        ملاحظة: سعر الشراء يُحفظ كتلميح مرجعي فقط في الكاشير السريع ولا يُنشئ فاتورة مشتريات وهمية.
      </p>
    </div>
  `;

  const footer = `
    <div class="row" style="gap:8px;width:100%;justify-content:space-between;flex-wrap:wrap;">
      ${
        isEdit
          ? `<button type="button" class="btn btn-danger btn-sm" id="btn-itm-delete">${icon('trash')} حذف الصنف</button>`
          : '<span></span>'
      }
      <div class="row" style="gap:8px;">
        <button type="button" class="btn btn-secondary btn-sm" id="btn-itm-cancel">إلغاء</button>
        <button type="button" class="btn btn-primary btn-sm" id="btn-itm-save">${icon('checkCircle')} حفظ الصنف</button>
      </div>
    </div>
  `;

  const overlay = openModal({
    title: isEdit ? 'تعديل الصنف' : 'إضافة صنف جديد',
    bodyHtml: body,
    footerHtml: footer,
  });

  overlay.querySelector('#btn-itm-cancel')?.addEventListener('click', () => closeModal());

  overlay.querySelector('#btn-itm-save')?.addEventListener('click', async () => {
    const name = cleanImportName(overlay.querySelector('#itm-name')?.value);
    if (!name) {
      showToast('يرجى إدخال اسم الصنف', 'warn');
      overlay.querySelector('#itm-name')?.focus();
      return;
    }
    const unit = cleanImportUnit(overlay.querySelector('#itm-unit')?.value);
    const rawBarcode = overlay.querySelector('#itm-barcode')?.value || '';
    const barcode = rawBarcode.trim() ? cleanBarcode(rawBarcode) : '';
    if (rawBarcode.trim() && !barcode) {
      showToast('صيغة الباركود غير صالحة (4-32 حرفاً أو رقماً)', 'warn');
      return;
    }
    const salePrice = cleanImportPrice(overlay.querySelector('#itm-sale')?.value);
    const purchasePrice = cleanImportPrice(overlay.querySelector('#itm-purchase')?.value);
    const packSize = Math.round(toNumber(overlay.querySelector('#itm-pack')?.value, 0));
    const subUnit = cleanImportUnit(overlay.querySelector('#itm-subunit')?.value || 'حبة');

    await addCustomItem(name, unit, {
      replaceDefaultUnit: isEdit,
      replaceName: isEdit,
      replaceMeta: true,
      barcode,
      purchasePrice: purchasePrice > 0 ? purchasePrice : 0,
      clearPurchasePrice: purchasePrice <= 0,
      purchaseCurrency: defaultCurrency,
      source: isEdit ? (item?.source || 'manual') : 'manual',
    });

    if (salePrice > 0) {
      await saveSalePrice(name, unit, salePrice);
    } else if (isEdit && item?.salePrice > 0) {
      await deleteSalePrice(item.name, item.unit);
    }

    if (packSize >= 2 && packSize <= 2000) {
      await saveItemPack(name, packSize, subUnit, { parentUnit: unit, source: 'manual' });
    } else if (isEdit && item?.packSize >= 2 && !String(overlay.querySelector('#itm-pack')?.value || '').trim()) {
      await deleteItemPack(item.name);
    }

    closeModal();
    showToast(isEdit ? 'تم تحديث بيانات الصنف' : 'تمت إضافة الصنف بنجاح', 'ok');
    onSaved?.();
  });

  overlay.querySelector('#btn-itm-delete')?.addEventListener('click', async () => {
    if (!item) return;
    if (!confirm(`هل تريد حذف الصنف «${item.name}» من قائمة الأصناف؟`)) return;
    await deleteCustomItem(item.key || item.name);
    if (Array.isArray(item.salePricesList)) {
      for (const sp of item.salePricesList) {
        await deleteSalePrice(item.name, sp.unit);
      }
    }
    await deleteItemPack(item.name);
    closeModal();
    showToast('تم حذف الصنف', 'default');
    onSaved?.();
  });
}

function openExcelImportPreviewModal({ fileName, buffer, defaultCurrency = 'YER', onImported }) {
  let activeSheet = '';
  let headerRowOverride = null;
  let mappingOverride = null;
  let importMode = 'merge';
  let parsed;

  try {
    parsed = parseExcelItemsBuffer(buffer);
    activeSheet = parsed.sheetName;
  } catch (err) {
    showToast(err?.message || 'تعذرت قراءة ملف الإكسل', 'danger', 4600);
    return;
  }

  const colOptionsHtml = (selectedIdx, headers) =>
    `<option value="-1" ${selectedIdx === -1 ? 'selected' : ''}>— غير مربوط —</option>` +
    headers
      .map(
        (h, idx) =>
          `<option value="${idx}" ${selectedIdx === idx ? 'selected' : ''}>${escapeHtml(h)} (عمود ${idx + 1})</option>`
      )
      .join('');

  const buildBodyHtml = () => {
    const s = parsed.stats;
    const modeOptions = [
      {
        id: 'merge',
        title: 'دمج وتحديث (موصى به)',
        desc: 'يضيف الأصناف الجديدة ويحدّث الأسعار والباركود للمطابقة، دون مسّ التعبئة اليدوية.',
      },
      {
        id: 'fill_empty',
        title: 'ملء البيانات الفارغة فقط',
        desc: 'يحتفظ بأسعار البيع الحالية في تطبيقك ويكمل الأسعار أو الباركود الناقص فقط.',
      },
      {
        id: 'add_only',
        title: 'إضافة الأصناف الجديدة فقط',
        desc: 'يتجاهل أي صنف موجود مسبقاً في قاعدة بيانات التطبيق.',
      },
    ];

    return `
      <div class="stack-sm items-import-preview">
        <div class="card-subtle row-between wrap" style="gap:6px 10px;font-size:0.8rem;">
          <strong dir="auto" style="min-width:0;word-break:break-word;">${escapeHtml(fileName)}</strong>
          <span class="badge badge-neutral">صف العناوين: <span class="num">${parsed.headerRowIndex + 1}</span></span>
        </div>

        ${
          parsed.sheets.length > 1
            ? `<div class="field">
                <label for="imp-sheet-select">ورقة العمل</label>
                <select id="imp-sheet-select" class="select">
                  ${parsed.sheets.map((sh) => `<option value="${escapeHtml(sh)}" ${sh === parsed.sheetName ? 'selected' : ''}>${escapeHtml(sh)}</option>`).join('')}
                </select>
              </div>`
            : ''
        }

        <div class="items-imp-stats">
          <div class="items-imp-stat ok">
            <strong class="num">${s.validCount}</strong>
            <span>صنف صالح</span>
          </div>
          <div class="items-imp-stat">
            <strong class="num">${s.withSalePriceCount}</strong>
            <span>بسعر بيع</span>
          </div>
          <div class="items-imp-stat">
            <strong class="num">${s.withPurchasePriceCount}</strong>
            <span>بسعر شراء</span>
          </div>
          <div class="items-imp-stat">
            <strong class="num">${s.withBarcodeCount}</strong>
            <span>باركود صالح</span>
          </div>
          <div class="items-imp-stat">
            <strong class="num">${s.extractedPackCount}</strong>
            <span>تعبئة مستخرجة</span>
          </div>
          <div class="items-imp-stat ${s.duplicateMergedCount > 0 ? 'info' : ''}">
            <strong class="num">${s.duplicateMergedCount}</strong>
            <span>مكرر دُمج</span>
          </div>
          <div class="items-imp-stat ${s.skippedCount > 0 ? 'warn' : ''}">
            <strong class="num">${s.skippedCount}</strong>
            <span>صف متخطى</span>
          </div>
          <div class="items-imp-stat ${s.belowCostCount > 0 ? 'warn' : ''}">
            <strong class="num">${s.belowCostCount}</strong>
            <span>بيع &lt; شراء</span>
          </div>
        </div>

        ${
          parsed.topUnits.length
            ? `<div class="items-chip-row" aria-label="أكثر الوحدات">
                ${parsed.topUnits.map((u) => `<span class="badge badge-neutral">${escapeHtml(u.unit)} <span class="num">${u.count}</span></span>`).join('')}
              </div>`
            : ''
        }

        ${
          s.belowCostCount > 0
            ? `<details class="bkm-details">
                <summary class="text-xs fw-bold" style="cursor:pointer;color:var(--warn-ink, #b45309);padding:4px 0;">
                  تنبيه غير مانع: ${s.belowCostCount} صنف سعر بيعها أقل من سعر الشراء (غالباً كرتون/حبة) — عرض
                </summary>
                <div class="stack-xs text-xs" style="max-height:140px;overflow-y:auto;padding-top:4px;">
                  ${parsed.belowCostWarnings
                    .slice(0, 15)
                    .map(
                      (w) => `<div class="row-between" style="border-bottom:1px dashed var(--border);padding:3px 0;">
                        <span>${escapeHtml(w.name)} (${escapeHtml(w.unit)})</span>
                        <span class="num" dir="ltr">شراء ${formatShortNum(w.purchasePrice, defaultCurrency)} / بيع ${formatShortNum(w.salePrice, defaultCurrency)}</span>
                      </div>`
                    )
                    .join('')}
                </div>
              </details>`
            : ''
        }

        ${
          parsed.skippedSamples.length > 0
            ? `<details class="bkm-details">
                <summary class="text-xs fw-bold text-muted" style="cursor:pointer;padding:4px 0;">
                  الصفوف المتخطاة (${s.skippedCount}) — عرض الأسباب
                </summary>
                <div class="stack-xs text-xs" style="max-height:120px;overflow-y:auto;padding-top:4px;">
                  ${parsed.skippedSamples
                    .map(
                      (sk) => `<div class="row-between" style="border-bottom:1px dashed var(--border);padding:3px 0;gap:8px;">
                        <span>صف ${sk.rowNumber}: ${escapeHtml(sk.name)}</span>
                        <span class="text-muted">${escapeHtml(sk.reason)}</span>
                      </div>`
                    )
                    .join('')}
                </div>
              </details>`
            : ''
        }

        <details class="bkm-details">
          <summary class="text-xs fw-bold text-muted" style="cursor:pointer;padding:4px 0;">
            تعديل ربط الأعمدة يدوياً (إذا لزم)
          </summary>
          <div class="form-grid-2" style="padding-top:6px;">
            <div class="field">
              <label for="imp-map-name">اسم الصنف</label>
              <select id="imp-map-name" data-map-field="name" class="select">${colOptionsHtml(parsed.mapping.name, parsed.headers)}</select>
            </div>
            <div class="field">
              <label for="imp-map-unit">الوحدة</label>
              <select id="imp-map-unit" data-map-field="unit" class="select">${colOptionsHtml(parsed.mapping.unit, parsed.headers)}</select>
            </div>
            <div class="field">
              <label for="imp-map-sale">سعر البيع</label>
              <select id="imp-map-sale" data-map-field="salePrice" class="select">${colOptionsHtml(parsed.mapping.salePrice, parsed.headers)}</select>
            </div>
            <div class="field">
              <label for="imp-map-purchase">سعر الشراء</label>
              <select id="imp-map-purchase" data-map-field="purchasePrice" class="select">${colOptionsHtml(parsed.mapping.purchasePrice, parsed.headers)}</select>
            </div>
            <div class="field">
              <label for="imp-map-barcode">الباركود</label>
              <select id="imp-map-barcode" data-map-field="barcode" class="select">${colOptionsHtml(parsed.mapping.barcode, parsed.headers)}</select>
            </div>
            <div class="field">
              <label for="imp-map-headerrow">رقم صف العناوين</label>
              <input id="imp-map-headerrow" type="number" min="1" max="50" class="input num" value="${parsed.headerRowIndex + 1}" />
            </div>
          </div>
        </details>

        <div>
          <div class="text-xs fw-bold text-muted" style="margin-bottom:4px;">معاينة أول ${parsed.previewRows.length} أصناف:</div>
          <div class="items-imp-table-wrap">
            <table class="items-imp-table">
              <thead>
                <tr>
                  <th>الصنف</th>
                  <th>الوحدة</th>
                  <th>الشراء</th>
                  <th>البيع</th>
                  <th>باركود</th>
                </tr>
              </thead>
              <tbody>
                ${parsed.previewRows
                  .map(
                    (it) => `<tr>
                      <td>${escapeHtml(it.name)}</td>
                      <td>${escapeHtml(it.unit)}</td>
                      <td class="num">${it.purchasePrice > 0 ? formatShortNum(it.purchasePrice, defaultCurrency) : '—'}</td>
                      <td class="num">${it.salePrice > 0 ? formatShortNum(it.salePrice, defaultCurrency) : '—'}</td>
                      <td class="num" dir="ltr">${it.barcode ? escapeHtml(it.barcode) : '—'}</td>
                    </tr>`
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>

        <div class="stack-xs">
          <div class="text-xs fw-bold text-muted">طريقة التعامل مع الأصناف المطابقة:</div>
          ${modeOptions
            .map(
              (m) => `
            <label class="items-mode-opt ${importMode === m.id ? 'active' : ''}">
              <input type="radio" name="imp-mode" value="${m.id}" ${importMode === m.id ? 'checked' : ''} />
              <div>
                <div class="fw-bold text-xs">${escapeHtml(m.title)}</div>
                <div class="text-xs text-muted">${escapeHtml(m.desc)}</div>
              </div>
            </label>`
            )
            .join('')}
        </div>
      </div>
    `;
  };

  const footer = `
    <div class="row" style="gap:8px;width:100%;justify-content:flex-end;">
      <button type="button" class="btn btn-secondary btn-sm" id="btn-imp-cancel">إلغاء</button>
      <button type="button" class="btn btn-primary btn-sm" id="btn-imp-confirm">
        ${icon('checkCircle')} <span id="btn-imp-confirm-lbl">استيراد ${parsed.stats.validCount} صنف الآن</span>
      </button>
    </div>
  `;

  const overlay = openModal({
    title: 'معاينة استيراد الأصناف من Excel',
    bodyHtml: buildBodyHtml(),
    footerHtml: footer,
  });

  const rebindBody = () => {
    const lbl = overlay.querySelector('#btn-imp-confirm-lbl');
    if (lbl) lbl.textContent = `استيراد ${parsed.stats.validCount} صنف الآن`;

    const confirmBtn = overlay.querySelector('#btn-imp-confirm');
    if (confirmBtn) confirmBtn.disabled = parsed.stats.validCount === 0;

    overlay.querySelector('#imp-sheet-select')?.addEventListener('change', (ev) => {
      activeSheet = ev.target.value;
      headerRowOverride = null;
      mappingOverride = null;
      refreshPreview();
    });

    overlay.querySelectorAll('[data-map-field]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const field = sel.dataset.mapField;
        mappingOverride = { ...(mappingOverride || parsed.mapping), [field]: Number(sel.value) };
        refreshPreview();
      });
    });

    overlay.querySelector('#imp-map-headerrow')?.addEventListener('change', (ev) => {
      const n = Math.max(1, parseInt(ev.target.value, 10) || 1);
      headerRowOverride = n - 1;
      mappingOverride = null;
      refreshPreview();
    });

    overlay.querySelectorAll('input[name="imp-mode"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        importMode = radio.value;
        overlay.querySelectorAll('.items-mode-opt').forEach((lblEl) => {
          const inp = lblEl.querySelector('input');
          lblEl.classList.toggle('active', Boolean(inp?.checked));
        });
      });
    });
  };

  const refreshPreview = () => {
    try {
      parsed = parseExcelItemsBuffer(buffer, {
        sheetName: activeSheet,
        headerRowOverride,
        mappingOverride,
      });
      const bodyEl = overlay.querySelector('.modal-body');
      if (bodyEl) bodyEl.innerHTML = buildBodyHtml();
      rebindBody();
    } catch (err) {
      showToast(err?.message || 'تعذرت إعادة قراءة الملف', 'danger');
    }
  };

  rebindBody();

  overlay.querySelector('#btn-imp-cancel')?.addEventListener('click', () => closeModal());

  overlay.querySelector('#btn-imp-confirm')?.addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    if (btn.disabled || !parsed.items.length) return;
    btn.disabled = true;
    const lbl = overlay.querySelector('#btn-imp-confirm-lbl');
    if (lbl) lbl.textContent = 'جاري الاستيراد...';
    try {
      // Silent safety snapshot in separate safety DB before large imports
      if (parsed.items.length >= 25) {
        try {
          const snapData = await exportAllIndexedDBData();
          await saveSafetySnapshotToIdb({
            id: `pre_import_${Date.now()}`,
            createdAtISO: new Date().toISOString(),
            json: JSON.stringify({ meta: { reason: 'pre-excel-import' }, data: snapData }),
          });
        } catch {
          // non-blocking
        }
      }
      const res = await importParsedItemsToStore({
        items: parsed.items,
        mode: importMode,
        defaultCurrency,
      });
      closeModal();
      showToast(
        `تم الاستيراد بنجاح: ${res.addedItems} جديد • ${res.updatedItems} محدّث • ${res.savedSalePrices} سعر بيع • ${res.savedPacks} تعبئة`,
        'ok',
        5000
      );
      onImported?.(res);
    } catch (err) {
      btn.disabled = false;
      if (lbl) lbl.textContent = `استيراد ${parsed.stats.validCount} صنف الآن`;
      showToast(err?.message || 'تعذر استيراد الأصناف', 'danger', 4600);
    }
  });
}

export function renderItemsView({ settings = {}, onBack }) {
  const defaultCurrency = settings.defaultCurrency || 'YER';

  let searchQuery = '';
  let activeFilter = 'all';
  let visibleCount = PAGE_SIZE;
  let allItems = buildUnifiedItemsList();

  const html = `
    <div class="stack view-enter settings-pro-view items-view">
      <div class="items-sub-header">
        <button type="button" class="icon-btn" id="btn-items-back" aria-label="رجوع إلى الإعدادات">
          ${icon('arrowRight')}
        </button>
        <div style="min-width:0;flex:1;">
          <h2 class="sap-settings-title">الأصناف</h2>
          <p class="sap-settings-sub">دليل أصناف الكاشير والاستيراد من إكسل</p>
        </div>
        <span class="badge badge-neutral" id="items-total-badge"><span class="num">${allItems.length}</span> صنف</span>
      </div>

      <div class="items-action-panel">
        <button type="button" class="btn btn-primary btn-block" id="btn-items-import-excel">
          ${icon('upload')} استيراد من Excel <span dir="ltr">(.xlsx / .csv)</span>
        </button>
        <input type="file" id="items-excel-file-input" accept=".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv" class="sr-only" />
        <div class="items-sec-actions">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-items-add-new">
            ${icon('plus')} إضافة صنف
          </button>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-items-export-excel">
            ${icon('fileSpreadsheet')} تصدير Excel
          </button>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-items-download-tpl">
            ${icon('download')} نموذج Excel
          </button>
        </div>
      </div>

      <div class="sap-group-label">قائمة الأصناف المحلية</div>

      <div class="items-filter-bar">
        <div class="items-search-wrap">
          <span class="items-search-ic">${icon('search')}</span>
          <input type="search" id="items-search-input" class="input" placeholder="ابحث باسم الصنف أو الباركود أو الوحدة..." />
        </div>
        <div class="items-chip-row" role="tablist" aria-label="تصفية الأصناف">
          <button type="button" class="items-chip active" data-item-filter="all">الكل</button>
          <button type="button" class="items-chip" data-item-filter="priced">لها سعر بيع</button>
          <button type="button" class="items-chip" data-item-filter="unpriced">بدون سعر</button>
          <button type="button" class="items-chip" data-item-filter="barcode">لها باركود</button>
          <button type="button" class="items-chip" data-item-filter="pack">لها تعبئة</button>
        </div>
      </div>

      <div id="items-list-container" class="items-list"></div>
      <div id="items-more-wrap" style="padding:10px 16px 24px;display:none;">
        <button type="button" class="btn btn-secondary btn-block btn-sm" id="btn-items-show-more">عرض المزيد</button>
      </div>
    </div>
  `;

  return {
    html,
    bind(root) {
      const listEl = root.querySelector('#items-list-container');
      const moreWrap = root.querySelector('#items-more-wrap');
      const moreBtn = root.querySelector('#btn-items-show-more');
      const totalBadge = root.querySelector('#items-total-badge');
      const fileInput = root.querySelector('#items-excel-file-input');

      const getFiltered = () => {
        const q = normalizeArabic(searchQuery);
        const qRaw = String(searchQuery || '').trim().toLowerCase();
        return allItems.filter((it) => {
          if (activeFilter === 'priced' && !(it.salePrice > 0)) return false;
          if (activeFilter === 'unpriced' && it.salePrice > 0) return false;
          if (activeFilter === 'barcode' && !it.barcode) return false;
          if (activeFilter === 'pack' && !(it.packSize >= 2)) return false;
          if (!q && !qRaw) return true;
          if (normalizeArabic(it.name).includes(q)) return true;
          if (normalizeArabic(it.unit).includes(q)) return true;
          if (it.barcode && it.barcode.toLowerCase().includes(qRaw)) return true;
          return false;
        });
      };

      const renderList = () => {
        if (totalBadge) totalBadge.innerHTML = `<span class="num">${allItems.length}</span> صنف`;
        const filtered = getFiltered();
        if (!filtered.length) {
          listEl.innerHTML = `
            <div class="items-empty">
              <span class="items-empty-ic">${icon('package')}</span>
              <strong>${allItems.length ? 'لا توجد أصناف مطابقة للبحث' : 'لا توجد أصناف مضافة بعد'}</strong>
              <p class="text-xs text-muted">${
                allItems.length
                  ? 'جرّب تعديل كلمة البحث أو اختيار تصنيف آخر.'
                  : 'اضغط «استيراد من Excel» لرفع قائمة الأصناف من المحاسب الذكي برو دفعة واحدة.'
              }</p>
            </div>`;
          if (moreWrap) moreWrap.style.display = 'none';
          return;
        }

        const slice = filtered.slice(0, visibleCount);
        listEl.innerHTML = slice
          .map((it) => {
            const extraCount = it.extraUnits.length;
            const saleText = it.salePrice > 0 ? formatShortNum(it.salePrice, defaultCurrency) : '';
            const purchaseText = it.purchasePrice > 0 ? formatShortNum(it.purchasePrice, it.purchaseCurrency || defaultCurrency) : '';
            return `
              <button type="button" class="items-row" data-item-key="${escapeHtml(it.key)}">
                <div class="items-row-main">
                  <div class="items-row-name">${escapeHtml(it.name)}</div>
                  <div class="items-row-meta">
                    <span class="items-tag">${escapeHtml(it.unit)}${extraCount ? ` +${extraCount}` : ''}</span>
                    ${it.barcode ? `<span class="items-tag mono" dir="ltr">${escapeHtml(it.barcode)}</span>` : ''}
                    ${it.packSize >= 2 ? `<span class="items-tag pack">تعبئة ${it.packSize} ${escapeHtml(it.packSubUnit)}</span>` : ''}
                    ${purchaseText ? `<span class="items-tag purchase">شراء ${purchaseText}</span>` : ''}
                  </div>
                </div>
                <div class="items-row-price">
                  ${
                    saleText
                      ? `<strong class="num">${saleText}</strong><span class="text-xs text-muted">بيع</span>`
                      : `<span class="text-xs text-muted">بدون سعر</span>`
                  }
                </div>
              </button>`;
          })
          .join('');

        listEl.querySelectorAll('.items-row').forEach((btn) => {
          btn.addEventListener('click', () => {
            const key = btn.dataset.itemKey;
            const target = allItems.find((x) => x.key === key);
            if (!target) return;
            openItemEditModal({
              item: target,
              defaultCurrency,
              onSaved() {
                allItems = buildUnifiedItemsList();
                renderList();
              },
            });
          });
        });

        const remaining = filtered.length - slice.length;
        if (moreWrap && moreBtn) {
          moreWrap.style.display = remaining > 0 ? 'block' : 'none';
          moreBtn.textContent = `عرض المزيد (${remaining} متبقٍ)`;
        }
      };

      root.querySelector('#btn-items-back')?.addEventListener('click', () => onBack?.());

      root.querySelector('#btn-items-import-excel')?.addEventListener('click', () => {
        if (fileInput) {
          fileInput.value = '';
          fileInput.click();
        }
      });

      fileInput?.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        try {
          const buffer = await file.arrayBuffer();
          openExcelImportPreviewModal({
            fileName: file.name,
            buffer,
            defaultCurrency,
            onImported() {
              allItems = buildUnifiedItemsList();
              visibleCount = PAGE_SIZE;
              renderList();
            },
          });
        } catch (err) {
          showToast(err?.message || 'تعذر فتح ملف الإكسل', 'danger', 4600);
        }
      });

      root.querySelector('#btn-items-add-new')?.addEventListener('click', () => {
        openItemEditModal({
          item: null,
          defaultCurrency,
          onSaved() {
            allItems = buildUnifiedItemsList();
            renderList();
          },
        });
      });

      root.querySelector('#btn-items-export-excel')?.addEventListener('click', () => {
        if (!allItems.length) {
          showToast('لا توجد أصناف لتصديرها حالياً', 'warn');
          return;
        }
        try {
          const wb = exportItemsToExcelWorkbook(allItems, settings.storeName || 'تموينات التعاون');
          const d = new Date();
          const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
          downloadWorkbook(wb, `altaawon-items-${stamp}.xlsx`);
          showToast(`تم تصدير ${allItems.length} صنف إلى Excel`, 'ok');
        } catch (err) {
          showToast(err?.message || 'تعذر تصدير ملف الإكسل', 'danger');
        }
      });

      root.querySelector('#btn-items-download-tpl')?.addEventListener('click', () => {
        try {
          const wb = buildItemsTemplateWorkbook();
          downloadWorkbook(wb, 'altaawon-items-template.xlsx');
          showToast('تم تحميل نموذج الإكسل بنجاح', 'ok');
        } catch (err) {
          showToast(err?.message || 'تعذر إنشاء نموذج الإكسل', 'danger');
        }
      });

      root.querySelector('#items-search-input')?.addEventListener('input', (ev) => {
        searchQuery = ev.target.value || '';
        visibleCount = PAGE_SIZE;
        renderList();
      });

      root.querySelectorAll('[data-item-filter]').forEach((chip) => {
        chip.addEventListener('click', () => {
          activeFilter = chip.dataset.itemFilter || 'all';
          visibleCount = PAGE_SIZE;
          root.querySelectorAll('[data-item-filter]').forEach((c) => {
            c.classList.toggle('active', c.dataset.itemFilter === activeFilter);
          });
          renderList();
        });
      });

      moreBtn?.addEventListener('click', () => {
        visibleCount += PAGE_SIZE;
        renderList();
      });

      renderList();
    },
  };
}
