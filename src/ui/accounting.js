// Accounting Module UI («الحسابات والصناديق والسندات والديون»)
// Phase 1 competing with Smart Accountant Pro: Accounts & Cash/Bank Boxes,
// Receipt & Payment Vouchers, Simple & Compound Journal Entries, Customer & Supplier Debts
// strictly separated per currency, and full chronological Account Statements.
import {
  ACCOUNT_TYPES,
  ENTRY_TYPES,
  PAYMENT_METHODS,
  SYSTEM_ACCOUNT_IDS,
  buildAccountStatement,
  buildCompoundJournalEntry,
  buildEffectiveLedger,
  buildPaymentEntry,
  buildReceiptEntry,
  buildSimpleJournalEntry,
  buildStatementCsv,
  buildStatementWhatsAppText,
  buildVoucherWhatsAppText,
  computeAccountingOverview,
  getAccountBalancesList,
  getCurrencyList,
  getUnclassifiedInvoices,
  isBoxAccount,
  makeVoucherRef,
  validateAccountForSave,
  validateJournalEntry,
} from '../core/accounting.js';
import {
  deleteAccount,
  deleteJournalEntry,
  getAccountsSync,
  getJournalEntriesSync,
  getNextAccountingSeq,
  saveAccount,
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
        // ignore print errors
      }
    }, 250);
  } else {
    showToast('اسمح بفتح النوافذ للطباعة أو صدّر CSV / واتساب', 'warn', 3600);
  }
}

function balanceToneClass(accountType, side) {
  if (side === 'zero') return 'neutral';
  if (accountType === 'customer') return side === 'debit' ? 'warn' : 'ok';
  if (accountType === 'supplier') return side === 'credit' ? 'danger' : 'ok';
  if (accountType === 'cash' || accountType === 'bank') return side === 'debit' ? 'ok' : 'danger';
  return 'neutral';
}

function renderCurrencyMapBadges(mapObj, emptyLabel = '0', cls = '') {
  const entries = Object.entries(mapObj || {}).filter(([, amt]) => Math.abs(Number(amt) || 0) >= 0.005);
  if (!entries.length) {
    return `<span class="acc-cur-val neutral">${escapeHtml(emptyLabel)}</span>`;
  }
  return entries
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([cur, amt]) => `<span class="acc-cur-val ${cls}">${formatMoney(amt, cur)}</span>`)
    .join('');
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
    phone: acc.phone || '',
    notes: acc.notes || '',
    linkedEntityKey: acc.linkedEntityKey || normalizeArabic(acc.name),
    openingBalances: acc.openingBalances || {},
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
// Modals: Add/Edit Account & Receipt/Payment/Simple/Compound Vouchers
// ============================================================================

