// Fintech Clean Home Overview (v1.8.0)
// Layout: Docked AI Bar -> Split 50/50 Royal Blue Hero Cards -> 3x2 Quick Actions -> Horizontal Supplier Cards
import { duotoneIcon, icon } from '../core/icons.js';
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
          • <span class="num">${(inv.items || []).length}</span> بند
        </p>
        <span class="badge badge-${iconCls}">${badgeLabel} • <span class="num">${a.score ?? 100}%</span></span>
      </div>
      <div class="invoice-right">
        <div class="invoice-amount num">${formatMoney(inv.statedTotal, cur)}</div>
        ${
          isResolved
            ? `<div class="invoice-diff ok">معالجة</div>`
            : hasDiff
              ? `<div class="invoice-diff danger">فرق ${formatMoney(a.totalDiff, cur, { signed: true })}</div>`
              : st === 'warning'
                ? `<div class="invoice-diff warn"><span class="num">${a.warnCount}</span> تنبيه</div>`
                : `<div class="invoice-diff ok">سليمة</div>`
        }
      </div>
    </button>
  `;
}

function renderSupplierHorizontalCard(sup, defaultCurrency) {
  const statusCls = sup.hasDanger ? 'danger' : sup.hasWarn ? 'warn' : sup.invoiceCount > 0 ? 'ok' : 'neutral';
  const statusLabel = sup.hasDanger
    ? 'فرق حسابي'
    : sup.hasWarn
      ? 'تنبيه سعر'
      : sup.invoiceCount > 0
        ? 'مطابقة'
        : 'جديد';
  const alertCount = sup.unresolvedAlerts.length;
  const cur = defaultCurrency || sup.currency || 'YER';

  return `
    <button type="button" class="fc-supplier-row" data-open-supplier="${escapeHtml(sup.key)}">
      <div class="fc-sup-avatar ${statusCls}" aria-hidden="true">${icon('store')}</div>
      <div class="fc-sup-main">
        <div class="fc-sup-name">${escapeHtml(sup.name)}</div>
        <div class="fc-sup-meta">
          <span>${formatInvoicesCount(sup.invoiceCount)}</span>
          <span class="fc-dot-sep">•</span>
          <span class="num">${sup.latestDate ? formatDateArabic(sup.latestDate) : 'بدون تاريخ'}</span>
        </div>
      </div>
      <div class="fc-sup-end">
        <div class="fc-sup-total">${formatMoney(sup.totalSpend, cur)}</div>
        <span class="fc-status-badge ${statusCls}">
          ${alertCount > 0 ? `<span class="num">${alertCount}</span> ` : ''}${statusLabel}
        </span>
      </div>
    </button>
  `;
}

function auditedInvoicesUnit(n) {
  if (n === 1) return 'فاتورة';
  if (n === 2) return 'فاتورتان';
  if (n >= 3 && n <= 10) return 'فواتير';
  return 'فاتورة';
}

export function renderHomeView({
  invoices,
  customSuppliers,
  todaySalesTotal = 0,
  settings,
  updater,
  onOpenSupplier,
  onOpenAlerts,
  onApplyUpdate,
  onOpenAssistant,
  onOpenCashier,
  onOpenAccounting,
  onOpenWhatsappOrder,
  onQuickCapture,
}) {
  const defaultCur = settings.defaultCurrency || 'YER';
  const suppliers = buildSupplierGroups(invoices, customSuppliers, defaultCur);
  const unresolvedSpikes = suppliers.reduce((s, g) => s + g.unresolvedPriceSpikes, 0);
  const unresolvedDiscs = suppliers.reduce((s, g) => s + g.unresolvedDiscrepancies + g.unresolvedDuplicates, 0);
  const auditedCount = invoices.length;

  const html = `
    <div class="fc-home view-enter">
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

      <!-- 2. Docked Smart AI Bar directly below header -->
      <section class="fc-ai-bar" id="fc-ai-bar" role="region" aria-label="المساعد الذكي">
        <button type="button" class="fc-ai-bar-trigger" id="btn-fc-ai-open" aria-label="فتح محادثة المساعد الذكي">
          <span class="fc-ai-bar-icon" aria-hidden="true">${icon('messageCircle')}</span>
          <span class="fc-ai-bar-copy">
            <strong>المساعد الذكي <span class="num">(AI)</span></strong>
            <span>اسأل بالصوت أو أملِ الفاتورة</span>
          </span>
        </button>
        <button type="button" class="fc-ai-talk-btn" id="btn-fc-ai-talk" aria-label="التحدث صوتياً مع المساعد الذكي">
          ${icon('mic')}
          <span>تحدث</span>
        </button>
      </section>

      <!-- 3. Split Dual Hero Card (50% Cashier / 50% Purchase Auditor) -->
      <section class="fc-hero-split" aria-label="القسمان الرئيسيان">
        <article class="fc-hero-card">
          <div class="fc-hero-card-head">
            <span class="fc-hero-icon" aria-hidden="true">${icon('receipt')}</span>
            <h2 class="fc-hero-title">الكاشير السريع</h2>
          </div>
          <p class="fc-hero-sub">فاتورة مبيعات جديدة</p>
          <div class="fc-hero-metric">
            <span class="fc-hero-metric-lbl">مبيعات اليوم</span>
            <strong class="fc-hero-metric-val">${formatMoney(todaySalesTotal, defaultCur)}</strong>
          </div>
          <button type="button" class="fc-hero-cta" id="btn-hero-cashier">
            <span>افتح الكاشير</span>
            ${icon('arrowLeft')}
          </button>
        </article>

        <article class="fc-hero-card">
          <div class="fc-hero-card-head">
            <span class="fc-hero-icon" aria-hidden="true">${icon('shield')}</span>
            <h2 class="fc-hero-title">مدقق المشتريات</h2>
          </div>
          <p class="fc-hero-sub">فحص فواتير الموردين</p>
          <div class="fc-hero-metric">
            <span class="fc-hero-metric-lbl">الفواتير المدققة</span>
            <strong class="fc-hero-metric-val"><span class="num">${auditedCount.toLocaleString('en-US')}</span> <small>${auditedInvoicesUnit(auditedCount)}</small></strong>
          </div>
          <button type="button" class="fc-hero-cta" id="btn-hero-audit">
            <span>ابدأ التدقيق</span>
            ${icon('arrowLeft')}
          </button>
        </article>
      </section>

      <!-- 3b. Phase 1 Accounting & Boxes Banner -->
      <button type="button" class="fc-accounting-banner" id="btn-home-accounting">
        <span class="fc-acc-banner-left">
          <span class="fc-acc-banner-icon" aria-hidden="true">${icon('cash')}</span>
          <span style="min-width:0;">
            <span class="fc-acc-banner-title" style="display:block;">المحاسبة والصناديق والديون</span>
            <span class="fc-acc-banner-sub" style="display:block;">سندات قبض وصرف • قيود بسيطة ومركبة • كشوف حساب</span>
          </span>
        </span>
        <span class="fc-acc-banner-cta">فتح ${icon('arrowLeft')}</span>
      </button>

      <!-- 4. Quick Actions (3x2 grid of clean white cards with duotone blue/orange icons) -->
      <section class="fc-section" aria-label="الإجراءات السريعة">
        <div class="fc-section-head">
          <h2 class="fc-section-title">الإجراءات السريعة</h2>
        </div>
        <div class="fc-quick-grid">
          <button type="button" class="fc-quick-card" id="sc-scan-ai">
            <span class="fc-quick-icon">${duotoneIcon('scanAi')}</span>
            <span class="fc-quick-label">فحص فاتورة AI</span>
          </button>

          <button type="button" class="fc-quick-card" id="sc-wa-invoice">
            <span class="fc-quick-icon">${duotoneIcon('whatsappOrder')}</span>
            <span class="fc-quick-label">فاتورة واتساب</span>
          </button>

          <button type="button" class="fc-quick-card" id="sc-manual">
            <span class="fc-quick-icon">${duotoneIcon('manualEntry')}</span>
            <span class="fc-quick-label">إدخال يدوي</span>
          </button>

          <button type="button" class="fc-quick-card" id="sc-spikes">
            <span class="fc-quick-icon">${duotoneIcon('priceSpikes')}</span>
            <span class="fc-quick-label">زيادات الأسعار</span>
            ${unresolvedSpikes > 0 ? `<span class="fc-quick-badge warn num">${unresolvedSpikes}</span>` : ''}
          </button>

          <button type="button" class="fc-quick-card" id="sc-diffs">
            <span class="fc-quick-icon">${duotoneIcon('reviewDiffs')}</span>
            <span class="fc-quick-label">فروقات للمراجعة</span>
            ${unresolvedDiscs > 0 ? `<span class="fc-quick-badge danger num">${unresolvedDiscs}</span>` : ''}
          </button>

          <button type="button" class="fc-quick-card" id="sc-excel">
            <span class="fc-quick-icon">${duotoneIcon('exportExcel')}</span>
            <span class="fc-quick-label">تصدير Excel</span>
          </button>
        </div>
      </section>

      <!-- 5. Suppliers & Purchase Invoices (clean horizontal cards) -->
      <section class="fc-section" aria-label="الموردون وفواتير المشتريات">
        <div class="fc-section-head">
          <h2 class="fc-section-title">الموردون وفواتير المشتريات <span class="fc-count-chip num">${suppliers.length}</span></h2>
          <span class="fc-section-hint">الأحدث أولاً</span>
        </div>

        ${
          suppliers.length > 0
            ? `<div class="fc-suppliers-list">
                ${suppliers.map((sup) => renderSupplierHorizontalCard(sup, defaultCur)).join('')}
              </div>`
            : `
          <div class="card empty-state">
            ${icon('store')}
            <h3>لا يوجد موردون بعد</h3>
            <p>ابدأ بفحص أول فاتورة بالكاميرا أو الإدخال اليدوي ليتم تجميع كل مورد تلقائياً هنا.</p>
            <button type="button" class="btn btn-primary" id="btn-empty-scan">${icon('camera')} فحص أول فاتورة</button>
          </div>`
        }
      </section>
    </div>
  `;

  return {
    html,
    bind(root) {
      root.querySelector('#btn-banner-update')?.addEventListener('click', () => onApplyUpdate?.());
      root.querySelector('#btn-fc-ai-open')?.addEventListener('click', () => onOpenAssistant?.({ startVoice: false }));
      root.querySelector('#btn-fc-ai-talk')?.addEventListener('click', (e) => {
        e.stopPropagation();
        onOpenAssistant?.({ startVoice: true });
      });

      root.querySelector('#btn-hero-cashier')?.addEventListener('click', () => onOpenCashier?.());
      root.querySelector('#btn-hero-audit')?.addEventListener('click', () => onQuickCapture?.('image'));
      root.querySelector('#btn-home-accounting')?.addEventListener('click', () => onOpenAccounting?.('overview'));

      root.querySelector('#sc-scan-ai')?.addEventListener('click', () => onQuickCapture?.('image'));
      root.querySelector('#sc-wa-invoice')?.addEventListener('click', () => onOpenWhatsappOrder?.());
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
