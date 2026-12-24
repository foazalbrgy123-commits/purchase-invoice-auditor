// Home Overview View — Accounting App Style:
// 2x3 Green/Orange Shortcut Grid, Instant Quick Price Lookup, & 2-Column Supplier Cards Grid
import { searchLatestPrices } from '../core/auditor.js';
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

function renderPriceResultCard(row) {
  const hasDelta = row.priceChangePct !== null && Math.abs(row.priceChangePct) >= 0.1;
  const deltaCls = row.priceChangePct > 0 ? 'badge-danger' : 'badge-ok';

  return `
    <button type="button" class="price-result-item" data-open-invoice="${escapeHtml(row.invoiceId)}">
      <div class="price-result-main">
        <div class="row-between" style="align-items:flex-start;gap:8px;">
          <strong class="price-item-name">${escapeHtml(row.name)}</strong>
          <span class="price-item-value">${formatMoney(row.unitPrice, row.currency)} <span class="price-unit">/ ${escapeHtml(row.unit)}</span></span>
        </div>
        <div class="price-result-meta">
          <span>${escapeHtml(row.supplierName)}</span>
          ${row.invoiceNumber ? `• <span class="num">#${escapeHtml(row.invoiceNumber)}</span>` : ''}
          • <span>${formatDateArabic(row.date)}</span>
        </div>
        ${
          hasDelta
            ? `<div class="mt-1">
                <span class="badge ${deltaCls}">
                  ${row.priceChangePct > 0 ? icon('trendingUp') : icon('checkCircle')}
                  السابق ${formatMoney(row.prevPrice, row.currency)} (<span class="num" dir="ltr">${row.priceChangePct > 0 ? '+' : ''}${row.priceChangePct}%</span>)
                </span>
              </div>`
            : ''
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
  onOpenInvoice,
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

      <!-- 2x3 Green & Orange Quick Shortcut Buttons -->
      <section class="shortcut-grid" aria-label="اختصارات سريعة">
        <button type="button" class="shortcut-btn green" id="sc-scan-ai">
          <span class="sc-icon">${icon('sparkles')}</span>
          <span class="sc-label">فحص فاتورة AI</span>
        </button>
        <button type="button" class="shortcut-btn green" id="sc-manual">
          <span class="sc-icon">${icon('edit')}</span>
          <span class="sc-label">إدخال يدوي</span>
        </button>
        <button type="button" class="shortcut-btn orange" id="sc-search">
          <span class="sc-icon">${icon('search')}</span>
          <span class="sc-label">البحث السريع</span>
        </button>

        <button type="button" class="shortcut-btn orange" id="sc-spikes">
          <span class="sc-icon">${icon('trendingUp')}</span>
          <span class="sc-label">زيادات الأسعار</span>
          ${unresolvedSpikes > 0 ? `<span class="sc-badge num">${unresolvedSpikes}</span>` : ''}
        </button>
        <button type="button" class="shortcut-btn orange" id="sc-diffs">
          <span class="sc-icon">${icon('alertOctagon')}</span>
          <span class="sc-label">فروقات للمراجعة</span>
          ${unresolvedDiscs > 0 ? `<span class="sc-badge num">${unresolvedDiscs}</span>` : ''}
        </button>
        <button type="button" class="shortcut-btn green" id="sc-excel">
          <span class="sc-icon">${icon('sheet')}</span>
          <span class="sc-label">تصدير Excel</span>
        </button>
      </section>

      <!-- Instant Quick Price Lookup Bar -->
      <section class="card price-lookup-card" aria-label="البحث السريع عن الأسعار">
        <div class="row-between" style="margin-bottom:7px;">
          <h2 class="section-title" style="font-size:0.88rem;">${icon('search')} البحث السريع عن الأسعار</h2>
          <span class="text-xs text-muted" id="price-lookup-count">الأحدث أولاً</span>
        </div>
        <div class="search-box">
          ${icon('search')}
          <input
            type="search"
            id="home-price-search"
            class="input"
            placeholder="ابحث باسم الصنف، الوحدة، أو المورد..."
            autocomplete="off"
          />
        </div>
        <div id="home-price-results" class="price-results-list" aria-live="polite"></div>
      </section>

      <!-- 2-Column Supplier Cards Grid -->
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
      root.querySelector('#sc-search')?.addEventListener('click', () => {
        const input = root.querySelector('#home-price-search');
        if (input) {
          input.scrollIntoView({ behavior: 'smooth', block: 'center' });
          setTimeout(() => input.focus(), 120);
        } else {
          onOpenQuickSearch?.();
        }
      });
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

      // Instant Quick Price Lookup on Home
      const searchInput = root.querySelector('#home-price-search');
      const resultsEl = root.querySelector('#home-price-results');
      const countEl = root.querySelector('#price-lookup-count');

      const updatePriceResults = () => {
        const q = (searchInput?.value || '').trim();
        if (!resultsEl || !countEl) return;
        if (!q) {
          resultsEl.innerHTML = '';
          countEl.textContent = 'الأحدث أولاً';
          return;
        }
        const rows = searchLatestPrices(invoices, q, { limit: 15 });
        countEl.textContent = rows.length ? `${rows.length} صنف` : 'لا توجد نتائج';
        if (rows.length === 0) {
          resultsEl.innerHTML = `<div class="text-xs text-muted" style="padding:10px 4px;text-align:center;">لم يتم العثور على "${escapeHtml(q)}" في الفواتير المحفوظة.</div>`;
          return;
        }
        resultsEl.innerHTML = rows.map(renderPriceResultCard).join('');
        resultsEl.querySelectorAll('[data-open-invoice]').forEach((el) => {
          el.addEventListener('click', () => onOpenInvoice(el.dataset.openInvoice));
        });
      };

      searchInput?.addEventListener('input', updatePriceResults);
    },
  };
}
