// History / Ledger View — Paginated (last 30 invoices first) Arabic-normalized search, filter chips, sort, & CSV export
import { ARCHIVE_PAGE_SIZE, getArchiveState, getInvoicesSync, loadAllInvoicesBackground, retryArchiveLoad } from '../core/db.js';
import { icon } from '../core/icons.js';
import { escapeHtml, exportInvoicesCSV, normalizeArabic } from '../core/utils.js';
import { renderInvoiceRow } from './home.js';
import { showToast } from './modals.js';

// حالة السجل محفوظة على مستوى الوحدة لتبقى البحث/الفرز/الفلتر/حد العرض
// بعد تبديل التبويبات والعودة (المرحلة 4). initialFilter يُمرَّر فقط عند
// تنقّل صريح بفلتر (مثلاً من التنبيهات) فيتجاوز الحالة المحفوظة مرة واحدة.
const historyViewState = { query: '', filter: 'all', sortBy: 'date_desc', visibleLimit: ARCHIVE_PAGE_SIZE };

export function getHistoryViewState() {
  return { ...historyViewState };
}

export function renderHistoryView({ invoices: initialInvoices, initialFilter = null, onOpenInvoice }) {
  let invoices = Array.isArray(initialInvoices) ? initialInvoices : getInvoicesSync();
  if (initialFilter) {
    historyViewState.filter = initialFilter;
    historyViewState.visibleLimit = ARCHIVE_PAGE_SIZE;
  }
  let { query, filter, sortBy, visibleLimit } = historyViewState;
  const persistState = () => {
    historyViewState.query = query;
    historyViewState.filter = filter;
    historyViewState.sortBy = sortBy;
    historyViewState.visibleLimit = visibleLimit;
  };
  let loadingMore = false;

  function syncLatestInvoices() {
    invoices = getInvoicesSync();
  }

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

  function updateChips(root) {
    const cAll = invoices.length;
    const cDisc = invoices.filter((i) => i.audit?.status === 'discrepancy').length;
    const cWarn = invoices.filter((i) => i.audit?.status === 'warning').length;
    const cOk = invoices.filter((i) => i.audit?.status === 'verified').length;
    const setChip = (f, val) => {
      const el = root.querySelector(`[data-filter="${f}"] .num`);
      if (el) el.textContent = String(val);
    };
    setChip('all', cAll);
    setChip('discrepancy', cDisc);
    setChip('warning', cWarn);
    setChip('verified', cOk);
  }

  function renderListOnly(root) {
    const archive = getArchiveState();
    const filtered = getFiltered();
    const visible = filtered.slice(0, visibleLimit);
    const remainingFiltered = Math.max(0, filtered.length - visible.length);
    const remainingDb = archive.hasMore ? Math.max(0, archive.totalCount - archive.loadedCount) : 0;
    const totalRemaining = remainingFiltered + remainingDb;

    const listEl = root.querySelector('#history-list');
    const countEl = root.querySelector('#history-count');
    if (countEl) {
      countEl.textContent = archive.hasMore && !query && filter === 'all'
        ? `${filtered.length} / ${archive.totalCount}`
        : String(filtered.length);
    }
    if (!listEl) return;

    if (visible.length === 0) {
      listEl.innerHTML = `
        <div class="card empty-state">
          ${icon('search')}
          <h3>لا توجد نتائج مطابقة</h3>
          <p>جرّب تعديل كلمة البحث أو اختيار فلتر آخر لعرض الفواتير.</p>
        </div>
      `;
      return;
    }

    const loadMoreHtml =
      totalRemaining > 0
        ? `
        <button type="button" class="btn btn-secondary btn-block mt-2" id="btn-history-load-more" ${loadingMore ? 'disabled' : ''}>
          ${loadingMore ? '<span class="spinner"></span> جاري تحميل المزيد...' : `${icon('list')} عرض ${Math.min(ARCHIVE_PAGE_SIZE, totalRemaining)} فاتورة إضافية (متبقي <span class="num">${totalRemaining}</span>)`}
        </button>`
        : '';

    listEl.innerHTML = `<div class="invoice-list">${visible.map(renderInvoiceRow).join('')}</div>${loadMoreHtml}`;
    listEl.querySelectorAll('[data-open-invoice]').forEach((el) => {
      el.addEventListener('click', () => onOpenInvoice(el.dataset.openInvoice));
    });
    listEl.querySelector('#btn-history-load-more')?.addEventListener('click', async () => {
      visibleLimit += ARCHIVE_PAGE_SIZE;
      persistState();
      if (getArchiveState().hasMore) {
        loadingMore = true;
        renderListOnly(root);
        await loadAllInvoicesBackground();
        syncLatestInvoices();
        loadingMore = false;
        updateChips(root);
      }
      renderListOnly(root);
    });
  }

  async function ensureFullLoadedForSearch(root) {
    if (!getArchiveState().hasMore) return;
    await loadAllInvoicesBackground();
    syncLatestInvoices();
    updateChips(root);
    renderListOnly(root);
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
          <p class="text-xs text-muted" style="margin:2px 0 0;">تحميل فوري بنظام الصفحات (آخر ${ARCHIVE_PAGE_SIZE} فاتورة أولاً)</p>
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
          <option value="date_desc" ${sortBy === 'date_desc' ? 'selected' : ''}>الأحدث أولاً</option>
          <option value="date_asc" ${sortBy === 'date_asc' ? 'selected' : ''}>الأقدم أولاً</option>
          <option value="diff_desc" ${sortBy === 'diff_desc' ? 'selected' : ''}>الأعلى فرقاً</option>
          <option value="amount_desc" ${sortBy === 'amount_desc' ? 'selected' : ''}>الأعلى قيمة</option>
        </select>
      </div>

      <div class="chip-row" role="tablist" aria-label="تصفية الحالة">
        <button type="button" class="chip ${filter === 'all' ? 'active' : ''}" data-filter="all" aria-pressed="${filter === 'all'}">الكل (<span class="num">${cAll}</span>)</button>
        <button type="button" class="chip ${filter === 'discrepancy' ? 'active' : ''}" data-filter="discrepancy" aria-pressed="${filter === 'discrepancy'}">فروقات (<span class="num">${cDisc}</span>)</button>
        <button type="button" class="chip ${filter === 'warning' ? 'active' : ''}" data-filter="warning" aria-pressed="${filter === 'warning'}">تحتاج مراجعة (<span class="num">${cWarn}</span>)</button>
        <button type="button" class="chip ${filter === 'verified' ? 'active' : ''}" data-filter="verified" aria-pressed="${filter === 'verified'}">مطابقة (<span class="num">${cOk}</span>)</button>
      </div>

      ${getArchiveState().partial ? `<div class="alert-item warn">${icon('alertTriangle')}<div style="flex:1;"><div class="alert-title">تم تحميل جزء من الأرشيف فقط</div><div class="alert-desc">تعذر تحميل كامل الفواتير. المعروض حالياً جزء منها.</div></div><button type="button" class="btn btn-secondary btn-sm" id="btn-retry-archive">إعادة المحاولة</button></div>` : ''}
      <div id="history-list"></div>
    </div>
  `;

  return {
    html,
    bind(root) {
      renderListOnly(root);
      root.querySelector('#btn-retry-archive')?.addEventListener('click', async (e) => {
        e.currentTarget.disabled = true;
        e.currentTarget.textContent = 'جاري إعادة المحاولة...';
        await retryArchiveLoad();
        syncLatestInvoices();
        updateChips(root);
        renderListOnly(root);
        if (getArchiveState().partial) {
          showToast('ما زال تحميل الأرشيف جزئياً — أعد المحاولة لاحقاً', 'danger');
        } else {
          showToast('تم تحميل كامل أرشيف الفواتير', 'ok');
          e.currentTarget.closest('.alert-item')?.remove();
        }
      });
      root.querySelector('#history-search')?.addEventListener('input', (e) => {
        query = e.target.value;
        visibleLimit = ARCHIVE_PAGE_SIZE;
        persistState();
        renderListOnly(root);
        if (query.trim()) ensureFullLoadedForSearch(root);
      });
      root.querySelector('#history-sort')?.addEventListener('change', (e) => {
        sortBy = e.target.value;
        persistState();
        renderListOnly(root);
        if (sortBy !== 'date_desc') ensureFullLoadedForSearch(root);
      });
      root.querySelectorAll('[data-filter]').forEach((chip) => {
        chip.addEventListener('click', () => {
          filter = chip.dataset.filter;
          visibleLimit = ARCHIVE_PAGE_SIZE;
          persistState();
          root.querySelectorAll('[data-filter]').forEach((c) => {
            c.classList.toggle('active', c === chip);
            c.setAttribute('aria-pressed', String(c === chip));
          });
          renderListOnly(root);
          if (filter !== 'all') ensureFullLoadedForSearch(root);
        });
      });
      root.querySelector('#btn-export-csv')?.addEventListener('click', async () => {
        if (getArchiveState().hasMore) {
          await loadAllInvoicesBackground();
          syncLatestInvoices();
        }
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
