// Shared visual-only in-invoice item search (expandable magnifying glass)
// Strict accounting invariant: NEVER mutates items arrays, ordering, totals, save payloads, print output, or Excel exports.
import { icon } from './icons.js';
import { escapeHtml, normalizeArabic } from './utils.js';

export const INVOICE_SEARCH_PLACEHOLDER = 'ابحث عن صنف داخل الفاتورة...';
export const INVOICE_SEARCH_EMPTY_TEXT = 'لا يوجد صنف مطابق داخل هذه الفاتورة';

/**
 * Flexible Arabic normalization for in-invoice item search:
 * ignores hamzas (أإآٱ -> ا, ؤ -> و, ئ -> ي), unifies ة/ه and ى/ي, removes diacritics/tatweel, converts Arabic digits.
 */
export function normalizeInvoiceSearchQuery(raw) {
  return normalizeArabic(raw || '');
}

/**
 * Returns true if an item matches the search query (all normalized tokens match item name or unit).
 */
export function matchesInvoiceItemSearch(item, query) {
  const normQ = normalizeInvoiceSearchQuery(query);
  if (!normQ) return true;
  const hay = normalizeInvoiceSearchQuery(`${item?.name || ''} ${item?.unit || ''}`);
  if (!hay) return false;
  const tokens = normQ.split(/\s+/).filter(Boolean);
  return tokens.every((tok) => hay.includes(tok));
}

/**
 * Pure helper computing matched original indices without mutating `items`.
 */
export function filterInvoiceItemIndices(items = [], query = '') {
  const list = Array.isArray(items) ? items : [];
  const normQ = normalizeInvoiceSearchQuery(query);
  const matchedIndices = [];
  for (let i = 0; i < list.length; i++) {
    if (!normQ || matchesInvoiceItemSearch(list[i], normQ)) {
      matchedIndices.push(i);
    }
  }
  return {
    hasQuery: Boolean(normQ),
    matchedIndices,
    matchedCount: matchedIndices.length,
    totalCount: list.length,
  };
}

/**
 * Arabic counter label shown beside the active search input, e.g. "2 من 35 صنفاً".
 */
export function formatInvoiceSearchCount(matchedCount, totalCount) {
  const m = Math.max(0, Number(matchedCount) || 0);
  const t = Math.max(0, Number(totalCount) || 0);
  const unitWord = t === 1 ? 'صنف' : t === 2 ? 'صنفين' : t >= 3 && t <= 10 ? 'أصناف' : 'صنفاً';
  return `${m} من ${t} ${unitWord}`;
}

export function renderInvoiceSearchToggleHtml({
  id,
  open = false,
  hasQuery = false,
  visible = true,
  label = 'بحث عن صنف داخل الفاتورة',
}) {
  return `
    <button
      type="button"
      class="inv-search-toggle${open ? ' is-open' : ''}${hasQuery ? ' is-filtered' : ''}"
      id="${escapeHtml(id)}"
      aria-label="${escapeHtml(label)}"
      aria-expanded="${open ? 'true' : 'false'}"
      title="${escapeHtml(label)}"
      style="${visible ? '' : 'display:none;'}"
    >
      ${icon('search')}
    </button>
  `;
}

export function renderInvoiceSearchBarHtml({
  idPrefix,
  open = false,
  query = '',
  countText = '',
  placeholder = INVOICE_SEARCH_PLACEHOLDER,
}) {
  return `
    <div class="inv-search-bar${open ? ' is-open' : ''}" id="${escapeHtml(idPrefix)}-bar" style="${open ? '' : 'display:none;'}">
      <span class="inv-search-bar-icon" aria-hidden="true">${icon('search')}</span>
      <input
        type="search"
        dir="rtl"
        class="inv-search-input"
        id="${escapeHtml(idPrefix)}-input"
        value="${escapeHtml(query || '')}"
        placeholder="${escapeHtml(placeholder)}"
        autocomplete="off"
        autocorrect="off"
        autocapitalize="off"
        spellcheck="false"
        enterkeyhint="search"
      />
      <span class="inv-search-count num" id="${escapeHtml(idPrefix)}-count" aria-live="polite" style="${countText ? '' : 'display:none;'}">${escapeHtml(countText)}</span>
      <button
        type="button"
        class="inv-search-clear"
        id="${escapeHtml(idPrefix)}-clear"
        aria-label="مسح البحث وإغلاق"
        title="مسح البحث وإغلاق"
      >
        ${icon('close')}
      </button>
    </div>
  `;
}

/**
 * Applies strictly visual row hiding/showing inside an invoice table body.
 * Never alters item arrays, item order, totals, or save/print/Excel data.
 */
