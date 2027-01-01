// مدقق فواتير المشتريات & الكاشير السريع — Instant-Startup PWA Bootstrap & Lazy Code-Split Router
import './styles/main.css';
import { auditInvoice } from './core/auditor.js';
import {
  ARCHIVE_PAGE_SIZE,
  addCustomSupplier,
  addCustomUnit,
  clearAllInvoices,
  deleteInvoice,
  getArchiveState,
  getCustomSuppliers,
  getCustomUnits,
  getInvoiceSync,
  getInvoicesSync,
  getSalesByDateSync,
  getSaleSync,
  getSalesSync,
  getSettings,
  getStorageStats,
  getSupplierNames,
  initDB,
  loadAllInvoicesBackground,
  markInvoiceAlertsResolved,
  markSupplierAlertsResolved,
  saveInvoice,
  saveInvoicesBulk,
  subscribe,
  updateSettings,
} from './core/db.js';
import { icon } from './core/icons.js';
import { initKeyboardNavBar } from './core/kbNavBar.js';
import { initLiveUpdater, notifyNativeAppReady } from './core/liveUpdater.js';
import { buildSupplierGroups, getUnresolvedAlerts } from './core/suppliers.js';
import {
  applyInstantUpdate,
  getUpdaterState,
  initPWAUpdater,
  subscribeUpdater,
} from './core/updater.js';
import { buildCustomersAndDebts } from './core/backupService.js';
import { escapeHtml, formatDateArabic, formatMoney, normalizeArabic, roundMoney, todayISO, toNumber, uid } from './core/utils.js';
import { Capacitor } from '@capacitor/core';
import {
  INVOICE_DRAFT_KEY,
  SALE_DRAFT_KEY,
  buildEditableSaleDraft,
  clearDraftFromStorage,
  confirmLeaveIfDirty,
  isCashierDirty,
  isInvoiceDirty,
  loadDraftFromStorage,
  registerBusyPredicate,
  registerBusyReasonsProvider,
  saveDraftToStorage,
  serializeInvoiceDraft,
  serializeSaleDraft,
  snapshotInvoice,
  snapshotSale,
} from './core/leaveGuard.js';
import { getPrintQueueState } from './core/printQueue.js';
import { createEmptySaleDraft, renderCashierView } from './ui/cashier.js';
import {
  closeAssistantSheet,
  dismissAssistantKeyboard,
  initAssistantOverlay,
  isAssistantKeyboardOpen,
  isAssistantOpen,
  openAssistantSheet,
} from './ui/assistantOverlay.js';
import {
  closeModal,
  isModalOpen,
  openAddSupplierModal,
  openAlertsModal,
  openInvoiceDetailModal,
  openModal,
  openQuickSearchModal,
  requestCloseTopModal,
  showToast,
} from './ui/modals.js';

// ===== Lazy Code-Split View & Heavy Module Loaders (cached after first load) =====
const moduleCache = new Map();
function loadModule(key, importer) {
  if (!moduleCache.has(key)) {
    moduleCache.set(
      key,
      importer().catch((err) => {
        moduleCache.delete(key);
        throw err;
      })
    );
  }
  return moduleCache.get(key);
}

const loadHomeMod = () => loadModule('home', () => import('./ui/home.js'));
const loadHistoryMod = () => loadModule('history', () => import('./ui/history.js'));
const loadScanMod = () => loadModule('scan', () => import('./ui/scan.js'));
const loadReportsMod = () => loadModule('reports', () => import('./ui/reports.js'));
const loadSupplierMod = () => loadModule('supplier', () => import('./ui/supplier.js'));
const loadSettingsMod = () => loadModule('settings', () => import('./ui/settings.js'));
const loadBackupSettingsMod = () => loadModule('backupSettings', () => import('./ui/backupSettingsView.js'));
const loadItemsMod = () => loadModule('items', () => import('./ui/itemsView.js'));
const loadPrintDesignerMod = () => loadModule('printDesigner', () => import('./ui/printDesigner.js'));
const loadSeedMod = () => loadModule('seed', () => import('./core/seed.js'));

function createFallbackDraft(settings = {}) {
  return {
    id: uid('inv'),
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
    imageParts: [],
    extraImages: [],
    aiSummary: '',
    freeEntryMode: false,
    items: [{ name: '', qty: 1, unit: 'حبة', unitPrice: '', discount: 0, lineTotal: '' }],
    isEditing: false,
  };
}

let currentTab = 'home'; // Fintech Clean Home Overview
let settingsView = 'main'; // 'main' | 'print-design' | 'backup-settings' | 'items'
let exitBypassOnce = false;
let historyFilter = 'all';
let scanMode = 'image';
let activeSupplierKey = '';
let activeSupplierTab = 'invoices';
let draft = null;
let saleDraft = null;
let cashierSubTab = 'new';
let cashierLogDate = todayISO();
let cashierAutoOpenWhatsapp = false;
let activeViewCleanup = null;
let navStack = []; // مكدس تنقل بسيط: حالات الشاشات السابقة لزر الرجوع
let lastHomeBackPressAt = 0;
let lastBackHandledAt = 0;
let allowHistoryExit = false;
let historyDepth = 0; // عدد إدخالات history التي دفعناها (للخروج الفعلي من الويب)
let nativeAppPlugin = null;
let autosaveTimer = null;
let renderSeq = 0;
let pendingHistoryFilter = null; // فلتر صريح يُمرَّر مرة واحدة لشاشة السجل
const scrollPositions = new Map(); // موضع التمرير لكل شاشة (المرحلة 4)
let pendingScrollRestore = null; // { key, y } يُطبَّق بعد تركيب الشاشة
let lastRenderedScrollKey = '';
let settingsFormSnapshot = null; // قيم/تركيز إعدادات غير محفوظة عبر إعادة الرسم
let storageStats = { count: 0, approxJsonBytes: 0, usageBytes: 0, quotaBytes: 0 };

const TITLES = {
  home: 'مدقق فواتير التعاون',
  cashier: 'الكاشير السريع',
  supplier: 'تفاصيل المورد',
  history: 'سجل الفواتير',
  scan: 'فحص وتدقيق فاتورة',
  reports: 'التقارير والموردين',
  settings: 'الإعدادات والتحديثات',
};


// ===== الحفظ التلقائي للمسودات + حارس المغادرة + مكدس التنقل (المرحلة 1) =====
// المسودات محفوظة تلقائياً، فالتنقل بين التبويبات لا يُزعج بتأكيد؛ التأكيد فقط
// عند الاستبدال/المسح المدمّر أو مغادرة تعديل موجود بتغييرات غير محفوظة.

function flushAutosave() {
  const settings = getSettings();
  if (draft) {
    if (isInvoiceDirty(draft, { settings })) {
      saveDraftToStorage(INVOICE_DRAFT_KEY, serializeInvoiceDraft(draft));
    } else {
      clearDraftFromStorage(INVOICE_DRAFT_KEY);
    }
  }
  if (saleDraft) {
    if (isCashierDirty(saleDraft)) {
      saveDraftToStorage(SALE_DRAFT_KEY, serializeSaleDraft(saleDraft));
    } else {
      clearDraftFromStorage(SALE_DRAFT_KEY);
    }
  }
}

function scheduleAutosave(delayMs = 600) {
  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    autosaveTimer = null;
    flushAutosave();
  }, delayMs);
}

function restoreAutosavedDrafts(settings) {
  let restored = false;
  let imagesDropped = false;
  const storedInvoice = loadDraftFromStorage(INVOICE_DRAFT_KEY);
  if (storedInvoice && isInvoiceDirty(storedInvoice, { settings })) {
    draft = { ...createFallbackDraft(settings), ...storedInvoice };
    imagesDropped = Boolean(storedInvoice._imagesDroppedForAutosave);
    delete draft._autosavedAt;
    delete draft._imagesDroppedForAutosave;
    if (!Array.isArray(draft.items) || draft.items.length === 0) {
      draft.items = [{ name: '', qty: 1, unit: 'حبة', unitPrice: '', discount: 0, lineTotal: '' }];
    }
    if (!Array.isArray(draft.imageParts)) draft.imageParts = [];
    restored = true;
  }
  const storedSale = loadDraftFromStorage(SALE_DRAFT_KEY);
  if (storedSale && isCashierDirty(storedSale)) {
    saleDraft = { ...createEmptySaleDraft(settings), ...storedSale };
    delete saleDraft._autosavedAt;
    if (!Array.isArray(saleDraft.items) || saleDraft.items.length === 0) {
      saleDraft.items = [{ name: '', unit: 'حبة', qty: 1, unitPrice: '' }];
    }
    restored = true;
  }
  if (restored) {
    showToast(
      imagesDropped
        ? 'تمت استعادة مسودة غير محفوظة (بدون الصور لكبر حجمها)'
        : 'تمت استعادة مسودة غير محفوظة من الجلسة السابقة',
      'ok',
      3600
    );
  }
}

const confirmReplaceInvoiceDraft = (actionLabel) =>
  confirmLeaveIfDirty(
    () => isInvoiceDirty(draft, { settings: getSettings() }),
    `لديك مسودة فاتورة غير محفوظة. ${actionLabel} سيمسح المسودة الحالية. متابعة؟`
  );

const confirmReplaceSaleDraft = (actionLabel) =>
  confirmLeaveIfDirty(
    () => isCashierDirty(saleDraft),
    `لديك مسودة بيع غير محفوظة في الكاشير. ${actionLabel} سيمسح المسودة الحالية. متابعة؟`
  );

function currentNavState() {
  return {
    tab: currentTab,
    settingsView,
    supplierKey: activeSupplierKey,
    supplierTab: activeSupplierTab,
    cashierSubTab,
    historyFilter,
    scanMode,
  };
}

