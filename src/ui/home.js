// Home Overview View — Clean Accounting App Style:
// 2x3 Green/Orange Shortcut Grid + 2-Column Supplier Cards Grid directly beneath
import { icon } from '../core/icons.js';
import { buildSupplierGroups } from '../core/suppliers.js';
import {
  escapeHtml,
  exportInvoicesCSV,
  formatDateArabic,
  formatInvoicesCount,
  formatMoney,
} from '../core/utils.js';
import { showToast } from './modals.js';

export function renderInvoiceRow(inv) {
  const cur = inv.currency || 'YER';
  const a = inv.audit || {};
  const isResolved = Boolean(inv.alertsResolved);
  const st = isResolved ? 'verified' : a.status || 'verified';
  const iconCls = st === 'discrepancy' ? 'danger' : st === 'warning' ? 'warn' : 'ok';
  const icName = st === 'discrepancy' ? 'alertOctagon' : st === 'warning' ? 'alertTriangle' : 'checkCircle';
  const badgeLabel = isResolved
    ? 'تمت التسوية'
    : st === 'discrepancy'
      ? 'فرق حسابي'
      : st === 'warning'
        ? 'مراجعة'
        : 'مطابقة';
  const hasDiff = Math.abs(a.totalDiff || 0) > 0.01;

  return `
    <button type="button" class="invoice-item" data-open-invoice="${escapeHtml(inv.id)}">
      <div class="invoice-icon ${iconCls}">${icon(icName)}</div>
      <div class="invoice-meta">
        <p class="invoice-supplier">${escapeHtml(inv.supplierName || 'مورد غير محدد')}</p>
        <p class="invoice-sub">
          ${inv.invoiceNumber ? `<span class="num">#${escapeHtml(inv.invoiceNumber)}</span> •` : ''}
          <span>${formatDateArabic(inv.date)}</span>
          • <span>${(inv.items || []).length} بند</span>
        </p>
        <span class="badge badge-${iconCls}">${badgeLabel} • <span class="num">${a.score ?? 100}%</span></span>
      </div>
      <div class="invoice-right">
        <div class="invoice-amount">${formatMoney(inv.statedTotal, cur)}</div>
        ${
          isResolved
            ? `<div class="invoice-diff ok">معالجة</div>`
            : hasDiff
              ? `<div class="invoice-diff danger">فرق ${formatMoney(a.totalDiff, cur, { signed: true })}</div>`
              : st === 'warning'
                ? `<div class="invoice-diff warn">${a.warnCount} تنبيه</div>`
                : `<div class="invoice-diff ok">سليمة</div>`
        }
      </div>
    </button>
  `;
}

function renderSupplierCard(sup, defaultCurrency) {
  const statusCls = sup.hasDanger ? 'danger' : sup.hasWarn ? 'warn' : 'ok';
  const alertCount = sup.unresolvedAlerts.length;
  const cur = defaultCurrency || sup.currency || 'YER';

  return `
    <button type="button" class="supplier-card ${statusCls}" data-open-supplier="${escapeHtml(sup.key)}">
      <div class="supplier-card-top">
        <div class="supplier-avatar ${statusCls}">${icon('store')}</div>
        ${
          alertCount > 0
            ? `<span class="supplier-alert-badge ${statusCls}" title="تنبيهات غير معالجة">
                ${icon(sup.hasDanger ? 'alertOctagon' : 'trendingUp')}
                <span class="num">${alertCount}</span>
              </span>`
            : sup.invoiceCount > 0
              ? `<span class="supplier-ok-dot" title="جميع الفواتير سليمة">${icon('check')}</span>`
              : ''
        }
      </div>
      <div class="supplier-card-name">${escapeHtml(sup.name)}</div>
      <div class="supplier-card-total ${statusCls}">
        ${formatMoney(sup.totalSpend, cur)}
      </div>
      <div class="supplier-card-foot">
        <span>${formatInvoicesCount(sup.invoiceCount)}</span>
        ${
          sup.latestDate
            ? `<span class="supplier-date">${formatDateArabic(sup.latestDate)}</span>`
            : `<span class="supplier-date">جديد</span>`
        }
      </div>
    </button>
  `;
}

export function renderHomeView({
  invoices,
  customSuppliers,
  settings,
  updater,
  onOpenSupplier,
  onOpenAlerts,
  onOpenQuickSearch,
  onApplyUpdate,
  onQuickCapture,
}) {
  const defaultCur = settings.defaultCurrency || 'YER';
  const suppliers = buildSupplierGroups(invoices, customSuppliers, defaultCur);
  const unresolvedSpikes = suppliers.reduce((s, g) => s + g.unresolvedPriceSpikes, 0);
  const unresolvedDiscs = suppliers.reduce((s, g) => s + g.unresolvedDiscrepancies + g.unresolvedDuplicates, 0);

  const html = `
    <div class="stack view-enter">
      ${
        updater.updateReady
          ? `
        <div class="update-banner">
          <div>
            <div class="update-banner-text">يتوفر إصدار جديد من التطبيق</div>
            <div class="update-banner-sub">اضغط لتطبيق التحديث الفوري دون فقدان أي بيانات.</div>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="btn-banner-update">${icon('refresh')} تحديث</button>
        </div>`
          : ''
      }

      <!-- Prominent Primary Action Hero Card: AI Invoice Scan -->
      <section class="home-ai-hero" aria-label="فحص فاتورة بالذكاء الاصطناعي">
        <button type="button" class="home-ai-hero-btn" id="sc-scan-ai">
          <div class="home-ai-hero-icon">${icon('sparkles')}</div>
          <div class="home-ai-hero-text">
            <strong>فحص فاتورة بالذكاء الاصطناعي</strong>
            <span>صوّر الفاتورة أو عدة أجزاء للتدقيق ومقارنة الأسعار فوراً</span>
          </div>
          <span class="home-ai-hero-cta">
            ${icon('camera')}
            <span>ابدأ</span>
          </span>
        </button>
      </section>

      <!-- Clean 2x2 MD3 Outlined White Action Cards (duplicate Quick Search removed — use AppBar search icon) -->
      <section class="home-actions-grid" aria-label="إجراءات المشتريات">
        <button type="button" class="home-action-card" id="sc-manual">
          <span class="hac-icon blue">${icon('edit')}</span>
          <span class="hac-label">إدخال يدوي</span>
        </button>

        <button type="button" class="home-action-card" id="sc-spikes">
          <span class="hac-icon orange">${icon('trendingUp')}</span>
          <span class="hac-label">زيادات الأسعار</span>
          ${unresolvedSpikes > 0 ? `<span class="hac-badge orange num">${unresolvedSpikes}</span>` : ''}
        </button>

        <button type="button" class="home-action-card" id="sc-diffs">
          <span class="hac-icon danger">${icon('alertOctagon')}</span>
          <span class="hac-label">فروقات للمراجعة</span>
          ${unresolvedDiscs > 0 ? `<span class="hac-badge danger num">${unresolvedDiscs}</span>` : ''}
        </button>

        <button type="button" class="home-action-card" id="sc-excel">
          <span class="hac-icon blue">${icon('sheet')}</span>
          <span class="hac-label">تصدير Excel</span>
        </button>
      </section>

      <!-- 2-Column Supplier Cards Grid (directly below actions) -->
      <section>
        <div class="section-head">
          <h2 class="section-title">${icon('store')} الموردين (<span class="num">${suppliers.length}</span>)</h2>
          <span class="text-xs text-muted">الأحدث تعاملاً أولاً</span>
        </div>

        ${
          suppliers.length > 0
            ? `<div class="suppliers-grid">
                ${suppliers.map((sup) => renderSupplierCard(sup, defaultCur)).join('')}
              </div>`
            : `
          <div class="card empty-state">
            ${icon('store')}
            <h3>لا يوجد موردون بعد</h3>
            <p>اضغط على زر (+) أو ابدأ بفحص أول فاتورة ليتم تجميع كل مورد تلقائياً في بطاقة مستقلة.</p>
            <button type="button" class="btn btn-primary" id="btn-empty-scan">${icon('scan')} فحص أول فاتورة</button>
          </div>`
        }
      </section>
    </div>
  `;

  return {
    html,
    bind(root) {
      root.querySelector('#btn-banner-update')?.addEventListener('click', () => onApplyUpdate?.());
      root.querySelector('#sc-scan-ai')?.addEventListener('click', () => onQuickCapture?.('image'));
      root.querySelector('#sc-manual')?.addEventListener('click', () => onQuickCapture?.('manual'));
      root.querySelector('#btn-empty-scan')?.addEventListener('click', () => onQuickCapture?.('image'));
      root.querySelector('#sc-spikes')?.addEventListener('click', () => onOpenAlerts?.('price_spike'));
      root.querySelector('#sc-diffs')?.addEventListener('click', () => onOpenAlerts?.('discrepancy'));
      root.querySelector('#sc-excel')?.addEventListener('click', () => {
        if (!invoices.length) {
          showToast('لا توجد فواتير للتصدير', 'warn');
          return;
        }
        exportInvoicesCSV(invoices);
        showToast('تم تحميل ملف Excel (CSV) بنجاح', 'ok');
      });

      root.querySelectorAll('[data-open-supplier]').forEach((card) => {
        card.addEventListener('click', () => onOpenSupplier?.(card.dataset.openSupplier));
      });
    },
  };
}
