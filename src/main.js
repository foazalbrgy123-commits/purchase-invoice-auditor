// مدقق فواتير المشتريات — Main Application Bootstrap & Router
import './styles/main.css';
import { auditInvoice } from './core/auditor.js';
import {
  clearAllInvoices,
  deleteInvoice,
  getInvoiceSync,
  getInvoicesSync,
  getSettings,
  getStorageStats,
  getSupplierNames,
  initDB,
  saveInvoice,
  saveInvoicesBulk,
  subscribe,
  updateSettings,
} from './core/db.js';
import { icon } from './core/icons.js';
import { buildSeedInvoices } from './core/seed.js';
import {
  applyInstantUpdate,
  getUpdaterState,
  initPWAUpdater,
  subscribeUpdater,
} from './core/updater.js';
import { uid } from './core/utils.js';
import { renderHistoryView } from './ui/history.js';
import { renderHomeView } from './ui/home.js';
import { openInvoiceDetailModal, showToast } from './ui/modals.js';
import { renderReportsView } from './ui/reports.js';
import { createEmptyDraft, renderScanView } from './ui/scan.js';
import { renderSettingsView } from './ui/settings.js';

let currentTab = 'home';
let historyFilter = 'all';
let scanMode = 'image';
let draft = null;
let storageStats = { count: 0, approxJsonBytes: 0, usageBytes: 0, quotaBytes: 0 };

const TITLES = {
  home: 'مدقق فواتير المشتريات',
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
  const settings = getSettings();
  const updater = getUpdaterState();
  const invoices = getInvoicesSync();
  const discrepancyCount = invoices.filter((i) => i.audit?.status === 'discrepancy').length;
  const isDark = document.documentElement.dataset.theme === 'dark';

  const navItems = [
    { id: 'home', label: 'الرئيسية', ic: 'home' },
    { id: 'history', label: 'السجل', ic: 'list', badge: discrepancyCount },
    { id: 'scan', label: 'فحص', ic: 'scan', primary: true },
    { id: 'reports', label: 'التقارير', ic: 'chart' },
    { id: 'settings', label: 'الإعدادات', ic: 'settings' },
  ];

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
        <button type="button" class="rail-item ${currentTab === item.id ? 'active' : ''}" data-nav="${item.id}">
          ${icon(item.ic)}
          <span>${item.label}</span>
          ${item.badge ? `<span class="badge badge-danger" style="margin-inline-start:auto;">${item.badge}</span>` : ''}
        </button>`
        )
        .join('')}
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
              <span>${updater.online ? 'تخزين محلي فوري • جاهز' : 'وضع عدم الاتصال نشط'}</span>
            </p>
          </div>
        </div>
        <div class="header-actions">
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

      <main class="app-main" id="view-root"></main>
    </div>

    <nav class="bottom-nav" aria-label="شريط التنقل">
      ${navItems
        .map((item) =>
          item.primary
            ? `
          <button type="button" class="nav-item nav-scan ${currentTab === item.id ? 'active' : ''}" data-nav="${item.id}" aria-label="فحص فاتورة جديدة">
            <span class="nav-scan-btn">${icon('camera')}</span>
          </button>`
            : `
          <button type="button" class="nav-item ${currentTab === item.id ? 'active' : ''}" data-nav="${item.id}">
            ${icon(item.ic)}
            <span>${item.label}</span>
            ${item.badge ? `<span class="nav-badge num">${item.badge}</span>` : ''}
          </button>`
        )
        .join('')}
    </nav>
  `;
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
  }
  currentTab = tab;
  render();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function render() {
  const appEl = document.getElementById('app');
  if (!appEl) return;

  const settings = getSettings();
  const invoices = getInvoicesSync();
  const updater = getUpdaterState();
  if (!draft) draft = createEmptyDraft(settings);

  appEl.innerHTML = getShellHtml();

  // Header & Nav bindings
  appEl.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.nav));
  });
  appEl.querySelector('#hdr-update-btn')?.addEventListener('click', () => applyInstantUpdate());
  appEl.querySelector('#hdr-theme-btn')?.addEventListener('click', async () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    await updateSettings({ theme: next });
    render();
  });

  const viewRoot = appEl.querySelector('#view-root');
  if (!viewRoot) return;

  let view;
  if (currentTab === 'home') {
    view = renderHomeView({
      invoices,
      settings,
      updater,
      onNavigate: navigate,
      onOpenInvoice: openInvoiceById,
      onApplyUpdate: applyInstantUpdate,
      onQuickCapture(mode) {
        draft = createEmptyDraft(settings);
        scanMode = mode;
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
      settings,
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
        await saveInvoice(record);
        storageStats = await getStorageStats();
        draft = createEmptyDraft(settings);
        if (record.audit?.status === 'discrepancy') {
          showToast(`تم الحفظ — تنبيه: تم كشف ${record.audit.dangerCount} فرق حسابي!`, 'danger', 4200);
        } else if (record.audit?.status === 'warning') {
          showToast('تم الحفظ مع ملاحظات للمراجعة', 'warn', 3500);
        } else {
          showToast(wasEditing ? 'تم تحديث الفاتورة بنجاح' : 'تم حفظ الفاتورة (مطابقة 100%)', 'ok');
        }
        navigate('history');
        setTimeout(() => openInvoiceById(record.id), 160);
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
    view = renderSettingsView({
      settings,
      updater,
      storageStats,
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

  if (view) {
    viewRoot.innerHTML = view.html;
    view.bind?.(viewRoot);
  }
}

async function bootstrap() {
  await initDB();
  const settings = getSettings();
  applyTheme(settings.theme);

  // Seed realistic sample Arabic invoices on very first launch
  if (!settings.seeded && getInvoicesSync().length === 0) {
    const seeded = buildSeedInvoices(settings);
    await saveInvoicesBulk(seeded);
    await updateSettings({ seeded: true });
  }

  storageStats = await getStorageStats();

  // Check URL shortcuts (e.g. from Android home screen shortcuts)
  const params = new URLSearchParams(window.location.search);
  const tabParam = params.get('tab');
  if (tabParam && TITLES[tabParam]) {
    currentTab = tabParam;
  }
  const modeParam = params.get('mode');
  if (modeParam === 'image' || modeParam === 'text' || modeParam === 'manual') {
    scanMode = modeParam;
  }

  // Subscribe to updater state changes (online/offline, new deploy ready, install prompt)
  subscribeUpdater(() => {
    if (currentTab === 'settings' || currentTab === 'home') {
      render();
    } else {
      const dot = document.querySelector('.header-sub .status-dot');
      if (dot) {
        const u = getUpdaterState();
        dot.className = `status-dot ${u.checking ? 'updating' : u.online ? '' : 'offline'}`;
      }
    }
  });

  // Initialize SW instant updates & Android install prompt
  initPWAUpdater({
    getAutoUpdate: () => getSettings().autoUpdate !== false,
    onToast: showToast,
  });

  // Re-check theme on system preference change
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (getSettings().theme === 'auto') {
      applyTheme('auto');
      render();
    }
  });

  // Close modal with Escape key
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      document.querySelector('.modal-backdrop')?.click();
    }
  });

  // Ensure initial render
  subscribe(() => {});
  render();
}

bootstrap();
