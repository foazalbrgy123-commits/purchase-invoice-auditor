// مدقق فواتير المشتريات — Main Application Bootstrap & Accounting Shell Router
import './styles/main.css';
import { auditInvoice } from './core/auditor.js';
import {
  addCustomSupplier,
  addCustomUnit,
  clearAllInvoices,
  deleteInvoice,
  getCustomSuppliers,
  getCustomUnits,
  getInvoiceSync,
  getInvoicesSync,
  getSalesSync,
  getSettings,
  getStorageStats,
  getSupplierNames,
  initDB,
  markInvoiceAlertsResolved,
  markSupplierAlertsResolved,
  saveInvoice,
  saveInvoicesBulk,
  subscribe,
  updateSettings,
} from './core/db.js';
import { icon } from './core/icons.js';
import { buildSeedInvoices } from './core/seed.js';
import { buildSupplierGroups, getUnresolvedAlerts } from './core/suppliers.js';
import {
  applyInstantUpdate,
  getUpdaterState,
  initPWAUpdater,
  subscribeUpdater,
} from './core/updater.js';
import { normalizeArabic, todayISO, uid } from './core/utils.js';
import { createEmptySaleDraft, renderCashierView } from './ui/cashier.js';
import { renderHistoryView } from './ui/history.js';
import { renderHomeView } from './ui/home.js';
import {
  openAddSupplierModal,
  openAlertsModal,
  openInvoiceDetailModal,
  openQuickSearchModal,
  showToast,
} from './ui/modals.js';
import { renderPrintDesignerView } from './ui/printDesigner.js';
import { renderReportsView } from './ui/reports.js';
import { createEmptyDraft, renderScanView } from './ui/scan.js';
import { renderSettingsView } from './ui/settings.js';
import { renderSupplierView } from './ui/supplier.js';

let currentTab = 'home';
let settingsView = 'main'; // 'main' | 'print-design'
let historyFilter = 'all';
let scanMode = 'image';
let activeSupplierKey = '';
let activeSupplierTab = 'invoices';
let fabOpen = false;
let draft = null;
let saleDraft = null;
let cashierSubTab = 'new';
let cashierLogDate = todayISO();
let activeViewCleanup = null;
let storageStats = { count: 0, approxJsonBytes: 0, usageBytes: 0, quotaBytes: 0 };