function scrollKeyFor(tab = currentTab) {
  if (tab === 'settings') return `settings:${settingsView}`;
  if (tab === 'supplier') return `supplier:${activeSupplierKey}:${activeSupplierTab}`;
  if (tab === 'cashier') return `cashier:${cashierSubTab}`;
  return tab;
}

function saveScrollPosition() {
  try {
    scrollPositions.set(scrollKeyFor(), window.scrollY || 0);
  } catch {
    // ignore
  }
}

function queueScrollRestore(tab = currentTab) {
  const key = scrollKeyFor(tab);
  pendingScrollRestore = { key, y: scrollPositions.get(key) || 0 };
}

// لقطة حقول الإعدادات (قيم + تركيز + أقسام مفتوحة) حتى لا تمسح إعادة رسم
// المحدّث تعديلات غير محفوظة (المرحلة 4).
function captureSettingsFormSnapshot() {
  if (currentTab !== 'settings' || settingsView !== 'main') return;
  const root = document.getElementById('view-root');
  if (!root || !root.querySelector('#s-store')) return;
  const values = {};
  root.querySelectorAll('input[id], select[id], textarea[id]').forEach((el) => {
    if (el.type === 'file') return;
    values[el.id] = el.type === 'checkbox' ? { checked: el.checked } : { value: el.value };
  });
  const openAccordions = Array.from(root.querySelectorAll('section.card[data-acc].is-open')).map(
    (c) => c.dataset.acc
  );
  const active = document.activeElement;
  const focus =
    active && root.contains(active) && active.id
      ? {
          id: active.id,
          start: typeof active.selectionStart === 'number' ? active.selectionStart : null,
          end: typeof active.selectionEnd === 'number' ? active.selectionEnd : null,
        }
      : null;
  settingsFormSnapshot = { values, openAccordions, focus, scrollY: window.scrollY || 0 };
}

function restoreSettingsFormSnapshot(viewRoot) {
  const snap = settingsFormSnapshot;
  settingsFormSnapshot = null;
  if (!snap || !viewRoot) return;
  for (const [id, v] of Object.entries(snap.values)) {
    const el = viewRoot.querySelector(`#${CSS.escape(id)}`);
    if (!el) continue;
    if ('checked' in v) el.checked = v.checked;
    else if (el.value !== v.value) el.value = v.value;
  }
  if (snap.openAccordions?.length) {
    viewRoot.querySelectorAll('section.card[data-acc]').forEach((card) => {
      const shouldOpen = snap.openAccordions.includes(card.dataset.acc);
      if (shouldOpen !== card.classList.contains('is-open')) {
        card.querySelector('.acc-toggle-btn')?.click();
      }
    });
  }
  if (snap.focus) {
    const el = viewRoot.querySelector(`#${CSS.escape(snap.focus.id)}`);
    if (el) {
      el.focus({ preventScroll: true });
      if (snap.focus.start !== null && typeof el.setSelectionRange === 'function') {
        try {
          el.setSelectionRange(snap.focus.start, snap.focus.end);
        } catch {
          // ignore
        }
      }
    }
  }
  pendingScrollRestore = { key: scrollKeyFor(), y: snap.scrollY };
}

function pushNavState() {
  const state = currentNavState();
  const top = navStack[navStack.length - 1];
  if (top && JSON.stringify(top) === JSON.stringify(state)) return;
  navStack.push(state);
  if (navStack.length > 30) navStack.shift();
}

function pushHistoryState() {
  try {
    window.history.pushState({ piaTab: currentTab }, '');
    historyDepth += 1;
  } catch {
    // ignore (بيئات بلا history)
  }
}

async function goBack(opts = {}) {
  const prev = navStack.pop();
  if (!prev) {
    if (currentTab !== 'home') await navigate('home', { noPush: true, ...opts });
    return;
  }
  settingsView = prev.settingsView || 'main';
  activeSupplierKey = prev.supplierKey || '';
  activeSupplierTab = prev.supplierTab || 'invoices';
  cashierSubTab = prev.cashierSubTab || 'new';
  historyFilter = prev.historyFilter || 'all';
  scanMode = prev.scanMode || scanMode;
  await navigate(prev.tab, { noPush: true, view: prev.settingsView, ...opts });
}

function getDynamicGreeting() {
  const hour = new Date().getHours();
  return hour >= 4 && hour < 12 ? 'صباح الخير، فواز' : 'مساء الخير، فواز';
}

function getTodaySalesTotal() {
  const todaySales = getSalesByDateSync(todayISO()) || [];
  let sum = 0;
  for (const s of todaySales) {
    sum = roundMoney(sum + toNumber(s.total, 0), 2);
  }
  return sum;
}

function applyTheme(theme) {
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  if (theme === 'dark' || (theme === 'auto' && prefersDark)) {
    document.documentElement.dataset.theme = 'dark';
  } else {
    delete document.documentElement.dataset.theme;
  }
}

let activeBottomSheet = null; // null | 'camera' | 'more'

function getCurrentHeaderTitle() {
  if (currentTab === 'home') return getDynamicGreeting();
  if (currentTab === 'settings') {
    if (settingsView === 'backup-settings') return 'إعدادات النسخ الاحتياطي';
    if (settingsView === 'print-design') return 'تصميم المستندات والطباعة';
    if (settingsView === 'items') return 'الأصناف واستيراد إكسل';
    return 'الإعدادات';
  }
  if (currentTab === 'scan') {
    return draft?.isEditing ? 'تعديل فاتورة شراء' : 'فحص وتدقيق فاتورة';
  }
  return TITLES[currentTab] || TITLES.home;
}

function closeBottomSheet() {
  activeBottomSheet = null;
  document.getElementById('pia-nav-sheet-root')?.remove();
  document.querySelectorAll('[data-sheet-trigger]').forEach((el) => {
    el.setAttribute('aria-expanded', 'false');
    el.classList.remove('sheet-open');
  });
}

function openNavBottomSheet({ id, title, itemsHtml, onBind }) {
  closeBottomSheet();
  activeBottomSheet = id;
  const trigger = document.querySelector(`[data-sheet-trigger="${id}"]`);
  if (trigger) {
    trigger.setAttribute('aria-expanded', 'true');
    trigger.classList.add('sheet-open');
  }
  const wrap = document.createElement('div');
  wrap.id = 'pia-nav-sheet-root';
  wrap.className = 'pia-nav-sheet-root';
  wrap.innerHTML = `
    <div class="pia-nav-sheet-backdrop" data-close-nav-sheet></div>
    <section class="pia-nav-sheet" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
      <div class="pia-nav-sheet-handle" aria-hidden="true"></div>
      <div class="pia-nav-sheet-head">
        <h3>${escapeHtml(title)}</h3>
        <button type="button" class="icon-btn pia-nav-sheet-close" data-close-nav-sheet aria-label="إغلاق">
          ${icon('close')}
        </button>
      </div>
      <div class="pia-nav-sheet-body">
        ${itemsHtml}
      </div>
    </section>
  `;
  wrap.querySelectorAll('[data-close-nav-sheet]').forEach((el) => {
    el.addEventListener('click', closeBottomSheet);
  });
  document.body.appendChild(wrap);
  onBind?.(wrap);
  requestAnimationFrame(() => wrap.classList.add('open'));
}

function openCameraQuickSheet() {
  const settings = getSettings();
  openNavBottomSheet({
    id: 'camera',
    title: 'إجراء سريع',
    itemsHtml: `
      <button type="button" class="pia-sheet-action primary-action" data-cam-act="scan-ai">
        <span class="pia-sheet-ic">${icon('camera')}</span>
        <span class="pia-sheet-copy">
          <strong>فحص فاتورة شراء</strong>
          <small>تصوير أو تحليل بالذكاء الاصطناعي (AI)</small>
        </span>
        <span class="pia-sheet-chev">${icon('chevronLeft')}</span>
      </button>
      <button type="button" class="pia-sheet-action" data-cam-act="cashier-new">
        <span class="pia-sheet-ic">${icon('receipt')}</span>
        <span class="pia-sheet-copy">
          <strong>فاتورة كاشير جديدة</strong>
          <small>إصدار فاتورة مبيعات نقد أو آجل</small>
        </span>
        <span class="pia-sheet-chev">${icon('chevronLeft')}</span>
      </button>
      <button type="button" class="pia-sheet-action" data-cam-act="manual">
        <span class="pia-sheet-ic">${icon('edit')}</span>
        <span class="pia-sheet-copy">
          <strong>إدخال يدوي</strong>
          <small>تسجيل بنود فاتورة شراء يدوياً</small>
        </span>
        <span class="pia-sheet-chev">${icon('chevronLeft')}</span>
      </button>
    `,
    onBind(wrap) {
      wrap.querySelectorAll('[data-cam-act]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const act = btn.dataset.camAct;
          closeBottomSheet();
          if (act === 'cashier-new') {
            cashierSubTab = 'new';
            await navigate('cashier');
            return;
          }
          if (act === 'scan-ai' || act === 'manual') {
            if (!(await confirmReplaceInvoiceDraft('بدء فاتورة جديدة'))) return;
            draft = createFallbackDraft(settings);
            clearDraftFromStorage(INVOICE_DRAFT_KEY);
            scanMode = act === 'manual' ? 'manual' : 'image';
            await navigate('scan', { skipGuard: true });
          }
        });
      });
    },
  });
}

