// Supplier Detail View — Invoices tab, Supplier Items tab, WhatsApp Dispute Share, & Resolve/Settle Alerts
import { icon } from '../core/icons.js';
import {
  escapeHtml,
  formatDateArabic,
  formatInvoicesCount,
  formatMoney,
} from '../core/utils.js';
import { renderInvoiceRow } from './home.js';
import { openSupplierDisputeModal } from './modals.js';

export function renderSupplierView({
  supplier,
  settings,
  activeTab = 'invoices',
  onBack,
  onChangeTab,
  onOpenInvoice,
  onResolveSupplier,
  onReopenSupplier,
  onAddInvoiceForSupplier,
}) {
  if (!supplier) {
    return {
      html: `
        <div class="card empty-state view-enter">
          ${icon('store')}
          <h3>المورد غير موجود</h3>
          <button type="button" class="btn btn-primary" id="btn-sup-back">العودة للرئيسية</button>
        </div>
      `,
      bind(root) {
        root.querySelector('#btn-sup-back')?.addEventListener('click', () => onBack?.());
      },
    };
  }

  const defaultCur = settings.defaultCurrency || 'YER';
  const statusCls = supplier.hasDanger ? 'danger' : supplier.hasWarn ? 'warn' : 'ok';
  const hasUnresolved = supplier.hasUnresolvedAlert;
  const hasAnyHistoricalAlert = supplier.invoices.some((i) => (i.audit?.issues || []).some((x) => x.severity === 'danger' || x.type === 'price_spike'));
  const hasResolvedInvoices = supplier.invoices.some((i) => Boolean(i.alertsResolved));

  const invoicesHtml =
    supplier.invoices.length > 0
      ? `<div class="invoice-list">${supplier.invoices.map(renderInvoiceRow).join('')}</div>`
      : `
        <div class="card empty-state">
          ${icon('fileText')}
          <h3>لا توجد فواتير مسجلة لهذا المورد</h3>
          <p>ابدأ بتصوير أو إدخال أول فاتورة ليتم ربطها تلقائياً ببطاقة المورد.</p>
          <button type="button" class="btn btn-primary" id="btn-sup-add-inv">${icon('camera')} إضافة فاتورة للمورد</button>
        </div>
      `;

  const itemsHtml =
    supplier.items.length > 0
      ? `<div class="stack-sm">
          ${supplier.items
            .map((it) => {
              const hasDelta = it.priceChangePct !== null && Math.abs(it.priceChangePct) >= 0.1;
              const deltaCls = it.priceChangePct > 0 ? 'badge-danger' : 'badge-ok';
              return `
                <button type="button" class="price-result-item" style="background:var(--surface);" data-open-invoice="${escapeHtml(it.invoiceId)}">
                  <div class="row-between" style="align-items:flex-start;gap:8px;">
                    <strong class="price-item-name">${escapeHtml(it.name)}</strong>
                    <span class="price-item-value">${formatMoney(it.unitPrice, it.currency)} <span class="price-unit">/ ${escapeHtml(it.unit)}</span></span>
                  </div>
                  <div class="price-result-meta">
                    ${it.invoiceNumber ? `<span>فاتورة <span class="num">#${escapeHtml(it.invoiceNumber)}</span></span> •` : ''}
                    <span>${formatDateArabic(it.date)}</span>
                    ${it.purchasesCount > 1 ? `• <span>${it.purchasesCount} عمليات شراء</span>` : ''}
                  </div>
                  ${
                    hasDelta
                      ? `<div class="mt-1">
                          <span class="badge ${deltaCls}">
                            ${it.priceChangePct > 0 ? icon('trendingUp') : icon('checkCircle')}
                            السابق ${formatMoney(it.prevPrice, it.currency)} (<span class="num" dir="ltr">${it.priceChangePct > 0 ? '+' : ''}${it.priceChangePct}%</span>)
                          </span>
                        </div>`
                      : ''
                  }
                </button>
              `;
            })
            .join('')}
        </div>`
      : `
        <div class="card empty-state">
          ${icon('package')}
          <h3>لا توجد أصناف مسجلة بعد</h3>
          <p>ستظهر هنا جميع الأصناف المشتراة من هذا المورد مع آخر سعر شراء ووحدة الشراء تلقائياً.</p>
        </div>
      `;

  const html = `
    <div class="stack view-enter">
      <div class="row-between">
        <button type="button" class="btn btn-secondary btn-sm" id="btn-sup-back">
          ${icon('arrowRight')} الموردين
        </button>
        <button type="button" class="btn btn-soft btn-sm" id="btn-sup-new-inv">
          ${icon('plus')} فاتورة جديدة
        </button>
      </div>

      <!-- Supplier Hero Summary -->
      <section class="supplier-hero ${statusCls}">
        <div class="row" style="align-items:flex-start;">
          <div class="supplier-hero-icon ${statusCls}">${icon('store')}</div>
          <div class="flex-1" style="min-width:0;">
            <h2 class="supplier-hero-name">${escapeHtml(supplier.name)}</h2>
            <div class="supplier-hero-sub">
              <span>${formatInvoicesCount(supplier.invoiceCount)}</span>
              ${supplier.latestDate ? `• <span>آخر تعامل: ${formatDateArabic(supplier.latestDate)}</span>` : ''}
              ${supplier.phone ? `• <span class="num" dir="ltr">${escapeHtml(supplier.phone)}</span>` : ''}
            </div>
          </div>
        </div>

        <div class="supplier-hero-total-row">
          <div>
            <div class="text-xs" style="opacity:0.8;">إجمالي قيمة الفواتير (${defaultCur})</div>
            <div class="supplier-hero-total ${statusCls}">${formatMoney(supplier.totalSpend, defaultCur)}</div>
          </div>
          ${
            hasUnresolved
              ? `<span class="badge badge-${statusCls}">${icon(supplier.hasDanger ? 'alertOctagon' : 'trendingUp')} <span class="num">${supplier.unresolvedAlerts.length}</span> تنبيه غير معالج</span>`
              : `<span class="badge badge-ok">${icon('checkCircle')} ${hasResolvedInvoices ? 'تمت التسوية' : 'جميع الفواتير سليمة'}</span>`
          }
        </div>

        ${
          hasUnresolved
            ? `
          <div class="form-grid-2 mt-3">
            <button type="button" class="btn btn-whatsapp" id="btn-sup-whatsapp">
              ${icon('whatsapp')} مشاركة الفرق عبر واتساب
            </button>
            <button type="button" class="btn btn-primary" id="btn-sup-resolve">
              ${icon('checkDouble')} تمت المعالجة / التسوية
            </button>
          </div>`
            : hasAnyHistoricalAlert && hasResolvedInvoices
              ? `
          <div class="row-between mt-3" style="padding-top:10px;border-top:1px solid var(--border);">
            <span class="text-xs fw-semi" style="color:var(--ok);">تمت تسوية جميع تنبيهات هذا المورد وإخفاؤها من الجرس.</span>
            <button type="button" class="link-btn" id="btn-sup-reopen">إعادة فتح</button>
          </div>`
              : ''
        }
      </section>

      <!-- Tabs: الفواتير / أصناف المورد -->
      <div class="segmented segmented-2" role="tablist" aria-label="تفاصيل المورد">
        <button type="button" class="seg-btn ${activeTab === 'invoices' ? 'active' : ''}" data-sup-tab="invoices" role="tab">
          ${icon('fileText')} الفواتير (<span class="num">${supplier.invoiceCount}</span>)
        </button>
        <button type="button" class="seg-btn ${activeTab === 'items' ? 'active' : ''}" data-sup-tab="items" role="tab">
          ${icon('package')} أصناف المورد (<span class="num">${supplier.items.length}</span>)
        </button>
      </div>

      ${activeTab === 'invoices' ? invoicesHtml : itemsHtml}
    </div>
  `;

  return {
    html,
    bind(root) {
      root.querySelector('#btn-sup-back')?.addEventListener('click', () => onBack?.());
      root.querySelector('#btn-sup-new-inv')?.addEventListener('click', () => onAddInvoiceForSupplier?.(supplier.name));
      root.querySelector('#btn-sup-add-inv')?.addEventListener('click', () => onAddInvoiceForSupplier?.(supplier.name));
      root.querySelector('#btn-sup-whatsapp')?.addEventListener('click', () => {
        openSupplierDisputeModal(supplier, settings);
      });
      root.querySelector('#btn-sup-resolve')?.addEventListener('click', () => {
        onResolveSupplier?.(supplier.key, supplier.name);
      });
      root.querySelector('#btn-sup-reopen')?.addEventListener('click', () => {
        onReopenSupplier?.(supplier.key, supplier.name);
      });
      root.querySelectorAll('[data-sup-tab]').forEach((btn) => {
        btn.addEventListener('click', () => onChangeTab?.(btn.dataset.supTab));
      });
      root.querySelectorAll('[data-open-invoice]').forEach((el) => {
        el.addEventListener('click', () => onOpenInvoice?.(el.dataset.openInvoice));
      });
    },
  };
}
