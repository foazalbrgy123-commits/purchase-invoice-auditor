// Home Overview View — Hero scan CTA, Quick Price Lookup, KPI strip, urgent alerts, recent invoices
import { searchLatestPrices } from '../core/auditor.js';
import { icon } from '../core/icons.js';
import { escapeHtml, formatDateArabic, formatMoney } from '../core/utils.js';

export function renderInvoiceRow(inv) {
  const cur = inv.currency || 'YER';
  const a = inv.audit || {};
  const st = a.status || 'verified';
  const iconCls = st === 'discrepancy' ? 'danger' : st === 'warning' ? 'warn' : 'ok';
  const icName = st === 'discrepancy' ? 'alertOctagon' : st === 'warning' ? 'alertTriangle' : 'checkCircle';
  const badgeLabel = st === 'discrepancy' ? 'فرق حسابي' : st === 'warning' ? 'مراجعة' : 'مطابقة';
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
          hasDiff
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

export function renderHomeView({ invoices, settings, updater, onNavigate, onOpenInvoice, onApplyUpdate, onQuickCapture }) {
  const defaultCur = settings.defaultCurrency || 'YER';
  const totalCount = invoices.length;
  const verifiedCount = invoices.filter((i) => i.audit?.status === 'verified').length;
  const discrepancyInvoices = invoices.filter((i) => i.audit?.status === 'discrepancy');
  const warningCount = invoices.filter((i) => i.audit?.status === 'warning').length;

  const primaryInvs = invoices.filter((i) => (i.currency || defaultCur) === defaultCur);
  const totalSpend = primaryInvs.reduce((s, i) => s + (Number(i.audit?.computedTotal ?? i.statedTotal) || 0), 0);
  const totalOvercharge = primaryInvs.reduce((s, i) => {
    const diff = Number(i.audit?.totalDiff || 0);
    return s + (diff > 0 ? diff : 0);
  }, 0);

  // Urgent alerts (max 4, prioritizing discrepancies & price increases)
  const urgentAlerts = [];
  for (const inv of invoices) {
    for (const iss of inv.audit?.issues || []) {
      if (iss.severity === 'danger' || iss.type === 'price_spike') {
        urgentAlerts.push({ inv, iss });
        if (urgentAlerts.length >= 4) break;
      }
    }
    if (urgentAlerts.length >= 4) break;
  }

  const recent = invoices.slice(0, 5);
  const html = `
    <div class="stack view-enter">
      ${
        updater.updateReady
          ? `
        <div class="update-banner">
          <div>
            <div class="update-banner-text">يتوفر إصدار جديد من التطبيق</div>
            <div class="update-banner-sub">تم نشر تحديث فوري على Netlify — اضغط لتطبيقه دون فقدان أي بيانات محلية.</div>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="btn-banner-update">${icon('refresh')} تحديث الآن</button>
        </div>`
          : ''
      }

      <section class="hero-card">
        <p class="hero-eyebrow">${escapeHtml(settings.storeName || 'مدقق فواتير المشتريات')}</p>
        <p class="hero-total-label">إجمالي المشتريات المدققة (${defaultCur})</p>
        <div class="hero-total">${formatMoney(totalSpend, defaultCur)}</div>
        <div class="hero-actions">
          <button type="button" class="hero-btn-primary" id="btn-hero-scan">
            ${icon('camera')} فحص فاتورة بالكاميرا / AI
          </button>
          <button type="button" class="hero-btn-secondary" id="btn-hero-manual">
            ${icon('plus')} يدوي
          </button>
        </div>
      </section>

      <!-- Quick Price Lookup Card -->
      <section class="card price-lookup-card" aria-label="البحث السريع عن الأسعار">
        <div class="row-between" style="margin-bottom:8px;">
          <h2 class="section-title">${icon('search')} البحث السريع عن الأسعار</h2>
          <span class="text-xs text-muted" id="price-lookup-count">الأحدث أولاً</span>
        </div>
        <div class="search-box">
          ${icon('search')}
          <input
            type="search"
            id="home-price-search"
            class="input"
            placeholder="ابحث باسم الصنف، الوحدة، أو المورد (مثال: أرز، زيت، سكر)..."
            autocomplete="off"
          />
        </div>
        <div id="home-price-results" class="price-results-list" aria-live="polite"></div>
      </section>

      <section class="kpi-grid" aria-label="ملخص التدقيق">
        <div class="kpi-card">
          <span class="kpi-label">إجمالي الفواتير ${icon('fileText')}</span>
          <strong class="kpi-value num">${totalCount}</strong>
          <span class="kpi-hint">${verifiedCount} مطابقة</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">فروقات مكتشفة ${icon('alertOctagon')}</span>
          <strong class="kpi-value ${discrepancyInvoices.length ? 'danger' : 'ok'} num">${discrepancyInvoices.length}</strong>
          <span class="kpi-hint">${warningCount} تحتاج مراجعة</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">زيادات مرصودة ${icon('trendingUp')}</span>
          <strong class="kpi-value ${totalOvercharge > 0 ? 'danger' : 'ok'}">${formatMoney(totalOvercharge, defaultCur, { showSymbol: false })}</strong>
          <span class="kpi-hint">${defaultCur} قابل للاسترداد</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">سرعة التخزين ${icon('zap')}</span>
          <strong class="kpi-value ok">محلي فوري</strong>
          <span class="kpi-hint">يعمل دون إنترنت</span>
        </div>
      </section>

      ${
        urgentAlerts.length > 0
          ? `
        <section class="card">
          <div class="section-head">
            <h2 class="section-title">${icon('alertTriangle')} تنبيهات تستوجب الانتباه</h2>
            <button type="button" class="link-btn" data-go-filter="discrepancy">عرض الكل ${icon('chevronLeft')}</button>
          </div>
          <div class="stack-sm">
            ${urgentAlerts
              .map(
                ({ inv, iss }) => `
              <button type="button" class="alert-item ${iss.severity === 'danger' ? 'danger' : 'warn'}" style="text-align:start;width:100%;" data-open-invoice="${escapeHtml(inv.id)}">
                ${icon(iss.severity === 'danger' ? 'alertOctagon' : 'trendingUp')}
                <div class="flex-1">
                  <div class="alert-title">${escapeHtml(iss.title)}</div>
                  <div class="alert-desc">${escapeHtml(inv.supplierName)} • ${formatDateArabic(inv.date)}</div>
                </div>
              </button>`
              )
              .join('')}
          </div>
        </section>`
          : ''
      }

      <section>
        <div class="section-head">
          <h2 class="section-title">${icon('list')} أحدث الفواتير المدققة</h2>
          <button type="button" class="link-btn" data-nav="history">السجل الكامل ${icon('chevronLeft')}</button>
        </div>
        ${
          recent.length
            ? `<div class="invoice-list">${recent.map(renderInvoiceRow).join('')}</div>`
            : `
          <div class="card empty-state">
            ${icon('fileText')}
            <h3>لا توجد فواتير مدققة بعد</h3>
            <p>ابدأ بتصوير أول فاتورة مشتريات أو لصق نصها ليكتشف المدقق أي أخطاء حسابية فوراً.</p>
            <button type="button" class="btn btn-primary" data-nav="scan">${icon('scan')} تدقيق فاتورة الآن</button>
          </div>`
        }
      </section>
    </div>
  `;

  return {
    html,
    bind(root) {
      root.querySelector('#btn-banner-update')?.addEventListener('click', () => onApplyUpdate?.());
      root.querySelector('#btn-hero-scan')?.addEventListener('click', () => onQuickCapture?.('image'));
      root.querySelector('#btn-hero-manual')?.addEventListener('click', () => onQuickCapture?.('manual'));
      root.querySelectorAll('[data-nav]').forEach((el) => {
        el.addEventListener('click', () => onNavigate(el.dataset.nav));
      });
      root.querySelector('[data-go-filter]')?.addEventListener('click', (e) => {
        onNavigate('history', { filter: e.currentTarget.dataset.goFilter });
      });
      root.querySelectorAll('[data-open-invoice]').forEach((el) => {
        el.addEventListener('click', () => onOpenInvoice(el.dataset.openInvoice));
      });

      // Instant Quick Price Lookup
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