function openMoreMenuSheet() {
  openNavBottomSheet({
    id: 'more',
    title: 'المزيد',
    itemsHtml: `
      <button type="button" class="pia-sheet-action" data-more-act="reports">
        <span class="pia-sheet-ic">${icon('chart')}</span>
        <span class="pia-sheet-copy">
          <strong>التقارير</strong>
          <small>تحليل الموردين، الدقة، وتصدير Excel</small>
        </span>
        <span class="pia-sheet-chev">${icon('chevronLeft')}</span>
      </button>
      <button type="button" class="pia-sheet-action" data-more-act="settings">
        <span class="pia-sheet-ic">${icon('settings')}</span>
        <span class="pia-sheet-copy">
          <strong>الإعدادات</strong>
          <small>المنشأة، قواعد التدقيق، المظهر، والذكاء الاصطناعي</small>
        </span>
        <span class="pia-sheet-chev">${icon('chevronLeft')}</span>
      </button>
      <button type="button" class="pia-sheet-action" data-more-act="backup">
        <span class="pia-sheet-ic">${icon('cloudUpload')}</span>
        <span class="pia-sheet-copy">
          <strong>النسخ الاحتياطي</strong>
          <small>إعدادات Google Drive والجدولة والتلجرام</small>
        </span>
        <span class="pia-sheet-chev">${icon('chevronLeft')}</span>
      </button>
      <button type="button" class="pia-sheet-action" data-more-act="print">
        <span class="pia-sheet-ic">${icon('printer')}</span>
        <span class="pia-sheet-copy">
          <strong>الطباعة</strong>
          <small>تصميم المستندات والمعاينة والطابعة الحرارية</small>
        </span>
        <span class="pia-sheet-chev">${icon('chevronLeft')}</span>
      </button>
      <button type="button" class="pia-sheet-action" data-more-act="items">
        <span class="pia-sheet-ic">${icon('package')}</span>
        <span class="pia-sheet-copy">
          <strong>دليل الأصناف</strong>
          <small>الأصناف والوحدات واستيراد Excel</small>
        </span>
        <span class="pia-sheet-chev">${icon('chevronLeft')}</span>
      </button>
    `,
    onBind(wrap) {
      wrap.querySelectorAll('[data-more-act]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const act = btn.dataset.moreAct;
          closeBottomSheet();
          if (act === 'reports') {
            await navigate('reports');
          } else if (act === 'settings') {
            await navigate('settings', { view: 'main' });
          } else if (act === 'backup') {
            await navigate('settings', { view: 'backup-settings' });
          } else if (act === 'print') {
            await navigate('settings', { view: 'print-design' });
          } else if (act === 'items') {
            await navigate('settings', { view: 'items' });
          }
        });
      });
    },
  });
}

