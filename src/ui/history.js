// History / Ledger View — Ultra-fast Arabic-normalized search, filter chips, sort, & CSV export
import { icon } from '../core/icons.js';
import { escapeHtml, exportInvoicesCSV, normalizeArabic } from '../core/utils.js';
import { renderInvoiceRow } from './home.js';
import { showToast } from './modals.js';

export function renderHistoryView({ invoices, initialFilter = 'all', onOpenInvoice, onNavigate }) {
  let query = '';
  let filter = initialFilter;
  let sortBy = 'date_desc';

  function getFiltered() {
    const nq = normalizeArabic(query);
    const list = invoices.filter((inv) => {
      if (filter === 'discrepancy' && inv.audit?.status !== 'discrepancy') return false;
      if (filter === 'warning' && inv.audit?.status !== 'warning') return false;
      if (filter === 'verified' && inv.audit?.status !== 'verified') return false;
      if (nq) {
        const hay = normalizeArabic(
          `${inv.supplierName} ${inv.invoiceNumber} ${inv.notes} ${(inv.items || []).map((i) => i.name).join(' ')}`
        );
        if (!hay.includes(nq)) return false;
      }
      return true;
    });

    return list.sort((a, b) => {
      if (sortBy === 'date_asc') return String(a.date || '').localeCompare(String(b.date || ''));
      if (sortBy === 'amount_desc') return (b.statedTotal || 0) - (a.statedTotal || 0);
      if (sortBy === 'diff_desc') return Math.abs(b.audit?.totalDiff || 0) - Math.abs(a.audit?.totalDiff || 0);
      return String(b.date || '').localeCompare(String(a.date || '')) || (b.updatedAt || 0) - (a.updatedAt || 0);
    });
  }

  function renderListOnly(root) {
    const filtered = getFiltered();
    const listEl = root.querySelector('#history-list');
    const countEl = root.querySelector('#history-count');
    if (countEl) countEl.textContent = String(filtered.length);
    if (!listEl) return;
    if (filtered.length === 0) {
      listEl.innerHTML = `
        <div class="card empty-state">
          ${icon('search')}
          <h3>لا توجد نتائج مطابقة</h3>
          <p>جرّب تعديل كلمة البحث أو اختيار فلتر آخر لعرض الفواتير.</p>
        </div>
      `;
      return;
    }
    listEl.innerHTML = `<div class="invoice-list">${filtered.map(renderInvoiceRow).join('')}</div>`;
    listEl.querySelectorAll('[data-open-invoice]').forEach((el) => {
      el.addEventListener('click', () => onOpenInvoice(el.dataset.openInvoice));
    });
  }

  const cAll = invoices.length;
  const cDisc = invoices.filter((i) => i.audit?.status === 'discrepancy').length;
  const cWarn = invoices.filter((i) => i.audit?.status === 'warning').length;
  const cOk = invoices.filter((i) => i.audit?.status === 'verified').length;

  const html = `
    <div class="stack view-enter">
      <div class="row-between">
        <div>
          <h2 class="section-title" style="font-size:1.08rem;">سجل الفواتير (<span class="num" id="history-count">${cAll}</span>)</h2>
          <p class="text-xs text-muted" style="margin:2px 0 0;">بحث عربي ذكي فوري في الذاكرة المحلية</p>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-export-csv">
          ${icon('download')} تصدير Excel
        </button>
      </div>

      <div class="row">
        <div class="search-box flex-1">
          ${icon('search')}
          <input type="search" id="history-search" class="input" placeholder="ابحث بالمورد، رقم الفاتورة، أو اسم الصنف..." value="${escapeHtml(query)}" />
        </div>
        <select id="history-sort" class="select" style="width:auto;min-width:128px;background:var(--surface);" aria-label="ترتيب">
          <option value="date_desc">الأحدث أولاً</option>
          <option value="date_asc">الأقدم أولاً</option>
          <option value="diff_desc">الأعلى فرقاً</option>
          <option value="amount_desc">الأعلى قيمة</option>
        </select>
      </div>

      <div class="chip-row" role="tablist" aria-label="تصفية الحالة">
        <button type="button" class="chip ${filter === 'all' ? 'active' : ''}" data-filter="all">الكل (<span class="num">${cAll}</span>)</button>
        <button type="button" class="chip ${filter === 'discrepancy' ? 'active' : ''}" data-filter="discrepancy">فروقات (<span class="num">${cDisc}</span>)</button>
        <button type="button" class="chip ${filter === 'warning' ? 'active' : ''}" data-filter="warning">تحتاج مراجعة (<span class="num">${cWarn}</span>)</button>
        <button type="button" class="chip ${filter === 'verified' ? 'active' : ''}" data-filter="verified">مطابقة (<span class="num">${cOk}</span>)</button>
      </div>

      <div id="history-list"></div>
    </div>
  `;

  return {
    html,
    bind(root) {
      renderListOnly(root);
      root.querySelector('#history-search')?.addEventListener('input', (e) => {
        query = e.target.value;
        renderListOnly(root);
      });
      root.querySelector('#history-sort')?.addEventListener('change', (e) => {
        sortBy = e.target.value;
        renderListOnly(root);
      });
      root.querySelectorAll('[data-filter]').forEach((chip) => {
        chip.addEventListener('click', () => {
          filter = chip.dataset.filter;
          root.querySelectorAll('[data-filter]').forEach((c) => c.classList.toggle('active', c === chip));
          renderListOnly(root);
        });
      });
      root.querySelector('#btn-export-csv')?.addEventListener('click', () => {
        const list = getFiltered();
        if (!list.length) {
          showToast('لا توجد فواتير للتصدير', 'warn');
          return;
        }
        exportInvoicesCSV(list);
        showToast('تم تحميل ملف CSV متوافق مع Excel العربي', 'ok');
      });
    },
  };
}
