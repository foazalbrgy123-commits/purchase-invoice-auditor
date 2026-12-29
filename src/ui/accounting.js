// Accounting Module UI («المحاسبة والصناديق والتصنيفات والسندات والديون»)
// Upgraded workflow inspired by Smart Accountant Pro inside our clean Royal Blue & Orange Fintech theme:
// - 3x3 Quick Action Grid (سند جديد، حوالة جديدة، كشف حساب، الكاشير، قيود يومية، سجل السندات، فاتورة جديدة، صرف عملات، بحث سريع)
// - 2-Column Custom Account Categories Grid with per-currency red/green totals
// - Group Detail Screen with period tabs (يومي/شهري/سنوي/الكل), sort, currency filter, date steppers,
//   phone call button, credit limit warning, tx count badge, quick (+/WA/edit) actions & sticky bottom summary bar!
import {
  ACCOUNT_TYPES,
  DEFAULT_ACCOUNT_GROUPS,
  ENTRY_TYPES,
  PAYMENT_METHODS,
  SYSTEM_ACCOUNT_IDS,
  buildAccountStatement,
  buildCompoundJournalEntry,
  buildEffectiveLedger,
  buildExchangeEntryPair,
  buildGroupCsv,
  buildGroupSummary,
  buildPaymentEntry,
  buildReceiptEntry,
  buildRemittanceEntry,
  buildSimpleJournalEntry,
  buildStatementCsv,
  buildStatementWhatsAppText,
  buildVoucherWhatsAppText,
  computeAccountingOverview,
  computeDashboardGroups,
  computePeriodDateRange,
  getAccountBalancesList,
  getCurrencyList,
  getEffectiveAccountGroups,
  getUnclassifiedInvoices,
  isBoxAccount,
  makeVoucherRef,
  resolveAccountGroupId,
  shiftDateRange,
  validateAccountForSave,
  validateJournalEntry,
} from '../core/accounting.js';
import {
  deleteAccount,
  deleteAccountGroup,
  deleteJournalEntry,
  getAccountGroups,
  getAccountsSync,
  getJournalEntriesSync,
  getNextAccountingSeq,
  saveAccount,
  saveAccountGroup,
  saveJournalEntriesBulk,
  saveJournalEntry,
} from '../core/db.js';
import { icon } from '../core/icons.js';
import {
  CURRENCIES,
  copyToClipboard,
  downloadFile,
  escapeHtml,
  formatDateArabic,
  formatMoney,
  formatMoneyPlain,
  normalizeArabic,
  roundMoney,
  todayISO,
  toNumber,
} from '../core/utils.js';
import { closeModal, openModal, showToast } from './modals.js';

function cleanPhoneForWa(phone) {
  return String(phone || '').replace(/[^\d]/g, '');
}