function openCreditDebtsModal() {
  const sales = getSalesSync();
  const debts = buildCustomersAndDebts(sales).filter((d) => Number(d.latestBalanceDue) > 0);
  const byCurrency = new Map();
  for (const d of debts) {
    const cur = d.currency || 'YER';
    byCurrency.set(cur, roundMoney((byCurrency.get(cur) || 0) + Number(d.latestBalanceDue || 0), 2));
  }
  const totalsHtml = Array.from(byCurrency.entries())
    .map(
      ([cur, sum]) =>
        `<span class="badge badge-warn num" style="font-size:0.8rem;">${escapeHtml(formatMoney(sum, cur))}</span>`
    )
    .join('');

  openModal({
    title: 'الآجل والديون',
    bodyHtml: `
      <div class="stack-sm">
        ${
          debts.length === 0
            ? `<div class="alert-item ok">
                ${icon('checkCircle')}
                <div>
                  <div class="alert-title">لا توجد ديون قائمة حالياً</div>
                  <div class="alert-desc">كل فواتير المبيعات الآجلة مسددة أو لم تُسجَّل فواتير آجلة بعد.</div>
                </div>
              </div>`
            : `
              <div class="card-subtle row-between wrap" style="gap:8px;">
                <span class="text-xs text-muted fw-bold">إجمالي الديون المستحقة (${debts.length} حساب)</span>
                <div class="row wrap" style="gap:6px;">${totalsHtml}</div>
              </div>
              <div class="stack-sm" style="max-height:52vh;overflow-y:auto;">
                ${debts
                  .map(
                    (d) => `
                    <div class="card-subtle row-between" style="gap:10px;padding:10px 12px;">
                      <div style="min-width:0;">
                        <div class="fw-bold text-sm" style="color:var(--ink);">${escapeHtml(d.customerName)}</div>
                        <div class="text-xs text-muted">${d.latestDate ? escapeHtml(formatDateArabic(d.latestDate)) : '—'}${d.latestInvoiceNumber ? ` • #${escapeHtml(d.latestInvoiceNumber)}` : ''}</div>
                      </div>
                      <strong class="num" style="color:var(--warn);white-space:nowrap;">${escapeHtml(formatMoney(d.latestBalanceDue, d.currency || 'YER'))}</strong>
                    </div>`
                  )
                  .join('')}
              </div>`
        }
      </div>
    `,
    footerHtml: `
      <div class="row" style="gap:8px;width:100%;">
        <button type="button" class="btn btn-primary flex-1" id="btn-debts-open-log">${icon('list')} سجل المبيعات</button>
        <button type="button" class="btn btn-secondary flex-1" id="btn-debts-ask-ai">${icon('messageCircle')} تحليل ذكي</button>
      </div>
    `,
    onMount(modalRoot) {
      modalRoot.querySelector('#btn-debts-open-log')?.addEventListener('click', () => {
        closeModal();
        cashierSubTab = 'log';
        navigate('cashier');
      });
      modalRoot.querySelector('#btn-debts-ask-ai')?.addEventListener('click', () => {
        closeModal();
        openAssistantSheet({ quickQueryKey: 'credit_debts', startVoice: false });
      });
    },
  });
}

function getShellHtml() {
  const updater = getUpdaterState();
  const invoices = getInvoicesSync();
  const unresolvedCount = getUnresolvedAlerts(invoices).length;
  const unresolvedDiscrepancies = invoices.filter(
    (i) => !i.alertsResolved && i.audit?.status === 'discrepancy'
  ).length;
  const isDark = document.documentElement.dataset.theme === 'dark';

  // السكة الجانبية (الشاشات العريضة فقط ≥ 720px)
  const railItems = [
    { id: 'home', label: 'الرئيسية', ic: 'home' },
    { id: 'history', label: 'السجل', ic: 'list', badge: unresolvedDiscrepancies },
    { id: 'scan', label: 'فحص', ic: 'camera' },
    { id: 'reports', label: 'التقارير', ic: 'chart' },
    { id: 'settings', label: 'الإعدادات', ic: 'settings' },
  ];

  const isCashier = currentTab === 'cashier';
  const isInnerScreen = currentTab !== 'home';
  const isMoreActive = currentTab === 'reports' || currentTab === 'supplier' || currentTab === 'settings';
  const activeRailId = currentTab === 'supplier' ? 'reports' : currentTab;
  const headerHeading = getCurrentHeaderTitle();

  return `
    <aside class="side-rail" aria-label="التنقل الرئيسي">
      <div class="rail-brand">
        <div class="rail-brand-mark" aria-hidden="true">${icon('shield')}</div>
        <div>
          <strong>مدقق فواتير التعاون</strong>
          <span>تموينات التعاون الغذائية</span>
        </div>
      </div>
      ${railItems
        .map(
          (item) => `
        <button type="button" class="rail-item ${activeRailId === item.id ? 'active' : ''}" data-nav="${item.id}" ${activeRailId === item.id ? 'aria-current="page"' : ''}>
          ${icon(item.ic)}
          <span>${item.label}</span>
          ${item.badge ? `<span class="badge badge-danger num" style="margin-inline-start:auto;">${item.badge}</span>` : ''}
        </button>`
        )
        .join('')}
      <div class="divider" style="margin:6px 4px;"></div>
      <button type="button" class="rail-item ${isCashier ? 'active' : ''}" data-nav="cashier" ${isCashier ? 'aria-current="page"' : ''}>
        ${icon('receipt')}
        <span>الكاشير السريع</span>
      </button>
      <div class="rail-footer">
        <div class="row" style="gap:6px;">
          <span class="status-dot ${updater.online ? '' : 'offline'}"></span>
          <span>${updater.online ? 'متصل — تحديثات فورية' : 'أوفلاين'}</span>
        </div>
        <div>الإصدار <span class="num">v${updater.currentVersion}</span></div>
      </div>
    </aside>

    <div class="workspace-col">
      <header class="app-header fc-header ${isInnerScreen ? 'is-inner' : ''}">
        <div class="header-start">
          ${
            isInnerScreen
              ? `<button type="button" class="icon-btn fc-icon-btn hdr-back-btn" id="hdr-back-btn" title="رجوع" aria-label="رجوع">${icon('arrowRight')}</button>`
              : ''
          }
          <div class="header-titles">
            <h1>${escapeHtml(headerHeading)}</h1>
            <p class="header-sub">
              <span class="status-dot ${updater.checking ? 'updating' : updater.online ? '' : 'offline'}"></span>
              <span>مدقق فواتير التعاون • ${updater.online ? 'متصل' : 'أوفلاين'}</span>
            </p>
          </div>
        </div>
        <div class="header-actions">
          ${
            isInnerScreen
              ? `<button type="button" class="hdr-ai-talk-btn" id="hdr-ai-talk-btn" title="التحدث مع المساعد الذكي" aria-label="تحدث مع المساعد الذكي">${icon('mic')}<span>تحدث</span></button>`
              : ''
          }
          <button type="button" class="icon-btn fc-icon-btn" id="hdr-bell-btn" title="التنبيهات غير المعالجة" aria-label="التنبيهات">
            ${icon('bell')}
            ${
              unresolvedCount > 0
                ? `<span class="header-bell-badge num" id="hdr-bell-badge">${unresolvedCount > 99 ? '99+' : unresolvedCount}</span>`
                : ''
            }
          </button>
          <button type="button" class="icon-btn fc-icon-btn" id="hdr-theme-btn" title="تبديل الوضع الليلي" aria-label="تبديل الوضع الليلي">
            ${icon(isDark ? 'sun' : 'moon')}
          </button>
        </div>
      </header>

      <main class="app-main" id="view-root"></main>
    </div>

    ${
      currentTab === 'settings' && (settingsView === 'print-design' || settingsView === 'backup-settings' || settingsView === 'items')
        ? ''
        : `
      <nav class="bottom-nav fc-bottom-nav" aria-label="شريط التنقل">
        <button type="button" class="nav-item ${currentTab === 'home' ? 'active' : ''}" data-nav="home" ${currentTab === 'home' ? 'aria-current="page"' : ''}>
          ${icon('home')}
          <span>الرئيسية</span>
        </button>
        <button type="button" class="nav-item ${currentTab === 'history' ? 'active' : ''}" data-nav="history" ${currentTab === 'history' ? 'aria-current="page"' : ''}>
          ${icon('list')}
          <span>السجل</span>
          ${unresolvedDiscrepancies > 0 ? `<span class="nav-badge num">${unresolvedDiscrepancies}</span>` : ''}
        </button>
        <button type="button" class="nav-item nav-scan ${currentTab === 'scan' ? 'active' : ''}" id="btn-nav-camera-sheet" data-sheet-trigger="camera" aria-haspopup="dialog" aria-expanded="${activeBottomSheet === 'camera' ? 'true' : 'false'}" aria-label="إجراءات الكاميرا السريعة">
          <span class="nav-scan-btn">${icon('camera')}</span>
        </button>
        <button type="button" class="nav-item ${isCashier ? 'active' : ''}" data-nav="cashier" ${isCashier ? 'aria-current="page"' : ''}>
          ${icon('receipt')}
          <span>الكاشير</span>
        </button>
        <button type="button" class="nav-item ${isMoreActive ? 'active' : ''}" id="btn-nav-more-sheet" data-sheet-trigger="more" aria-haspopup="dialog" aria-expanded="${activeBottomSheet === 'more' ? 'true' : 'false'}" aria-label="المزيد من الأقسام">
          ${icon('moreHorizontal')}
          <span>المزيد</span>
        </button>
      </nav>`
    }
  `;
}

function updateHeaderAlertBadges() {
  const invoices = getInvoicesSync();
  const unresolvedCount = getUnresolvedAlerts(invoices).length;
  const bellBtn = document.getElementById('hdr-bell-btn');
  if (bellBtn) {
    let badge = bellBtn.querySelector('#hdr-bell-badge');
    if (unresolvedCount > 0) {
      if (!badge) {
        badge = document.createElement('span');
        badge.id = 'hdr-bell-badge';
        badge.className = 'header-bell-badge num';
        bellBtn.appendChild(badge);
      }
      badge.textContent = unresolvedCount > 99 ? '99+' : String(unresolvedCount);
    } else if (badge) {
      badge.remove();
    }
  }
}

async function ensureFullArchiveForSearch() {
  if (getArchiveState().hasMore) {
    await loadAllInvoicesBackground();
  }
}

async function triggerAlertsModal(filter = 'all') {
  await ensureFullArchiveForSearch();
  openAlertsModal({
    invoices: getInvoicesSync(),
    initialFilter: filter,
    onOpenInvoice: openInvoiceById,
    async onResolveInvoice(id) {
      try {
        await markInvoiceAlertsResolved(id, true);
        showToast('تمت معالجة التنبيه وإزالته من الجرس', 'ok');
      } catch (err) {
        showToast(err?.message || 'تعذر حفظ تسوية التنبيه', 'danger', 4200);
      }
      render();
    },
  });
}

async function triggerQuickSearchModal() {
  await ensureFullArchiveForSearch();
  openQuickSearchModal({
    invoices: getInvoicesSync(),
    onOpenInvoice: openInvoiceById,
  });
}

function triggerAddSupplierModal() {
  openAddSupplierModal({
    async onAdd({ name, phone, notes }) {
      const sup = await addCustomSupplier({ name, phone, notes });
      showToast(`تمت إضافة المورد "${sup.name}" بنجاح`, 'ok');
      render();
    },
  });
}

function openSaleDetailModal(saleId) {
  const cleanId = String(saleId || '').trim();
  if (!cleanId) {
    showToast('تعذر فتح الفاتورة: معرّف الفاتورة مفقود', 'warn');
    return false;
  }
  const sale = getSaleSync(cleanId) || (getSalesSync() || []).find((s) => s.id === cleanId);
  if (!sale) {
    showToast('لم يتم العثور على فاتورة المبيعات في السجل المحلي', 'warn');
    return false;
  }
  const cur = sale.currency || getSettings().defaultCurrency || 'YER';
  const isCredit = sale.paymentType === 'credit' || sale.paymentType === 'آجل';
  const items = Array.isArray(sale.items) ? sale.items : [];
  const party = sale.customerName || 'عميل نقدي';
  const discount = roundMoney(toNumber(sale.discount, 0), 2);
  const prevBal = roundMoney(toNumber(sale.previousBalance, 0), 2);
  const total = roundMoney(toNumber(sale.total, 0), 2);

  openModal({
    title: `فاتورة مبيعات #${sale.invoiceNumber || '—'}`,
    bodyHtml: `
      <div class="stack-sm">
        <div class="row-between" style="flex-wrap:wrap;gap:6px;">
          <strong style="font-size:0.95rem;">${escapeHtml(party)}</strong>
          <span class="pia-ai-inv-badge ${isCredit ? 'credit' : 'cash'}">${isCredit ? 'مبيعات • آجل' : 'مبيعات • نقدي'}</span>
        </div>
        <div class="text-xs text-muted">${escapeHtml(formatDateArabic(sale.date))}</div>
        ${
          items.length
            ? `<div class="pia-md-table-wrap">
                <table class="pia-md-table">
                  <thead><tr><th>الصنف</th><th>الكمية</th><th>السعر</th><th>الإجمالي</th></tr></thead>
                  <tbody>
                    ${items
                      .map((it) => {
                        const qty = roundMoney(toNumber(it.qty, 0), 3);
                        const price = roundMoney(toNumber(it.unitPrice ?? it.price, 0), 2);
                        const lt = roundMoney(toNumber(it.lineTotal, qty * price), 2);
                        return `<tr>
                          <td class="pia-td-name">${escapeHtml(it.name || '—')}</td>
                          <td class="pia-td-qty"><span class="num">${qty}</span> ${escapeHtml(it.unit || 'حبة')}</td>
                          <td class="pia-td-num">${formatMoney(price, cur, { showSymbol: false })}</td>
                          <td class="pia-td-num"><strong>${formatMoney(lt, cur, { showSymbol: false })}</strong></td>
                        </tr>`;
                      })
                      .join('')}
                  </tbody>
                </table>
              </div>`
            : '<div class="text-xs text-muted">لا توجد بنود مسجلة في هذه الفاتورة.</div>'
        }
        <div class="card-subtle stack-sm text-xs" style="padding:10px;">
          ${discount > 0 ? `<div class="row-between"><span>الخصم</span><strong class="num" style="color:var(--danger);">- ${formatMoney(discount, cur)}</strong></div>` : ''}
          ${prevBal > 0 ? `<div class="row-between"><span>رصيد سابق</span><strong class="num" style="color:var(--warn);">${formatMoney(prevBal, cur)}</strong></div>` : ''}
          <div class="row-between" style="font-size:0.92rem;"><strong>الإجمالي النهائي</strong><strong class="num" style="color:var(--brand);">${formatMoney(total, cur)}</strong></div>
        </div>
      </div>
    `,
    footerHtml: `
      <div class="row" style="gap:8px;width:100%;">
        <button type="button" class="btn btn-primary flex-1" id="btn-sale-modal-edit">${icon('edit')} فتح في الكاشير للتعديل</button>
        <button type="button" class="btn btn-secondary" id="btn-sale-modal-close">إغلاق</button>
      </div>
    `,
    onMount(wrap) {
      wrap.querySelector('#btn-sale-modal-close')?.addEventListener('click', () => closeModal());
      wrap.querySelector('#btn-sale-modal-edit')?.addEventListener('click', async () => {
        try {
          if (!(await confirmReplaceSaleDraft('فتح هذه الفاتورة للتعديل'))) return;
          const nextDraft = buildEditableSaleDraft(sale, {
            fallbackCurrency: cur,
            fallbackDate: todayISO(),
          });
          saleDraft = nextDraft;
          saleDraft._baseline = snapshotSale(saleDraft);
          cashierSubTab = 'new';
          flushAutosave();
          closeModal();
          closeAssistantSheet();
          await navigate('cashier', { skipGuard: true });
          showToast(`تم فتح الفاتورة #${sale.invoiceNumber || '—'} للتعديل`, 'default');
        } catch (err) {
          showToast(`تعذر فتح الفاتورة للتعديل: ${err?.message || 'خطأ غير متوقع'}`, 'danger', 4200);
        }
      });
    },
  });
  return true;
}

function openInvoiceById(id) {
  const cleanId = String(id || '').trim();
  if (!cleanId) {
    showToast('تعذر فتح الفاتورة: معرّف الفاتورة مفقود', 'warn');
    return false;
  }
  const inv = getInvoiceSync(cleanId);
  if (!inv) {
    showToast('لم يتم العثور على فاتورة المشتريات في السجل المحلي', 'warn');
    return false;
  }
  const settings = getSettings();
  openInvoiceDetailModal(inv, settings, {
    async onEdit(target) {
      if (!(await confirmReplaceInvoiceDraft('فتح هذه الفاتورة للتعديل'))) return false;
      const cloned = JSON.parse(JSON.stringify(target));
      const parts = [];
      if (cloned.imageUrl) {
        parts.push({
          id: uid('part'),
          dataUrl: cloned.imageUrl,
          base64: cloned.imageUrl.split(',')[1] || '',
          mimeType: 'image/jpeg',
          bytes: 0,
          file: null,
        });
      }
      if (Array.isArray(cloned.extraImages)) {
        cloned.extraImages.forEach((url) => {
          if (!url) return;
          parts.push({
            id: uid('part'),
            dataUrl: url,
            base64: url.split(',')[1] || '',
            mimeType: 'image/jpeg',
            bytes: 0,
            file: null,
          });
        });
      }
      draft = {
        ...cloned,
        imageParts: parts,
        isEditing: true,
      };
      draft._baseline = snapshotInvoice(draft);
      scanMode = 'manual';
      flushAutosave();
      await navigate('scan', { skipGuard: true });
      return true;
    },
    async onDuplicate(target) {
      if (!(await confirmReplaceInvoiceDraft('نسخ هذه الفاتورة كفاتورة جديدة'))) return false;
      draft = {
        ...JSON.parse(JSON.stringify(target)),
        id: uid('inv'),
        invoiceNumber: '',
        alertsResolved: false,
        resolvedAt: null,
        isEditing: false,
        source: 'manual',
      };
      scanMode = 'manual';
      flushAutosave();
      await navigate('scan', { skipGuard: true });
      showToast('تم نسخ البنود كفاتورة جديدة', 'ok');
      return true;
    },
    async onDelete(targetId) {
      try {
        await deleteInvoice(targetId);
        showToast('تم حذف الفاتورة من السجل المحلي', 'ok');
      } catch (err) {
        showToast(err?.message || 'تعذر حذف الفاتورة', 'danger', 4200);
      }
      storageStats = await getStorageStats();
      render();
    },
  });
  return true;
}

async function navigate(tab, opts = {}) {
  // مغادرة تعديل فاتورة/بيع موجود بتغييرات غير محفوظة تستحق تأكيداً،
  // أما المسودات الجديدة فمحفوظة تلقائياً ولا نُزعج عند تبديل التبويبات.
  if (!opts.skipGuard && tab !== currentTab) {
    if (currentTab === 'scan' && draft?.isEditing && isInvoiceDirty(draft, { settings: getSettings() })) {
      const proceed = await confirmLeaveIfDirty(
        true,
        'لديك تعديلات غير محفوظة على هذه الفاتورة. مغادرة الشاشة؟ (المسودة محفوظة تلقائياً ويمكنك العودة إليها)'
      );
      if (!proceed) return false;
    }
    if (currentTab === 'cashier' && saleDraft?.isEditing && isCashierDirty(saleDraft)) {
      const proceed = await confirmLeaveIfDirty(
        true,
        'لديك تعديلات غير محفوظة على فاتورة البيع. مغادرة الشاشة؟ (المسودة محفوظة تلقائياً ويمكنك العودة إليها)'
      );
      if (!proceed) return false;
    }
  }
  if (activeBottomSheet) closeBottomSheet();
  if (!opts.noPush && tab !== currentTab) pushNavState();
  saveScrollPosition();
  captureSettingsFormSnapshot(); // تعديلات إعدادات غير محفوظة تبقى عند العودة
  if (tab === 'history' && opts.filter) {
    // فلتر صريح فقط يتجاوز حالة السجل المحفوظة؛ غير ذلك تبقى كما تركها المستخدم.
    historyFilter = opts.filter;
    pendingHistoryFilter = opts.filter;
  } else if (tab === 'settings') {
    settingsView =
      opts.view === 'print-design' || opts.view === 'backup-settings' || opts.view === 'items'
        ? opts.view
        : 'main';
  }
  document.body.classList.remove('cashier-kb-open', 'scan-kb-open');
  document.getElementById('cashier-floating-ac')?.remove();
  document.getElementById('cashier-ac-backdrop')?.remove();
  document.getElementById('cashier-floating-popover')?.remove();
  document.getElementById('scan-floating-ac')?.remove();
  document.getElementById('scan-ac-backdrop')?.remove();
  document.getElementById('scan-floating-popover')?.remove();
  document.querySelectorAll('.ac-active-input').forEach((el) => el.classList.remove('ac-active-input'));
  document.querySelectorAll('.ac-active-wrap').forEach((el) => el.classList.remove('ac-active-wrap'));
  currentTab = tab;
  if (!opts.fromPop) pushHistoryState();
  queueScrollRestore(tab);
  render();
  return true;
}

function openSupplier(supplierKey) {
  if (currentTab !== 'supplier') pushNavState();
  saveScrollPosition();
  captureSettingsFormSnapshot();
  activeSupplierKey = supplierKey;
  activeSupplierTab = 'invoices';
  currentTab = 'supplier';
  pushHistoryState();
  queueScrollRestore('supplier');
  render();
}


/**
 * معالج زر الرجوع الموحد (أندرويد + متصفح + أزرار الرجوع داخل الشاشات).
 * الأولوية: نافذة منبثقة ← مساعد ← شاشة فرعية (مورد/مصمم طباعة/إعدادات نسخ) ←
 * تأكيد إلغاء تعديل ← الشاشة السابقة/الرئيسية ← ضغطة مزدوجة/تنبيه نسخ للخروج.
 * يعيد: 'handled' | 'navigated' | 'stayed' | 'exit'
 */
async function handleBackPress(source = 'button') {
  const now = Date.now();
  // منع المعالجة المزدوجة إذا وصل الحدث من أندرويد وhistory معاً.
  if (source !== 'button' && now - lastBackHandledAt < 250) return 'handled';
  lastBackHandledAt = now;
  const navOpts = source === 'popstate' ? { fromPop: true } : {};

  if (activeBottomSheet) {
    closeBottomSheet();
    return 'handled';
  }
  if (isModalOpen()) {
    return requestCloseTopModal() ? 'handled' : 'stayed';
  }
  if (isAssistantOpen()) {
    if (isAssistantKeyboardOpen()) {
      dismissAssistantKeyboard();
      return 'handled';
    }
    closeAssistantSheet();
    return 'handled';
  }
  if (currentTab === 'settings' && (settingsView === 'print-design' || settingsView === 'backup-settings' || settingsView === 'items')) {
    await goBack(navOpts);
    return 'navigated';
  }
  if (currentTab === 'supplier') {
    await goBack(navOpts);
    return 'navigated';
  }
  if (currentTab === 'scan' && draft?.isEditing) {
    const changed = isInvoiceDirty(draft, { settings: getSettings() });
    if (changed) {
      const proceed = await confirmLeaveIfDirty(
        true,
        'لديك تعديلات غير محفوظة على هذه الفاتورة. إلغاء التعديل وفقدانها؟'
      );
      if (!proceed) return 'stayed';
    }
    draft = createFallbackDraft(getSettings());
    clearDraftFromStorage(INVOICE_DRAFT_KEY);
    await goBack({ skipGuard: true, ...navOpts });
    return 'navigated';
  }
  if (currentTab === 'cashier' && cashierSubTab === 'log') {
    cashierSubTab = 'new';
    render();
    window.scrollTo({ top: 0, behavior: 'instant' });
    return 'navigated';
  }
  if (currentTab === 'cashier' && saleDraft?.isEditing) {
    if (isCashierDirty(saleDraft)) {
      const proceed = await confirmLeaveIfDirty(
        true,
        'لديك تعديلات غير محفوظة على فاتورة البيع. إلغاء التعديل وفقدانها؟'
      );
      if (!proceed) return 'stayed';
    }
    saleDraft = createEmptySaleDraft(getSettings());
    clearDraftFromStorage(SALE_DRAFT_KEY);
    await goBack({ skipGuard: true, ...navOpts });
    return 'navigated';
  }
  if (currentTab !== 'home') {
    // مسودة جديدة غير محفوظة؟ محفوظة تلقائياً، فلا تأكيد مزعج هنا.
    await goBack(navOpts);
    return 'navigated';
  }
  // تنبيه النسخ عند الإغلاق (إن فعّله المستخدم من إعدادات النسخ الاحتياطي)
  const doExitNow = async () => {
    exitBypassOnce = true;
    if (nativeAppPlugin) {
      await nativeAppPlugin.exitApp();
    } else {
      allowHistoryExit = true;
      window.history.go(-(historyDepth + 1));
    }
  };
  if (!exitBypassOnce) {
    try {
      const { getBackupPrefs } = await import('./core/backupScheduler.js');
      if (getBackupPrefs().remindOnExit) {
        const { openExitBackupPromptModal } = await loadBackupSettingsMod();
        openExitBackupPromptModal({ onExitNow: doExitNow });
        return 'handled';
      }
    } catch {
      /* proceed with standard double-back exit */
    }
  }
  // الرئيسية: ضغطة ثانية خلال ثانيتين للخروج.
  if (now - lastHomeBackPressAt < 2000) {
    lastHomeBackPressAt = 0;
    await doExitNow();
    return 'exit';
  }
  lastHomeBackPressAt = now;
  showToast('اضغط رجوع مرة أخرى للخروج من التطبيق', 'default', 2000);
  return 'stayed';
}

function initBackHandlers() {
  // ويب/PWA: pushState عند التنقل (في navigate) + popstate بنفس أولويات أندرويد.
  try {
    window.history.replaceState({ piaTab: currentTab }, '');
    pushHistoryState();
  } catch {
    // ignore
  }
  window.addEventListener('popstate', async () => {
    if (allowHistoryExit) {
      allowHistoryExit = false;
      return;
    }
    historyDepth = Math.max(0, historyDepth - 1);
    const result = await handleBackPress('popstate');
    if (result === 'handled' || result === 'stayed') {
      // أعد إدخال الحالة حتى لا يخرج الرجوع التالي من التطبيق فجأة.
      pushHistoryState();
    }
  });

  // أندرويد (Capacitor): زر الرجوع العتادي عبر @capacitor/app.
  if (Capacitor.isNativePlatform?.()) {
    import('@capacitor/app')
      .then(async ({ App }) => {
        nativeAppPlugin = App;
        await App.addListener('backButton', () => {
          handleBackPress('native');
        });
      })
      .catch(() => {
        // إضافة غير متاحة في هذا البناء؛ يبقى سلوك history احتياطياً.
      });
  }
}

function mountView(viewRoot, view) {
  if (!view || !viewRoot) return;
  viewRoot.innerHTML = view.html;
  const maybeCleanup = view.bind?.(viewRoot);
  if (typeof maybeCleanup === 'function') {
    activeViewCleanup = maybeCleanup;
  }
  if (currentTab === 'settings' && settingsView === 'main' && settingsFormSnapshot) {
    restoreSettingsFormSnapshot(viewRoot);
  }
  lastRenderedScrollKey = scrollKeyFor();
  if (pendingScrollRestore && pendingScrollRestore.key === lastRenderedScrollKey) {
    const y = pendingScrollRestore.y;
    pendingScrollRestore = null;
    requestAnimationFrame(() => window.scrollTo({ top: y, behavior: 'instant' }));
  }
}

function renderLazyLoadingPlaceholder(viewRoot, label = 'جاري التحميل...') {
  if (!viewRoot) return;
  viewRoot.innerHTML = `
    <div class="card lazy-view-loader" role="status" aria-live="polite">
      <span class="spinner"></span>
      <span>${label}</span>
    </div>
  `;
}

function render() {
  const appEl = document.getElementById('app');
  if (!appEl) return;

  const seq = ++renderSeq;

  if (typeof activeViewCleanup === 'function') {
    try {
      activeViewCleanup();
    } catch {
      // ignore cleanup error
    }
    activeViewCleanup = null;
  }

  // إعادة رسم لنفس الشاشة (محدّث/حفظ): احفظ التمرير وقيم الإعدادات غير المحفوظة.
  if (lastRenderedScrollKey && lastRenderedScrollKey === scrollKeyFor() && !pendingScrollRestore) {
    pendingScrollRestore = { key: lastRenderedScrollKey, y: window.scrollY || 0 };
  }
  captureSettingsFormSnapshot();
  scheduleAutosave(800);
  const settings = getSettings();
  const invoices = getInvoicesSync();
  const customSuppliers = getCustomSuppliers();
  const updater = getUpdaterState();
  if (!draft) draft = createFallbackDraft(settings);
  if (!saleDraft) saleDraft = createEmptySaleDraft(settings);

  appEl.innerHTML = getShellHtml();

  // Header & Nav bindings
  appEl.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.nav));
  });
  appEl.querySelector('#btn-nav-camera-sheet')?.addEventListener('click', () => {
    if (activeBottomSheet === 'camera') closeBottomSheet();
    else openCameraQuickSheet();
  });
  appEl.querySelector('#btn-nav-more-sheet')?.addEventListener('click', () => {
    if (activeBottomSheet === 'more') closeBottomSheet();
    else openMoreMenuSheet();
  });
  appEl.querySelectorAll('[data-cashier-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      cashierSubTab = btn.dataset.cashierNav === 'log' ? 'log' : 'new';
      navigate('cashier');
    });
  });
  appEl.querySelector('#hdr-back-btn')?.addEventListener('click', () => handleBackPress('button'));
  appEl.querySelector('#hdr-ai-talk-btn')?.addEventListener('click', () => openAssistantSheet({ startVoice: true }));
  appEl.querySelector('#hdr-bell-btn')?.addEventListener('click', () => triggerAlertsModal('all'));
  appEl.querySelector('#hdr-theme-btn')?.addEventListener('click', async () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    await updateSettings({ theme: next });
    render();
  });

  const viewRoot = appEl.querySelector('#view-root');
  if (!viewRoot) return;

  // === Synchronous Cashier view ===
  if (currentTab === 'cashier') {
    const shouldAutoOpenWa = cashierAutoOpenWhatsapp;
    cashierAutoOpenWhatsapp = false;
    const view = renderCashierView({
      saleDraft,
      subTab: cashierSubTab,
      logDate: cashierLogDate,
      purchaseInvoices: invoices, // read-only for autocomplete & screen-only purchase hint
      customUnits: getCustomUnits(),
      settings,
      autoOpenWhatsapp: shouldAutoOpenWa,
      onOpenAssistant: (opts) => openAssistantSheet(opts),
      async onAddUnit(unitName) {
        return addCustomUnit(unitName);
      },
      onChangeSubTab(nextSub) {
        cashierSubTab = nextSub === 'log' ? 'log' : 'new';
        document.body.classList.remove('cashier-kb-open');
        document.getElementById('cashier-floating-ac')?.remove();
        document.getElementById('cashier-ac-backdrop')?.remove();
        document.getElementById('cashier-floating-popover')?.remove();
        document.querySelectorAll('.ac-active-input').forEach((el) => el.classList.remove('ac-active-input'));
        document.querySelectorAll('.ac-active-wrap').forEach((el) => el.classList.remove('ac-active-wrap'));
        render();
        window.scrollTo({ top: 0, behavior: 'instant' });
      },
      onChangeLogDate(nextDate) {
        cashierLogDate = nextDate || todayISO();
        render();
      },
      onReplaceDraft(nextDraft) {
        saleDraft = nextDraft;
        flushAutosave();
      },
      onSaleSaved(savedSale, opts = {}) {
        if (opts.keepDraft && opts.nextDraft) {
          saleDraft = opts.nextDraft;
          if (isCashierDirty(saleDraft)) {
            flushAutosave();
          } else {
            clearDraftFromStorage(SALE_DRAFT_KEY);
          }
        } else {
          saleDraft = createEmptySaleDraft(settings);
          clearDraftFromStorage(SALE_DRAFT_KEY);
        }
        cashierLogDate = todayISO();
        render();
      },
      onBack() {
        handleBackPress('button');
      },
    });
    mountView(viewRoot, view);
    return;
  }

  // === Code-Split Lazy Views (loaded on demand and cached in memory) ===
  renderLazyLoadingPlaceholder(
    viewRoot,
    currentTab === 'settings' && settingsView === 'print-design'
      ? 'جاري تحميل مصمم المستندات والخطوط...'
      : currentTab === 'settings' && settingsView === 'backup-settings'
        ? 'جاري تحميل إعدادات النسخ الاحتياطي...'
        : currentTab === 'settings' && settingsView === 'items'
          ? 'جاري تحميل دليل الأصناف...'
          : currentTab === 'scan'
          ? 'جاري تحميل شاشة الفحص والتدقيق...'
          : currentTab === 'history'
            ? 'جاري تحميل سجل الفواتير...'
            : 'جاري التحميل...'
  );

  (async () => {
    try {
      let view = null;

      if (currentTab === 'home') {
        const [{ renderHomeView }] = await Promise.all([
          loadHomeMod(),
          loadAllInvoicesBackground(),
        ]);
        if (seq !== renderSeq) return;
        view = renderHomeView({
          invoices: getInvoicesSync(),
          customSuppliers,
          todaySalesTotal: getTodaySalesTotal(),
          settings,
          updater,
          onOpenSupplier: openSupplier,
          onOpenInvoice: openInvoiceById,
          onOpenAlerts: (filter) => triggerAlertsModal(filter),
          onOpenQuickSearch: triggerQuickSearchModal,
          onApplyUpdate: applyInstantUpdate,
          onOpenAssistant: (opts) => openAssistantSheet(opts),
          onOpenCashier() {
            cashierSubTab = 'new';
            navigate('cashier');
          },
          onOpenDebts: openCreditDebtsModal,
          onOpenWhatsappOrder() {
            cashierSubTab = 'new';
            cashierAutoOpenWhatsapp = true;
            navigate('cashier');
          },
          async onQuickCapture(mode) {
            if (!(await confirmReplaceInvoiceDraft('بدء التقاط سريع جديد'))) return;
            draft = createFallbackDraft(settings);
            clearDraftFromStorage(INVOICE_DRAFT_KEY);
            scanMode = mode;
            navigate('scan', { skipGuard: true });
          },
        });
      } else if (currentTab === 'supplier') {
        const [{ renderSupplierView }] = await Promise.all([
          loadSupplierMod(),
          loadAllInvoicesBackground(),
        ]);
        if (seq !== renderSeq) return;
        const groups = buildSupplierGroups(
          getInvoicesSync(),
          customSuppliers,
          settings.defaultCurrency || 'YER'
        );
        const supplier = groups.find((g) => g.key === activeSupplierKey) || null;
        view = renderSupplierView({
          supplier,
          settings,
          activeTab: activeSupplierTab,
          onBack: () => goBack(),
          onChangeTab(tab) {
            activeSupplierTab = tab;
            render();
          },
          onOpenInvoice: openInvoiceById,
          async onResolveSupplier(key, name) {
            try {
              await markSupplierAlertsResolved(key, normalizeArabic, true);
              showToast(`تمت تسوية جميع تنبيهات "${name}" وإزالتها من الجرس`, 'ok');
            } catch (err) {
              showToast(err?.message || 'تعذر حفظ تسوية التنبيهات', 'danger', 4200);
            }
            render();
          },
          async onReopenSupplier(key, name) {
            try {
              await markSupplierAlertsResolved(key, normalizeArabic, false);
              showToast(`تمت إعادة فتح تنبيهات "${name}"`, 'warn');
            } catch (err) {
              showToast(err?.message || 'تعذر حفظ إعادة فتح التنبيهات', 'danger', 4200);
            }
            render();
          },
          async onAddInvoiceForSupplier(name) {
            if (!(await confirmReplaceInvoiceDraft('إضافة فاتورة جديدة لهذا المورد'))) return;
            draft = createFallbackDraft(settings);
            draft.supplierName = name;
            scanMode = 'image';
            flushAutosave();
            navigate('scan', { skipGuard: true });
          },
        });
      } else if (currentTab === 'history') {
        // Opens immediately with the latest 30 invoices (no full-archive blocking!)
        const { renderHistoryView } = await loadHistoryMod();
        if (seq !== renderSeq) return;
        const explicitFilter = pendingHistoryFilter;
        pendingHistoryFilter = null;
        view = renderHistoryView({
          invoices: getInvoicesSync(),
          initialFilter: explicitFilter,
          onOpenInvoice: openInvoiceById,
          onNavigate: navigate,
        });
      } else if (currentTab === 'scan') {
        const { renderScanView, createEmptyDraft } = await loadScanMod();
        if (seq !== renderSeq) return;
        if (!draft) draft = createEmptyDraft(settings);
        view = renderScanView({
          draft,
          mode: scanMode,
          existingInvoices: getInvoicesSync(),
          suppliers: getSupplierNames(),
          customUnits: getCustomUnits(),
          settings,
          async onAddUnit(unitName) {
            return addCustomUnit(unitName);
          },
          onChangeMode(m) {
            scanMode = m;
          },
          async onResetDraft() {
            if (!(await confirmReplaceInvoiceDraft('تفريغ النموذج'))) return;
            draft = createEmptyDraft(settings);
            clearDraftFromStorage(INVOICE_DRAFT_KEY);
            render();
            showToast('تم تفريغ النموذج', 'ok');
          },
          onBack() {
            handleBackPress('button');
          },
          async onSave(record) {
            const wasEditing = draft.isEditing;
            const toSave = {
              ...record,
              alertsResolved: wasEditing ? Boolean(draft.alertsResolved) : false,
            };
            await saveInvoice(toSave);
            storageStats = await getStorageStats();
            draft = createEmptyDraft(settings);
            clearDraftFromStorage(INVOICE_DRAFT_KEY);
            if (toSave.audit?.status === 'discrepancy' && !toSave.alertsResolved) {
              showToast(`تم الحفظ — تنبيه: تم كشف ${toSave.audit.dangerCount} فرق/ارتفاع حاد!`, 'danger', 4200);
            } else if (toSave.audit?.status === 'warning' && !toSave.alertsResolved) {
              showToast('تم الحفظ مع تنبيهات للمراجعة', 'warn', 3500);
            } else {
              showToast(wasEditing ? 'تم تحديث الفاتورة بنجاح' : 'تم حفظ الفاتورة (مطابقة 100%)', 'ok');
            }
            openSupplier(normalizeArabic(toSave.supplierName || 'مورد غير محدد'));
          },
        });
      } else if (currentTab === 'reports') {
        const [{ renderReportsView }] = await Promise.all([
          loadReportsMod(),
          loadAllInvoicesBackground(),
        ]);
        if (seq !== renderSeq) return;
        view = renderReportsView({
          invoices: getInvoicesSync(),
          settings,
          onOpenInvoice: openInvoiceById,
          async onImportBackup(list) {
            const existing = getInvoicesSync();
            const audited = [];
            for (const item of list) {
              if (!item || typeof item !== 'object') continue;
              const id = item.id || uid('inv');
              const inv = { ...item, id };
              inv.audit = auditInvoice(inv, [...existing, ...audited], settings);
              audited.push(inv);
            }
            try {
              await saveInvoicesBulk(audited);
            } catch (err) {
              showToast(err?.message || 'تعذر استيراد الفواتير', 'danger', 4600);
            }
            storageStats = await getStorageStats();
            render();
          },
        });
      } else if (currentTab === 'settings') {
        if (settingsView === 'print-design') {
          const { renderPrintDesignerView } = await loadPrintDesignerMod();
          if (seq !== renderSeq) return;
          const sales = getSalesSync();
          view = renderPrintDesignerView({
            settings,
            sampleInvoice: getInvoicesSync()[0] || null,
            sampleSale: sales[0] || null,
            onBack() {
              goBack();
            },
            async onSaved(nextDesign) {
              try {
                await updateSettings({ documentDesignSettings: nextDesign });
              } catch {
                // localStorage remains primary instant store
              }
            },
          });
        } else if (settingsView === 'backup-settings') {
          const { renderBackupSettingsView } = await loadBackupSettingsMod();
          if (seq !== renderSeq) return;
          view = renderBackupSettingsView({
            onBack() {
              goBack();
            },
          });
        } else if (settingsView === 'items') {
          const { renderItemsView } = await loadItemsMod();
          if (seq !== renderSeq) return;
          view = renderItemsView({
            settings,
            onBack() {
              goBack();
            },
          });
        } else {
          const { renderSettingsView } = await loadSettingsMod();
          if (seq !== renderSeq) return;
          storageStats = await getStorageStats();
          if (seq !== renderSeq) return;
          view = renderSettingsView({
            settings,
            updater,
            storageStats,
            sampleInvoice: getInvoicesSync()[0] || null,
            onOpenPrintDesigner() {
              pushNavState();
              settingsView = 'print-design';
              pushHistoryState();
              render();
              window.scrollTo({ top: 0, behavior: 'instant' });
            },
            onOpenBackupSettings() {
              pushNavState();
              settingsView = 'backup-settings';
              pushHistoryState();
              render();
              window.scrollTo({ top: 0, behavior: 'instant' });
            },
            onOpenItems() {
              pushNavState();
              settingsView = 'items';
              pushHistoryState();
              render();
              window.scrollTo({ top: 0, behavior: 'instant' });
            },
            async onSaveSettings(patch) {
              const next = await updateSettings(patch);
              if (patch.theme !== undefined) applyTheme(next.theme);
              render();
            },
            async onLoadDemo() {
              const { buildSeedInvoices } = await loadSeedMod();
              const demo = buildSeedInvoices(settings);
              // منع التكرار: الفواتير التجريبية لها معرّفات ثابتة (seed_inv_*).
              const existingIds = new Set(getInvoicesSync().map((i) => i.id));
              const fresh = demo.filter((inv) => !existingIds.has(inv.id));
              if (!fresh.length) {
                showToast('الفواتير التجريبية محمّلة مسبقاً — لن تُكرَّر', 'warn', 3600);
                return;
              }
              try {
                await saveInvoicesBulk(fresh);
                showToast(`تم تحميل ${fresh.length} فاتورة تجريبية متنوعة`, 'ok');
                navigate('home');
              } catch (err) {
                showToast(err?.message || 'تعذر تحميل الفواتير التجريبية', 'danger', 4200);
                throw err;
              }
              storageStats = await getStorageStats();
            },
            async onClearAll() {
              try {
                await clearAllInvoices();
                showToast('تم مسح جميع الفواتير بنجاح', 'ok');
              } catch (err) {
                showToast(err?.message || 'تعذر مسح الفواتير', 'danger', 4200);
                throw err;
              }
              storageStats = await getStorageStats();
              render();
            },
          });
        }
      }

      if (seq === renderSeq && view) {
        mountView(viewRoot, view);
      }
    } catch (err) {
      if (seq !== renderSeq) return;
      console.error('Lazy view load error:', err);
      viewRoot.innerHTML = `
        <div class="alert-item danger">
          ${icon('alertOctagon')}
          <div>
            <div class="alert-title">تعذر تحميل الشاشة</div>
            <div class="alert-desc">${escapeHtml(err?.message || 'تحقق من الاتصال ثم أعد المحاولة.')}</div>
          </div>
        </div>
      `;
    }
  })();
}

