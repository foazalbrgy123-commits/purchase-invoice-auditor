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
import { normalizeArabic, roundMoney, todayISO, toNumber, uid } from './core/utils.js';
import { createEmptySaleDraft, renderCashierView } from './ui/cashier.js';
import { initAssistantOverlay, openAssistantSheet } from './ui/assistantOverlay.js';
import {
  openAddSupplierModal,
  openAlertsModal,
  openInvoiceDetailModal,
  openQuickSearchModal,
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
let settingsView = 'main'; // 'main' | 'print-design'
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
let renderSeq = 0;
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

function getShellHtml() {
  const updater = getUpdaterState();
  const invoices = getInvoicesSync();
  const unresolvedCount = getUnresolvedAlerts(invoices).length;
  const unresolvedDiscrepancies = invoices.filter(
    (i) => !i.alertsResolved && i.audit?.status === 'discrepancy'
  ).length;
  const isDark = document.documentElement.dataset.theme === 'dark';

  const navItems = [
    { id: 'home', label: 'الرئيسية', ic: 'home' },
    { id: 'history', label: 'السجل', ic: 'list', badge: unresolvedDiscrepancies },
    { id: 'scan', label: 'فحص', ic: 'camera', primary: true },
    { id: 'reports', label: 'التقارير', ic: 'chart' },
    { id: 'settings', label: 'الإعدادات', ic: 'settings' },
  ];

  const isCashier = currentTab === 'cashier';
  const activeNavId = currentTab === 'supplier' ? 'home' : currentTab;
  const headerHeading = currentTab === 'home' ? getDynamicGreeting() : TITLES[currentTab] || TITLES.home;

  return `
    <aside class="side-rail" aria-label="التنقل الرئيسي">
      <div class="rail-brand">
        <div class="rail-brand-mark" aria-hidden="true">${icon('shield')}</div>
        <div>
          <strong>مدقق فواتير التعاون</strong>
          <span>تموينات التعاون الغذائية</span>
        </div>
      </div>
      ${navItems
        .map(
          (item) => `
        <button type="button" class="rail-item ${activeNavId === item.id ? 'active' : ''}" data-nav="${item.id}">
          ${icon(item.ic)}
          <span>${item.label}</span>
          ${item.badge ? `<span class="badge badge-danger num" style="margin-inline-start:auto;">${item.badge}</span>` : ''}
        </button>`
        )
        .join('')}
      <div class="divider" style="margin:6px 4px;"></div>
      <button type="button" class="rail-item ${isCashier ? 'active' : ''}" data-nav="cashier">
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
      <header class="app-header fc-header">
        <div class="header-titles">
          <h1>${headerHeading}</h1>
          <p class="header-sub">
            <span class="status-dot ${updater.checking ? 'updating' : updater.online ? '' : 'offline'}"></span>
            <span>مدقق فواتير التعاون • ${updater.online ? 'متصل' : 'أوفلاين'}</span>
          </p>
        </div>
        <div class="header-actions">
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
      currentTab === 'settings' && settingsView === 'print-design'
        ? ''
        : `
      <nav class="bottom-nav fc-bottom-nav" aria-label="شريط التنقل">
        ${navItems
          .map((item) =>
            item.primary
              ? `
            <button type="button" class="nav-item nav-scan ${activeNavId === item.id ? 'active' : ''}" data-nav="${item.id}" aria-label="فحص فاتورة جديدة">
              <span class="nav-scan-btn">${icon('camera')}</span>
            </button>`
              : `
            <button type="button" class="nav-item ${activeNavId === item.id ? 'active' : ''}" data-nav="${item.id}">
              ${icon(item.ic)}
              <span>${item.label}</span>
              ${item.badge ? `<span class="nav-badge num">${item.badge}</span>` : ''}
            </button>`
          )
          .join('')}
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
      await markInvoiceAlertsResolved(id, true);
      showToast('تمت معالجة التنبيه وإزالته من الجرس', 'ok');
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

function openInvoiceById(id) {
  const inv = getInvoiceSync(id);
  if (!inv) return;
  const settings = getSettings();
  openInvoiceDetailModal(inv, settings, {
    onEdit(target) {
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
      currentTab = 'scan';
      scanMode = 'manual';
      render();
      window.scrollTo({ top: 0, behavior: 'instant' });
    },
    onDuplicate(target) {
      draft = {
        ...JSON.parse(JSON.stringify(target)),
        id: uid('inv'),
        invoiceNumber: '',
        alertsResolved: false,
        resolvedAt: null,
        isEditing: false,
        source: 'manual',
      };
      currentTab = 'scan';
      scanMode = 'manual';
      render();
      showToast('تم نسخ البنود كفاتورة جديدة', 'ok');
    },
    async onDelete(targetId) {
      await deleteInvoice(targetId);
      storageStats = await getStorageStats();
      showToast('تم حذف الفاتورة من السجل المحلي', 'ok');
      render();
    },
  });
}

function navigate(tab, opts = {}) {
  if (tab === 'history' && opts.filter) {
    historyFilter = opts.filter;
  } else if (tab === 'history' && !opts.filter) {
    historyFilter = 'all';
  } else if (tab === 'settings') {
    settingsView = opts.view === 'print-design' ? 'print-design' : 'main';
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
  render();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function openSupplier(supplierKey) {
  activeSupplierKey = supplierKey;
  activeSupplierTab = 'invoices';
  currentTab = 'supplier';
  render();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function mountView(viewRoot, view) {
  if (!view || !viewRoot) return;
  viewRoot.innerHTML = view.html;
  const maybeCleanup = view.bind?.(viewRoot);
  if (typeof maybeCleanup === 'function') {
    activeViewCleanup = maybeCleanup;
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
  appEl.querySelectorAll('[data-cashier-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      cashierSubTab = btn.dataset.cashierNav === 'log' ? 'log' : 'new';
      currentTab = 'cashier';
      render();
      window.scrollTo({ top: 0, behavior: 'instant' });
    });
  });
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
      },
      onSaleSaved() {
        saleDraft = createEmptySaleDraft(settings);
        cashierLogDate = todayISO();
        render();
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
          onOpenWhatsappOrder() {
            cashierSubTab = 'new';
            cashierAutoOpenWhatsapp = true;
            navigate('cashier');
          },
          onQuickCapture(mode) {
            draft = createFallbackDraft(settings);
            scanMode = mode;
            navigate('scan');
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
          onBack: () => navigate('home'),
          onChangeTab(tab) {
            activeSupplierTab = tab;
            render();
          },
          onOpenInvoice: openInvoiceById,
          async onResolveSupplier(key, name) {
            await markSupplierAlertsResolved(key, normalizeArabic, true);
            showToast(`تمت تسوية جميع تنبيهات "${name}" وإزالتها من الجرس`, 'ok');
            render();
          },
          async onReopenSupplier(key, name) {
            await markSupplierAlertsResolved(key, normalizeArabic, false);
            showToast(`تمت إعادة فتح تنبيهات "${name}"`, 'warn');
            render();
          },
          onAddInvoiceForSupplier(name) {
            draft = createFallbackDraft(settings);
            draft.supplierName = name;
            scanMode = 'image';
            navigate('scan');
          },
        });
      } else if (currentTab === 'history') {
        // Opens immediately with the latest 30 invoices (no full-archive blocking!)
        const { renderHistoryView } = await loadHistoryMod();
        if (seq !== renderSeq) return;
        view = renderHistoryView({
          invoices: getInvoicesSync(),
          initialFilter: historyFilter,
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
          onResetDraft() {
            draft = createEmptyDraft(settings);
            render();
            showToast('تم تفريغ النموذج', 'ok');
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
            await saveInvoicesBulk(audited);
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
              settingsView = 'main';
              render();
              window.scrollTo({ top: 0, behavior: 'instant' });
            },
            async onSaved(nextDesign) {
              try {
                await updateSettings({ documentDesignSettings: nextDesign });
              } catch {
                // localStorage remains primary instant store
              }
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
              settingsView = 'print-design';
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
              await saveInvoicesBulk(demo);
              storageStats = await getStorageStats();
              showToast('تم تحميل 5 فواتير تجريبية متنوعة', 'ok');
              navigate('home');
            },
            async onClearAll() {
              await clearAllInvoices();
              storageStats = await getStorageStats();
              showToast('تم مسح جميع الفواتير بنجاح', 'ok');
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
            <div class="alert-desc">${err?.message || 'تحقق من الاتصال ثم أعد المحاولة.'}</div>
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
  // Confirm active OTA bundle booted cleanly immediately (prevents @capgo/capacitor-updater rollback)
  notifyNativeAppReady();

  // Fast initial DB read: settings + sales + salePrices + customItems + latest 30 invoices ONLY
  await initDB({ initialInvoiceLimit: ARCHIVE_PAGE_SIZE });
  const settings = getSettings();
  applyTheme(settings.theme);

  if (!settings.seeded && getInvoicesSync().length === 0) {
    const { buildSeedInvoices } = await loadSeedMod();
    const seeded = buildSeedInvoices(settings);
    await saveInvoicesBulk(seeded);
    await updateSettings({ seeded: true });
  }

  const params = new URLSearchParams(window.location.search);
  const tabParam = params.get('tab');
  if (tabParam && TITLES[tabParam]) {
    currentTab = tabParam;
  }
  const viewParam = params.get('view');
  if (currentTab === 'settings' && viewParam === 'print-design') {
    settingsView = 'print-design';
  }
  const subParam = params.get('sub');
  if (subParam === 'log' || subParam === 'new') {
    cashierSubTab = subParam;
  }
  const modeParam = params.get('mode');
  if (modeParam === 'image' || modeParam === 'text' || modeParam === 'manual') {
    scanMode = modeParam;
  }

  subscribeUpdater(() => {
    if ((currentTab === 'settings' && settingsView !== 'print-design') || currentTab === 'home') {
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
      document.querySelector('.modal-backdrop')?.click();
    }
  });

  initCashierKeyboardWatcher();
  initKeyboardNavBar();
  initAssistantOverlay({
    getSettings: () => settings,
    onOpenCashierDraft(draftPatch) {
      saleDraft = {
        ...createEmptySaleDraft(settings),
        ...draftPatch,
        items:
          Array.isArray(draftPatch?.items) && draftPatch.items.length
            ? draftPatch.items
            : [{ name: '', unit: 'حبة', qty: 1, unitPrice: '' }],
      };
      currentTab = 'cashier';
      cashierSubTab = 'new';
      render();
    },
  });
  subscribe(() => updateHeaderAlertBadges());

  // Render Quick Cashier IMMEDIATELY (before background stats / full archive / secondary fonts)
  render();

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