function openWhatsAppText(text, phone = '') {
  const digits = cleanPhoneForWa(phone);
  const encoded = encodeURIComponent(text);
  const url = digits ? `https://wa.me/${digits}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
  window.open(url, '_blank', 'noopener,noreferrer');
}

function printStatementSheet(statement, account, settings = {}) {
  const cur = statement.currency || 'YER';
  const rowsHtml = (statement.rows || [])
    .map(
      (r) => `
      <tr>
        <td>${escapeHtml(r.date)}</td>
        <td>${escapeHtml(r.refNumber || '')}</td>
        <td>${escapeHtml(r.typeLabel)} — ${escapeHtml(r.memo || '')}</td>
        <td class="num">${r.debit > 0 ? escapeHtml(formatMoneyPlain(r.debit, cur)) : '—'}</td>
        <td class="num">${r.credit > 0 ? escapeHtml(formatMoneyPlain(r.credit, cur)) : '—'}</td>
        <td class="num">${escapeHtml(formatMoneyPlain(r.runningAmount, cur))} (${escapeHtml(r.runningLabel)})</td>
      </tr>`
    )
    .join('');

  const html = `<!doctype html>
  <html lang="ar" dir="rtl">
  <head>
    <meta charset="utf-8" />
    <title>كشف حساب - ${escapeHtml(account?.name || statement.accountName)}</title>
    <style>
      body { font-family: 'IBM Plex Sans Arabic', Tahoma, Arial, sans-serif; color: #0f172a; margin: 20px; }
      h1 { font-size: 18px; margin: 0 0 4px; color: #13367a; }
      .meta { font-size: 12px; color: #475569; margin-bottom: 14px; }
      table { width: 100%; border-collapse: collapse; font-size: 12px; }
      th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: right; }
      th { background: #eff1f5; font-weight: 700; }
      .num { direction: ltr; text-align: left; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .summary { display: flex; gap: 14px; flex-wrap: wrap; margin-top: 14px; font-size: 13px; }
      .summary div { border: 1px solid #cbd5e1; padding: 8px 12px; border-radius: 6px; }
      @media print { body { margin: 8px; } }
    </style>
  </head>
  <body>
    <h1>كشف حساب: ${escapeHtml(account?.name || statement.accountName)}</h1>
    <div class="meta">
      ${escapeHtml(settings.storeName || 'تموينات التعاون')} • العملة: ${escapeHtml(CURRENCIES[cur]?.name || cur)} (${escapeHtml(cur)})
      ${statement.fromDate || statement.toDate ? ` • الفترة: ${escapeHtml(statement.fromDate || 'البداية')} إلى ${escapeHtml(statement.toDate || todayISO())}` : ''}
    </div>
    <table>
      <thead>
        <tr>
          <th>التاريخ</th>
          <th>المرجع</th>
          <th>البيان</th>
          <th>مدين</th>
          <th>دائن</th>
          <th>الرصيد</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>${escapeHtml(statement.fromDate || '—')}</td>
          <td>OP</td>
          <td>رصيد افتتاحي / سابق</td>
          <td class="num">${statement.opening.side === 'debit' ? escapeHtml(formatMoneyPlain(statement.opening.amount, cur)) : '—'}</td>
          <td class="num">${statement.opening.side === 'credit' ? escapeHtml(formatMoneyPlain(statement.opening.amount, cur)) : '—'}</td>
          <td class="num">${escapeHtml(formatMoneyPlain(statement.opening.amount, cur))} (${escapeHtml(statement.opening.shortLabel)})</td>
        </tr>
        ${rowsHtml || '<tr><td colspan="6" style="text-align:center;">لا توجد حركات في هذه الفترة</td></tr>'}
      </tbody>
    </table>
    <div class="summary">
      <div>إجمالي المدين: <strong class="num">${escapeHtml(formatMoneyPlain(statement.periodDebit, cur))}</strong></div>
      <div>إجمالي الدائن: <strong class="num">${escapeHtml(formatMoneyPlain(statement.periodCredit, cur))}</strong></div>
      <div>الرصيد النهائي: <strong class="num">${escapeHtml(formatMoneyPlain(statement.closing.amount, cur))}</strong> (${escapeHtml(statement.closing.detailLabel)})</div>
    </div>
  </body>
  </html>`;

  const w = window.open('', '_blank', 'width=860,height=700');
  if (w) {
    w.document.open();
    w.document.write(html);
    w.document.close();
    setTimeout(() => {
      try {
        w.focus();
        w.print();
      } catch {
        // ignore
      }
    }, 250);
  } else {
    showToast('اسمح بفتح النوافذ للطباعة أو صدّر CSV / واتساب', 'warn', 3600);
  }
}

function balanceToneClass(accountType, side) {
  if (side === 'zero') return 'neutral';
  if (accountType === 'customer') return side === 'debit' ? 'danger' : 'ok';
  if (accountType === 'supplier') return side === 'credit' ? 'ok' : 'danger';
  if (accountType === 'cash' || accountType === 'bank') return side === 'debit' ? 'ok' : 'danger';
  return side === 'debit' ? 'danger' : 'ok';
}

function renderAccountBalancePills(acc, { hideZero = false } = {}) {
  const list = (acc.balances || []).filter((b) => !hideZero || b.amount >= 0.005);
  if (!list.length) {
    return `<span class="acc-bal-pill neutral">متزن (0)</span>`;
  }
  return list
    .map((b) => {
      const tone = balanceToneClass(acc.type, b.side);
      return `<span class="acc-bal-pill ${tone}">${formatMoney(b.amount, b.currency)} <small>${escapeHtml(b.shortLabel)}</small></span>`;
    })
    .join('');
}

function buildGroupedAccountOptions(accounts = [], { selectedId = '', filterTypes = null, excludeIds = [] } = {}) {
  const excl = new Set(excludeIds);
  const groupOrder = ['customer', 'supplier', 'cash', 'bank', 'expense', 'revenue', 'equity', 'other'];
  const groups = new Map();
  for (const t of groupOrder) groups.set(t, []);

  for (const acc of accounts) {
    if (excl.has(acc.id)) continue;
    if (filterTypes && !filterTypes.includes(acc.type)) continue;
    if (!groups.has(acc.type)) groups.set(acc.type, []);
    groups.get(acc.type).push(acc);
  }

  let html = '';
  for (const [type, list] of groups.entries()) {
    if (!list.length) continue;
    list.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    const label = ACCOUNT_TYPES[type]?.plural || type;
    html += `<optgroup label="${escapeHtml(label)}">`;
    for (const acc of list) {
      html += `<option value="${escapeHtml(acc.id)}" ${acc.id === selectedId ? 'selected' : ''}>${escapeHtml(acc.name)}</option>`;
    }
    html += `</optgroup>`;
  }
  return html;
}

async function ensureMaterializedAccount(accountId, ledger) {
  const acc = ledger?.accountsMap?.get(accountId);
  if (!acc || !acc.isVirtual) return acc || null;
  const saved = await saveAccount({
    id: acc.id,
    name: acc.name,
    type: acc.type,
    groupId: acc.groupId || '',
    phone: acc.phone || '',
    notes: acc.notes || '',
    linkedEntityKey: acc.linkedEntityKey || normalizeArabic(acc.name),
    openingBalances: acc.openingBalances || {},
    creditLimit: acc.creditLimit || 0,
    isSystem: false,
  });
  return saved;
}

function getManualEntrySummary(entry, accountsMap) {
  const lines = Array.isArray(entry.lines) ? entry.lines : [];
  const total = roundMoney(
    lines.reduce((s, l) => s + Math.max(0, toNumber(l.debit, 0)), 0),
    2
  );
  const debits = lines.filter((l) => toNumber(l.debit, 0) > 0).map((l) => accountsMap.get(l.accountId)?.name || 'حساب');
  const credits = lines.filter((l) => toNumber(l.credit, 0) > 0).map((l) => accountsMap.get(l.accountId)?.name || 'حساب');
  return {
    total,
    debitsLabel: Array.from(new Set(debits)).join('، '),
    creditsLabel: Array.from(new Set(credits)).join('، '),
  };
}

// ============================================================================
// Modals: Category Group, Account, Vouchers, Remittance, Exchange, Quick Search
// ============================================================================

export function openGroupFormModal({ group = null, onSaved }) {
  const isEdit = Boolean(group);
  const isSys = Boolean(group?.isSystem);
  const toneOpts = [
    ['blue', 'أزرق ملكي'],
    ['orange', 'برتقالي'],
    ['green', 'أخضر'],
    ['red', 'أحمر'],
    ['slate', 'رمادي أنيق'],
  ];
  const iconOpts = [
    ['userPlus', 'عملاء'],
    ['store', 'موردون'],
    ['cash', 'صناديق'],
    ['folder', 'تصنيف'],
    ['shield', 'رئيسي'],
    ['trendingUp', 'مصروفات'],
  ];

  const bodyHtml = `
    <div class="stack-sm">
      <div class="field">
        <label for="grp-f-name">اسم التصنيف / المجموعة *</label>
        <input id="grp-f-name" class="input" placeholder="مثال: زبائن الشهر / الموظفين / ديون تحت المجهر" value="${escapeHtml(group?.name || '')}" />
      </div>
      <div class="form-grid-2">
        <div class="field">
          <label for="grp-f-type">النوع الافتراضي للحسابات داخله</label>
          <select id="grp-f-type" class="select" ${isSys ? 'disabled' : ''}>
            ${Object.values(ACCOUNT_TYPES)
              .map((t) => `<option value="${t.key}" ${(group?.defaultType || 'customer') === t.key ? 'selected' : ''}>${escapeHtml(t.label)}</option>`)
              .join('')}
          </select>
        </div>
        <div class="field">
          <label for="grp-f-tone">اللون</label>
          <select id="grp-f-tone" class="select">
            ${toneOpts
              .map(([k, lbl]) => `<option value="${k}" ${(group?.tone || 'blue') === k ? 'selected' : ''}>${lbl}</option>`)
              .join('')}
          </select>
        </div>
      </div>
      <div class="field">
        <label for="grp-f-icon">الأيقونة</label>
        <select id="grp-f-icon" class="select">
          ${iconOpts
            .map(([k, lbl]) => `<option value="${k}" ${(group?.icon || 'folder') === k ? 'selected' : ''}>${lbl}</option>`)
            .join('')}
        </select>
      </div>
    </div>
  `;

  const footerHtml = `
    <div class="row" style="width:100%;gap:8px;">
      ${
        isEdit && !isSys
          ? `<button type="button" class="btn btn-danger" id="btn-grp-delete" style="flex:0.6;">${icon('trash')} حذف</button>`
          : ''
      }
      <button type="button" class="btn btn-secondary flex-1" data-modal-close>إلغاء</button>
      <button type="button" class="btn btn-primary flex-1" id="btn-grp-save">${icon('check')} ${isEdit ? 'حفظ' : 'إضافة'}</button>
    </div>
  `;

  openModal({
    title: isEdit ? 'تعديل تصنيف' : 'تصنيف / مجموعة جديدة',
    bodyHtml,
    footerHtml,
    stack: true,
    onMount(backdrop) {
      backdrop.querySelector('#btn-grp-save')?.addEventListener('click', async () => {
        const name = backdrop.querySelector('#grp-f-name')?.value?.trim() || '';
        if (!name) {
          showToast('يرجى إدخال اسم التصنيف', 'warn');
          return;
        }
        try {
          const saved = await saveAccountGroup({
            id: group?.id || '',
            name,
            defaultType: isSys ? group.defaultType : backdrop.querySelector('#grp-f-type')?.value || 'customer',
            tone: backdrop.querySelector('#grp-f-tone')?.value || 'blue',
            icon: backdrop.querySelector('#grp-f-icon')?.value || 'folder',
            sortOrder: group?.sortOrder,
            isSystem: isSys,
          });
          closeModal();
          showToast(isEdit ? 'تم تحديث التصنيف' : `تمت إضافة تصنيف "${saved.name}"`, 'ok');
          onSaved?.(saved);
        } catch (err) {
          showToast(err?.message || 'تعذر حفظ التصنيف', 'danger');
        }
      });

      backdrop.querySelector('#btn-grp-delete')?.addEventListener('click', async () => {
        if (!confirm(`حذف التصنيف "${group.name}"؟ (ستنتقل حساباته تلقائياً للتصنيف الافتراضي دون حذف أي بيانات)`)) return;
        try {
          await deleteAccountGroup(group.id);
          closeModal();
          showToast('تم حذف التصنيف بنجاح', 'ok');
          onSaved?.(null, true);
        } catch (err) {
          showToast(err?.message || 'تعذر حذف التصنيف', 'danger');
        }
      });
    },
  });
}

export function openAccountFormModal({
  account = null,
  defaultType = 'customer',
  defaultGroupId = '',
  customGroups = [],
  ledger,
  onSaved,
}) {
  const isEdit = Boolean(account && !account.isVirtual);
  const groups = getEffectiveAccountGroups(customGroups);
  const initialType = account?.type || defaultType;
  const initialGroupId = account
    ? resolveAccountGroupId(account, groups)
    : defaultGroupId || groups.find((g) => g.defaultType === initialType)?.id || 'grp_customers';
  const currencies = getCurrencyList();
  const existingObs = account?.openingBalances || {};

  const bodyHtml = `
    <div class="stack-sm">
      <div class="form-grid-2">
        <div class="field">
          <label for="acc-f-group">التصنيف / المجموعة</label>
          <select id="acc-f-group" class="select">
            ${groups
              .map((g) => `<option value="${escapeHtml(g.id)}" ${g.id === initialGroupId ? 'selected' : ''}>${escapeHtml(g.name)}</option>`)
              .join('')}
          </select>
        </div>
        <div class="field">
          <label for="acc-f-type">نوع الحساب</label>
          <select id="acc-f-type" class="select" ${account?.isSystem ? 'disabled' : ''}>
            ${Object.values(ACCOUNT_TYPES)
              .map(
                (t) =>
                  `<option value="${t.key}" ${t.key === initialType ? 'selected' : ''}>${escapeHtml(t.label)}</option>`
              )
              .join('')}
          </select>
        </div>
      </div>
      <div class="field">
        <label for="acc-f-name">اسم الحساب / الصندوق / العميل / المورد *</label>
        <input id="acc-f-name" class="input" placeholder="مثال: البقالة الشرقية / محفظة جوالي" value="${escapeHtml(account?.name || '')}" />
      </div>
      <div class="form-grid-2">
        <div class="field">
          <label for="acc-f-phone">رقم الهاتف / واتساب</label>
          <input id="acc-f-phone" type="tel" class="input num" dir="ltr" placeholder="9677XXXXXXXX" value="${escapeHtml(account?.phone || '')}" />
        </div>
        <div class="field">
          <label for="acc-f-limit">سقف المديونية (0 = مفتوح)</label>
          <input id="acc-f-limit" type="number" step="any" min="0" inputmode="decimal" class="input num" placeholder="0" value="${Number(account?.creditLimit) > 0 ? escapeHtml(account.creditLimit) : ''}" />
        </div>
      </div>
      <div class="field">
        <label for="acc-f-notes">ملاحظات</label>
        <input id="acc-f-notes" class="input" placeholder="تفاصيل إضافية اختيارية" value="${escapeHtml(account?.notes || '')}" />
      </div>
      <div class="acc-opening-box">
        <div class="text-sm fw-bold mb-1">الأرصدة الافتتاحية (لكل عملة على حدة)</div>
        <p class="text-xs text-muted" style="margin:0 0 8px;">أدخل الرصيد الابتدائي إن وُجد عند بدء استخدام المحاسبة.</p>
        <div class="stack-xs">
          ${currencies
            .map((c) => {
              const ob = existingObs[c.code] || {};
              const defaultSide = ACCOUNT_TYPES[initialType]?.normalSide || 'debit';
              const side = ob.side || defaultSide;
              return `
                <div class="acc-ob-row">
                  <span class="acc-ob-cur">${escapeHtml(c.code)}</span>
                  <input type="number" step="any" min="0" inputmode="decimal" class="input num acc-ob-amt" data-ob-amt="${c.code}" placeholder="0" value="${ob.amount > 0 ? escapeHtml(ob.amount) : ''}" />
                  <select class="select acc-ob-side" data-ob-side="${c.code}">
                    <option value="debit" ${side === 'debit' ? 'selected' : ''}>عليه / متاح</option>
                    <option value="credit" ${side === 'credit' ? 'selected' : ''}>له / دائن</option>
                  </select>
                </div>`;
            })
            .join('')}
        </div>
      </div>
    </div>
  `;

  const footerHtml = `
    <div class="form-grid-2" style="width:100%;">
      <button type="button" class="btn btn-secondary" data-modal-close>إلغاء</button>
      <button type="button" class="btn btn-primary" id="btn-acc-save">${icon('check')} ${isEdit ? 'حفظ التعديلات' : 'إضافة الحساب'}</button>
    </div>
  `;

  let dirty = false;
  openModal({
    title: isEdit ? 'تعديل حساب' : account?.isVirtual ? 'تثبيت بيانات الحساب' : 'إضافة حساب جديد',
    bodyHtml,
    footerHtml,
    confirmClose: () =>
      !dirty ||
      (typeof globalThis.confirm === 'function'
        ? globalThis.confirm('لديك تعديلات غير محفوظة على الحساب. إغلاق النافذة وفقدانها؟')
        : true),
    onMount(backdrop) {
      backdrop.querySelectorAll('input, select').forEach((el) => {
        el.addEventListener('input', () => { dirty = true; });
        el.addEventListener('change', () => { dirty = true; });
      });

      const typeSel = backdrop.querySelector('#acc-f-type');
      typeSel?.addEventListener('change', () => {
        const nextSide = ACCOUNT_TYPES[typeSel.value]?.normalSide || 'debit';
        backdrop.querySelectorAll('[data-ob-side]').forEach((s) => {
          const code = s.dataset.obSide;
          const amtEl = backdrop.querySelector(`[data-ob-amt="${code}"]`);
          if (!amtEl?.value) s.value = nextSide;
        });
      });

      backdrop.querySelector('#btn-acc-save')?.addEventListener('click', async () => {
        const name = backdrop.querySelector('#acc-f-name')?.value?.trim() || '';
        const type = account?.isSystem ? account.type : typeSel?.value || initialType;
        const groupId = backdrop.querySelector('#acc-f-group')?.value || initialGroupId;
        const phone = backdrop.querySelector('#acc-f-phone')?.value?.trim() || '';
        const creditLimit = Math.max(0, toNumber(backdrop.querySelector('#acc-f-limit')?.value, 0));
        const notes = backdrop.querySelector('#acc-f-notes')?.value?.trim() || '';
        const openingBalances = {};
        for (const c of currencies) {
          const amtRaw = backdrop.querySelector(`[data-ob-amt="${c.code}"]`)?.value ?? '';
          const side = backdrop.querySelector(`[data-ob-side="${c.code}"]`)?.value || ACCOUNT_TYPES[type].normalSide;
          const amt = toNumber(amtRaw, NaN);
          if (amtRaw !== '' && Number.isFinite(amt) && amt > 0) {
            openingBalances[c.code] = { amount: roundMoney(amt, 2), side, date: todayISO() };
          }
        }
        const candidate = {
          id: account?.id || '',
          name,
          type,
          groupId,
          phone,
          creditLimit,
          notes,
          linkedEntityKey:
            account?.linkedEntityKey || (type === 'customer' || type === 'supplier' ? normalizeArabic(name) : ''),
          openingBalances,
          isSystem: Boolean(account?.isSystem),
        };
        const errors = validateAccountForSave(candidate, ledger?.accounts || []);
        if (errors.length) {
          showToast(errors[0], 'warn', 3600);
          return;
        }
        try {
          const saved = await saveAccount(candidate);
          dirty = false;
          closeModal();
          showToast(isEdit ? 'تم تحديث الحساب بنجاح' : `تم حفظ "${saved.name}" بنجاح`, 'ok');
          onSaved?.(saved);
        } catch (err) {
          showToast(err?.message || 'تعذر حفظ الحساب', 'danger', 4200);
        }
      });
    },
    stack: true,
  });
}

export function openAccountingVoucherModal({
  type = 'receipt', // 'receipt' | 'payment' | 'simple' | 'compound'
  editEntry = null,
  presetCounterpartyId = '',
  presetCurrency = '',
  ledger,
  settings = {},
  onSaved,
}) {
  const effectiveType = editEntry?.entryType || type;
  const defaultCur = presetCurrency || editEntry?.currency || settings.defaultCurrency || 'YER';
  const accounts = ledger?.accounts || [];
  const boxAccounts = accounts.filter(isBoxAccount);
  const defaultBoxId = boxAccounts[0]?.id || SYSTEM_ACCOUNT_IDS.CASH_MAIN;

  const isVoucher = effectiveType === 'receipt' || effectiveType === 'payment';
  const isCompound = effectiveType === 'compound';

  const modalTitle = editEntry
    ? `تعديل ${ENTRY_TYPES[effectiveType]?.label || 'قيد'}`
    : effectiveType === 'receipt'
      ? 'سند قبض جديد'
      : effectiveType === 'payment'
        ? 'سند صرف جديد'
        : effectiveType === 'compound'
          ? 'قيد يومي مركب'
          : 'قيد يومي بسيط';

  let initBoxId = defaultBoxId;
  let initCounterpartyId = presetCounterpartyId || '';
  let initDebitId = presetCounterpartyId || defaultBoxId;
  let initCreditId = SYSTEM_ACCOUNT_IDS.CAPITAL;
  let initAmount = '';
  let initLines = [
    { accountId: presetCounterpartyId || defaultBoxId, debit: '', credit: '', memo: '' },
    { accountId: '', debit: '', credit: '', memo: '' },
  ];

  if (editEntry && Array.isArray(editEntry.lines)) {
    if (effectiveType === 'receipt') {
      const dr = editEntry.lines.find((l) => l.debit > 0);
      const cr = editEntry.lines.find((l) => l.credit > 0);
      if (dr) { initBoxId = dr.accountId; initAmount = dr.debit; }
      if (cr) initCounterpartyId = cr.accountId;
    } else if (effectiveType === 'payment') {
      const dr = editEntry.lines.find((l) => l.debit > 0);
      const cr = editEntry.lines.find((l) => l.credit > 0);
      if (cr) { initBoxId = cr.accountId; initAmount = cr.credit; }
      if (dr) initCounterpartyId = dr.accountId;
    } else if (effectiveType === 'simple') {
      const dr = editEntry.lines.find((l) => l.debit > 0);
      const cr = editEntry.lines.find((l) => l.credit > 0);
      if (dr) { initDebitId = dr.accountId; initAmount = dr.debit; }
      if (cr) initCreditId = cr.accountId;
    } else if (isCompound) {
      initLines = editEntry.lines.map((l) => ({
        accountId: l.accountId || '',
        debit: l.debit > 0 ? l.debit : '',
        credit: l.credit > 0 ? l.credit : '',
        memo: l.memo || '',
      }));
    }
  } else if (isVoucher && !initCounterpartyId) {
    const preferredTypes = effectiveType === 'receipt' ? ['customer', 'revenue', 'supplier'] : ['supplier', 'expense', 'customer'];
    const match = accounts.find((a) => preferredTypes.includes(a.type));
    initCounterpartyId = match?.id || '';
  }

  const currencyOpts = getCurrencyList()
    .map(
      (c) => `<option value="${c.code}" ${c.code === defaultCur ? 'selected' : ''}>${escapeHtml(c.name)} (${c.code})</option>`
    )
    .join('');

  const buildCompoundLineHtml = (line, idx) => `
    <div class="acc-je-line" data-je-line="${idx}">
      <div class="row-between" style="gap:6px;margin-bottom:6px;">
        <span class="text-xs fw-bold text-muted">سطر ${idx + 1}</span>
        <button type="button" class="link-btn text-danger" data-je-remove="${idx}" aria-label="حذف السطر">حذف</button>
      </div>
      <select class="select" data-je-acc="${idx}">
        <option value="">— اختر الحساب —</option>
        ${buildGroupedAccountOptions(accounts, { selectedId: line.accountId })}
      </select>
      <div class="form-grid-2 mt-1">
        <div class="field" style="margin:0;">
          <label class="text-xs">مدين (عليه)</label>
          <input type="number" step="any" min="0" inputmode="decimal" class="input num" data-je-debit="${idx}" placeholder="0" value="${escapeHtml(line.debit)}" />
        </div>
        <div class="field" style="margin:0;">
          <label class="text-xs">دائن (له)</label>
          <input type="number" step="any" min="0" inputmode="decimal" class="input num" data-je-credit="${idx}" placeholder="0" value="${escapeHtml(line.credit)}" />
        </div>
      </div>
      <input class="input mt-1" data-je-memo="${idx}" placeholder="بيان السطر (اختياري)" value="${escapeHtml(line.memo)}" />
    </div>
  `;

  const bodyHtml = `
    <div class="stack-sm">
      <div class="form-grid-2">
        <div class="field">
          <label for="v-date">التاريخ *</label>
          <input id="v-date" type="date" class="input" value="${escapeHtml(editEntry?.date || todayISO())}" />
        </div>
        <div class="field">
          <label for="v-currency">العملة *</label>
          <select id="v-currency" class="select">${currencyOpts}</select>
        </div>
      </div>

      ${
        isVoucher
          ? `
        <div class="field">
          <label for="v-box">${effectiveType === 'receipt' ? 'إلى صندوق / بنك *' : 'من صندوق / بنك *'}</label>
          <select id="v-box" class="select">
            ${buildGroupedAccountOptions(boxAccounts, { selectedId: initBoxId })}
          </select>
        </div>
        <div class="field">
          <label for="v-party">${effectiveType === 'receipt' ? 'استلمنا من (له) *' : 'صُرف إلى (عليه) *'}</label>
          <select id="v-party" class="select">
            <option value="">— اختر الحساب —</option>
            ${buildGroupedAccountOptions(accounts, { selectedId: initCounterpartyId })}
          </select>
        </div>
        <div class="form-grid-2">
          <div class="field">
            <label for="v-amount">المبلغ *</label>
            <input id="v-amount" type="number" step="any" min="0" inputmode="decimal" class="input num" placeholder="0" value="${escapeHtml(initAmount)}" />
          </div>
          <div class="field">
            <label for="v-method">طريقة الدفع</label>
            <select id="v-method" class="select">
              ${Object.entries(PAYMENT_METHODS)
                .map(([k, lbl]) => `<option value="${k}" ${(editEntry?.paymentMethod || 'cash') === k ? 'selected' : ''}>${lbl}</option>`)
                .join('')}
            </select>
          </div>
        </div>`
          : !isCompound
            ? `
        <div class="row-between">
          <span class="text-xs text-muted">اختر طرفي القيد بنفس العملة</span>
          <button type="button" class="link-btn" id="btn-je-transfer-preset">${icon('refresh')} تحويل بين صناديق</button>
        </div>
        <div class="field">
          <label for="v-debit-acc">الحساب المدين (من ح/ — عليه) *</label>
          <select id="v-debit-acc" class="select">
            <option value="">— اختر الحساب المدين —</option>
            ${buildGroupedAccountOptions(accounts, { selectedId: initDebitId })}
          </select>
        </div>
        <div class="field">
          <label for="v-credit-acc">الحساب الدائن (إلى ح/ — له) *</label>
          <select id="v-credit-acc" class="select">
            <option value="">— اختر الحساب الدائن —</option>
            ${buildGroupedAccountOptions(accounts, { selectedId: initCreditId })}
          </select>
        </div>
        <div class="field">
          <label for="v-amount">المبلغ *</label>
          <input id="v-amount" type="number" step="any" min="0" inputmode="decimal" class="input num" placeholder="0" value="${escapeHtml(initAmount)}" />
        </div>`
            : `
        <div id="je-lines-wrap" class="stack-sm">
          ${initLines.map(buildCompoundLineHtml).join('')}
        </div>
        <button type="button" class="btn btn-soft btn-sm" id="btn-je-add-line">${icon('plus')} إضافة سطر</button>
        <div class="acc-balance-bar" id="je-balance-bar">
          <div><span class="text-xs text-muted">المدين:</span> <strong class="num" id="je-sum-dr">0</strong></div>
          <div><span class="text-xs text-muted">الدائن:</span> <strong class="num" id="je-sum-cr">0</strong></div>
          <div id="je-diff-badge" class="acc-bal-pill neutral">أدخل المبالغ</div>
        </div>`
      }

      <div class="field">
        <label for="v-ref">رقم المرجع / الحوالة (اختياري)</label>
        <input id="v-ref" class="input" placeholder="مثال: رقم إشعار الكريمي أو الشيك" value="${escapeHtml(editEntry?.referenceNumber || '')}" />
      </div>
      <div class="field">
        <label for="v-memo">البيان / الشرح</label>
        <input id="v-memo" class="input" placeholder="مثال: سداد دفعة من الحساب" value="${escapeHtml(editEntry?.memo || '')}" />
      </div>
    </div>
  `;

  const footerHtml = `
    <div class="form-grid-2" style="width:100%;">
      <button type="button" class="btn btn-secondary" data-modal-close>إلغاء</button>
      <button type="button" class="btn btn-primary" id="btn-v-save">${icon('check')} ${editEntry ? 'حفظ التعديل' : 'حفظ السند'}</button>
    </div>
  `;

  let compoundLines = initLines.map((l) => ({ ...l }));

  openModal({
    title: modalTitle,
    bodyHtml,
    footerHtml,
    stack: true,
    onMount(backdrop) {
      const updateBalanceBar = () => {
        if (!isCompound) return;
        const dr = roundMoney(compoundLines.reduce((s, l) => s + Math.max(0, toNumber(l.debit, 0)), 0), 2);
        const cr = roundMoney(compoundLines.reduce((s, l) => s + Math.max(0, toNumber(l.credit, 0)), 0), 2);
        const diff = roundMoney(dr - cr, 2);
        const drEl = backdrop.querySelector('#je-sum-dr');
        const crEl = backdrop.querySelector('#je-sum-cr');
        const badge = backdrop.querySelector('#je-diff-badge');
        if (drEl) drEl.textContent = String(dr);
        if (crEl) crEl.textContent = String(cr);
        if (badge) {
          if (dr === 0 && cr === 0) {
            badge.className = 'acc-bal-pill neutral';
            badge.textContent = 'أدخل المبالغ';
          } else if (Math.abs(diff) < 0.005) {
            badge.className = 'acc-bal-pill ok';
            badge.textContent = 'متزن ✓';
          } else {
            badge.className = 'acc-bal-pill danger';
            badge.textContent = `غير متزن (الفرق ${Math.abs(diff)})`;
          }
        }
      };

      const bindCompoundLines = () => {
        const wrap = backdrop.querySelector('#je-lines-wrap');
        if (!wrap) return;
        wrap.innerHTML = compoundLines.map(buildCompoundLineHtml).join('');
        wrap.querySelectorAll('[data-je-acc]').forEach((el) => {
          el.addEventListener('change', () => { compoundLines[Number(el.dataset.jeAcc)].accountId = el.value; });
        });
        wrap.querySelectorAll('[data-je-debit]').forEach((el) => {
          el.addEventListener('input', () => {
            const idx = Number(el.dataset.jeDebit);
            compoundLines[idx].debit = el.value;
            if (toNumber(el.value, 0) > 0) {
              compoundLines[idx].credit = '';
              const crEl = wrap.querySelector(`[data-je-credit="${idx}"]`);
              if (crEl) crEl.value = '';
            }
            updateBalanceBar();
          });
        });
        wrap.querySelectorAll('[data-je-credit]').forEach((el) => {
          el.addEventListener('input', () => {
            const idx = Number(el.dataset.jeCredit);
            compoundLines[idx].credit = el.value;
            if (toNumber(el.value, 0) > 0) {
              compoundLines[idx].debit = '';
              const drEl = wrap.querySelector(`[data-je-debit="${idx}"]`);
              if (drEl) drEl.value = '';
            }
            updateBalanceBar();
          });
        });
        wrap.querySelectorAll('[data-je-memo]').forEach((el) => {
          el.addEventListener('input', () => { compoundLines[Number(el.dataset.jeMemo)].memo = el.value; });
        });
        wrap.querySelectorAll('[data-je-remove]').forEach((btn) => {
          btn.addEventListener('click', () => {
            if (compoundLines.length <= 2) {
              showToast('القيد المركب يحتاج سطرين على الأقل', 'warn');
              return;
            }
            compoundLines.splice(Number(btn.dataset.jeRemove), 1);
            bindCompoundLines();
          });
        });
        updateBalanceBar();
      };

      if (isCompound) {
        bindCompoundLines();
        backdrop.querySelector('#btn-je-add-line')?.addEventListener('click', () => {
          compoundLines.push({ accountId: '', debit: '', credit: '', memo: '' });
          bindCompoundLines();
        });
      }

      backdrop.querySelector('#btn-je-transfer-preset')?.addEventListener('click', () => {
        if (boxAccounts.length < 2) {
          showToast('أضف صندوقاً أو بنكاً ثانياً أولاً لتتمكن من التحويل بينهما', 'warn', 3600);
          return;
        }
        const dr = backdrop.querySelector('#v-debit-acc');
        const cr = backdrop.querySelector('#v-credit-acc');
        const memoEl = backdrop.querySelector('#v-memo');
        if (dr && cr) {
          cr.value = boxAccounts[0].id;
          dr.value = boxAccounts[1].id;
        }
        if (memoEl && !memoEl.value) memoEl.value = 'تحويل بين الصناديق';
      });

      backdrop.querySelector('#btn-v-save')?.addEventListener('click', async () => {
        const date = backdrop.querySelector('#v-date')?.value || todayISO();
        const currency = backdrop.querySelector('#v-currency')?.value || defaultCur;
        const referenceNumber = backdrop.querySelector('#v-ref')?.value?.trim() || '';
        const memo = backdrop.querySelector('#v-memo')?.value?.trim() || '';

        const seq = editEntry?.seq || (await getNextAccountingSeq(effectiveType));
        const refNumber = editEntry?.refNumber || makeVoucherRef(effectiveType, seq);

        let entry;
        if (effectiveType === 'receipt') {
          entry = buildReceiptEntry({
            id: editEntry?.id || '',
            seq,
            refNumber,
            date,
            currency,
            amount: backdrop.querySelector('#v-amount')?.value,
            boxAccountId: backdrop.querySelector('#v-box')?.value,
            counterpartyAccountId: backdrop.querySelector('#v-party')?.value,
            paymentMethod: backdrop.querySelector('#v-method')?.value || 'cash',
            referenceNumber,
            memo,
          });
        } else if (effectiveType === 'payment') {
          entry = buildPaymentEntry({
            id: editEntry?.id || '',
            seq,
            refNumber,
            date,
            currency,
            amount: backdrop.querySelector('#v-amount')?.value,
            boxAccountId: backdrop.querySelector('#v-box')?.value,
            counterpartyAccountId: backdrop.querySelector('#v-party')?.value,
            paymentMethod: backdrop.querySelector('#v-method')?.value || 'cash',
            referenceNumber,
            memo,
          });
        } else if (effectiveType === 'simple') {
          entry = buildSimpleJournalEntry({
            id: editEntry?.id || '',
            seq,
            refNumber,
            date,
            currency,
            amount: backdrop.querySelector('#v-amount')?.value,
            debitAccountId: backdrop.querySelector('#v-debit-acc')?.value,
            creditAccountId: backdrop.querySelector('#v-credit-acc')?.value,
            referenceNumber,
            memo,
          });
        } else {
          entry = buildCompoundJournalEntry({
            id: editEntry?.id || '',
            seq,
            refNumber,
            date,
            currency,
            lines: compoundLines,
            referenceNumber,
            memo,
          });
        }

        const errors = validateJournalEntry(entry, ledger?.accountsMap || new Map());
        if (errors.length) {
          showToast(errors[0], 'warn', 4200);
          return;
        }

        try {
          for (const line of entry.lines) {
            await ensureMaterializedAccount(line.accountId, ledger);
          }
          const saved = await saveJournalEntry(entry);
          closeModal();
          showToast(`تم حفظ ${ENTRY_TYPES[effectiveType]?.label || 'القيد'} (${saved.refNumber})`, 'ok');
          onSaved?.(saved);
        } catch (err) {
          showToast(err?.message || 'تعذر حفظ السند/القيد', 'danger', 4200);
        }
      });
    },
  });
}

function openRemittanceModal({ ledger, settings = {}, presetToId = '', presetCurrency = '', onSaved }) {
  const defaultCur = presetCurrency || settings.defaultCurrency || 'YER';
  const accounts = ledger?.accounts || [];
  const boxAccounts = accounts.filter(isBoxAccount);
  const bodyHtml = `
    <div class="stack-sm">
      <div class="form-grid-2">
        <div class="field">
          <label for="tr-date">التاريخ *</label>
          <input id="tr-date" type="date" class="input" value="${todayISO()}" />
        </div>
        <div class="field">
          <label for="tr-currency">العملة *</label>
          <select id="tr-currency" class="select">
            ${getCurrencyList().map((c) => `<option value="${c.code}" ${c.code === defaultCur ? 'selected' : ''}>${escapeHtml(c.name)} (${c.code})</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="field">
        <label for="tr-from">من حساب / صندوق / صراف (له) *</label>
        <select id="tr-from" class="select">
          ${buildGroupedAccountOptions(accounts, { selectedId: boxAccounts[0]?.id || SYSTEM_ACCOUNT_IDS.CASH_MAIN })}
        </select>
      </div>
      <div class="field">
        <label for="tr-to">إلى حساب / المستفيد (عليه) *</label>
        <select id="tr-to" class="select">
          <option value="">— اختر المستفيد —</option>
          ${buildGroupedAccountOptions(accounts, { selectedId: presetToId })}
        </select>
      </div>
      <div class="form-grid-2">
        <div class="field">
          <label for="tr-amt">مبلغ الحوالة *</label>
          <input id="tr-amt" type="number" step="any" min="0" inputmode="decimal" class="input num" placeholder="0" />
        </div>
        <div class="field">
          <label for="tr-fee">رسوم / عمولة الحوالة</label>
          <input id="tr-fee" type="number" step="any" min="0" inputmode="decimal" class="input num" placeholder="0" />
        </div>
      </div>
      <div class="field">
        <label for="tr-ref">رقم الحوالة / الإشعار</label>
        <input id="tr-ref" class="input" placeholder="مثال: 78541290" />
      </div>
      <div class="field">
        <label for="tr-memo">البيان</label>
        <input id="tr-memo" class="input" placeholder="مثال: حوالة عبر الكريمي / النجم" />
      </div>
    </div>
  `;
  openModal({
    title: 'حوالة مالية جديدة',
    bodyHtml,
    footerHtml: `
      <div class="form-grid-2" style="width:100%;">
        <button type="button" class="btn btn-secondary" data-modal-close>إلغاء</button>
        <button type="button" class="btn btn-primary" id="btn-tr-save">${icon('check')} حفظ الحوالة</button>
      </div>
    `,
    stack: true,
    onMount(backdrop) {
      backdrop.querySelector('#btn-tr-save')?.addEventListener('click', async () => {
        const seq = await getNextAccountingSeq('remittance');
        const entry = buildRemittanceEntry({
          seq,
          date: backdrop.querySelector('#tr-date')?.value || todayISO(),
          currency: backdrop.querySelector('#tr-currency')?.value || defaultCur,
          amount: backdrop.querySelector('#tr-amt')?.value,
          feeAmount: backdrop.querySelector('#tr-fee')?.value || 0,
          fromAccountId: backdrop.querySelector('#tr-from')?.value,
          toAccountId: backdrop.querySelector('#tr-to')?.value,
          referenceNumber: backdrop.querySelector('#tr-ref')?.value?.trim() || '',
          memo: backdrop.querySelector('#tr-memo')?.value?.trim() || '',
        });
        const errors = validateJournalEntry(entry, ledger?.accountsMap || new Map());
        if (errors.length) {
          showToast(errors[0], 'warn', 4200);
          return;
        }
        try {
          for (const line of entry.lines) {
            await ensureMaterializedAccount(line.accountId, ledger);
          }
          const saved = await saveJournalEntry(entry);
          closeModal();
          showToast(`تم حفظ الحوالة (${saved.refNumber}) بنجاح`, 'ok');
          onSaved?.(saved);
        } catch (err) {
          showToast(err?.message || 'تعذر حفظ الحوالة', 'danger');
        }
      });
    },
  });
}

function openExchangeModal({ ledger, settings = {}, onSaved }) {
  const accounts = ledger?.accounts || [];
  const boxAccounts = accounts.filter(isBoxAccount);
  const defaultBox = boxAccounts[0]?.id || SYSTEM_ACCOUNT_IDS.CASH_MAIN;
  const curOpts = (sel) =>
    getCurrencyList().map((c) => `<option value="${c.code}" ${c.code === sel ? 'selected' : ''}>${escapeHtml(c.code)} — ${escapeHtml(c.name)}</option>`).join('');

  const bodyHtml = `
    <div class="stack-sm">
      <p class="text-xs text-muted" style="margin:0;">يُرحّل صرف العملات بقيدَين متوازنين عبر «وسيط صرف العملات» حتى لا تختلط الأرصدة بين العملات أبداً.</p>
      <div class="field">
        <label for="fx-date">التاريخ *</label>
        <input id="fx-date" type="date" class="input" value="${todayISO()}" />
      </div>
      <div class="acc-opening-box stack-xs">
        <div class="text-xs fw-bold">المبلغ المصروف (خارج / بيع)</div>
        <div class="form-grid-2">
          <select id="fx-from-cur" class="select">${curOpts('SAR')}</select>
          <input id="fx-from-amt" type="number" step="any" min="0" inputmode="decimal" class="input num" placeholder="المبلغ" />
        </div>
        <select id="fx-from-acc" class="select">${buildGroupedAccountOptions(accounts, { selectedId: defaultBox })}</select>
      </div>
      <div class="form-grid-2">
        <div class="field" style="margin:0;">
          <label for="fx-rate">سعر الصرف (اختياري)</label>
          <input id="fx-rate" type="number" step="any" min="0" inputmode="decimal" class="input num" placeholder="مثال: 140" />
        </div>
        <div class="field" style="margin:0;">
          <label for="fx-to-cur">العملة المستلمة</label>
          <select id="fx-to-cur" class="select">${curOpts('YER')}</select>
        </div>
      </div>
      <div class="acc-opening-box stack-xs">
        <div class="text-xs fw-bold">المبلغ المستلم (داخل / شراء)</div>
        <input id="fx-to-amt" type="number" step="any" min="0" inputmode="decimal" class="input num" placeholder="يُحسب تلقائياً أو أدخله يدوياً" />
        <select id="fx-to-acc" class="select">${buildGroupedAccountOptions(accounts, { selectedId: defaultBox })}</select>
      </div>
      <div class="field">
        <label for="fx-memo">البيان</label>
        <input id="fx-memo" class="input" placeholder="مثال: مصارفة ريال سعودي إلى يمني" />
      </div>
    </div>
  `;

  openModal({
    title: 'صرف عملات (مصارفة)',
    bodyHtml,
    footerHtml: `
      <div class="form-grid-2" style="width:100%;">
        <button type="button" class="btn btn-secondary" data-modal-close>إلغاء</button>
        <button type="button" class="btn btn-primary" id="btn-fx-save">${icon('check')} تنفيذ المصارفة</button>
      </div>
    `,
    stack: true,
    onMount(backdrop) {
      const fromAmtEl = backdrop.querySelector('#fx-from-amt');
      const rateEl = backdrop.querySelector('#fx-rate');
      const toAmtEl = backdrop.querySelector('#fx-to-amt');
      const recalc = () => {
        const fa = toNumber(fromAmtEl?.value, 0);
        const r = toNumber(rateEl?.value, 0);
        if (fa > 0 && r > 0 && toAmtEl) toAmtEl.value = String(roundMoney(fa * r, 2));
      };
      fromAmtEl?.addEventListener('input', recalc);
      rateEl?.addEventListener('input', recalc);

      backdrop.querySelector('#btn-fx-save')?.addEventListener('click', async () => {
        const fromCurrency = backdrop.querySelector('#fx-from-cur')?.value || 'SAR';
        const toCurrency = backdrop.querySelector('#fx-to-cur')?.value || 'YER';
        const fromAmount = toNumber(fromAmtEl?.value, 0);
        const toAmount = toNumber(toAmtEl?.value, 0);
        if (fromCurrency === toCurrency) {
          showToast('اختر عملتين مختلفتين لصرف العملات (أو استخدم قيد بسيط للتحويل بنفس العملة)', 'warn', 4200);
          return;
        }
        if (fromAmount <= 0 || toAmount <= 0) {
          showToast('أدخل مبلغاً صحيحاً للعملتين', 'warn');
          return;
        }
        const seq = await getNextAccountingSeq('exchange');
        const pair = buildExchangeEntryPair({
          seq,
          date: backdrop.querySelector('#fx-date')?.value || todayISO(),
          fromCurrency,
          fromAmount,
          fromAccountId: backdrop.querySelector('#fx-from-acc')?.value || defaultBox,
          toCurrency,
          toAmount,
          toAccountId: backdrop.querySelector('#fx-to-acc')?.value || defaultBox,
          exchangeRate: toNumber(rateEl?.value, 0),
          memo: backdrop.querySelector('#fx-memo')?.value?.trim() || '',
        });
        const errs1 = validateJournalEntry(pair.outLeg, ledger?.accountsMap || new Map());
        const errs2 = validateJournalEntry(pair.inLeg, ledger?.accountsMap || new Map());
        if (errs1.length || errs2.length) {
          showToast(errs1[0] || errs2[0], 'warn', 4200);
          return;
        }
        try {
          for (const line of [...pair.outLeg.lines, ...pair.inLeg.lines]) {
            await ensureMaterializedAccount(line.accountId, ledger);
          }
          await saveJournalEntriesBulk([pair.outLeg, pair.inLeg]);
          closeModal();
          showToast(`تم تسجيل صرف العملات (${pair.outLeg.refNumber}) بنجاح`, 'ok');
          onSaved?.(pair);
        } catch (err) {
          showToast(err?.message || 'تعذر حفظ صرف العملات', 'danger');
        }
      });
    },
  });
}

function openQuickVoucherPicker({ onPick }) {
  openModal({
    title: 'سند / عملية جديدة',
    bodyHtml: `
      <div class="acc-actions-grid" style="grid-template-columns:repeat(2,minmax(0,1fr));">
        <button type="button" class="acc-act-btn ok" data-pick="receipt">${icon('download')}<span>سند قبض</span></button>
        <button type="button" class="acc-act-btn danger" data-pick="payment">${icon('upload')}<span>سند صرف</span></button>
        <button type="button" class="acc-act-btn brand" data-pick="remittance">${icon('share')}<span>حوالة جديدة</span></button>
        <button type="button" class="acc-act-btn neutral" data-pick="exchange">${icon('refresh')}<span>صرف عملات</span></button>
        <button type="button" class="acc-act-btn brand" data-pick="simple">${icon('edit')}<span>قيد بسيط</span></button>
        <button type="button" class="acc-act-btn neutral" data-pick="compound">${icon('list')}<span>قيد مركب</span></button>
      </div>
    `,
    onMount(backdrop) {
      backdrop.querySelectorAll('[data-pick]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const kind = btn.dataset.pick;
          closeModal();
          onPick?.(kind);
        });
      });
    },
  });
}

function openGlobalAccountSearchModal({ ledger, overview, groups, onOpenStatement, onQuickVoucher }) {
  const bodyHtml = `
    <div class="stack-sm">
      <input id="acc-global-q" class="input" placeholder="ابحث باسم العميل أو المورد أو الصندوق أو الهاتف..." autofocus />
      <div id="acc-global-results" class="stack-xs" style="max-height:55vh;overflow-y:auto;"></div>
    </div>
  `;
  openModal({
    title: 'البحث السريع في الحسابات',
    bodyHtml,
    onMount(backdrop) {
      const input = backdrop.querySelector('#acc-global-q');
      const host = backdrop.querySelector('#acc-global-results');
      const renderResults = () => {
        const q = normalizeArabic(input?.value || '');
        const list = (ledger.accounts || [])
          .filter((a) => !q || normalizeArabic(`${a.name} ${a.phone || ''} ${a.accountCode || ''} ${a.code || ''}`).includes(q))
          .slice(0, 40);
        if (!host) return;
        host.innerHTML = list.length
          ? list
              .map((a) => {
                const grpName = groups.find((g) => g.id === resolveAccountGroupId(a, groups))?.name || '';
                const bals = getAccountBalancesList(overview.balanceMap, a.id, { hideZero: true });
                return `
                  <div class="acc-list-row" style="justify-content:space-between;">
                    <button type="button" class="flex-1" style="text-align:start;min-width:0;" data-gs-open="${escapeHtml(a.id)}">
                      <div class="acc-row-title">${escapeHtml(a.name)}</div>
                      <div class="acc-row-sub">${escapeHtml(grpName)} ${a.phone ? `• <span class="num" dir="ltr">${escapeHtml(a.phone)}</span>` : ''}</div>
                    </button>
                    <div class="row" style="gap:6px;flex-shrink:0;">
                      ${bals.length ? `<span class="acc-bal-pill ${bals[0].side === 'debit' ? 'danger' : 'ok'}">${formatMoney(bals[0].amount, bals[0].currency)}</span>` : ''}
                      <button type="button" class="icon-btn" style="width:34px;height:34px;" data-gs-add="${escapeHtml(a.id)}" aria-label="سند جديد">${icon('plus')}</button>
                    </div>
                  </div>`;
              })
              .join('')
          : `<p class="text-sm text-muted" style="text-align:center;margin:12px 0;">لا توجد نتائج مطابقة.</p>`;
        host.querySelectorAll('[data-gs-open]').forEach((b) => {
          b.addEventListener('click', () => { closeModal(); onOpenStatement?.(b.dataset.gsOpen); });
        });
        host.querySelectorAll('[data-gs-add]').forEach((b) => {
          b.addEventListener('click', () => { closeModal(); onQuickVoucher?.(b.dataset.gsAdd); });
        });
      };
      renderResults();
      input?.addEventListener('input', renderResults);
    },
  });
}

// ============================================================================
// Main Accounting View Renderer
// ============================================================================

export function renderAccountingView({
  subTab = 'overview', // 'overview' | 'group' | 'vouchers' | 'debts' | 'statement' | 'accounts'
  activeGroupId = 'grp_customers',
  groupPeriod = 'all', // 'daily' | 'monthly' | 'yearly' | 'all'
  groupFromDate = '',
  groupToDate = '',
  groupCurrency = '',
  groupFilterByCurrency = true,
  groupSortBy = 'date', // 'date' | 'name' | 'balance' | 'txCount'
  groupSortDir = 'desc',
  groupSearchQuery = '',
  showGroupSearch = false,
  statementAccountId = '',
  statementCurrency = '',
  statementFromDate = '',
  statementToDate = '',
  statementReturnTab = 'overview',
  dashboardCurrency = '',
  accountsFilter = 'all',
  debtsMode = 'customers',
  vouchersFilter = 'all',
  searchQuery = '',
  invoices = [],
  sales = [],
  customSuppliers = [],
  settings = {},
  onStateChange,
  onRerender,
  onBack,
  onOpenCashier,
  onOpenScan,
  onClassifySupplierInvoices,
}) {
  const defaultCur = settings.defaultCurrency || 'YER';
  const activeDashCur = CURRENCIES[dashboardCurrency] ? dashboardCurrency : defaultCur;
  const activeGrpCur = CURRENCIES[groupCurrency] ? groupCurrency : activeDashCur;

  const customGroups = getAccountGroups();
  const effectiveGroups = getEffectiveAccountGroups(customGroups);
  const storedAccounts = getAccountsSync();
  const journalEntries = getJournalEntriesSync();
  const ledger = buildEffectiveLedger({
    accounts: storedAccounts,
    journalEntries,
    invoices,
    sales,
    customSuppliers,
    defaultCurrency: defaultCur,
  });
  const overview = computeAccountingOverview(ledger);
  const unclassifiedAll = getUnclassifiedInvoices(invoices);

  const openVoucher = (opts) =>
    openAccountingVoucherModal({ ...opts, ledger, settings, onSaved: () => onRerender?.() });
  const openAccModal = (opts) =>
    openAccountFormModal({ ...opts, customGroups, ledger, onSaved: () => onRerender?.() });
  const openRemit = (opts = {}) =>
    openRemittanceModal({ ...opts, ledger, settings, onSaved: () => onRerender?.() });
  const openFx = () =>
    openExchangeModal({ ledger, settings, onSaved: () => onRerender?.() });
  const openGrpModal = (group = null) =>
    openGroupFormModal({
      group,
      onSaved: (saved, deleted) => {
        if (deleted) onStateChange?.({ subTab: 'overview' });
        else onRerender?.();
      },
    });

  const openQuickForAccount = (accId) => {
    const acc = ledger.accountsMap.get(accId);
    openVoucher({
      type: acc?.type === 'supplier' ? 'payment' : 'receipt',
      presetCounterpartyId: isBoxAccount(acc) ? '' : accId,
      presetCurrency: subTab === 'group' ? activeGrpCur : activeDashCur,
    });
  };

  const goToStatement = (accId, cur = '', returnTab = subTab) => {
    const accBalances = getAccountBalancesList(overview.balanceMap, accId, { hideZero: true });
    const chosenCur = cur || (returnTab === 'group' ? activeGrpCur : accBalances[0]?.currency || activeDashCur);
    onStateChange?.({
      subTab: 'statement',
      statementAccountId: accId,
      statementCurrency: chosenCur,
      statementFromDate: '',
      statementToDate: '',
      statementReturnTab: returnTab === 'statement' ? 'overview' : returnTab,
    });
  };

  // --- Sub-view: Overview (Smart Accountant 3x3 Grid + 2-Col Category Cards!) ---
  const renderOverview = () => {
    const groupCards = computeDashboardGroups({
      ledger,
      customGroups,
      currency: activeDashCur,
    });

    return `
      <div class="stack-sm">
        <div class="row-between" style="gap:8px;flex-wrap:wrap;">
          <div class="row" style="gap:6px;">
            <span class="text-xs fw-bold text-muted">العملة:</span>
            ${getCurrencyList()
              .map(
                (c) =>
                  `<button type="button" class="chip ${activeDashCur === c.code ? 'active' : ''}" data-dash-cur="${c.code}">${c.code}</button>`
              )
              .join('')}
          </div>
          <button type="button" class="link-btn" id="btn-acc-new-group">${icon('plus')} تصنيف جديد</button>
        </div>

        <!-- 3x3 Quick Action Grid (Royal Blue / Warm Orange / Emerald fintech palette) -->
        <section class="sa-action-grid" aria-label="الإجراءات السريعة">
          <button type="button" class="sa-act-pill blue" id="sa-new-voucher">سند جديد</button>
          <button type="button" class="sa-act-pill blue" id="sa-new-remit">حوالة جديدة</button>
          <button type="button" class="sa-act-pill blue" id="sa-statement">كشف حساب</button>
          <button type="button" class="sa-act-pill orange" id="sa-cashier">الكاشير</button>
          <button type="button" class="sa-act-pill orange" id="sa-journal">قيود يومية</button>
          <button type="button" class="sa-act-pill orange" id="sa-vouchers">سجل السندات</button>
          <button type="button" class="sa-act-pill green" id="sa-new-invoice">فاتورة جديدة</button>
          <button type="button" class="sa-act-pill green" id="sa-exchange">صرف عملات</button>
          <button type="button" class="sa-act-pill green" id="sa-search">البحث السريع</button>
        </section>

        ${
          unclassifiedAll.length > 0
            ? `
          <div class="acc-hint-banner">
            ${icon('info')}
            <div class="flex-1">
              <strong>لديك <span class="num">${unclassifiedAll.length}</span> فاتورة مشتريات قديمة غير مصنفة (نقد/آجل).</strong>
              <div class="text-xs text-muted">صنّفها من داخل صفحة المورد أو تبويب الديون لاحتسابها ضمن رصيده.</div>
            </div>
          </div>`
            : ''
        }

        <!-- 2-Column Category Cards Grid -->
        <section class="sa-groups-grid" aria-label="تصنيفات الحسابات">
          ${groupCards
            .map((g) => {
              const absNet = Math.abs(g.netDebit);
              const netCls = absNet < 0.005 ? 'neutral' : g.netDebit > 0 ? 'danger' : 'ok';
              const netSign = g.netDebit < -0.005 ? '-' : '';
              return `
                <button type="button" class="sa-group-card tone-${escapeHtml(g.tone || 'blue')}" data-open-group="${escapeHtml(g.id)}">
                  <span class="sa-group-avatar tone-${escapeHtml(g.tone || 'blue')}">${icon(g.icon || 'folder')}</span>
                  <span class="sa-group-name">${escapeHtml(g.name)}</span>
                  <strong class="sa-group-total ${netCls}">
                    ${absNet < 0.005 ? '0' : `${netSign}${formatMoney(absNet, g.currency)}`}
                  </strong>
                  <span class="sa-group-meta">
                    <span class="num">${g.accountCount}</span> حساب
                    ${g.otherCurrencies.length ? ` • +${g.otherCurrencies.length} عملة` : ''}
                  </span>
                </button>`;
            })
            .join('')}
        </section>

        <button type="button" class="sa-fab" id="btn-sa-fab-group" aria-label="إضافة تصنيف جديد" title="إضافة تصنيف جديد">
          ${icon('plus')}
        </button>
      </div>
    `;
  };

  // --- Sub-view: Group Detail (Smart Accountant Group Screen!) ---
  const renderGroup = () => {
    const summary = buildGroupSummary({
      ledger,
      customGroups,
      groupId: activeGroupId,
      currency: activeGrpCur,
      filterByCurrency: groupFilterByCurrency,
      fromDate: groupFromDate,
      toDate: groupToDate,
      sortBy: groupSortBy,
      sortDir: groupSortDir,
      searchQuery: groupSearchQuery,
    });
    const grp = summary.group;
    const displayFrom = groupFromDate || '';
    const displayTo = groupToDate || '';

    return `
      <div class="stack-sm sa-group-view">
        <div class="row-between" style="gap:6px;">
          <div class="row" style="gap:8px;min-width:0;">
            <button type="button" class="btn btn-secondary btn-sm" id="btn-grp-back">${icon('arrowRight')}</button>
            <h2 class="section-title" style="font-size:1.05rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(grp.name)}</h2>
          </div>
          <div class="row" style="gap:6px;flex-shrink:0;">
            <button type="button" class="icon-btn" id="btn-grp-toggle-search" aria-label="بحث">${icon('search')}</button>
            <button type="button" class="icon-btn" id="btn-grp-export" aria-label="تصدير CSV">${icon('download')}</button>
            <button type="button" class="icon-btn" id="btn-grp-edit" aria-label="تعديل التصنيف">${icon('edit')}</button>
          </div>
        </div>

        ${
          showGroupSearch
            ? `<input id="grp-search-input" class="input" placeholder="ابحث بالاسم أو الهاتف أو الرقم..." value="${escapeHtml(groupSearchQuery)}" />`
            : ''
        }

        <!-- Smart Filter Card -->
        <section class="card sa-filter-card stack-xs">
          <div class="sa-period-radios" role="radiogroup" aria-label="الفترة">
            ${[
              ['daily', 'يومي'],
              ['monthly', 'شهري'],
              ['all', 'الكل'],
              ['yearly', 'سنوي'],
            ]
              .map(
                ([k, lbl]) =>
                  `<button type="button" class="sa-period-pill ${groupPeriod === k ? 'active' : ''}" data-grp-period="${k}">${lbl}</button>`
              )
              .join('')}
          </div>

          <div class="form-grid-2">
            <select id="grp-sort-by" class="select">
              <option value="date" ${groupSortBy === 'date' ? 'selected' : ''}>ترتيب حسب التاريخ</option>
              <option value="name" ${groupSortBy === 'name' ? 'selected' : ''}>ترتيب حسب الاسم</option>
              <option value="balance" ${groupSortBy === 'balance' ? 'selected' : ''}>الأعلى رصيداً</option>
              <option value="txCount" ${groupSortBy === 'txCount' ? 'selected' : ''}>الأكثر حركة</option>
            </select>
            <div class="sa-dir-toggle">
              <button type="button" class="${groupSortDir === 'desc' ? 'active' : ''}" data-grp-dir="desc">تنازلي</button>
              <button type="button" class="${groupSortDir === 'asc' ? 'active' : ''}" data-grp-dir="asc">تصاعدي</button>
            </div>
          </div>

          <div class="row-between" style="gap:8px;flex-wrap:wrap;">
            <label class="row text-xs fw-bold" style="gap:6px;cursor:pointer;">
              <input type="checkbox" id="grp-cur-check" ${groupFilterByCurrency ? 'checked' : ''} />
              حسب العملة
            </label>
            <select id="grp-cur-select" class="select" style="flex:1;min-width:130px;">
              ${getCurrencyList()
                .map((c) => `<option value="${c.code}" ${c.code === activeGrpCur ? 'selected' : ''}>${escapeHtml(c.name)} (${c.code})</option>`)
                .join('')}
            </select>
          </div>

          ${
            groupPeriod !== 'all'
              ? `
            <div class="sa-daterange-bar">
              <button type="button" class="sa-step-btn" id="btn-grp-prev-period" aria-label="الفترة السابقة">${icon('arrowRight')}</button>
              <input type="date" id="grp-from-date" class="sa-date-chip" value="${escapeHtml(displayFrom)}" />
              <span class="text-xs fw-bold">إلى</span>
              <input type="date" id="grp-to-date" class="sa-date-chip" value="${escapeHtml(displayTo)}" />
              <button type="button" class="sa-step-btn" id="btn-grp-next-period" aria-label="الفترة التالية">${icon('arrowLeft')}</button>
            </div>`
              : ''
          }
        </section>

        <!-- Account Cards List -->
        <div class="stack-xs">
          ${
            summary.rows.length
              ? summary.rows
                  .map((r) => {
                    const isDebit = r.balanceSide === 'debit';
                    const isCredit = r.balanceSide === 'credit';
                    const balCls = r.balanceSide === 'zero' ? 'neutral' : isDebit ? 'danger' : 'ok';
                    const balText =
                      r.balanceSide === 'zero'
                        ? '0'
                        : `${isCredit ? '-' : ''}${formatMoney(r.balanceAmount, summary.currency, { showSymbol: false })}`;
                    const telHref = r.phone ? `tel:${cleanPhoneForWa(r.phone)}` : '';
                    return `
                  <article class="sa-acc-card ${r.overLimit ? 'over-limit' : ''}">
                    <div class="sa-acc-top">
                      ${
                        telHref
                          ? `<a class="sa-call-btn" href="${escapeHtml(telHref)}" aria-label="اتصال بـ ${escapeHtml(r.name)}">${icon('phone')}</a>`
                          : `<button type="button" class="sa-call-btn muted" data-edit-acc="${escapeHtml(r.id)}" aria-label="إضافة هاتف">${icon('phone')}</button>`
                      }
                      <button type="button" class="sa-acc-main" data-open-statement="${escapeHtml(r.id)}">
                        <div class="sa-acc-name">${escapeHtml(r.name)}</div>
                        <div class="sa-acc-limit">
                          سقف المديونية: <span class="num">${r.creditLimit > 0 ? escapeHtml(formatMoneyPlain(r.creditLimit, summary.currency)) : '0'}</span>
                          ${r.overLimit ? `<span class="badge badge-danger" style="font-size:0.65rem;padding:1px 6px;">تجاوز السقف!</span>` : ''}
                        </div>
                        ${
                          r.otherBalances.length
                            ? `<div class="acc-pills-wrap mt-1">
                                ${r.otherBalances
                                  .map((ob) => `<span class="acc-bal-pill neutral" style="font-size:0.68rem;">${formatMoney(ob.amount, ob.currency)} ${escapeHtml(ob.shortLabel)}</span>`)
                                  .join('')}
                              </div>`
                            : ''
                        }
                      </button>
                      <button type="button" class="sa-acc-bal ${balCls}" data-open-statement="${escapeHtml(r.id)}">
                        <strong class="num">${balText}</strong>
                        <small>${escapeHtml(r.balanceLabel)}</small>
                      </button>
                    </div>

                    <div class="sa-acc-bottom">
                      <div class="row" style="gap:6px;">
                        <span class="sa-tx-badge num" title="عدد الحركات">${r.txCount}</span>
                        ${r.displayCode ? `<span class="sa-code-num num">#${escapeHtml(r.displayCode)}</span>` : ''}
                      </div>
                      <div class="row" style="gap:4px;">
                        <button type="button" class="sa-mini-act add" data-grp-add-v="${escapeHtml(r.id)}" aria-label="سند/قيد جديد" title="إضافة سند أو قيد">${icon('plus')}</button>
                        <button type="button" class="sa-mini-act wa" data-wa-statement="${escapeHtml(r.id)}" aria-label="واتساب" title="إرسال كشف واتساب">${icon('whatsapp')}</button>
                        <button type="button" class="sa-mini-act" data-edit-acc="${escapeHtml(r.id)}" aria-label="تعديل" title="تعديل الحساب">${icon('edit')}</button>
                      </div>
                    </div>
                  </article>`;
                  })
                  .join('')
              : `<div class="card empty-state"><p>لا توجد حسابات في هذا التصنيف حالياً. اضغط زر «+» لإضافة أول حساب.</p></div>`
          }
        </div>

        <!-- Sticky Bottom Summary Bar -->
        <div class="sa-sticky-totals">
          <div class="sa-tot-row">
            <span class="danger">عليه: <strong class="num">${formatMoney(summary.totalDebitSide, summary.currency, { showSymbol: false })}</strong></span>
            <span class="ok">له: <strong class="num">${summary.totalCreditSide > 0 ? '-' : ''}${formatMoney(summary.totalCreditSide, summary.currency, { showSymbol: false })}</strong></span>
          </div>
          <div class="sa-tot-net">
            الرصيد: <strong>${escapeHtml(summary.netLabel)} ${formatMoney(summary.netAmount, summary.currency)}</strong>
          </div>
        </div>

        <button type="button" class="sa-fab above-totals" id="btn-sa-fab-acc" aria-label="إضافة حساب جديد" title="إضافة حساب داخل التصنيف">
          ${icon('plus')}
        </button>
      </div>
    `;
  };

  // --- Sub-view: Vouchers & Journal Entries ---
  const renderVouchers = () => {
    const allSorted = [...ledger.entries]
      .filter((e) => !e.isOpening)
      .filter((e) => {
        if (vouchersFilter === 'receipt') return e.entryType === 'receipt';
        if (vouchersFilter === 'payment') return e.entryType === 'payment';
        if (vouchersFilter === 'remit') return e.entryType === 'remittance' || e.entryType === 'exchange';
        if (vouchersFilter === 'journal') return e.entryType === 'simple' || e.entryType === 'compound';
        if (vouchersFilter === 'linked') return e.entryType === 'sale' || e.entryType === 'purchase';
        return true;
      })
      .sort((a, b) => {
        const d = String(b.date || '').localeCompare(String(a.date || ''));
        if (d !== 0) return d;
        return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
      });

    return `
      <div class="stack-sm">
        <div class="acc-actions-grid" aria-label="إضافة سند أو قيد">
          <button type="button" class="acc-act-btn ok" id="btn-acc-new-receipt">${icon('download')}<span>سند قبض</span></button>
          <button type="button" class="acc-act-btn danger" id="btn-acc-new-payment">${icon('upload')}<span>سند صرف</span></button>
          <button type="button" class="acc-act-btn brand" id="btn-acc-new-remit">${icon('share')}<span>حوالة</span></button>
          <button type="button" class="acc-act-btn neutral" id="btn-acc-new-fx">${icon('refresh')}<span>صرف عملات</span></button>
        </div>

        <div class="acc-chip-row">
          ${[
            ['all', 'الكل'],
            ['receipt', 'قبض'],
            ['payment', 'صرف'],
            ['remit', 'حوالات وصرف'],
            ['journal', 'قيود'],
            ['linked', 'مرتبطة بالفواتير'],
          ]
            .map(([id, lbl]) => `<button type="button" class="chip ${vouchersFilter === id ? 'active' : ''}" data-v-filter="${id}">${lbl}</button>`)
            .join('')}
        </div>

        <div class="stack-xs">
          ${
            allSorted.length
              ? allSorted
                  .slice(0, 100)
                  .map((e) => {
                    const sum = getManualEntrySummary(e, ledger.accountsMap);
                    const tone =
                      e.entryType === 'receipt' || e.entryType === 'sale'
                        ? 'ok'
                        : e.entryType === 'payment' || e.entryType === 'purchase'
                          ? 'warn'
                          : 'neutral';
                    const isFx = e.entryType === 'exchange';
                    return `
                  <article class="acc-entity-card">
                    <div class="row-between" style="align-items:flex-start;gap:8px;">
                      <div class="flex-1" style="min-width:0;">
                        <div class="row" style="gap:6px;flex-wrap:wrap;">
                          <span class="badge badge-${tone === 'neutral' ? 'ok' : tone}">${escapeHtml(ENTRY_TYPES[e.entryType]?.label || e.entryType)}</span>
                          <strong class="num text-xs">${escapeHtml(e.refNumber || '')}</strong>
                          <span class="text-xs text-muted">${formatDateArabic(e.date)}</span>
                        </div>
                        <div class="acc-row-title mt-1">${escapeHtml(e.memo || '')}</div>
                        <div class="text-xs text-muted">مدين: ${escapeHtml(sum.debitsLabel)} ← دائن: ${escapeHtml(sum.creditsLabel)}</div>
                      </div>
                      <div class="fw-bold" style="white-space:nowrap;">${formatMoney(sum.total, e.currency)}</div>
                    </div>
                    ${
                      !e.isSynthetic
                        ? `
                      <div class="acc-card-actions">
                        <button type="button" class="btn btn-soft btn-xs" data-wa-entry="${escapeHtml(e.id)}">${icon('whatsapp')} مشاركة</button>
                        ${!isFx && e.entryType !== 'remittance' ? `<button type="button" class="btn btn-secondary btn-xs" data-edit-entry="${escapeHtml(e.id)}">${icon('edit')} تعديل</button>` : ''}
                        <button type="button" class="btn btn-secondary btn-xs text-danger" data-del-entry="${escapeHtml(e.id)}">${icon('trash')} ${isFx ? 'حذف الزوج' : 'حذف'}</button>
                      </div>`
                        : `<div class="text-xs text-muted mt-1">مُرحّل تلقائياً من ${e.sourceType === 'sale' ? 'الكاشير' : 'فواتير المشتريات'}</div>`
                    }
                  </article>`;
                  })
                  .join('')
              : `<div class="card empty-state"><p>لا توجد سندات أو قيود مسجلة بعد.</p></div>`
          }
        </div>
      </div>
    `;
  };

  // --- Sub-view: Debts (Customers / Suppliers) ---
  const renderDebts = () => {
    const isCustomers = debtsMode === 'customers';
    const list = isCustomers ? overview.customers : overview.suppliers;
    const totals = isCustomers ? overview.customerOwedByCurrency : overview.supplierOwedByCurrency;

    return `
      <div class="stack-sm">
        <div class="segmented segmented-2" role="tablist">
          <button type="button" class="seg-btn ${isCustomers ? 'active' : ''}" data-debts-mode="customers">
            ${icon('userPlus')} ديون العملاء (${overview.customers.length})
          </button>
          <button type="button" class="seg-btn ${!isCustomers ? 'active' : ''}" data-debts-mode="suppliers">
            ${icon('store')} ديون الموردين (${overview.suppliers.length})
          </button>
        </div>

        <div class="acc-kpi-card ${isCustomers ? 'cust' : 'sup'}">
          <div class="acc-kpi-lbl">${isCustomers ? 'إجمالي ما لنا عند العملاء' : 'إجمالي ما علينا للموردين'}</div>
          <div class="acc-kpi-vals">
            ${
              Object.entries(totals || {}).filter(([, v]) => Math.abs(v) > 0).length
                ? Object.entries(totals)
                    .filter(([, v]) => Math.abs(v) > 0)
                    .map(([cur, amt]) => `<span class="acc-cur-val ${isCustomers ? 'danger' : 'ok'}">${formatMoney(amt, cur)}</span>`)
                    .join('')
                : `<span class="acc-cur-val neutral">لا توجد ديون قائمة</span>`
            }
          </div>
        </div>

        ${
          !isCustomers && unclassifiedAll.length > 0
            ? `
          <div class="acc-hint-banner">
            ${icon('alertTriangle')}
            <div class="flex-1">
              <strong>${unclassifiedAll.length} فاتورة مشتريات قديمة غير مصنفة (نقد/آجل).</strong>
              <div class="text-xs text-muted">صنّفها لتُحسب في رصيد المورد.</div>
            </div>
            ${
              onClassifySupplierInvoices
                ? `<button type="button" class="btn btn-soft btn-xs" id="btn-classify-all-credit">اعتمادها آجلة</button>`
                : ''
            }
          </div>`
            : ''
        }

        <div class="stack-xs">
          ${
            list.length
              ? list
                  .map(
                    (party) => `
                <article class="acc-entity-card">
                  <div class="row-between" style="align-items:flex-start;gap:8px;">
                    <div class="flex-1" style="min-width:0;">
                      <div class="acc-row-title">${escapeHtml(party.name)}</div>
                      <div class="acc-row-sub">${party.phone ? `<span class="num" dir="ltr">${escapeHtml(party.phone)}</span>` : isCustomers ? 'عميل' : 'مورد'}</div>
                      <div class="acc-pills-wrap mt-1">${renderAccountBalancePills(party)}</div>
                    </div>
                  </div>
                  <div class="acc-card-actions">
                    <button type="button" class="btn ${isCustomers ? 'btn-primary' : 'btn-soft'} btn-xs" data-party-voucher="${escapeHtml(party.id)}" data-party-vtype="${isCustomers ? 'receipt' : 'payment'}">
                      ${icon(isCustomers ? 'download' : 'upload')} ${isCustomers ? 'سند قبض' : 'سند صرف'}
                    </button>
                    <button type="button" class="btn btn-secondary btn-xs" data-open-statement="${escapeHtml(party.id)}">${icon('fileText')} كشف حساب</button>
                    <button type="button" class="btn btn-whatsapp btn-xs" data-wa-statement="${escapeHtml(party.id)}">${icon('whatsapp')} واتساب</button>
                  </div>
                </article>`
                  )
                  .join('')
              : `<div class="card empty-state"><p>${isCustomers ? 'لا يوجد عملاء بعد.' : 'لا يوجد موردون بعد.'}</p></div>`
          }
        </div>
      </div>
    `;
  };

  // --- Sub-view: Statement ---
  const renderStatement = () => {
    const activeId = statementAccountId || SYSTEM_ACCOUNT_IDS.CASH_MAIN;
    const activeCur = CURRENCIES[statementCurrency] ? statementCurrency : defaultCur;
    const account = ledger.accountsMap.get(activeId) || ledger.accounts[0];
    const statement = buildAccountStatement({
      ledger,
      accountId: account?.id || activeId,
      currency: activeCur,
      fromDate: statementFromDate,
      toDate: statementToDate,
    });

    return `
      <div class="stack-sm">
        <div class="row-between">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-stmt-back">${icon('arrowRight')} رجوع</button>
          <button type="button" class="btn btn-soft btn-sm" id="btn-stmt-quick-voucher">
            ${icon(account?.type === 'supplier' ? 'upload' : 'download')}
            ${account?.type === 'supplier' ? 'سند صرف' : 'سند قبض'}
          </button>
        </div>

        <section class="card stack-sm">
          <div class="form-grid-2">
            <div class="field" style="margin:0;">
              <label for="stmt-acc">الحساب</label>
              <select id="stmt-acc" class="select">${buildGroupedAccountOptions(ledger.accounts, { selectedId: account?.id || activeId })}</select>
            </div>
            <div class="field" style="margin:0;">
              <label for="stmt-cur">العملة</label>
              <select id="stmt-cur" class="select">
                ${getCurrencyList().map((c) => `<option value="${c.code}" ${c.code === activeCur ? 'selected' : ''}>${escapeHtml(c.code)} — ${escapeHtml(c.name)}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="form-grid-2">
            <div class="field" style="margin:0;">
              <label for="stmt-from">من تاريخ</label>
              <input id="stmt-from" type="date" class="input" value="${escapeHtml(statementFromDate)}" />
            </div>
            <div class="field" style="margin:0;">
              <label for="stmt-to">إلى تاريخ</label>
              <input id="stmt-to" type="date" class="input" value="${escapeHtml(statementToDate)}" />
            </div>
          </div>
          <div class="acc-card-actions" style="margin-top:4px;">
            <button type="button" class="btn btn-whatsapp btn-sm" id="btn-stmt-wa">${icon('whatsapp')} واتساب</button>
            <button type="button" class="btn btn-soft btn-sm" id="btn-stmt-csv">${icon('download')} Excel/CSV</button>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-stmt-print">${icon('printer')} طباعة</button>
          </div>
        </section>

        <section class="acc-stmt-summary">
          <div>
            <span>رصيد سابق</span>
            <strong>${formatMoney(statement.opening.amount, activeCur)} <small>${escapeHtml(statement.opening.shortLabel)}</small></strong>
          </div>
          <div>
            <span>إجمالي المدين</span>
            <strong>${formatMoney(statement.periodDebit, activeCur)}</strong>
          </div>
          <div>
            <span>إجمالي الدائن</span>
            <strong>${formatMoney(statement.periodCredit, activeCur)}</strong>
          </div>
          <div class="final">
            <span>الرصيد النهائي</span>
            <strong>${formatMoney(statement.closing.amount, activeCur)} <small>${escapeHtml(statement.closing.detailLabel)}</small></strong>
          </div>
        </section>

        <section class="card" style="padding:8px;overflow-x:auto;">
          <table class="acc-stmt-table">
            <thead>
              <tr>
                <th>التاريخ</th>
                <th>المرجع / البيان</th>
                <th>مدين</th>
                <th>دائن</th>
                <th>الرصيد</th>
              </tr>
            </thead>
            <tbody>
              <tr class="opening-row">
                <td class="num">${escapeHtml(statement.fromDate || '—')}</td>
                <td>رصيد افتتاحي / سابق</td>
                <td class="num">${statement.opening.side === 'debit' && statement.opening.amount > 0 ? formatMoney(statement.opening.amount, activeCur, { showSymbol: false }) : '—'}</td>
                <td class="num">${statement.opening.side === 'credit' && statement.opening.amount > 0 ? formatMoney(statement.opening.amount, activeCur, { showSymbol: false }) : '—'}</td>
                <td class="num">${formatMoney(statement.opening.amount, activeCur, { showSymbol: false })} <small>${escapeHtml(statement.opening.shortLabel)}</small></td>
              </tr>
              ${
                statement.rows.length
                  ? statement.rows
                      .map(
                        (r) => `
                    <tr ${!r.isSynthetic && r.entryType !== 'exchange' && r.entryType !== 'remittance' ? `data-edit-entry="${escapeHtml(r.entryId)}" class="clickable"` : ''}>
                      <td class="num" style="white-space:nowrap;">${escapeHtml(r.date)}</td>
                      <td>
                        <div class="fw-semi">${escapeHtml(r.typeLabel)} ${r.refNumber ? `<span class="num text-xs">${escapeHtml(r.refNumber)}</span>` : ''}</div>
                        <div class="text-xs text-muted">${escapeHtml(r.memo || r.counterparty || '')}</div>
                      </td>
                      <td class="num">${r.debit > 0 ? formatMoney(r.debit, activeCur, { showSymbol: false }) : '—'}</td>
                      <td class="num">${r.credit > 0 ? formatMoney(r.credit, activeCur, { showSymbol: false }) : '—'}</td>
                      <td class="num">${formatMoney(r.runningAmount, activeCur, { showSymbol: false })} <small>${escapeHtml(r.runningLabel)}</small></td>
                    </tr>`
                      )
                      .join('')
                  : `<tr><td colspan="5" style="text-align:center;padding:18px;color:var(--ink-muted);">لا توجد حركات بهذه العملة خلال الفترة المحددة</td></tr>`
              }
            </tbody>
          </table>
        </section>
      </div>
    `;
  };

  const showTopTabs = subTab !== 'statement' && subTab !== 'group';

  const html = `
    <div class="stack view-enter acc-view">
      ${
        showTopTabs
          ? `
        <div class="row-between">
          <div>
            <h2 class="section-title" style="font-size:1.08rem;">${icon('cash')} المحاسبة والصناديق</h2>
            <p class="text-xs text-muted" style="margin:2px 0 0;">تصنيفات مخصصة • أرصدة لكل عملة • دون إنترنت</p>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-acc-back">${icon('arrowRight')} رجوع</button>
        </div>

        <nav class="acc-tabs" role="tablist" aria-label="أقسام المحاسبة">
          ${[
            ['overview', 'التصنيفات'],
            ['vouchers', 'السندات'],
            ['debts', 'الديون'],
            ['statement', 'كشف حساب'],
          ]
            .map(
              ([id, lbl]) =>
                `<button type="button" class="acc-tab ${subTab === id ? 'active' : ''}" data-acc-tab="${id}" role="tab" aria-selected="${subTab === id}">${lbl}</button>`
            )
            .join('')}
        </nav>`
          : ''
      }

      ${
        subTab === 'group'
          ? renderGroup()
          : subTab === 'vouchers'
            ? renderVouchers()
            : subTab === 'debts'
              ? renderDebts()
              : subTab === 'statement'
                ? renderStatement()
                : renderOverview()
      }
    </div>
  `;

  return {
    html,
    bind(root) {
      root.querySelector('#btn-acc-back')?.addEventListener('click', () => onBack?.());
      root.querySelector('#btn-grp-back')?.addEventListener('click', () => onStateChange?.({ subTab: 'overview' }));
      root.querySelector('#btn-stmt-back')?.addEventListener('click', () => {
        onStateChange?.({ subTab: statementReturnTab || 'overview' });
      });

      root.querySelectorAll('[data-acc-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const next = btn.dataset.accTab;
          if (next === 'statement' && !statementAccountId) {
            goToStatement(SYSTEM_ACCOUNT_IDS.CASH_MAIN, activeDashCur, subTab);
            return;
          }
          onStateChange?.({ subTab: next });
        });
      });

      root.querySelectorAll('[data-dash-cur]').forEach((btn) => {
        btn.addEventListener('click', () => onStateChange?.({ dashboardCurrency: btn.dataset.dashCur }));
      });

      // 3x3 Quick Action Grid
      root.querySelector('#sa-new-voucher')?.addEventListener('click', () => {
        openQuickVoucherPicker({
          onPick(kind) {
            if (kind === 'remittance') openRemit();
            else if (kind === 'exchange') openFx();
            else openVoucher({ type: kind });
          },
        });
      });
      root.querySelector('#sa-new-remit')?.addEventListener('click', () => openRemit());
      root.querySelector('#sa-statement')?.addEventListener('click', () => goToStatement(statementAccountId || SYSTEM_ACCOUNT_IDS.CASH_MAIN, activeDashCur, 'overview'));
      root.querySelector('#sa-cashier')?.addEventListener('click', () => onOpenCashier?.());
      root.querySelector('#sa-journal')?.addEventListener('click', () => openVoucher({ type: 'simple' }));
      root.querySelector('#sa-vouchers')?.addEventListener('click', () => onStateChange?.({ subTab: 'vouchers' }));
      root.querySelector('#sa-new-invoice')?.addEventListener('click', () => onOpenScan?.());
      root.querySelector('#sa-exchange')?.addEventListener('click', () => openFx());
      root.querySelector('#sa-search')?.addEventListener('click', () => {
        openGlobalAccountSearchModal({
          ledger,
          overview,
          groups: effectiveGroups,
          onOpenStatement: (accId) => goToStatement(accId, activeDashCur, subTab),
          onQuickVoucher: openQuickForAccount,
        });
      });

      // Categories Grid
      root.querySelector('#btn-acc-new-group')?.addEventListener('click', () => openGrpModal(null));
      root.querySelector('#btn-sa-fab-group')?.addEventListener('click', () => openGrpModal(null));
      root.querySelectorAll('[data-open-group]').forEach((card) => {
        card.addEventListener('click', () => {
          onStateChange?.({
            subTab: 'group',
            activeGroupId: card.dataset.openGroup,
            groupCurrency: activeDashCur,
            groupSearchQuery: '',
            showGroupSearch: false,
          });
        });
      });

      // Group Detail bindings
      const activeGroupObj = effectiveGroups.find((g) => g.id === activeGroupId) || effectiveGroups[0];
      root.querySelector('#btn-grp-edit')?.addEventListener('click', () => openGrpModal(activeGroupObj));
      root.querySelector('#btn-grp-toggle-search')?.addEventListener('click', () => {
        onStateChange?.({ showGroupSearch: !showGroupSearch });
      });
      root.querySelector('#grp-search-input')?.addEventListener('change', (e) => {
        onStateChange?.({ groupSearchQuery: e.target.value });
      });
      root.querySelector('#grp-search-input')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') onStateChange?.({ groupSearchQuery: e.target.value });
      });
      root.querySelectorAll('[data-grp-period]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const period = btn.dataset.grpPeriod;
          const range = computePeriodDateRange(period, todayISO());
          onStateChange?.({ groupPeriod: period, groupFromDate: range.fromDate, groupToDate: range.toDate });
        });
      });
      root.querySelector('#grp-sort-by')?.addEventListener('change', (e) => {
        onStateChange?.({ groupSortBy: e.target.value });
      });
      root.querySelectorAll('[data-grp-dir]').forEach((btn) => {
        btn.addEventListener('click', () => onStateChange?.({ groupSortDir: btn.dataset.grpDir }));
      });
      root.querySelector('#grp-cur-check')?.addEventListener('change', (e) => {
        onStateChange?.({ groupFilterByCurrency: Boolean(e.target.checked) });
      });
      root.querySelector('#grp-cur-select')?.addEventListener('change', (e) => {
        onStateChange?.({ groupCurrency: e.target.value });
      });
      root.querySelector('#grp-from-date')?.addEventListener('change', (e) => {
        onStateChange?.({ groupFromDate: e.target.value });
      });
      root.querySelector('#grp-to-date')?.addEventListener('change', (e) => {
        onStateChange?.({ groupToDate: e.target.value });
      });
      root.querySelector('#btn-grp-prev-period')?.addEventListener('click', () => {
        const next = shiftDateRange(groupPeriod, groupFromDate, groupToDate, -1);
        onStateChange?.({ groupFromDate: next.fromDate, groupToDate: next.toDate });
      });
      root.querySelector('#btn-grp-next-period')?.addEventListener('click', () => {
        const next = shiftDateRange(groupPeriod, groupFromDate, groupToDate, 1);
        onStateChange?.({ groupFromDate: next.fromDate, groupToDate: next.toDate });
      });
      root.querySelector('#btn-grp-export')?.addEventListener('click', () => {
        const sum = buildGroupSummary({
          ledger,
          customGroups,
          groupId: activeGroupObj.id,
          currency: activeGrpCur,
          filterByCurrency: groupFilterByCurrency,
          fromDate: groupFromDate,
          toDate: groupToDate,
          sortBy: groupSortBy,
          sortDir: groupSortDir,
          searchQuery: groupSearchQuery,
        });
        const safeName = String(activeGroupObj.name || 'group').replace(/[^\p{L}\p{N}_-]+/gu, '_');
        downloadFile(buildGroupCsv(sum), `تقرير-مجموعة-${safeName}-${sum.currency}-${todayISO()}.csv`, 'text/csv;charset=utf-8;');
        showToast('تم تصدير تقرير المجموعة بنجاح', 'ok');
      });
      root.querySelector('#btn-sa-fab-acc')?.addEventListener('click', () => {
        openAccModal({ defaultType: activeGroupObj?.defaultType || 'customer', defaultGroupId: activeGroupObj?.id });
      });
      root.querySelectorAll('[data-grp-add-v]').forEach((btn) => {
        btn.addEventListener('click', () => openQuickForAccount(btn.dataset.grpAddV));
      });

      // Shared voucher/account actions
      root.querySelectorAll('[data-v-filter]').forEach((btn) => {
        btn.addEventListener('click', () => onStateChange?.({ vouchersFilter: btn.dataset.vFilter }));
      });
      root.querySelectorAll('[data-debts-mode]').forEach((btn) => {
        btn.addEventListener('click', () => onStateChange?.({ debtsMode: btn.dataset.debtsMode }));
      });
      root.querySelector('#btn-acc-new-receipt')?.addEventListener('click', () => openVoucher({ type: 'receipt' }));
      root.querySelector('#btn-acc-new-payment')?.addEventListener('click', () => openVoucher({ type: 'payment' }));
      root.querySelector('#btn-acc-new-remit')?.addEventListener('click', () => openRemit());
      root.querySelector('#btn-acc-new-fx')?.addEventListener('click', () => openFx());

      root.querySelectorAll('[data-open-statement]').forEach((el) => {
        el.addEventListener('click', () => goToStatement(el.dataset.openStatement));
      });
      root.querySelectorAll('[data-edit-acc]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const acc = ledger.accountsMap.get(btn.dataset.editAcc);
          if (acc) openAccModal({ account: acc });
        });
      });
      root.querySelectorAll('[data-del-acc]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const accId = btn.dataset.delAcc;
          const acc = ledger.accountsMap.get(accId);
          if (!acc) return;
          const used = ledger.entries.some((e) => !e.isOpening && (e.lines || []).some((l) => l.accountId === accId));
          if (used) {
            showToast('لا يمكن حذف حساب مرتبط بحركات. احذف حركاته أولاً.', 'warn', 4200);
            return;
          }
          if (!confirm(`حذف الحساب "${acc.name}"؟`)) return;
          try {
            await deleteAccount(accId);
            showToast(`تم حذف "${acc.name}"`, 'ok');
            onRerender?.();
          } catch (err) {
            showToast(err?.message || 'تعذر حذف الحساب', 'danger');
          }
        });
      });
      root.querySelectorAll('[data-edit-entry]').forEach((el) => {
        el.addEventListener('click', () => {
          const je = journalEntries.find((x) => x.id === el.dataset.editEntry);
          if (je) openVoucher({ editEntry: je });
        });
      });
      root.querySelectorAll('[data-del-entry]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const je = journalEntries.find((x) => x.id === btn.dataset.delEntry);
          if (!je) return;
          const msg = je.fxGroupId
            ? `حذف عمليتَي صرف العملات (${je.refNumber}) معاً؟`
            : `حذف ${ENTRY_TYPES[je.entryType]?.label || 'القيد'} (${je.refNumber})؟`;
          if (!confirm(msg)) return;
          try {
            await deleteJournalEntry(je.id);
            showToast('تم الحذف بنجاح', 'ok');
            onRerender?.();
          } catch (err) {
            showToast(err?.message || 'تعذر الحذف', 'danger');
          }
        });
      });
      root.querySelectorAll('[data-wa-entry]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const je = journalEntries.find((x) => x.id === btn.dataset.waEntry);
          if (!je) return;
          openWhatsAppText(buildVoucherWhatsAppText(je, ledger.accountsMap, settings.storeName || 'تموينات التعاون'));
        });
      });
      root.querySelectorAll('[data-party-voucher]').forEach((btn) => {
        btn.addEventListener('click', () => {
          openVoucher({ type: btn.dataset.partyVtype || 'receipt', presetCounterpartyId: btn.dataset.partyVoucher });
        });
      });
      root.querySelectorAll('[data-wa-statement]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const accId = btn.dataset.waStatement;
          const acc = ledger.accountsMap.get(accId);
          const cur = subTab === 'group' ? activeGrpCur : getAccountBalancesList(overview.balanceMap, accId, { hideZero: true })[0]?.currency || activeDashCur;
          const stmt = buildAccountStatement({ ledger, accountId: accId, currency: cur });
          openWhatsAppText(buildStatementWhatsAppText(stmt, acc, settings.storeName || 'تموينات التعاون'), acc?.phone || '');
        });
      });
      root.querySelector('#btn-classify-all-credit')?.addEventListener('click', async () => {
        if (!confirm(`تحويل ${unclassifiedAll.length} فاتورة مشتريات قديمة إلى «آجل» ليتم احتسابها في ديون الموردين؟`)) return;
        await onClassifySupplierInvoices?.(unclassifiedAll.map((i) => i.id), 'credit');
      });

      // Statement controls
      root.querySelector('#stmt-acc')?.addEventListener('change', (e) => onStateChange?.({ statementAccountId: e.target.value }));
      root.querySelector('#stmt-cur')?.addEventListener('change', (e) => onStateChange?.({ statementCurrency: e.target.value }));
      root.querySelector('#stmt-from')?.addEventListener('change', (e) => onStateChange?.({ statementFromDate: e.target.value }));
      root.querySelector('#stmt-to')?.addEventListener('change', (e) => onStateChange?.({ statementToDate: e.target.value }));

      const currentStmtContext = () => {
        const activeId = statementAccountId || SYSTEM_ACCOUNT_IDS.CASH_MAIN;
        const activeCur = CURRENCIES[statementCurrency] ? statementCurrency : defaultCur;
        const account = ledger.accountsMap.get(activeId) || ledger.accounts[0];
        const statement = buildAccountStatement({ ledger, accountId: account?.id || activeId, currency: activeCur, fromDate: statementFromDate, toDate: statementToDate });
        return { account, statement };
      };
      root.querySelector('#btn-stmt-quick-voucher')?.addEventListener('click', () => {
        const { account, statement } = currentStmtContext();
        openVoucher({
          type: account?.type === 'supplier' ? 'payment' : 'receipt',
          presetCounterpartyId: isBoxAccount(account) ? '' : account?.id || '',
          presetCurrency: statement.currency,
        });
      });
      root.querySelector('#btn-stmt-wa')?.addEventListener('click', async () => {
        const { account, statement } = currentStmtContext();
        const text = buildStatementWhatsAppText(statement, account, settings.storeName || 'تموينات التعاون');
        await copyToClipboard(text);
        openWhatsAppText(text, account?.phone || '');
      });
      root.querySelector('#btn-stmt-csv')?.addEventListener('click', () => {
        const { account, statement } = currentStmtContext();
        const safeName = String(account?.name || 'account').replace(/[^\p{L}\p{N}_-]+/gu, '_');
        downloadFile(buildStatementCsv(statement, account), `كشف-حساب-${safeName}-${statement.currency}-${todayISO()}.csv`, 'text/csv;charset=utf-8;');
        showToast('تم تصدير كشف الحساب بصيغة CSV بنجاح', 'ok');
      });
      root.querySelector('#btn-stmt-print')?.addEventListener('click', () => {
        const { account, statement } = currentStmtContext();
        printStatementSheet(statement, account, settings);
      });
    },
  };
}