function scheduleIdle(fn, delayMs = 450) {
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(() => fn(), { timeout: Math.max(800, delayMs + 500) });
  } else {
    setTimeout(fn, delayMs);
  }
}

async function bootstrap() {
  // Confirm the active OTA bundle booted cleanly (prevents
  // @capgo/capacitor-updater rollback) — but only after the DB is up and
  // the first render happened, so a bundle that crashes during startup
  // still rolls back. The 10s safety timeout guarantees the call fires
  // even if startup hangs somewhere unexpected.
  const notifyReadySafety = setTimeout(() => notifyNativeAppReady(), 10000);

  window.addEventListener('pia:archive-load-failed', (e) => {
    showToast(e.detail?.message || 'تعذر تحميل كامل أرشيف الفواتير', 'danger', 5200);
  });

  // Fast initial DB read: settings + sales + salePrices + customItems + latest 30 invoices ONLY
  await initDB({ initialInvoiceLimit: ARCHIVE_PAGE_SIZE });
  const settings = getSettings();
  applyTheme(settings.theme);
  restoreAutosavedDrafts(settings);

  // حفظ تلقائي: أي إدخال/تغيير/نقر يجدول حفظاً مؤجلاً، والإخفاء/الإغلاق يفرّغ فوراً.
  for (const evt of ['input', 'change', 'click']) {
    document.addEventListener(evt, () => scheduleAutosave(600), { passive: true });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushAutosave();
    } else if (document.visibilityState === 'visible') {
      loadBackupSettingsMod()
        .then((m) => m.runDueAutoBackupsIfNeeded?.({ onToast: showToast }))
        .catch(() => {});
    }
  });
  window.addEventListener('pagehide', flushAutosave);

  // حفظ المسودات قبل أي تطبيق فوري لتحديث OTA بطلب من المستخدم.
  window.addEventListener('pia:before-ota-apply', flushAutosave);

  // تأجيل OTA مع ذكر السبب العربي الدقيق للمستخدم بدلاً من رسالة غامضة.
  const getBusyReasons = () => {
    const reasons = [];
    if (isInvoiceDirty(draft, { settings: getSettings() })) reasons.push('مسودة فاتورة مشتريات غير محفوظة');
    if (isCashierDirty(saleDraft)) reasons.push('مسودة بيع في الكاشير غير محفوظة');
    const print = getPrintQueueState();
    if (print.printing || print.pendingCount > 0) reasons.push('عملية طباعة جارية');
    if (window.__piaRestoreInProgress) reasons.push('استعادة نسخة احتياطية جارية');
    if (currentTab === 'settings') {
      const el = document.activeElement;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) {
        reasons.push('حقل إدخال مفتوح في الإعدادات');
      }
    }
    return reasons;
  };
  registerBusyReasonsProvider(getBusyReasons);
  registerBusyPredicate(() => getBusyReasons().length > 0);

  if (!settings.seeded && getInvoicesSync().length === 0) {
    const { buildSeedInvoices } = await loadSeedMod();
    const seeded = buildSeedInvoices(settings);
    try {
      await saveInvoicesBulk(seeded);
    } catch (err) {
      console.warn('Seed save failed:', err);
    }
    await updateSettings({ seeded: true });
  }

  const params = new URLSearchParams(window.location.search);
  const tabParam = params.get('tab');
  if (tabParam && TITLES[tabParam]) {
    currentTab = tabParam;
  }
  const viewParam = params.get('view');
  if (currentTab === 'settings' && (viewParam === 'print-design' || viewParam === 'backup-settings' || viewParam === 'items')) {
    settingsView = viewParam;
  }
  const subParam = params.get('sub');
  if (subParam === 'log' || subParam === 'new') {
    cashierSubTab = subParam;
  }
  const modeParam = params.get('mode');
  if (modeParam === 'image' || modeParam === 'text' || modeParam === 'manual') {
    scanMode = modeParam;
  }

  subscribeUpdater(async () => {
    let settingsDirty = false;
    if (currentTab === 'settings' && settingsView === 'main') {
      try {
        const mod = await loadSettingsMod();
        settingsDirty = Boolean(mod.isSettingsFormDirty?.());
      } catch {
        settingsDirty = false;
      }
    }
    if (settingsDirty) {
      // لا إعادة رسم أثناء تعديلات إعدادات غير محفوظة؛ حدّث نقطة الحالة فقط.
      const dot = document.querySelector('.header-sub .status-dot');
      if (dot) {
        const u = getUpdaterState();
        dot.className = `status-dot ${u.checking ? 'updating' : u.online ? '' : 'offline'}`;
      }
    } else if ((currentTab === 'settings' && settingsView === 'main') || currentTab === 'home') {
      render();
    } else {
      const dot = document.querySelector('.header-sub .status-dot');
      if (dot) {
        const u = getUpdaterState();
        dot.className = `status-dot ${u.checking ? 'updating' : u.online ? '' : 'offline'}`;
      }
    }
  });

  initPWAUpdater({
    getAutoUpdate: () => getSettings().autoUpdate !== false,
    onToast: showToast,
  });

  initLiveUpdater({
    getAutoUpdate: () => getSettings().autoUpdate !== false,
    onToast: showToast,
  });

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (getSettings().theme === 'auto') {
      applyTheme('auto');
      render();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      document.getElementById('cashier-floating-ac')?.remove();
      document.getElementById('cashier-ac-backdrop')?.remove();
      document.getElementById('cashier-floating-popover')?.remove();
      document.getElementById('scan-floating-ac')?.remove();
      document.getElementById('scan-ac-backdrop')?.remove();
      document.getElementById('scan-floating-popover')?.remove();
      document.querySelectorAll('.ac-active-input').forEach((el) => el.classList.remove('ac-active-input'));
      document.querySelectorAll('.ac-active-wrap').forEach((el) => el.classList.remove('ac-active-wrap'));
      if (activeBottomSheet) {
        closeBottomSheet();
      } else if (isModalOpen()) {
        requestCloseTopModal();
      } else if (isAssistantOpen()) {
        if (isAssistantKeyboardOpen()) {
          dismissAssistantKeyboard();
        } else {
          closeAssistantSheet();
        }
      }
    }
  });

  initCashierKeyboardWatcher();
  initKeyboardNavBar();
  initAssistantOverlay({
    getSettings: () => settings,
    onOpenInvoice(card) {
      try {
        if (!card?.id) {
          showToast('تعذر فتح الفاتورة: معرّف الفاتورة مفقود', 'warn');
          return;
        }
        let opened = false;
        if (card.kind === 'purchase') {
          opened = openInvoiceById(card.id);
        } else if (card.kind === 'sale') {
          opened = openSaleDetailModal(card.id);
        } else {
          showToast('تعذر فتح الفاتورة: نوع الفاتورة غير معروف', 'warn');
          return;
        }
        if (opened) closeAssistantSheet();
      } catch (err) {
        showToast(`تعذر فتح الفاتورة: ${err?.message || 'خطأ غير متوقع'}`, 'danger', 4200);
      }
    },
    async onOpenCashierDraft(draftPatch) {
      if (!(await confirmReplaceSaleDraft('نقل فاتورة المساعد إلى الكاشير'))) return false;
      saleDraft = {
        ...createEmptySaleDraft(settings),
        ...draftPatch,
        items:
          Array.isArray(draftPatch?.items) && draftPatch.items.length
            ? draftPatch.items
            : [{ name: '', unit: 'حبة', qty: 1, unitPrice: '' }],
      };
      cashierSubTab = 'new';
      flushAutosave();
      await navigate('cashier', { skipGuard: true });
      return true;
    },
  });
  subscribe(() => updateHeaderAlertBadges());
  initBackHandlers();

  // Render Quick Cashier IMMEDIATELY (before background stats / full archive / secondary fonts)
  render();

  // DB initialized + first render done: the bundle is healthy.
  clearTimeout(notifyReadySafety);
  notifyNativeAppReady();

  // Defer non-critical background hydration so first paint stays sub-second
  scheduleIdle(async () => {
    try {
      if (getArchiveState().hasMore) {
        await loadAllInvoicesBackground();
        updateHeaderAlertBadges();
      }
    } catch {
      // ignore
    }
    try {
      storageStats = await getStorageStats();
    } catch {
      // ignore
    }
    try {
      const m = await loadBackupSettingsMod();
      await m.runDueAutoBackupsIfNeeded?.({ onToast: showToast });
    } catch {
      // ignore scheduler errors during background idle check
    }
  }, 450);
}

