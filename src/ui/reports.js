// Reports & Suppliers Analytics View — Lightweight SVG visual bars, supplier audit ranking, price spikes, & backup/restore
import { icon } from '../core/icons.js';
import {
  downloadFile,
  escapeHtml,
  exportInvoicesCSV,
  formatDateArabic,
  formatErrorsCount,
  formatInvoicesCount,
  formatMoney,
  todayISO,
} from '../core/utils.js';
import { showToast } from './modals.js';

export function renderReportsView({ invoices, settings, onOpenInvoice, onOpenAccounting, onImportBackup }) {
  const defaultCur = settings.defaultCurrency || 'YER';
  const primaryInvs = invoices.filter((i) => (i.currency || defaultCur) === defaultCur);
  const totalCount = invoices.length;
  const verifiedCount = invoices.filter((i) => i.audit?.status === 'verified' || i.alertsResolved).length;
  const discrepancyCount = invoices.filter((i) => !i.alertsResolved && i.audit?.status === 'discrepancy').length;
  const warningCount = invoices.filter((i) => !i.alertsResolved && i.audit?.status === 'warning').length;
  const totalOvercharge = primaryInvs.reduce((s, i) => {
    if (i.alertsResolved) return s;
    const diff = Number(i.audit?.totalDiff || 0);
    return s + (diff > 0 ? diff : 0);
  }, 0);

  // Status breakdown
  const verified = invoices.filter((i) => i.audit?.status === 'verified').length;
  const warning = invoices.filter((i) => i.audit?.status === 'warning').length;
  const discrepancy = invoices.filter((i) => i.audit?.status === 'discrepancy').length;
  const total = Math.max(1, invoices.length);

  // Supplier ranking by spend and errors
  const supMap = new Map();
  for (const inv of primaryInvs) {
    const key = inv.supplierName || 'غير محدد';
    const cur = supMap.get(key) || { name: key, spend: 0, count: 0, errors: 0, diffSum: 0 };
    cur.spend += Number(inv.audit?.computedTotal ?? inv.statedTotal) || 0;
    cur.count += 1;
    cur.errors += inv.alertsResolved ? 0 : inv.audit?.dangerCount || 0;
    if (!inv.alertsResolved && (inv.audit?.totalDiff || 0) > 0) cur.diffSum += inv.audit.totalDiff;
    supMap.set(key, cur);
  }
  const suppliers = Array.from(supMap.values()).sort((a, b) => b.spend - a.spend);
  const maxSpend = Math.max(1, ...suppliers.map((s) => s.spend));

  // Price spike watchlist
  const spikes = [];
  for (const inv of invoices) {
    for (const iss of inv.audit?.issues || []) {
      if (iss.type === 'price_spike') {
        spikes.push({ inv, iss });
      }
    }
  }

  // Avg score
  const avgScore = invoices.length
    ? Math.round(invoices.reduce((s, i) => s + (i.audit?.score ?? 100), 0) / invoices.length)
    : 100;

  // Build clean SVG donut ring
  const r = 42;
  const circ = 2 * Math.PI * r;
  const okLen = (verified / total) * circ;
  const warnLen = (warning / total) * circ;
  const errLen = (discrepancy / total) * circ;

  const html = `
    <div class="stack view-enter">
      <div class="row-between" style="flex-wrap:wrap;gap:8px;">
        <div>
          <h2 class="section-title" style="font-size:1.08rem;">التقارير وتحليل الموردين</h2>
          <p class="text-xs text-muted" style="margin:2px 0 0;">إحصاءات فورية محسوبة محلياً بالعملة الافتراضية (${defaultCur})</p>
        </div>
        <div class="row" style="gap:6px;">
          <button type="button" class="btn btn-primary btn-sm" id="btn-rep-accounting">
            ${icon('cash')} الحسابات
          </button>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-rep-csv">
            ${icon('download')} CSV
          </button>
        </div>
      </div>

      <!-- Moved KPI Statistics Strip -->
      <section class="kpi-grid" aria-label="ملخص التدقيق">
        <div class="kpi-card">
          <span class="kpi-label">إجمالي الفواتير ${icon('fileText')}</span>
          <strong class="kpi-value num">${totalCount}</strong>
          <span class="kpi-hint">${verifiedCount} مطابقة/معالجة</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">فروقات مكتشفة ${icon('alertOctagon')}</span>
          <strong class="kpi-value ${discrepancyCount ? 'danger' : 'ok'} num">${discrepancyCount}</strong>
          <span class="kpi-hint">${warningCount} تحتاج مراجعة</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">زيادات مرصودة ${icon('trendingUp')}</span>
          <strong class="kpi-value ${totalOvercharge > 0 ? 'danger' : 'ok'}">${formatMoney(totalOvercharge, defaultCur, { showSymbol: false })}</strong>
          <span class="kpi-hint">${defaultCur} قابل للاسترداد</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">حالة التخزين ${icon('zap')}</span>
          <strong class="kpi-value ok">محلي فوري</strong>
          <span class="kpi-hint">يعمل دون إنترنت</span>
        </div>
      </section>

      <!-- Quality Score Donut -->
      <section class="card">
        <h3 class="section-title">${icon('shield')} مؤشر سلامة الفواتير</h3>
        <div class="row mt-3" style="gap:18px;flex-wrap:wrap;">
          <svg width="112" height="112" viewBox="0 0 112 112" style="flex-shrink:0;" aria-label="نسبة الفواتير المطابقة">
            <circle cx="56" cy="56" r="${r}" fill="none" stroke="var(--surface-subtle)" stroke-width="12" />
            ${
              invoices.length
                ? `
              <circle cx="56" cy="56" r="${r}" fill="none" stroke="var(--ok)" stroke-width="12"
                stroke-dasharray="${okLen} ${circ}" transform="rotate(-90 56 56)" />
              <circle cx="56" cy="56" r="${r}" fill="none" stroke="var(--warn)" stroke-width="12"
                stroke-dasharray="${warnLen} ${circ}" stroke-dashoffset="${-okLen}" transform="rotate(-90 56 56)" />
              <circle cx="56" cy="56" r="${r}" fill="none" stroke="var(--danger)" stroke-width="12"
                stroke-dasharray="${errLen} ${circ}" stroke-dashoffset="${-(okLen + warnLen)}" transform="rotate(-90 56 56)" />`
                : ''
            }
            <text x="56" y="54" text-anchor="middle" fill="var(--ink)" font-size="20" font-weight="700">${avgScore}%</text>
            <text x="56" y="70" text-anchor="middle" fill="var(--ink-muted)" font-size="10">متوسط الدقة</text>
          </svg>
          <div class="stack-sm flex-1" style="min-width:160px;">
            <div class="row-between text-sm">
              <span class="row" style="gap:7px;"><span class="status-dot" style="background:var(--ok);"></span> فواتير مطابقة</span>
              <strong class="num">${verified}</strong>
            </div>
            <div class="row-between text-sm">
              <span class="row" style="gap:7px;"><span class="status-dot" style="background:var(--warn);"></span> تحتاج مراجعة</span>
              <strong class="num">${warning}</strong>
            </div>
            <div class="row-between text-sm">
              <span class="row" style="gap:7px;"><span class="status-dot" style="background:var(--danger);"></span> تحتوي فروقات</span>
              <strong class="num">${discrepancy}</strong>
            </div>
          </div>
        </div>
      </section>

      <!-- Suppliers Ranking -->
      <section class="card">
        <h3 class="section-title">${icon('chart')} ترتيب الموردين (المشتريات والأخطاء)</h3>
        ${
          suppliers.length
            ? `<div class="bar-chart mt-3">
                ${suppliers
                  .map(
                    (s) => `
                  <div class="bar-row">
                    <div class="row-between text-sm">
                      <span class="fw-semi" style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(s.name)}</span>
                      <span class="fw-bold">${formatMoney(s.spend, defaultCur)}</span>
                    </div>
                    <div class="bar-track">
                      <div class="bar-fill ${s.errors > 0 ? 'danger' : ''}" style="width:${Math.max(4, Math.round((s.spend / maxSpend) * 100))}%;"></div>
                    </div>
                    <div class="row-between text-xs text-muted">
                      <span>${formatInvoicesCount(s.count)}</span>
                      <span style="color:${s.errors > 0 ? 'var(--danger)' : 'var(--ok)'};">
                        ${s.errors > 0 ? `${formatErrorsCount(s.errors)} • زيادات ${formatMoney(s.diffSum, defaultCur)}` : 'سجل سليم دون أخطاء'}
                      </span>
                    </div>
                  </div>`
                  )
                  .join('')}
              </div>`
            : `<p class="text-sm text-muted mt-2">أضف فواتير لعرض تحليل الموردين.</p>`
        }
      </section>

      <!-- Price Spikes Watchlist -->
      <section class="card">
        <h3 class="section-title">${icon('trendingUp')} رصد ارتفاع الأسعار (${spikes.length})</h3>
        ${
          spikes.length
            ? `<div class="stack-sm mt-2">
                ${spikes
                  .map(
                    ({ inv, iss }) => `
                  <button type="button" class="alert-item warn" style="width:100%;text-align:start;" data-open-invoice="${escapeHtml(inv.id)}">
                    ${icon('trendingUp')}
                    <div class="flex-1">
                      <div class="alert-title">${escapeHtml(iss.title)}</div>
                      <div class="alert-desc">${escapeHtml(inv.supplierName)} • ${formatDateArabic(inv.date)}</div>
                    </div>
                  </button>`
                  )
                  .join('')}
              </div>`
            : `<p class="text-sm text-muted mt-2">لم تُرصد أي زيادات سعرية غير طبيعية تتجاوز ${settings.priceSpikeThreshold || 10}%.</p>`
        }
      </section>

      <!-- Backup & Restore -->
      <section class="card stack-sm">
        <h3 class="section-title">${icon('database')} النسخ الاحتياطي ونقل البيانات</h3>
        <p class="text-xs text-muted" style="margin:0;">احتفظ بنسخة JSON كاملة من جميع الفواتير والصور المضغوطة لاستعادتها على أي جهاز أندرويد آخر.</p>
        <div class="form-grid-2 mt-1">
          <button type="button" class="btn btn-soft" id="btn-backup-export">${icon('download')} تصدير نسخة JSON</button>
          <label class="btn btn-secondary" for="input-backup-import" style="cursor:pointer;">${icon('upload')} استعادة نسخة</label>
          <input type="file" id="input-backup-import" accept="application/json,.json" class="sr-only" />
        </div>
      </section>
    </div>
  `;

  return {
    html,
    bind(root) {
      root.querySelector('#btn-rep-accounting')?.addEventListener('click', () => onOpenAccounting?.('overview'));
      root.querySelector('#btn-rep-csv')?.addEventListener('click', () => {
        if (!invoices.length) {
          showToast('لا توجد بيانات للتصدير', 'warn');
          return;
        }
        exportInvoicesCSV(invoices);
        showToast('تم تصدير تقرير Excel بنجاح', 'ok');
      });

      root.querySelector('#btn-backup-export')?.addEventListener('click', () => {
        const payload = {
          app: 'purchase-invoice-auditor',
          exportedAt: new Date().toISOString(),
          count: invoices.length,
          invoices,
        };
        downloadFile(JSON.stringify(payload, null, 2), `نسخة-مدقق-الفواتير-${todayISO()}.json`, 'application/json');
        showToast('تم تنزيل النسخة الاحتياطية بنجاح', 'ok');
      });

      root.querySelector('#input-backup-import')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const text = await file.text();
          const parsed = JSON.parse(text);
          const list = Array.isArray(parsed) ? parsed : parsed.invoices;
          if (!Array.isArray(list)) throw new Error('تنسيق ملف النسخة الاحتياطية غير صالح');
          await onImportBackup?.(list);
          showToast(`تمت استعادة ${list.length} فاتورة بنجاح`, 'ok');
        } catch (err) {
          showToast(err.message || 'تعذر قراءة ملف النسخة', 'danger');
        }
        e.target.value = '';
      });

      root.querySelectorAll('[data-open-invoice]').forEach((el) => {
        el.addEventListener('click', () => onOpenInvoice(el.dataset.openInvoice));
      });
    },
  };
}