export function applyInvoiceTableSearch({
  items = [],
  query = '',
  getRowElements,
  countEl = null,
  emptyRowEl = null,
  toggleBtn = null,
}) {
  const { hasQuery, matchedIndices, matchedCount, totalCount } = filterInvoiceItemIndices(items, query);
  const matchedSet = new Set(matchedIndices);

  if (typeof getRowElements === 'function') {
    for (let i = 0; i < totalCount; i++) {
      const show = !hasQuery || matchedSet.has(i);
      const els = getRowElements(i) || [];
      for (const el of els) {
        if (!el) continue;
        el.style.display = show ? '' : 'none';
        el.classList?.toggle('is-search-hidden', !show);
      }
    }
  }

  if (toggleBtn) {
    toggleBtn.style.display = totalCount >= 1 ? '' : 'none';
    toggleBtn.classList?.toggle('is-filtered', hasQuery);
  }

  if (countEl) {
    if (hasQuery) {
      countEl.textContent = formatInvoiceSearchCount(matchedCount, totalCount);
      countEl.style.display = '';
    } else {
      countEl.textContent = '';
      countEl.style.display = 'none';
    }
  }

  if (emptyRowEl) {
    emptyRowEl.style.display = hasQuery && matchedCount === 0 ? '' : 'none';
  }

  return { hasQuery, matchedCount, totalCount };
}

/**
 * Attaches expandable search controls inside any invoice screen or modal.
 * Returns a `sync()` helper to re-apply visual filtering after item count changes without losing focus.
 */
export function bindInvoiceSearch({
  root,
  idPrefix,
  getItems,
  getRowElements,
  tbodyEl = null,
  colSpan = 5,
  getState,
  setState,
}) {
  if (!root) return { sync: () => {} };
  const toggleBtn = root.querySelector(`#${idPrefix}-toggle`);
  const barEl = root.querySelector(`#${idPrefix}-bar`);
  const inputEl = root.querySelector(`#${idPrefix}-input`);
  const countEl = root.querySelector(`#${idPrefix}-count`);
  const clearBtn = root.querySelector(`#${idPrefix}-clear`);

  let emptyRowEl = tbodyEl?.querySelector('.inv-search-empty-row') || null;
  if (tbodyEl && !emptyRowEl) {
    if (tbodyEl.tagName === 'TBODY') {
      emptyRowEl = document.createElement('tr');
      emptyRowEl.className = 'inv-search-empty-row';
      emptyRowEl.style.display = 'none';
      emptyRowEl.innerHTML = `<td colspan="${colSpan}">${escapeHtml(INVOICE_SEARCH_EMPTY_TEXT)}</td>`;
    } else {
      emptyRowEl = document.createElement('div');
      emptyRowEl.className = 'inv-search-empty-row inv-search-empty-card';
      emptyRowEl.style.display = 'none';
      emptyRowEl.textContent = INVOICE_SEARCH_EMPTY_TEXT;
    }
    tbodyEl.appendChild(emptyRowEl);
  }

  const sync = () => {
    const items = typeof getItems === 'function' ? getItems() : [];
    const st = typeof getState === 'function' ? getState() : { open: false, query: '' };
    const hasQuery = Boolean(normalizeInvoiceSearchQuery(st.query));
    if (barEl) {
      barEl.style.display = st.open ? '' : 'none';
      barEl.classList?.toggle('is-open', Boolean(st.open));
    }
    if (toggleBtn) {
      toggleBtn.classList?.toggle('is-open', Boolean(st.open));
      toggleBtn.setAttribute('aria-expanded', st.open ? 'true' : 'false');
    }
    return applyInvoiceTableSearch({
      items,
      query: st.query,
      getRowElements,
      countEl,
      emptyRowEl,
      toggleBtn,
    });
  };

  const clearAndClose = () => {
    if (typeof setState === 'function') setState({ open: false, query: '' });
    if (inputEl) inputEl.value = '';
    sync();
  };

  toggleBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const st = typeof getState === 'function' ? getState() : { open: false, query: '' };
    const hasQuery = Boolean(normalizeInvoiceSearchQuery(st.query));
    if (st.open && !hasQuery) {
      clearAndClose();
      return;
    }
    if (typeof setState === 'function') setState({ open: true, query: st.query || '' });
    sync();
    setTimeout(() => {
      inputEl?.focus?.();
      try {
        const len = String(inputEl?.value || '').length;
        inputEl?.setSelectionRange?.(len, len);
      } catch {
        // ignore selection errors on search inputs
      }
    }, 10);
  });

  inputEl?.addEventListener('input', () => {
    if (typeof setState === 'function') setState({ open: true, query: inputEl.value });
    sync();
  });

  inputEl?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      clearAndClose();
    } else if (e.key === 'Enter' || e.keyCode === 13) {
      // Prevent jumping out or submitting anything when pressing Search/Enter on mobile keyboard
      e.preventDefault();
      inputEl.blur?.();
    }
  });

  clearBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    clearAndClose();
  });

  sync();
  return { sync, clearAndClose };
}