export function openAccountFormModal({
  account = null,
  defaultType = 'customer',
  ledger,
  settings = {},
  onSaved,
}) {
  const isEdit = Boolean(account && !account.isVirtual);
  const initialType = account?.type || defaultType;
  const currencies = getCurrencyList();
  const existingObs = account?.openingBalances || {};

  const bodyHtml = `
    <div class="stack-sm">
      <div class="form-grid-2">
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
        <div class="field">
          <label for="acc-f-code">رقم الحساب (اختياري)</label>
          <input id="acc-f-code" class="input num" dir="ltr" placeholder="مثال: 102" value="${escapeHtml(account?.code || '')}" />
        </div>
      </div>
      <div class="field">
        <label for="acc-f-name">اسم الحساب / الصندوق / العميل / المورد *</label>
        <input id="acc-f-name" class="input" placeholder="مثال: محفظة جوالي / البقالة الشرقية" value="${escapeHtml(account?.name || '')}" />
      </div>
      <div class="field">
        <label for="acc-f-phone">رقم الهاتف / واتساب (اختياري)</label>
        <input id="acc-f-phone" type="tel" class="input num" dir="ltr" placeholder="9677XXXXXXXX" value="${escapeHtml(account?.phone || '')}" />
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
                    <option value="debit" ${side === 'debit' ? 'selected' : ''}>مدين / عليه / متاح</option>
                    <option value="credit" ${side === 'credit' ? 'selected' : ''}>دائن / له</option>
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
    title: isEdit ? 'تعديل حساب' : account?.isVirtual ? 'تثبيت بيانات الحساب' : 'إضافة حساب / صندوق جديد',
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
        const code = backdrop.querySelector('#acc-f-code')?.value?.trim() || '';
        const phone = backdrop.querySelector('#acc-f-phone')?.value?.trim() || '';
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
          code,
          phone,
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

  // Extract initial values when editing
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
          <label for="v-party">${effectiveType === 'receipt' ? 'استلمنا من (الحساب الدائن) *' : 'صُرف إلى (الحساب المدين) *'}</label>
          <select id="v-party" class="select">
            <option value="">— اختر الحساب —</option>
            ${buildGroupedAccountOptions(accounts, { selectedId: initCounterpartyId, excludeIds: [] })}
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
          el.addEventListener('change', () => {
            compoundLines[Number(el.dataset.jeAcc)].accountId = el.value;
          });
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
          el.addEventListener('input', () => {
            compoundLines[Number(el.dataset.jeMemo)].memo = el.value;
          });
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
          // Persist any virtual supplier/customer accounts referenced in the entry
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

// ============================================================================
// Main Accounting View Renderer
// ============================================================================

export function renderAccountingView({
  subTab = 'overview', // 'overview' | 'accounts' | 'vouchers' | 'debts' | 'statement'
  statementAccountId = '',
  statementCurrency = '',
  statementFromDate = '',
  statementToDate = '',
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
  onClassifySupplierInvoices,
}) {
  const defaultCur = settings.defaultCurrency || 'YER';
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
    openAccountingVoucherModal({
      ...opts,
      ledger,
      settings,
      onSaved: () => onRerender?.(),
    });

  const openAccModal = (opts) =>
    openAccountFormModal({
      ...opts,
      ledger,
      settings,
      onSaved: () => onRerender?.(),
    });

  const goToStatement = (accId, cur = '') => {
    const accBalances = getAccountBalancesList(overview.balanceMap, accId, { hideZero: true });
    const chosenCur = cur || accBalances[0]?.currency || defaultCur;
    onStateChange?.({
      subTab: 'statement',
      statementAccountId: accId,
      statementCurrency: chosenCur,
      statementFromDate: '',
      statementToDate: '',
    });
  };

  // --- Sub-view: Overview ---
  const renderOverview = () => `
    <div class="stack-sm">
      <div class="acc-summary-grid">
        <div class="acc-kpi-card cash">
          <div class="acc-kpi-lbl">${icon('cash')} رصيد الصناديق والبنوك</div>
          <div class="acc-kpi-vals">${renderCurrencyMapBadges(overview.cashTotalsByCurrency, '0 ' + defaultCur, 'ok')}</div>
        </div>
        <div class="acc-kpi-card cust">
          <div class="acc-kpi-lbl">${icon('userPlus')} لنا عند العملاء (مدين)</div>
          <div class="acc-kpi-vals">${renderCurrencyMapBadges(overview.customerOwedByCurrency, 'لا توجد ديون', 'warn')}</div>
        </div>
        <div class="acc-kpi-card sup">
          <div class="acc-kpi-lbl">${icon('store')} علينا للموردين (دائن)</div>
          <div class="acc-kpi-vals">${renderCurrencyMapBadges(overview.supplierOwedByCurrency, 'لا توجد ديون', 'danger')}</div>
        </div>
      </div>

      <section class="acc-actions-grid" aria-label="إجراءات محاسبية سريعة">
        <button type="button" class="acc-act-btn ok" id="btn-acc-new-receipt">
          ${icon('download')}<span>سند قبض</span>
        </button>
        <button type="button" class="acc-act-btn danger" id="btn-acc-new-payment">
          ${icon('upload')}<span>سند صرف</span>
        </button>
        <button type="button" class="acc-act-btn brand" id="btn-acc-new-simple">
          ${icon('refresh')}<span>قيد بسيط</span>
        </button>
        <button type="button" class="acc-act-btn neutral" id="btn-acc-new-compound">
          ${icon('list')}<span>قيد مركب</span>
        </button>
      </section>

      ${
        unclassifiedAll.length > 0
          ? `
        <div class="acc-hint-banner">
          ${icon('info')}
          <div class="flex-1">
            <strong>لديك <span class="num">${unclassifiedAll.length}</span> فاتورة مشتريات قديمة غير مصنفة (نقد/آجل).</strong>
            <div class="text-xs text-muted">لا تُحتسب كدين أو صرف تلقائياً حتى تصنفها من صفحة المورد أو عند تعديل الفاتورة.</div>
          </div>
        </div>`
          : ''
      }

      <section class="card stack-sm">
        <div class="row-between">
          <h3 class="section-title">${icon('cash')} الصناديق والبنوك (${overview.boxes.length})</h3>
          <button type="button" class="link-btn" id="btn-acc-add-box">+ صندوق/بنك</button>
        </div>
        <div class="stack-xs">
          ${overview.boxes
            .map(
              (box) => `
            <button type="button" class="acc-list-row" data-open-statement="${escapeHtml(box.id)}">
              <div class="acc-row-icon ok">${icon(ACCOUNT_TYPES[box.type]?.icon || 'cash')}</div>
              <div class="acc-row-main">
                <div class="acc-row-title">${escapeHtml(box.name)}</div>
                <div class="acc-row-sub">${escapeHtml(ACCOUNT_TYPES[box.type]?.label || '')}</div>
              </div>
              <div class="acc-row-end">${renderAccountBalancePills(box)}</div>
            </button>`
            )
            .join('')}
        </div>
      </section>

      <section class="card stack-sm">
        <div class="row-between">
          <h3 class="section-title">${icon('userPlus')} أبرز ديون العملاء</h3>
          <button type="button" class="link-btn" data-acc-tab="debts" data-debts-mode="customers">عرض الكل</button>
        </div>
        ${
          overview.customers.filter((c) => c.balances.some((b) => b.side === 'debit' && b.amount > 0)).length
            ? `<div class="stack-xs">
                ${overview.customers
                  .filter((c) => c.balances.some((b) => b.side === 'debit' && b.amount > 0))
                  .slice(0, 5)
                  .map(
                    (c) => `
                  <button type="button" class="acc-list-row" data-open-statement="${escapeHtml(c.id)}">
                    <div class="acc-row-icon warn">${icon('userPlus')}</div>
                    <div class="acc-row-main">
                      <div class="acc-row-title">${escapeHtml(c.name)}</div>
                      <div class="acc-row-sub">${c.phone ? `<span class="num" dir="ltr">${escapeHtml(c.phone)}</span>` : 'عميل'}</div>
                    </div>
                    <div class="acc-row-end">${renderAccountBalancePills(c, { hideZero: true })}</div>
                  </button>`
                  )
                  .join('')}
              </div>`
            : `<p class="text-sm text-muted" style="margin:0;">لا توجد ديون قائمة على العملاء حالياً.</p>`
        }
      </section>

      <section class="card stack-sm">
        <div class="row-between">
          <h3 class="section-title">${icon('store')} أبرز ديون الموردين</h3>
          <button type="button" class="link-btn" data-acc-tab="debts" data-debts-mode="suppliers">عرض الكل</button>
        </div>
        ${
          overview.suppliers.filter((s) => s.balances.some((b) => b.side === 'credit' && b.amount > 0)).length
            ? `<div class="stack-xs">
                ${overview.suppliers
                  .filter((s) => s.balances.some((b) => b.side === 'credit' && b.amount > 0))
                  .slice(0, 5)
                  .map(
                    (s) => `
                  <button type="button" class="acc-list-row" data-open-statement="${escapeHtml(s.id)}">
                    <div class="acc-row-icon danger">${icon('store')}</div>
                    <div class="acc-row-main">
                      <div class="acc-row-title">${escapeHtml(s.name)}</div>
                      <div class="acc-row-sub">${s.phone ? `<span class="num" dir="ltr">${escapeHtml(s.phone)}</span>` : 'مورد'}</div>
                    </div>
                    <div class="acc-row-end">${renderAccountBalancePills(s, { hideZero: true })}</div>
                  </button>`
                  )
                  .join('')}
              </div>`
            : `<p class="text-sm text-muted" style="margin:0;">لا توجد ديون مسجلة للموردين حالياً. سجّل فاتورة مشتريات كـ «آجل» أو أضف رصيداً افتتاحياً للمورد.</p>`
        }
      </section>
    </div>
  `;

  // --- Sub-view: Accounts & Boxes ---
  const renderAccounts = () => {
    const q = normalizeArabic(searchQuery);
    const enriched = ledger.accounts
      .map((a) => ({ ...a, balances: getAccountBalancesList(overview.balanceMap, a.id) }))
      .filter((a) => {
        if (accountsFilter === 'boxes' && !isBoxAccount(a)) return false;
        if (accountsFilter === 'customers' && a.type !== 'customer') return false;
        if (accountsFilter === 'suppliers' && a.type !== 'supplier') return false;
        if (accountsFilter === 'expenses' && a.type !== 'expense') return false;
        if (accountsFilter === 'equity_rev' && a.type !== 'revenue' && a.type !== 'equity') return false;
        if (q && !normalizeArabic(`${a.name} ${a.code || ''} ${a.phone || ''}`).includes(q)) return false;
        return true;
      })
      .sort((a, b) => (b.isSystem ? 1 : 0) - (a.isSystem ? 1 : 0) || a.name.localeCompare(b.name, 'ar'));

    return `
      <div class="stack-sm">
        <div class="row-between" style="gap:8px;">
          <input id="acc-search-input" class="input flex-1" placeholder="ابحث باسم الحساب أو الرقم..." value="${escapeHtml(searchQuery)}" />
          <button type="button" class="btn btn-primary btn-sm" id="btn-acc-create">${icon('plus')} حساب</button>
        </div>

        <div class="acc-chip-row" role="tablist">
          ${[
            ['all', 'الكل'],
            ['boxes', 'الصناديق والبنوك'],
            ['customers', 'العملاء'],
            ['suppliers', 'الموردون'],
            ['expenses', 'المصروفات'],
            ['equity_rev', 'إيرادات ورأس مال'],
          ]
            .map(
              ([id, lbl]) =>
                `<button type="button" class="chip ${accountsFilter === id ? 'active' : ''}" data-acc-filter="${id}">${lbl}</button>`
            )
            .join('')}
        </div>

        <div class="stack-xs">
          ${
            enriched.length
              ? enriched
                  .map(
                    (acc) => `
                <article class="acc-entity-card">
                  <div class="row" style="gap:10px;align-items:flex-start;">
                    <div class="acc-row-icon ${isBoxAccount(acc) ? 'ok' : acc.type === 'supplier' ? 'danger' : acc.type === 'customer' ? 'warn' : 'neutral'}">
                      ${icon(ACCOUNT_TYPES[acc.type]?.icon || 'fileText')}
                    </div>
                    <div class="flex-1" style="min-width:0;">
                      <div class="acc-row-title">${escapeHtml(acc.name)}</div>
                      <div class="acc-row-sub">
                        <span>${escapeHtml(ACCOUNT_TYPES[acc.type]?.label || acc.type)}</span>
                        ${acc.code ? ` • <span class="num">${escapeHtml(acc.code)}</span>` : ''}
                        ${acc.isSystem ? ` • <span class="acc-tag">أساسي</span>` : acc.isVirtual ? ` • <span class="acc-tag">تلقائي</span>` : ''}
                      </div>
                      <div class="acc-pills-wrap mt-1">${renderAccountBalancePills(acc)}</div>
                    </div>
                  </div>
                  <div class="acc-card-actions">
                    <button type="button" class="btn btn-soft btn-xs" data-open-statement="${escapeHtml(acc.id)}">${icon('fileText')} كشف</button>
                    <button type="button" class="btn btn-secondary btn-xs" data-edit-acc="${escapeHtml(acc.id)}">${icon('edit')} تعديل</button>
                    ${
                      !acc.isSystem && !acc.isVirtual
                        ? `<button type="button" class="btn btn-secondary btn-xs text-danger" data-del-acc="${escapeHtml(acc.id)}">${icon('trash')} حذف</button>`
                        : ''
                    }
                  </div>
                </article>`
                  )
                  .join('')
              : `<div class="card empty-state"><p>لا توجد حسابات مطابقة للبحث.</p></div>`
          }
        </div>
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
          <button type="button" class="acc-act-btn brand" id="btn-acc-new-simple">${icon('refresh')}<span>قيد بسيط</span></button>
          <button type="button" class="acc-act-btn neutral" id="btn-acc-new-compound">${icon('list')}<span>قيد مركب</span></button>
        </div>

        <div class="acc-chip-row">
          ${[
            ['all', 'الكل'],
            ['receipt', 'قبض'],
            ['payment', 'صرف'],
            ['journal', 'قيود'],
            ['linked', 'مرتبطة بالفواتير'],
          ]
            .map(
              ([id, lbl]) =>
                `<button type="button" class="chip ${vouchersFilter === id ? 'active' : ''}" data-v-filter="${id}">${lbl}</button>`
            )
            .join('')}
        </div>

        <div class="stack-xs">
          ${
            allSorted.length
              ? allSorted
                  .slice(0, 80)
                  .map((e) => {
                    const sum = getManualEntrySummary(e, ledger.accountsMap);
                    const tone =
                      e.entryType === 'receipt'
                        ? 'ok'
                        : e.entryType === 'payment'
                          ? 'danger'
                          : e.entryType === 'sale'
                            ? 'ok'
                            : e.entryType === 'purchase'
                              ? 'warn'
                              : 'neutral';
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
                        <div class="text-xs text-muted">
                          مدين: ${escapeHtml(sum.debitsLabel)} ← دائن: ${escapeHtml(sum.creditsLabel)}
                        </div>
                      </div>
                      <div class="fw-bold" style="white-space:nowrap;">${formatMoney(sum.total, e.currency)}</div>
                    </div>
                    ${
                      !e.isSynthetic
                        ? `
                      <div class="acc-card-actions">
                        <button type="button" class="btn btn-soft btn-xs" data-wa-entry="${escapeHtml(e.id)}">${icon('whatsapp')} مشاركة</button>
                        <button type="button" class="btn btn-secondary btn-xs" data-edit-entry="${escapeHtml(e.id)}">${icon('edit')} تعديل</button>
                        <button type="button" class="btn btn-secondary btn-xs text-danger" data-del-entry="${escapeHtml(e.id)}">${icon('trash')} حذف</button>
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

  // --- Sub-view: Customer & Supplier Debts ---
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
          <div class="acc-kpi-vals">${renderCurrencyMapBadges(totals, 'لا توجد ديون قائمة', isCustomers ? 'warn' : 'danger')}</div>
        </div>

        ${
          !isCustomers && unclassifiedAll.length > 0
            ? `
          <div class="acc-hint-banner">
            ${icon('alertTriangle')}
            <div class="flex-1">
              <strong>${unclassifiedAll.length} فاتورة مشتريات قديمة غير مصنفة (نقد/آجل).</strong>
              <div class="text-xs text-muted">صنّفها من داخل صفحة المورد أو عند تعديل الفاتورة لتُحسب في رصيده.</div>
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
                    <button type="button" class="btn btn-secondary btn-xs" data-open-statement="${escapeHtml(party.id)}">
                      ${icon('fileText')} كشف حساب
                    </button>
                    <button type="button" class="btn btn-whatsapp btn-xs" data-wa-statement="${escapeHtml(party.id)}">
                      ${icon('whatsapp')} واتساب
                    </button>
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

  // --- Sub-view: Account Statement ---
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
              <select id="stmt-acc" class="select">
                ${buildGroupedAccountOptions(ledger.accounts, { selectedId: account?.id || activeId })}
              </select>
            </div>
            <div class="field" style="margin:0;">
              <label for="stmt-cur">العملة</label>
              <select id="stmt-cur" class="select">
                ${getCurrencyList()
                  .map((c) => `<option value="${c.code}" ${c.code === activeCur ? 'selected' : ''}>${escapeHtml(c.code)} — ${escapeHtml(c.name)}</option>`)
                  .join('')}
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
                    <tr ${!r.isSynthetic ? `data-edit-entry="${escapeHtml(r.entryId)}" class="clickable"` : ''}>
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

  const html = `
    <div class="stack view-enter acc-view">
      ${
        subTab !== 'statement'
          ? `
        <div class="row-between">
          <div>
            <h2 class="section-title" style="font-size:1.08rem;">${icon('cash')} المحاسبة والصناديق</h2>
            <p class="text-xs text-muted" style="margin:2px 0 0;">قيود مزدوجة وأرصدة مستقلة لكل عملة — تعمل دون إنترنت</p>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-acc-back">${icon('arrowRight')} رجوع</button>
        </div>

        <nav class="acc-tabs" role="tablist" aria-label="أقسام المحاسبة">
          ${[
            ['overview', 'نظرة عامة'],
            ['accounts', 'الحسابات'],
            ['vouchers', 'السندات والقيود'],
            ['debts', 'الديون'],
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
        subTab === 'overview'
          ? renderOverview()
          : subTab === 'accounts'
            ? renderAccounts()
            : subTab === 'vouchers'
              ? renderVouchers()
              : subTab === 'debts'
                ? renderDebts()
                : renderStatement()
      }
    </div>
  `;

  return {
    html,
    bind(root) {
      root.querySelector('#btn-acc-back')?.addEventListener('click', () => onBack?.());
      root.querySelector('#btn-stmt-back')?.addEventListener('click', () => {
        onStateChange?.({ subTab: 'overview' });
      });

      root.querySelectorAll('[data-acc-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const patch = { subTab: btn.dataset.accTab };
          if (btn.dataset.debtsMode) patch.debtsMode = btn.dataset.debtsMode;
          onStateChange?.(patch);
        });
      });

      root.querySelectorAll('[data-acc-filter]').forEach((btn) => {
        btn.addEventListener('click', () => onStateChange?.({ accountsFilter: btn.dataset.accFilter }));
      });

      root.querySelectorAll('[data-v-filter]').forEach((btn) => {
        btn.addEventListener('click', () => onStateChange?.({ vouchersFilter: btn.dataset.vFilter }));
      });

      root.querySelectorAll('[data-debts-mode]').forEach((btn) => {
        btn.addEventListener('click', () => onStateChange?.({ debtsMode: btn.dataset.debtsMode }));
      });

      const searchInput = root.querySelector('#acc-search-input');
      searchInput?.addEventListener('change', () => {
        onStateChange?.({ searchQuery: searchInput.value });
      });
      searchInput?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') onStateChange?.({ searchQuery: searchInput.value });
      });

      root.querySelector('#btn-acc-new-receipt')?.addEventListener('click', () => openVoucher({ type: 'receipt' }));
      root.querySelector('#btn-acc-new-payment')?.addEventListener('click', () => openVoucher({ type: 'payment' }));
      root.querySelector('#btn-acc-new-simple')?.addEventListener('click', () => openVoucher({ type: 'simple' }));
      root.querySelector('#btn-acc-new-compound')?.addEventListener('click', () => openVoucher({ type: 'compound' }));
      root.querySelector('#btn-acc-add-box')?.addEventListener('click', () => openAccModal({ defaultType: 'cash' }));
      root.querySelector('#btn-acc-create')?.addEventListener('click', () => openAccModal({ defaultType: accountsFilter === 'boxes' ? 'cash' : accountsFilter === 'suppliers' ? 'supplier' : accountsFilter === 'expenses' ? 'expense' : 'customer' }));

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
            showToast('لا يمكن حذف حساب مرتبط بسندات أو قيود أو فواتير. احذف حركاته أولاً.', 'warn', 4200);
            return;
          }
          if (!confirm(`حذف الحساب "${acc.name}"؟`)) return;
          try {
            await deleteAccount(accId);
            showToast(`تم حذف الحساب "${acc.name}"`, 'ok');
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
          if (!confirm(`حذف ${ENTRY_TYPES[je.entryType]?.label || 'القيد'} (${je.refNumber})؟`)) return;
          try {
            await deleteJournalEntry(je.id);
            showToast('تم حذف السند/القيد', 'ok');
            onRerender?.();
          } catch (err) {
            showToast(err?.message || 'تعذر حذف القيد', 'danger');
          }
        });
      });

      root.querySelectorAll('[data-wa-entry]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const je = journalEntries.find((x) => x.id === btn.dataset.waEntry);
          if (!je) return;
          const text = buildVoucherWhatsAppText(je, ledger.accountsMap, settings.storeName || 'تموينات التعاون');
          openWhatsAppText(text);
        });
      });

      root.querySelectorAll('[data-party-voucher]').forEach((btn) => {
        btn.addEventListener('click', () => {
          openVoucher({
            type: btn.dataset.partyVtype || 'receipt',
            presetCounterpartyId: btn.dataset.partyVoucher,
          });
        });
      });

      root.querySelectorAll('[data-wa-statement]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const accId = btn.dataset.waStatement;
          const acc = ledger.accountsMap.get(accId);
          const balList = getAccountBalancesList(overview.balanceMap, accId, { hideZero: true });
          const cur = balList[0]?.currency || defaultCur;
          const stmt = buildAccountStatement({ ledger, accountId: accId, currency: cur });
          openWhatsAppText(
            buildStatementWhatsAppText(stmt, acc, settings.storeName || 'تموينات التعاون'),
            acc?.phone || ''
          );
        });
      });

      root.querySelector('#btn-classify-all-credit')?.addEventListener('click', async () => {
        if (!confirm(`تحويل ${unclassifiedAll.length} فاتورة مشتريات قديمة إلى «آجل» ليتم احتسابها في ديون الموردين؟`)) return;
        await onClassifySupplierInvoices?.(unclassifiedAll.map((i) => i.id), 'credit');
      });

      // Statement controls
      const stmtAcc = root.querySelector('#stmt-acc');
      const stmtCur = root.querySelector('#stmt-cur');
      const stmtFrom = root.querySelector('#stmt-from');
      const stmtTo = root.querySelector('#stmt-to');
      stmtAcc?.addEventListener('change', () => onStateChange?.({ statementAccountId: stmtAcc.value }));
      stmtCur?.addEventListener('change', () => onStateChange?.({ statementCurrency: stmtCur.value }));
      stmtFrom?.addEventListener('change', () => onStateChange?.({ statementFromDate: stmtFrom.value }));
      stmtTo?.addEventListener('change', () => onStateChange?.({ statementToDate: stmtTo.value }));

      const currentStmtContext = () => {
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
        const csv = buildStatementCsv(statement, account);
        const safeName = String(account?.name || 'account').replace(/[^\p{L}\p{N}_-]+/gu, '_');
        downloadFile(csv, `كشف-حساب-${safeName}-${statement.currency}-${todayISO()}.csv`, 'text/csv;charset=utf-8;');
        showToast('تم تصدير كشف الحساب بصيغة CSV بنجاح', 'ok');
      });

      root.querySelector('#btn-stmt-print')?.addEventListener('click', () => {
        const { account, statement } = currentStmtContext();
        printStatementSheet(statement, account, settings);
      });
    },
  };
}