const TITLES = {
  home: 'مدقق فواتير المشتريات',
  cashier: 'الكاشير السريع',
  supplier: 'تفاصيل المورد',
  history: 'سجل الفواتير',
  scan: 'فحص وتدقيق فاتورة',
  reports: 'التقارير والموردين',
  settings: 'الإعدادات والتحديثات',
};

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
    { id: 'scan', label: 'فحص', ic: 'scan', primary: true },
    { id: 'reports', label: 'التقارير', ic: 'chart' },
    { id: 'settings', label: 'الإعدادات', ic: 'settings' },
  ];

  const isCashier = currentTab === 'cashier';
  const activeNavId = currentTab === 'supplier' ? 'home' : currentTab;

  return `
    <aside class="side-rail" aria-label="التنقل الرئيسي">
      <div class="rail-brand">
        <img src="/icons/icon-192.png" alt="شعار التطبيق" />
        <div>
          <strong>مدقق الفواتير</strong>
          <span>تخزين محلي فائق السرعة</span>
        </div>
      </div>
      ${navItems
        .map(
          (item) => `
        <button type="button" class="rail-item ${activeNavId === item.id ? 'active' : ''}" data-nav="${item.id}">
          ${icon(item.ic)}
          <span>${item.label}</span>
          ${item.badge ? `<span class="badge badge-danger" style="margin-inline-start:auto;">${item.badge}</span>` : ''}
        </button>`
        )
        .join('')}
      <div class="divider" style="margin:6px 4px;"></div>
      <button type="button" class="rail-item ${isCashier ? 'active' : ''}" data-nav="cashier" style="${isCashier ? 'background:rgba(234,88,12,0.14);color:#ea580c;' : ''}">
        ${icon('receipt')}
        <span>الكاشير السريع</span>
      </button>
      <div class="rail-footer">
        <div class="row" style="gap:6px;">
          <span class="status-dot ${updater.online ? '' : 'offline'}"></span>
          <span>${updater.online ? 'متصل — تحديثات فورية' : 'يعمل دون إنترنت'}</span>
        </div>
        <div>الإصدار <span class="num">${updater.currentVersion}</span></div>
      </div>
    </aside>

    <div class="workspace-col">
      <header class="app-header">
        <div class="header-brand">
          <img src="/icons/icon-192.png" alt="مدقق الفواتير" class="header-logo" />
          <div class="header-titles">
            <h1>${TITLES[currentTab] || TITLES.home}</h1>
            <p class="header-sub">
              <span class="status-dot ${updater.checking ? 'updating' : updater.online ? '' : 'offline'}"></span>
              <span>${isCashier ? 'مبيعات أوفلاين منفصلة' : updater.online ? 'تخزين محلي فوري • جاهز' : 'وضع عدم الاتصال نشط'}</span>
            </p>
          </div>
        </div>
        <div class="header-actions">
          <button type="button" class="icon-btn icon-btn-search" id="hdr-search-btn" title="البحث السريع عن الأسعار" aria-label="البحث السريع عن الأسعار">
            ${icon('search')}
          </button>
          <button type="button" class="icon-btn" id="hdr-bell-btn" title="التنبيهات غير المعالجة" aria-label="جرس التنبيهات">
            ${icon('bell')}
            ${
              unresolvedCount > 0
                ? `<span class="header-bell-badge num" id="hdr-bell-badge">${unresolvedCount > 99 ? '99+' : unresolvedCount}</span>`
                : ''
            }
          </button>
          ${
            updater.updateReady
              ? `<button type="button" class="icon-btn" id="hdr-update-btn" title="تحديث فوري متاح" aria-label="تحديث فوري" style="color:var(--brand);border-color:var(--brand);">
                  ${icon('refresh')}
                </button>`
              : ''
          }
          <button type="button" class="icon-btn" id="hdr-theme-btn" title="تبديل المظهر" aria-label="تبديل المظهر">
            ${icon(isDark ? 'sun' : 'moon')}
          </button>
        </div>
      </header>

      <div class="app-mode-bar" role="navigation" aria-label="التبديل بين القسمين الرئيسيين">
        <button type="button" class="app-mode-btn ${!isCashier ? 'active' : ''}" data-nav="home">
          ${icon('shield')}
          <span>مدقق المشتريات</span>
        </button>
        <button type="button" class="app-mode-btn cashier ${isCashier ? 'active' : ''}" data-nav="cashier">
          ${icon('receipt')}
          <span>الكاشير السريع</span>
        </button>
      </div>

      <main class="app-main" id="view-root"></main>
    </div>

    <!-- Orange Floating Action Button (+) with 3 Quick Options (Purchase Auditor mode only) -->
    ${
      currentTab !== 'scan' && !isCashier && !(currentTab === 'settings' && settingsView === 'print-design')
        ? `
      <div class="fab-backdrop ${fabOpen ? 'open' : ''}" id="fab-backdrop"></div>
      <div class="fab-container ${fabOpen ? 'open' : ''}" id="fab-container">
        <div class="fab-menu" role="menu" aria-label="إضافة سريعة">
          <button type="button" class="fab-option" data-fab-action="scan-ai" role="menuitem">
            <span class="fab-opt-label">فحص فاتورة بـ AI</span>
            <span class="fab-opt-icon green">${icon('sparkles')}</span>
          </button>
          <button type="button" class="fab-option" data-fab-action="manual" role="menuitem">
            <span class="fab-opt-label">إدخال فاتورة يدوي</span>
            <span class="fab-opt-icon green">${icon('edit')}</span>
          </button>
          <button type="button" class="fab-option" data-fab-action="add-supplier" role="menuitem">
            <span class="fab-opt-label">إضافة مورد جديد</span>
            <span class="fab-opt-icon orange">${icon('userPlus')}</span>
          </button>
        </div>
        <button type="button" class="fab-btn" id="fab-add-btn" aria-label="إضافة سريعة" aria-expanded="${fabOpen ? 'true' : 'false'}">
          ${icon('plus')}
        </button>
      </div>`
        : ''
    }

    ${
      currentTab === 'settings' && settingsView === 'print-design'
        ? ''
        : isCashier
          ? `
      <nav class="bottom-nav cashier-bottom-nav" aria-label="شريط الكاشير السريع">
        <button type="button" class="nav-item ${cashierSubTab === 'new' ? 'active' : ''}" data-cashier-nav="new">
          ${icon('receipt')}
          <span>فاتورة جديدة</span>
        </button>
        <button type="button" class="nav-item ${cashierSubTab === 'log' ? 'active' : ''}" data-cashier-nav="log">
          ${icon('list')}
          <span>سجل المبيعات</span>
        </button>
        <button type="button" class="nav-item" data-nav="home">
          ${icon('shield')}
          <span>مدقق المشتريات</span>
        </button>
      </nav>`
          : `
      <nav class="bottom-nav" aria-label="شريط التنقل">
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