function initCashierKeyboardWatcher() {
  let focusBlurTimer = null;
  let baselineHeight = window.innerHeight || 0;
  let lastWidth = window.innerWidth || 0;

  const isTypingField = (el) => {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    if (tag === 'TEXTAREA') return true;
    if (tag !== 'INPUT') return false;
    const type = String(el.type || 'text').toLowerCase();
    return !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'hidden', 'date', 'range', 'color'].includes(type);
  };

  const syncKbState = () => {
    const inCashierNew = currentTab === 'cashier' && cashierSubTab === 'new';
    const inScan = currentTab === 'scan';

    if (!inCashierNew && !inScan) {
      document.body.classList.remove('cashier-kb-open', 'cashier-table-kb-open', 'scan-kb-open');
      return;
    }

    // Do not toggle underlying Cashier/Scan keyboard layout while Smart Assistant overlay owns the keyboard
    if (isAssistantOpen()) {
      return;
    }

    const active = document.activeElement;
    const curW = window.innerWidth || 0;
    if (Math.abs(curW - lastWidth) > 80) {
      lastWidth = curW;
      baselineHeight = window.innerHeight || baselineHeight;
    }
    if ((window.innerHeight || 0) > baselineHeight) {
      baselineHeight = window.innerHeight || baselineHeight;
    }

    const vv = window.visualViewport;
    const viewportShrunk = Boolean(vv && baselineHeight > 0 && baselineHeight - vv.height > 120);

    if (inCashierNew) {
      const cashierFocused = Boolean(
        active && isTypingField(active) && active.closest('#cashier-new-view')
      );
      const tableFocused = Boolean(
        active && isTypingField(active) && active.closest('.cashier-table, #cashier-items-body')
      );
      document.body.classList.toggle('cashier-kb-open', cashierFocused || viewportShrunk);
      document.body.classList.toggle('cashier-table-kb-open', tableFocused);
      document.body.classList.remove('scan-kb-open');
    } else if (inScan) {
      const scanFocused = Boolean(
        active && isTypingField(active) && active.closest('#scan-root')
      );
      document.body.classList.toggle('scan-kb-open', scanFocused || viewportShrunk);
      document.body.classList.remove('cashier-kb-open', 'cashier-table-kb-open');
    }
  };

  document.addEventListener('focusin', (e) => {
    if (focusBlurTimer) clearTimeout(focusBlurTimer);
    if (isTypingField(e.target)) {
      syncKbState();
    }
  });
  document.addEventListener('focusout', () => {
    if (focusBlurTimer) clearTimeout(focusBlurTimer);
    focusBlurTimer = setTimeout(syncKbState, 120);
  });
  window.visualViewport?.addEventListener('resize', syncKbState);
  window.addEventListener('resize', syncKbState);
}

bootstrap();