function triggerAlertsModal(filter = 'all') {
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

function triggerQuickSearchModal() {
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
      fabOpen = false;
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
      fabOpen = false;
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
  fabOpen = false;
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
  fabOpen = false;
  currentTab = 'supplier';
  render();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function render() {
  const appEl = document.getElementById('app');
  if (!appEl) return;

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
  if (!draft) draft = createEmptyDraft(settings);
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
  appEl.querySelector('#hdr-search-btn')?.addEventListener('click', triggerQuickSearchModal);
  appEl.querySelector('#hdr-bell-btn')?.addEventListener('click', () => triggerAlertsModal('all'));
  appEl.querySelector('#hdr-update-btn')?.addEventListener('click', () => applyInstantUpdate());
  appEl.querySelector('#hdr-theme-btn')?.addEventListener('click', async () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    await updateSettings({ theme: next });
    render();
  });

  // Orange FAB (+) speed-dial bindings
  const toggleFab = (nextState) => {
    fabOpen = nextState !== undefined ? nextState : !fabOpen;
    appEl.querySelector('#fab-container')?.classList.toggle('open', fabOpen);
    appEl.querySelector('#fab-backdrop')?.classList.toggle('open', fabOpen);
    appEl.querySelector('#fab-add-btn')?.setAttribute('aria-expanded', fabOpen ? 'true' : 'false');
  };
  appEl.querySelector('#fab-add-btn')?.addEventListener('click', () => toggleFab());
  appEl.querySelector('#fab-backdrop')?.addEventListener('click', () => toggleFab(false));
  appEl.querySelectorAll('[data-fab-action]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const action = btn.dataset.fabAction;
      toggleFab(false);
      if (action === 'scan-ai') {
        draft = createEmptyDraft(settings);
        scanMode = 'image';
        navigate('scan');
      } else if (action === 'manual') {
        draft = createEmptyDraft(settings);
        scanMode = 'manual';
        navigate('scan');
      } else if (action === 'add-supplier') {
        triggerAddSupplierModal();
      }
    });
  });

  const viewRoot = appEl.querySelector('#view-root');
  if (!viewRoot) return;

  let view;
  if (currentTab === 'cashier') {
    view = renderCashierView({
      saleDraft,
      subTab: cashierSubTab,
      logDate: cashierLogDate,
      purchaseInvoices: invoices, // read-only for autocomplete & screen-only purchase hint
      customUnits: getCustomUnits(),
      settings,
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
  } else if (currentTab === 'home') {
    view = renderHomeView({
      invoices,
      customSuppliers,
      settings,
      updater,
      onOpenSupplier: openSupplier,
      onOpenInvoice: openInvoiceById,
      onOpenAlerts: (filter) => triggerAlertsModal(filter),
      onOpenQuickSearch: triggerQuickSearchModal,
      onApplyUpdate: applyInstantUpdate,
      onQuickCapture(mode) {
        draft = createEmptyDraft(settings);
        scanMode = mode;
        navigate('scan');
      },
    });
  } else if (currentTab === 'supplier') {
    const groups = buildSupplierGroups(invoices, customSuppliers, settings.defaultCurrency || 'YER');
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
        draft = createEmptyDraft(settings);
        draft.supplierName = name;
        scanMode = 'image';
        navigate('scan');
      },
    });
  } else if (currentTab === 'history') {
    view = renderHistoryView({
      invoices,
      initialFilter: historyFilter,
      onOpenInvoice: openInvoiceById,
      onNavigate: navigate,
    });
  } else if (currentTab === 'scan') {
    view = renderScanView({
      draft,
      mode: scanMode,
      existingInvoices: invoices,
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
        // Saving/editing an invoice with unresolved issues resets settlement only if new issues exist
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
    view = renderReportsView({
      invoices,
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
      const sales = getSalesSync();
      view = renderPrintDesignerView({
        settings,
        sampleInvoice: invoices[0] || null,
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
      view = renderSettingsView({
        settings,
        updater,
        storageStats,
        sampleInvoice: invoices[0] || null,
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

  if (view) {
    viewRoot.innerHTML = view.html;
    const maybeCleanup = view.bind?.(viewRoot);
    if (typeof maybeCleanup === 'function') {
      activeViewCleanup = maybeCleanup;
    }
  }
}

async function bootstrap() {
  await initDB();
  const settings = getSettings();
  applyTheme(settings.theme);

  if (!settings.seeded && getInvoicesSync().length === 0) {
    const seeded = buildSeedInvoices(settings);
    await saveInvoicesBulk(seeded);
    await updateSettings({ seeded: true });
  }

  storageStats = await getStorageStats();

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
      if (fabOpen) {
        fabOpen = false;
        render();
        return;
      }
      document.querySelector('.modal-backdrop')?.click();
    }
  });

  initCashierKeyboardWatcher();
  subscribe(() => {});
  render();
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
      document.body.classList.remove('cashier-kb-open', 'scan-kb-open');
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
      document.body.classList.toggle('cashier-kb-open', cashierFocused || viewportShrunk);
      document.body.classList.remove('scan-kb-open');
    } else if (inScan) {
      const scanFocused = Boolean(
        active && isTypingField(active) && active.closest('#scan-root')
      );
      document.body.classList.toggle('scan-kb-open', scanFocused || viewportShrunk);
      document.body.classList.remove('cashier-kb-open');
    }
  };

  document.addEventListener('focusin', (e) => {
    if (focusBlurTimer) {
      clearTimeout(focusBlurTimer);
      focusBlurTimer = null;
    }
    if (
      isTypingField(e.target) &&
      (e.target.closest('#cashier-new-view') || e.target.closest('#scan-root'))
    ) {
      syncKbState();
    }
  });

  document.addEventListener('focusout', () => {
    if (focusBlurTimer) clearTimeout(focusBlurTimer);
    focusBlurTimer = setTimeout(syncKbState, 120);
  });

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncKbState);
  }
  window.addEventListener('resize', syncKbState);
}

bootstrap();
