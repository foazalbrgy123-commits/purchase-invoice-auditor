// Pure Overlay: Draggable Floating Smart Assistant Avatar (56x56) + Bottom Sheet Q&A Modal
// Zero changes to existing screens, AppBar, bottom navigation, Bluetooth engine, or IndexedDB schema.
import { Capacitor } from '@capacitor/core';
import { SpeechRecognition } from '@capacitor-community/speech-recognition';
import { icon } from '../core/icons.js';
import {
  MAX_CHAT_HISTORY,
  askSmartAssistant,
  clearActiveContext,
  executeConfirmedAction,
  recordContextFromPreview,
  resolveAgentAction,
  runQuickStoreQuery,
} from '../core/smartAssistant.js';
import { escapeHtml, formatMoneyPlain } from '../core/utils.js';
import { showToast } from './modals.js';

export const DEFAULT_ASSISTANT_AVATAR = '/icons/cooperation-logo.png';
const AVATAR_KEY = 'pia_ai_avatar_dataurl';
const FAB_POS_KEY = 'pia_ai_fab_pos';
const CHAT_STORAGE_KEY = 'pia_ai_chat_history';
const DRAG_THRESHOLD_PX = 10;
const MAX_HISTORY_MESSAGES = MAX_CHAT_HISTORY; // 15 text-only messages
const MAX_UI_MESSAGES = 40;

const WELCOME_HTML = `
  <div class="pia-ai-welcome">
    اسأل أو اطلب تنفيذ عملية مباشرة (يعمل أونلاين وأوفلاين مع بطاقة تأكيد قبل أي تعديل):<br />
    • «كم سعر الحبة من ماء شملان؟» أو «عدّل عدد حباته إلى 24»<br />
    • «فاتورة بقالة الأمل: 2 كرتون ماء، 1 سكر»<br />
    • «عدّل سعر بيع زيت الجبل إلى 4,500»<br />
    • «مبيعات اليوم» / «الآجل والديون» / «زيادات الأسعار»
  </div>
`;

let initialized = false;
let fabBtn = null;
let fabImg = null;
let statusDot = null;
let backdropEl = null;
let sheetEl = null;
let messagesEl = null;
let inputEl = null;
let sendBtn = null;
let micBtn = null;
let dictationBannerEl = null;
let sheetOnlinePill = null;
let recognition = null;
let isListening = false;
let isContinuousDictating = false;
let dictationRestartTimer = null;
let isBusy = false;
let activeAbortController = null;
let usingLocalFallback = false;
let getSettingsFn = () => ({});
let onOpenCashierDraftFn = null;
let conversationHistory = [];
let persistedUiMessages = [];

function saveChatState() {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(
      CHAT_STORAGE_KEY,
      JSON.stringify({
        history: conversationHistory.slice(-MAX_HISTORY_MESSAGES),
        messages: persistedUiMessages.slice(-MAX_UI_MESSAGES),
      })
    );
  } catch {
    // ignore storage quota errors
  }
}

function loadChatState() {
  try {
    if (typeof localStorage === 'undefined') return;
    const raw = JSON.parse(localStorage.getItem(CHAT_STORAGE_KEY) || 'null');
    if (raw && typeof raw === 'object') {
      if (Array.isArray(raw.history)) {
        conversationHistory = raw.history
          .filter((m) => m && typeof m.text === 'string' && m.text.trim())
          .slice(-MAX_HISTORY_MESSAGES)
          .map((m) => ({
            role: m.role === 'model' || m.role === 'assistant' ? 'model' : 'user',
            text: m.text.trim().slice(0, 1200),
          }));
      }
      if (Array.isArray(raw.messages)) {
        persistedUiMessages = raw.messages
          .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string')
          .slice(-MAX_UI_MESSAGES);
      }
    }
  } catch {
    // ignore corrupt storage
  }
}

function clearChatHistoryAndContext() {
  conversationHistory = [];
  persistedUiMessages = [];
  usingLocalFallback = false;
  clearActiveContext();
  try {
    localStorage.removeItem(CHAT_STORAGE_KEY);
  } catch {
    // ignore
  }
  if (messagesEl) {
    messagesEl.innerHTML = WELCOME_HTML;
    messagesEl.scrollTop = 0;
  }
  syncOnlineState();
  showToast('تم بدء محادثة جديدة ومسح السجل', 'ok', 2000);
}

function pushHistory(role, text) {
  const clean = String(text || '').trim();
  if (!clean) return;
  conversationHistory.push({
    role: role === 'model' || role === 'assistant' ? 'model' : 'user',
    text: clean.slice(0, 1200),
  });
  if (conversationHistory.length > MAX_HISTORY_MESSAGES) {
    conversationHistory = conversationHistory.slice(-MAX_HISTORY_MESSAGES);
  }
  saveChatState();
}

export function getAssistantAvatarUrl() {
  try {
    const custom = localStorage.getItem(AVATAR_KEY);
    if (custom && custom.startsWith('data:image/')) return custom;
  } catch {
    // ignore storage errors
  }
  return DEFAULT_ASSISTANT_AVATAR;
}

export function hasCustomAssistantAvatar() {
  try {
    const custom = localStorage.getItem(AVATAR_KEY);
    return Boolean(custom && custom.startsWith('data:image/'));
  } catch {
    return false;
  }
}

export function setAssistantAvatarUrl(dataUrl) {
  try {
    if (dataUrl && dataUrl.startsWith('data:image/')) {
      localStorage.setItem(AVATAR_KEY, dataUrl);
    } else {
      localStorage.removeItem(AVATAR_KEY);
    }
  } catch {
    throw new Error('تعذر حفظ الصورة — قد تكون مساحة التخزين ممتلئة.');
  }
  refreshAssistantAvatarDom();
}

export function clearAssistantAvatarUrl() {
  try {
    localStorage.removeItem(AVATAR_KEY);
  } catch {
    // ignore
  }
  refreshAssistantAvatarDom();
}

export function refreshAssistantAvatarDom() {
  const src = getAssistantAvatarUrl();
  if (fabImg) fabImg.src = src;
  const sheetAvatar = sheetEl?.querySelector('#pia-ai-sheet-avatar');
  if (sheetAvatar) sheetAvatar.src = src;
}

/**
 * Center-crops and compresses an uploaded photo into a crisp 192x192 JPEG DataURL for localStorage.
 */
export function compressAssistantAvatarFile(file) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith('image/')) {
      reject(new Error('يرجى اختيار ملف صورة صالح.'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('تعذر قراءة ملف الصورة.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('تعذر معالجة الصورة المختارة.'));
      img.onload = () => {
        const size = 192;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('تعذر إنشاء لوحة الصورة.'));
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, size, size);
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;
        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function loadFabPosition() {
  try {
    const raw = JSON.parse(localStorage.getItem(FAB_POS_KEY) || 'null');
    if (raw && (raw.side === 'left' || raw.side === 'right') && Number.isFinite(raw.yRatio)) {
      return raw;
    }
  } catch {
    // ignore
  }
  // Default: left edge (clear of RTL primary content & bottom-right thumb), lower-middle height above sticky bar
  return { side: 'left', yRatio: 0.7 };
}

function saveFabPosition(pos) {
  try {
    localStorage.setItem(FAB_POS_KEY, JSON.stringify(pos));
  } catch {
    // ignore
  }
}

function clampFabY(y) {
  const minY = 76;
  const maxY = Math.max(minY, window.innerHeight - 148);
  return Math.max(minY, Math.min(maxY, y));
}

function applyFabPosition(pos, animate = false) {
  if (!fabBtn) return;
  const vw = window.innerWidth || 390;
  const vh = window.innerHeight || 844;
  const size = 56;
  const margin = 10;
  const leftX = pos.side === 'right' ? vw - size - margin : margin;
  const topY = clampFabY(pos.yRatio * vh);

  fabBtn.style.transition = animate
    ? 'left 220ms cubic-bezier(0.22, 1, 0.36, 1), top 180ms ease, transform 180ms ease, opacity 180ms ease'
    : 'opacity 180ms ease';
  fabBtn.style.left = `${Math.round(leftX)}px`;
  fabBtn.style.top = `${Math.round(topY)}px`;
  fabBtn.dataset.side = pos.side;
}

function syncOnlineState() {
  const online = typeof navigator === 'undefined' ? true : navigator.onLine;
  const offlineMode = !online || usingLocalFallback;
  if (statusDot) {
    statusDot.classList.toggle('offline', offlineMode);
    statusDot.title = offlineMode
      ? 'الوضع المحلي (أوفلاين) — البحث والتقارير والأوامر المحلية متاحة'
      : 'متصل — المساعد الذكي جاهز';
  }
  if (sheetOnlinePill) {
    sheetOnlinePill.className = `pia-ai-net-pill ${offlineMode ? 'offline' : 'online'}`;
    sheetOnlinePill.textContent = offlineMode ? 'الوضع المحلي (أوفلاين)' : 'متصل';
  }
}

function copyText(text) {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard
      .writeText(text)
      .then(() => showToast('تم نسخ الإجابة', 'ok', 1800))
      .catch(() => fallbackCopy(text));
  } else {
    fallbackCopy(text);
  }
}

function fallbackCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
    showToast('تم نسخ الإجابة', 'ok', 1800);
  } catch {
    showToast('تعذر النسخ التلقائي', 'warn', 2200);
  }
  ta.remove();
}

function shareOnWhatsApp(text) {
  const encoded = encodeURIComponent(String(text || '').trim());
  const url = `https://wa.me/?text=${encoded}`;
  window.open(url, '_blank', 'noopener,noreferrer');
}

function appendMessage({
  role,
  title = '',
  text = '',
  canShare = false,
  isError = false,
  modeBadge = '',
  persist = true,
}) {
  if (!messagesEl) return null;
  const welcome = messagesEl.querySelector('.pia-ai-welcome');
  if (welcome) welcome.remove();

  const card = document.createElement('div');
  card.className = `pia-ai-msg ${role}${isError ? ' error' : ''}`;

  if (role === 'user') {
    card.textContent = text;
  } else {
    const badgeHtml = modeBadge
      ? `<span class="pia-ai-mode-badge">${escapeHtml(modeBadge)}</span>`
      : '';
    const safeTitle =
      title || badgeHtml
        ? `<div class="pia-ai-msg-title-row">${title ? `<span class="pia-ai-msg-title">${escapeHtml(title)}</span>` : ''}${badgeHtml}</div>`
        : '';
    const safeBody = `<div class="pia-ai-msg-body">${escapeHtml(text)}</div>`;
    const actions = canShare
      ? `<div class="pia-ai-msg-actions">
          <button type="button" class="pia-ai-mini-act" data-ai-copy>
            ${icon('copy')} <span>نسخ</span>
          </button>
          <button type="button" class="pia-ai-mini-act wa" data-ai-wa>
            ${icon('whatsapp')} <span>مشاركة واتساب</span>
          </button>
        </div>`
      : '';
    card.innerHTML = `${safeTitle}${safeBody}${actions}`;

    if (canShare) {
      card.querySelector('[data-ai-copy]')?.addEventListener('click', () => copyText(text));
      card.querySelector('[data-ai-wa]')?.addEventListener('click', () => shareOnWhatsApp(text));
    }
  }

  messagesEl.appendChild(card);
  messagesEl.scrollTop = messagesEl.scrollHeight;

  if (persist) {
    persistedUiMessages.push({
      role: role === 'user' ? 'user' : 'assistant',
      title: String(title || '').slice(0, 120),
      text: String(text || '').slice(0, 2200),
      canShare: Boolean(canShare),
      isError: Boolean(isError),
      modeBadge: String(modeBadge || '').slice(0, 60),
    });
    if (persistedUiMessages.length > MAX_UI_MESSAGES) {
      persistedUiMessages = persistedUiMessages.slice(-MAX_UI_MESSAGES);
    }
    saveChatState();
  }

  return card;
}

function appendLoadingBubble(onCancel = null) {
  if (!messagesEl) return null;
  const welcome = messagesEl.querySelector('.pia-ai-welcome');
  if (welcome) welcome.remove();
  const el = document.createElement('div');
  el.className = 'pia-ai-msg assistant loading';
  el.innerHTML = `<span class="spinner"></span><span class="pia-ai-load-text">جاري الفهم والمعالجة...</span><button type="button" class="pia-ai-cancel-btn" data-ai-cancel>إلغاء</button>`;
  const textEl = el.querySelector('.pia-ai-load-text');
  el.querySelector('[data-ai-cancel]')?.addEventListener('click', () => {
    if (typeof onCancel === 'function') onCancel();
  });
  messagesEl.appendChild(el);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return {
    el,
    setStatus(msg) {
      if (textEl && typeof msg === 'string' && msg.trim()) {
        textEl.textContent = msg.trim();
        if (messagesEl) messagesEl.scrollTop = messagesEl.scrollHeight;
      }
    },
    remove() {
      el.remove();
    },
  };
}

function setBusy(val) {
  isBusy = val;
  if (sendBtn) sendBtn.disabled = val;
  if (inputEl) inputEl.disabled = val;
}

async function handleQuickAction(key, label) {
  if (isBusy) return;
  appendMessage({ role: 'user', text: label });
  const res = runQuickStoreQuery(key, getSettingsFn());
  appendMessage({
    role: 'assistant',
    title: res.title,
    text: res.text,
    canShare: true,
  });
  pushHistory('user', label);
  pushHistory('model', JSON.stringify({ reply: res.text, action: null }));
}

function fmt(val, cur = 'YER') {
  return formatMoneyPlain(Number(val) || 0, cur);
}

function appendActionPreview(preview, overrides = {}) {
  if (!messagesEl || !preview) return;

  // Info-only error (e.g. customer has no credit invoices)
  if (preview.kind === 'info_error') {
    appendMessage({
      role: 'assistant',
      title: preview.title || 'معلومة',
      text: preview.text,
      isError: true,
    });
    return;
  }

  // Disambiguation card — never guess between similar items/customers!
  if (preview.kind === 'disambiguation') {
    const card = document.createElement('div');
    card.className = 'pia-ai-action-card';
    card.innerHTML = `
      <div class="pia-ai-act-head">
        <span class="pia-ai-act-title">${icon('search')}<span>تحديد مطلوب</span></span>
        <span class="pia-ai-act-badge warn">${preview.candidates.length} خيارات</span>
      </div>
      <div class="pia-ai-msg-body">${escapeHtml(preview.prompt)}</div>
      <div class="pia-ai-disambig">
        ${preview.candidates
          .map(
            (c) => `
          <button type="button" class="pia-ai-choice-btn" data-choice-key="${escapeHtml(c.key)}">
            <span>${escapeHtml(c.label)}</span>
            ${c.hint ? `<span class="hint">${escapeHtml(c.hint)}</span>` : ''}
          </button>`
          )
          .join('')}
      </div>
      <div class="pia-ai-act-btns">
        <button type="button" class="pia-ai-cancel-btn" data-act-cancel style="flex:1;">❌ إلغاء</button>
      </div>
    `;

    card.querySelectorAll('[data-choice-key]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.choiceKey;
        const nextOverrides = { ...overrides };
        if (preview.entityType === 'invoice_item') {
          nextOverrides.itemOverrides = {
            ...(overrides.itemOverrides || {}),
            [preview.itemIndex]: key,
          };
        } else if (preview.entityType === 'price_item' || preview.entityType === 'compare_item') {
          nextOverrides.itemKey = key;
        } else if (preview.entityType === 'credit_customer') {
          nextOverrides.customerKey = key;
        }
        card.remove();
        const nextPreview = resolveAgentAction(preview.originalAction, getSettingsFn(), nextOverrides);
        if (nextPreview) {
          recordContextFromPreview(nextPreview);
          appendActionPreview(nextPreview, nextOverrides);
        }
      });
    });
    card.querySelector('[data-act-cancel]')?.addEventListener('click', () => {
      card.classList.add('cancelled');
      card.innerHTML = `<div class="pia-ai-act-status cancelled">تم الإلغاء</div>`;
    });

    messagesEl.appendChild(card);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return;
  }

  // Executable Action Preview Card (requires explicit confirmation!)
  const cur = preview.currency || 'YER';
  let headIcon = 'zap';
  let badgeHtml = '';
  let bodyHtml = '';

  if (preview.type === 'CREATE_CASHIER_INVOICE') {
    headIcon = 'receipt';
    const modeCls = preview.priceMode === 'free' ? 'warn' : preview.priceMode === 'purchase' ? 'ok' : '';
    badgeHtml = `<span style="display:inline-flex;gap:4px;flex-wrap:wrap;justify-content:flex-end;"><span class="pia-ai-act-badge ${modeCls}">${escapeHtml(preview.priceModeLabel || 'تسعيرة بيع')}</span><span class="pia-ai-act-badge ${preview.paymentType === 'credit' ? 'credit' : ''}">${escapeHtml(preview.paymentLabel)}</span></span>`;
    bodyHtml = `
      <div class="pia-ai-act-rows">
        <div class="pia-ai-act-row"><span class="lbl">العميل</span><span class="val">${escapeHtml(preview.customerName)}</span></div>
        <div class="pia-ai-act-row"><span class="lbl">عدد الأصناف / الكمية</span><span class="val num">${preview.items.length} / ${preview.totalQty}</span></div>
      </div>
      <div class="pia-ai-act-items">
        ${preview.items
          .map(
            (it) => `
          <div class="pia-ai-act-item">
            <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;"><strong>${escapeHtml(it.name)}</strong> × ${it.qty} ${escapeHtml(it.unit)}${it.priceSource === 'purchase' ? ' <small style="color:#15803d;">(شراء)</small>' : ''}</span>
            <span class="num" style="white-space:nowrap;font-weight:700;color:${it.unitPrice > 0 ? 'var(--ink)' : '#b45309'};">
              ${it.unitPrice > 0 ? escapeHtml(fmt(it.lineTotal, cur)) : '0 (يدوي)'}
            </span>
          </div>`
          )
          .join('')}
      </div>
      <div class="pia-ai-act-rows">
        <div class="pia-ai-act-row">
          <span class="lbl">الإجمالي المحسوب</span>
          <span class="val new num">${escapeHtml(fmt(preview.total, cur))}</span>
        </div>
      </div>
      ${
        preview.missingPricesCount > 0
          ? `<div class="text-xs" style="color:#b45309;font-weight:700;">ملاحظة: الأصناف التي سعرها 0 (${preview.missingPricesCount}) جاهزة لتعديل سعرها يدوياً في الكاشير.</div>`
          : ''
      }
    `;
  } else if (preview.type === 'UPDATE_ITEM_PRICE') {
    headIcon = 'edit';
    badgeHtml = `<span class="pia-ai-act-badge warn">${escapeHtml(preview.unit)}</span>`;
    const diffCls = preview.diff > 0 ? 'up' : preview.diff < 0 ? 'down' : '';
    const diffTxt =
      preview.diff !== null
        ? `${preview.diff > 0 ? '+' : ''}${fmt(preview.diff, cur)}${preview.pct !== null ? ` (${preview.diff > 0 ? '+' : ''}${preview.pct}%)` : ''}`
        : 'سعر جديد لأول مرة';
    bodyHtml = `
      <div class="pia-ai-act-rows">
        <div class="pia-ai-act-row"><span class="lbl">الصنف</span><span class="val">${escapeHtml(preview.itemName)}</span></div>
        <div class="pia-ai-act-row"><span class="lbl">السعر القديم</span><span class="val old num">${preview.oldPrice !== null ? escapeHtml(fmt(preview.oldPrice, cur)) : 'غير مسجل'}</span></div>
        <div class="pia-ai-act-row"><span class="lbl">السعر الجديد</span><span class="val new num">${escapeHtml(fmt(preview.newPrice, cur))}</span></div>
        <div class="pia-ai-act-row"><span class="lbl">الفرق</span><span class="val ${diffCls} num">${escapeHtml(diffTxt)}</span></div>
        ${
          preview.lastPurchasePrice
            ? `<div class="pia-ai-act-row"><span class="lbl">آخر سعر شراء (مرجع)</span><span class="val num">${escapeHtml(fmt(preview.lastPurchasePrice, cur))}</span></div>`
            : ''
        }
      </div>
    `;
  } else if (preview.type === 'OPEN_WHATSAPP_REMINDER') {
    headIcon = 'whatsapp';
    badgeHtml = `<span class="pia-ai-act-badge credit">رصيد حقيقي</span>`;
    bodyHtml = `
      <div class="pia-ai-act-rows">
        <div class="pia-ai-act-row"><span class="lbl">العميل</span><span class="val">${escapeHtml(preview.customerName)}</span></div>
        <div class="pia-ai-act-row"><span class="lbl">الرصيد الآجل المستحق</span><span class="val up num">${escapeHtml(fmt(preview.realAmount, cur))}</span></div>
      </div>
      <div class="pia-ai-act-msgbox">${escapeHtml(preview.message)}</div>
    `;
  } else if (preview.type === 'PRICE_COMPARISON') {
    headIcon = 'trendingUp';
    const isUp = preview.diff > 0;
    const isDown = preview.diff < 0;
    badgeHtml = `<span class="pia-ai-act-badge ${isUp ? 'credit' : isDown ? 'ok' : ''}">${isUp ? 'أعلى من السابق' : isDown ? 'وفر أفضل' : 'مقارنة'}</span>`;
    bodyHtml = `
      <div class="pia-ai-act-rows">
        <div class="pia-ai-act-row"><span class="lbl">الصنف</span><span class="val">${escapeHtml(preview.itemName)} (${escapeHtml(preview.unit)})</span></div>
        <div class="pia-ai-act-row"><span class="lbl">السعر الجديد (${escapeHtml(preview.supplierName)})</span><span class="val new num">${escapeHtml(fmt(preview.newPrice, cur))}</span></div>
        <div class="pia-ai-act-row"><span class="lbl">آخر شراء مسجل</span><span class="val num">${preview.oldPrice ? `${escapeHtml(fmt(preview.oldPrice, cur))}${preview.oldSupplier ? ` — ${escapeHtml(preview.oldSupplier)}` : ''}` : 'لا يوجد سجل سابق'}</span></div>
        ${
          preview.diff !== null
            ? `<div class="pia-ai-act-row"><span class="lbl">الفرق</span><span class="val ${isUp ? 'up' : isDown ? 'down' : ''} num">${preview.diff > 0 ? '+' : ''}${escapeHtml(fmt(preview.diff, cur))} (${preview.diff > 0 ? '+' : ''}${preview.pct}%)</span></div>`
            : ''
        }
        <div class="pia-ai-act-row"><span class="lbl">سعر البيع المقترح</span><span class="val new num">${escapeHtml(fmt(preview.suggestedSalePrice, cur))}</span></div>
        <div class="pia-ai-act-row"><span class="lbl">هامش الربح المتوقع</span><span class="val down num">+${escapeHtml(fmt(preview.suggestedProfit, cur))} (${preview.suggestedMarginPct}%)</span></div>
      </div>
    `;
  }

  const card = document.createElement('div');
  card.className = 'pia-ai-action-card';
  card.innerHTML = `
    <div class="pia-ai-act-head">
      <span class="pia-ai-act-title">${icon(headIcon)}<span>${escapeHtml(preview.title)}</span></span>
      ${badgeHtml}
    </div>
    ${bodyHtml}
    <div class="pia-ai-act-btns">
      <button type="button" class="pia-ai-confirm-btn" data-act-confirm>✅ ${escapeHtml(preview.confirmLabel || 'تأكيد التنفيذ')}</button>
      <button type="button" class="pia-ai-cancel-btn" data-act-cancel>❌ إلغاء</button>
    </div>
    ${
      preview.type === 'OPEN_WHATSAPP_REMINDER'
        ? `<div class="pia-ai-msg-actions" style="margin-top:0;padding-top:6px;">
            <button type="button" class="pia-ai-mini-act" data-act-copy>${icon('copy')} <span>نسخ الرسالة</span></button>
          </div>`
        : ''
    }
  `;

  const confirmBtn = card.querySelector('[data-act-confirm]');
  const cancelBtn = card.querySelector('[data-act-cancel]');
  const btnsWrap = card.querySelector('.pia-ai-act-btns');

  card.querySelector('[data-act-copy]')?.addEventListener('click', () => copyText(preview.message));

  confirmBtn?.addEventListener('click', async () => {
    confirmBtn.disabled = true;
    cancelBtn.disabled = true;
    try {
      const execRes = await executeConfirmedAction(preview, {
        onOpenCashierDraft(draftPatch) {
          onOpenCashierDraftFn?.(draftPatch);
          closeSheet();
        },
      });
      recordContextFromPreview(preview);
      card.classList.add('executed');
      if (btnsWrap) {
        btnsWrap.outerHTML = `<div class="pia-ai-act-status done">✅ ${escapeHtml(execRes.message || 'تم التنفيذ بنجاح')}</div>`;
      }
      showToast(execRes.message || 'تم التنفيذ بنجاح', 'ok', 3200);
    } catch (err) {
      confirmBtn.disabled = false;
      cancelBtn.disabled = false;
      showToast(err?.message || 'تعذر تنفيذ العملية', 'danger', 3400);
    }
  });

  cancelBtn?.addEventListener('click', () => {
    card.classList.add('cancelled');
    if (btnsWrap) {
      btnsWrap.outerHTML = `<div class="pia-ai-act-status cancelled">❌ تم إلغاء العملية</div>`;
    }
  });

  messagesEl.appendChild(card);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function serializeActionForHistory(preview) {
  if (!preview) return null;
  if (preview.kind === 'disambiguation' && preview.originalAction) {
    return preview.originalAction;
  }
  if (preview.kind !== 'preview') return null;
  if (preview.type === 'CREATE_CASHIER_INVOICE') {
    return {
      type: 'CREATE_CASHIER_INVOICE',
      customerName: preview.customerName,
      paymentType: preview.paymentType,
      priceMode: preview.priceMode || 'sale',
      items: preview.items.map((it) => ({
        name: it.name,
        unit: it.unit,
        qty: it.qty,
        unitPrice: it.unitPrice,
      })),
    };
  }
  if (preview.type === 'UPDATE_ITEM_PRICE') {
    return {
      type: 'UPDATE_ITEM_PRICE',
      itemName: preview.itemName,
      unit: preview.unit,
      newPrice: preview.newPrice,
    };
  }
  if (preview.type === 'OPEN_WHATSAPP_REMINDER') {
    return {
      type: 'OPEN_WHATSAPP_REMINDER',
      customerName: preview.customerName,
    };
  }
  if (preview.type === 'PRICE_COMPARISON') {
    return {
      type: 'PRICE_COMPARISON',
      itemName: preview.itemName,
      unit: preview.unit,
      newPrice: preview.newPrice,
      supplierName: preview.supplierName,
    };
  }
  return null;
}

async function handleAsk(rawQuery) {
  const q = String(rawQuery ?? inputEl?.value ?? '').trim();
  if (!q || isBusy) return;
  if (inputEl) inputEl.value = '';
  appendMessage({ role: 'user', text: q });

  const abortController = new AbortController();
  activeAbortController = abortController;

  const loader = appendLoadingBubble(() => {
    if (activeAbortController === abortController) {
      abortController.abort();
    }
  });
  setBusy(true);
  try {
    const settings = typeof getSettingsFn === 'function' ? getSettingsFn() : {};
    const res = await askSmartAssistant({
      question: q,
      history: conversationHistory.slice(-MAX_HISTORY_MESSAGES),
      settings,
      signal: abortController.signal,
      onStatus: (msg) => {
        if (typeof loader?.setStatus === 'function') {
          loader.setStatus(msg);
        }
      },
    });
    if (typeof loader?.remove === 'function') loader.remove();

    if (!res.aborted) {
      if (res.offline || (res.localEngine && !navigator.onLine)) {
        usingLocalFallback = true;
      } else if (res.ok && res.model) {
        usingLocalFallback = false;
      }
      syncOnlineState();
    }

    appendMessage({
      role: 'assistant',
      title: res.title || (res.ok ? 'إجابة المساعد الذكي' : 'تنبيه'),
      text: res.text,
      modeBadge: res.modeBadge || (res.offline && res.localEngine ? 'الوضع المحلي (أوفلاين)' : ''),
      canShare: Boolean(res.text) && !res.actionPreview && !res.aborted,
      isError: !res.ok && !res.offline && !res.aborted,
    });
    if (res.actionPreview) {
      appendActionPreview(res.actionPreview);
    }
    if (!res.aborted) {
      pushHistory('user', q);
      if (res.ok) {
        const serializedAct = serializeActionForHistory(res.actionPreview);
        const histText = serializedAct
          ? JSON.stringify({ reply: res.text, action: serializedAct })
          : String(res.text || '');
        pushHistory('model', histText);
      } else if (res.text && !res.timedOut) {
        pushHistory('model', String(res.text || ''));
      }
    }
  } catch (err) {
    if (typeof loader?.remove === 'function') loader.remove();
    appendMessage({
      role: 'assistant',
      title: abortController.signal.aborted ? 'تم الإلغاء' : 'حدث خطأ',
      text: abortController.signal.aborted ? 'تم إلغاء الطلب.' : err?.message || 'تعذر تنفيذ السؤال حالياً.',
      isError: !abortController.signal.aborted,
    });
  } finally {
    if (activeAbortController === abortController) {
      activeAbortController = null;
    }
    setBusy(false);
  }
}

function isNativeSpeechAvailable() {
  try {
    return (
      typeof Capacitor !== 'undefined' &&
      Boolean(Capacitor.isNativePlatform?.()) &&
      Capacitor.getPlatform?.() === 'android'
    );
  } catch {
    return false;
  }
}

function clearDictationTimer() {
  if (dictationRestartTimer) {
    clearTimeout(dictationRestartTimer);
    dictationRestartTimer = null;
  }
}

function appendTranscriptToInput(chunk) {
  const clean = String(chunk || '').replace(/\s+/g, ' ').trim();
  if (!clean || !inputEl) return;
  const prev = String(inputEl.value || '').trim();
  inputEl.value = prev ? `${prev} ${clean}` : clean;
  inputEl.scrollLeft = inputEl.scrollWidth;
}

function setDictationUi(active) {
  micBtn?.classList.toggle('listening', active);
  if (micBtn) {
    micBtn.setAttribute('aria-label', active ? 'إيقاف التسجيل' : 'إملاء صوتي مستمر');
    micBtn.title = active ? 'جاري الاستماع... اضغط للإيقاف' : 'اضغط لبدء الإملاء المستمر';
  }
  if (dictationBannerEl) {
    dictationBannerEl.classList.toggle('active', active);
  }
}

async function stopVoiceRecognition() {
  isContinuousDictating = false;
  clearDictationTimer();
  const wasListening = isListening;
  isListening = false;
  setDictationUi(false);

  if (isNativeSpeechAvailable() && wasListening) {
    try {
      await SpeechRecognition.stop();
    } catch {
      // ignore if already stopped
    }
  }
  if (recognition) {
    try {
      recognition.onend = null;
      recognition.stop();
    } catch {
      // ignore
    }
    recognition = null;
  }
}

function sleepMs(ms) {
  return new Promise((resolve) => {
    clearDictationTimer();
    dictationRestartTimer = setTimeout(() => {
      dictationRestartTimer = null;
      resolve();
    }, ms);
  });
}

async function startNativeSpeechRecognition() {
  // 1. Check hardware/service availability
  try {
    const avail = await SpeechRecognition.available();
    if (!avail?.available) {
      showToast('خدمة التعرف على الصوت غير متوفرة على هذا الجهاز — فعّل Google Speech', 'warn', 3400);
      return;
    }
  } catch {
    // continue and let start() report exact error if needed
  }

  // 2. Request RECORD_AUDIO runtime permission automatically on first tap
  try {
    let perms = await SpeechRecognition.checkPermissions();
    if (perms?.speechRecognition !== 'granted') {
      perms = await SpeechRecognition.requestPermissions();
    }
    if (perms?.speechRecognition !== 'granted') {
      showToast('يرجى السماح بصلاحية المايكروفون من إعدادات التطبيق للتحدث', 'warn', 3500);
      return;
    }
  } catch {
    showToast('تعذر التحقق من إذن المايكروفون — فعّله من إعدادات الهاتف', 'warn', 3500);
    return;
  }

  // 3. Continuous Dictation Loop: append each spoken phrase and auto-restart until user taps Stop
  isContinuousDictating = true;
  isListening = true;
  setDictationUi(true);

  let currentLang = 'ar-SA';
  let usePopup = false;
  let consecutiveHardErrors = 0;

  try {
    while (isContinuousDictating) {
      try {
        const result = await SpeechRecognition.start({
          language: currentLang,
          maxResults: 1,
          prompt: usePopup ? 'تحدث بالعربية... (أو اضغط إيقاف)' : undefined,
          popup: usePopup,
          partialResults: false,
        });
        consecutiveHardErrors = 0;
        if (!isContinuousDictating) break;
        const phrase = result?.matches?.[0]?.trim() || '';
        if (phrase) {
          appendTranscriptToInput(phrase);
        }
        // Brief release delay before restarting listening so Android SpeechRecognizer stays stable
        if (isContinuousDictating) {
          await sleepMs(180);
        }
      } catch (err) {
        if (!isContinuousDictating) break;
        const msg = String(err?.message || '').toLowerCase();

        // Normal silence / pause / no-match / busy -> keep listening automatically!
        if (
          msg.includes('no match') ||
          msg.includes("didn't understand") ||
          msg.includes('no speech') ||
          msg.includes('timeout') ||
          msg.includes('busy') ||
          msg.includes('client')
        ) {
          consecutiveHardErrors = 0;
          await sleepMs(220);
          continue;
        }

        // User explicitly cancelled the fallback popup dialog
        if (usePopup && msg.includes('cancel')) {
          break;
        }

        // Fatal permission/hardware error -> stop cleanly and notify user
        if (
          msg.includes('permission') ||
          msg.includes('not granted') ||
          msg.includes('audio') ||
          msg.includes('insufficient')
        ) {
          showToast('تعذر الوصول للمايكروفون — تحقق من الصلاحية', 'warn', 3200);
          break;
        }

        consecutiveHardErrors += 1;
        if (consecutiveHardErrors === 1 && currentLang === 'ar-SA') {
          currentLang = 'ar-YE';
          await sleepMs(200);
          continue;
        }
        if (consecutiveHardErrors === 2 && !usePopup) {
          usePopup = true;
          currentLang = 'ar-SA';
          await sleepMs(200);
          continue;
        }
        if (consecutiveHardErrors >= 4) {
          showToast(`توقف الإملاء الصوتي: ${err?.message || 'تحقق من خدمة الصوت'}`, 'warn', 3200);
          break;
        }
        await sleepMs(280);
      }
    }
  } finally {
    isContinuousDictating = false;
    isListening = false;
    clearDictationTimer();
    setDictationUi(false);
  }
}

function startWebContinuousDictation() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    showToast('البحث الصوتي غير مدعوم في هذا المتصفح — استخدم نسخة التطبيق (APK)', 'warn', 3000);
    return;
  }

  isContinuousDictating = true;
  setDictationUi(true);

  const launchRecognizer = () => {
    if (!isContinuousDictating) return;
    try {
      const rec = new SR();
      recognition = rec;
      rec.lang = 'ar-SA';
      rec.continuous = true;
      rec.interimResults = false;
      rec.maxAlternatives = 1;

      rec.onstart = () => {
        if (!isContinuousDictating) {
          try {
            rec.stop();
          } catch {
            // ignore
          }
          return;
        }
        isListening = true;
        setDictationUi(true);
      };

      rec.onresult = (event) => {
        if (!isContinuousDictating) return;
        const startIdx = typeof event.resultIndex === 'number' ? event.resultIndex : 0;
        for (let i = startIdx; i < event.results.length; i++) {
          const r = event.results[i];
          if (r && r.isFinal !== false) {
            const phrase = r[0]?.transcript?.trim() || '';
            if (phrase) appendTranscriptToInput(phrase);
          }
        }
      };

      rec.onerror = (ev) => {
        const errCode = ev?.error || '';
        // Ignore silence/abort pauses during continuous dictation so onend auto-restarts
        if (errCode === 'no-speech' || errCode === 'aborted') {
          return;
        }
        if (errCode === 'not-allowed' || errCode === 'service-not-allowed') {
          showToast('تم رفض إذن المايكروفون — فعّله من إعدادات المتصفح', 'warn', 3200);
          stopVoiceRecognition();
        } else {
          showToast('تعذر التقاط الصوت — تأكد من إذن المايكروفون', 'warn', 2600);
          stopVoiceRecognition();
        }
      };

      rec.onend = () => {
        isListening = false;
        if (!isContinuousDictating) {
          setDictationUi(false);
          recognition = null;
          return;
        }
        // Automatically restart listening after a short pause without user intervention
        clearDictationTimer();
        dictationRestartTimer = setTimeout(() => {
          dictationRestartTimer = null;
          if (isContinuousDictating) launchRecognizer();
        }, 200);
      };

      rec.start();
    } catch {
      stopVoiceRecognition();
      showToast('تعذر تشغيل المايكروفون', 'warn');
    }
  };

  launchRecognizer();
}

async function toggleVoiceRecognition() {
  if (isContinuousDictating || isListening) {
    await stopVoiceRecognition();
    if (inputEl) inputEl.focus();
    return;
  }

  // Prefer native Capacitor plugin on Android APK
  if (isNativeSpeechAvailable()) {
    await startNativeSpeechRecognition();
    return;
  }

  // Browser fallback (Web Speech API continuous mode)
  startWebContinuousDictation();
}

function openSheet() {
  if (!backdropEl || !sheetEl) return;
  syncOnlineState();
  refreshAssistantAvatarDom();
  backdropEl.classList.add('open');
  sheetEl.classList.add('open');
  backdropEl.setAttribute('aria-hidden', 'false');
  sheetEl.setAttribute('aria-hidden', 'false');
  document.body.classList.add('pia-ai-sheet-open');
  if (messagesEl) {
    requestAnimationFrame(() => {
      messagesEl.scrollTop = messagesEl.scrollHeight;
    });
  }
}

export function openAssistantSheet({ startVoice = false } = {}) {
  openSheet();
  if (startVoice && !isContinuousDictating && !isListening) {
    setTimeout(() => {
      if (!isContinuousDictating && !isListening) {
        toggleVoiceRecognition();
      }
    }, 180);
  }
}

function closeSheet() {
  stopVoiceRecognition();
  if (!backdropEl || !sheetEl) return;
  backdropEl.classList.remove('open');
  sheetEl.classList.remove('open');
  backdropEl.setAttribute('aria-hidden', 'true');
  sheetEl.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('pia-ai-sheet-open');
  if (document.activeElement && sheetEl.contains(document.activeElement)) {
    document.activeElement.blur();
  }
}

function bindDragAndTap() {
  let pointerId = null;
  let startX = 0;
  let startY = 0;
  let originLeft = 0;
  let originTop = 0;
  let dragged = false;
  let lastTapOpenAt = 0;

  fabBtn.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.stopPropagation();
    pointerId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    const rect = fabBtn.getBoundingClientRect();
    originLeft = rect.left;
    originTop = rect.top;
    dragged = false;
    fabBtn.classList.add('dragging');
    fabBtn.style.transition = 'none';
    try {
      fabBtn.setPointerCapture(pointerId);
    } catch {
      // ignore
    }
  });

  fabBtn.addEventListener('pointermove', (e) => {
    if (e.pointerId !== pointerId) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (!dragged && Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX) {
      dragged = true;
    }
    if (!dragged) return;
    e.preventDefault();
    const maxLeft = Math.max(8, (window.innerWidth || 390) - 64);
    const nextLeft = Math.max(8, Math.min(maxLeft, originLeft + dx));
    const nextTop = clampFabY(originTop + dy);
    fabBtn.style.left = `${Math.round(nextLeft)}px`;
    fabBtn.style.top = `${Math.round(nextTop)}px`;
  });

  const snapCurrentPosition = () => {
    const rect = fabBtn.getBoundingClientRect();
    const vw = window.innerWidth || 390;
    const vh = window.innerHeight || 844;
    const centerX = rect.left + rect.width / 2;
    const side = centerX >= vw / 2 ? 'right' : 'left';
    const yRatio = Math.max(0.08, Math.min(0.88, rect.top / vh));
    const pos = { side, yRatio };
    saveFabPosition(pos);
    applyFabPosition(pos, true);
  };

  const releaseCaptureSafe = (id) => {
    if (id === null) return;
    try {
      if (fabBtn.hasPointerCapture?.(id)) {
        fabBtn.releasePointerCapture(id);
      }
    } catch {
      // ignore
    }
  };

  fabBtn.addEventListener('pointerup', (e) => {
    if (e.pointerId !== pointerId) return;
    const activeId = pointerId;
    pointerId = null;
    releaseCaptureSafe(activeId);
    fabBtn.classList.remove('dragging');
    const totalMoved = Math.hypot(e.clientX - startX, e.clientY - startY);
    if (dragged || totalMoved >= DRAG_THRESHOLD_PX) {
      snapCurrentPosition();
    } else {
      lastTapOpenAt = Date.now();
      openSheet();
    }
  });

  fabBtn.addEventListener('pointercancel', (e) => {
    if (e.pointerId !== pointerId) return;
    const activeId = pointerId;
    pointerId = null;
    releaseCaptureSafe(activeId);
    fabBtn.classList.remove('dragging');
    if (dragged) {
      snapCurrentPosition();
    }
  });

  // Fallback for accessibility / keyboard activation (Enter/Space on focused button)
  fabBtn.addEventListener('click', () => {
    if (Date.now() - lastTapOpenAt < 350 || dragged) return;
    openSheet();
  });
}

export function initAssistantOverlay({
  getSettings = () => ({}),
  onOpenCashierDraft = null,
} = {}) {
  getSettingsFn = typeof getSettings === 'function' ? getSettings : () => ({});
  onOpenCashierDraftFn = typeof onOpenCashierDraft === 'function' ? onOpenCashierDraft : null;
  if (initialized || typeof document === 'undefined') return;
  initialized = true;

  // Floating circular avatar button removed in v1.8.0 (Fintech Clean redesign):
  // Opened via the docked AI bar on Home and the fixed compact shortcut in Cashier.
  fabBtn = null;
  fabImg = null;
  statusDot = null;

  // Backdrop + Bottom Sheet Modal
  backdropEl = document.createElement('div');
  backdropEl.id = 'pia-ai-backdrop';
  backdropEl.className = 'pia-ai-backdrop';
  backdropEl.setAttribute('aria-hidden', 'true');
  backdropEl.addEventListener('click', closeSheet);

  sheetEl = document.createElement('div');
  sheetEl.id = 'pia-ai-sheet';
  sheetEl.className = 'pia-ai-sheet';
  sheetEl.dir = 'rtl';
  sheetEl.setAttribute('role', 'dialog');
  sheetEl.setAttribute('aria-modal', 'true');
  sheetEl.setAttribute('aria-label', 'المساعد والبحث الذكي');
  sheetEl.setAttribute('aria-hidden', 'true');

  sheetEl.innerHTML = `
    <div class="modal-handle"></div>
    <div class="pia-ai-sheet-head">
      <div class="pia-ai-head-info">
        <img id="pia-ai-sheet-avatar" class="pia-ai-sheet-avatar" src="${escapeHtml(getAssistantAvatarUrl())}" alt="المساعد" />
        <div>
          <div class="pia-ai-sheet-title">المساعد التنفيذي الذكي</div>
          <div class="pia-ai-sheet-sub">
            <span id="pia-ai-net-pill" class="pia-ai-net-pill online">متصل</span>
            <span>بحث دقيق + تنفيذ بتأكيدك فقط</span>
          </div>
        </div>
      </div>
      <div class="pia-ai-head-actions">
        <button type="button" class="pia-ai-new-chat-btn" id="pia-ai-clear-chat" title="محادثة جديدة" aria-label="محادثة جديدة ومسح السجل">
          ${icon('trash')}
          <span>محادثة جديدة</span>
        </button>
        <button type="button" class="icon-btn light pia-ai-close" id="pia-ai-close" aria-label="إغلاق">
          ${icon('close')}
        </button>
      </div>
    </div>

    <div class="pia-ai-chips" role="toolbar" aria-label="بحث سريع">
      <button type="button" class="pia-ai-chip" data-qkey="today_sales" data-qlabel="مبيعات اليوم">مبيعات اليوم</button>
      <button type="button" class="pia-ai-chip" data-qkey="price_spikes" data-qlabel="زيادات الأسعار">زيادات الأسعار</button>
      <button type="button" class="pia-ai-chip" data-qkey="credit_debts" data-qlabel="الآجل والديون">الآجل والديون</button>
      <button type="button" class="pia-ai-chip" data-qkey="recent_invoices" data-qlabel="آخر الفواتير">آخر الفواتير</button>
    </div>

    <div class="pia-ai-messages" id="pia-ai-messages">
      ${WELCOME_HTML}
    </div>

    <button type="button" class="pia-ai-dictation-bar" id="pia-ai-dictation-bar" aria-label="إيقاف الإملاء المستمر">
      <span class="pia-ai-dictation-dot" aria-hidden="true"></span>
      <span>جاري الاستماع... اضغط للإيقاف</span>
    </button>

    <div class="pia-ai-input-bar">
      <button type="button" class="pia-ai-mic-btn" id="pia-ai-mic" aria-label="إملاء صوتي مستمر" title="اضغط لبدء الإملاء المستمر">
        ${icon('mic')}
      </button>
      <input
        type="text"
        id="pia-ai-input"
        class="pia-ai-input"
        dir="rtl"
        placeholder="اسأل أو اطلب: جهز فاتورة / عدّل سعر..."
        enterkeyhint="send"
        autocomplete="off"
      />
      <button type="button" class="pia-ai-send-btn" id="pia-ai-send" aria-label="إرسال السؤال">
        ${icon('share')}
      </button>
    </div>
  `;

  document.body.appendChild(backdropEl);
  document.body.appendChild(sheetEl);

  messagesEl = sheetEl.querySelector('#pia-ai-messages');
  inputEl = sheetEl.querySelector('#pia-ai-input');
  sendBtn = sheetEl.querySelector('#pia-ai-send');
  micBtn = sheetEl.querySelector('#pia-ai-mic');
  dictationBannerEl = sheetEl.querySelector('#pia-ai-dictation-bar');
  sheetOnlinePill = sheetEl.querySelector('#pia-ai-net-pill');

  // Restore saved chat conversation from localStorage so history survives closing chat or app
  loadChatState();
  if (persistedUiMessages.length > 0) {
    messagesEl.innerHTML = '';
    for (const m of persistedUiMessages) {
      appendMessage({ ...m, persist: false });
    }
  }

  dictationBannerEl?.addEventListener('click', () => {
    stopVoiceRecognition();
    if (inputEl) inputEl.focus();
  });

  sheetEl.querySelector('#pia-ai-clear-chat')?.addEventListener('click', clearChatHistoryAndContext);
  sheetEl.querySelector('#pia-ai-close')?.addEventListener('click', closeSheet);
  sheetEl.querySelectorAll('[data-qkey]').forEach((chip) => {
    chip.addEventListener('click', () => {
      handleQuickAction(chip.dataset.qkey, chip.dataset.qlabel);
    });
  });
  sendBtn?.addEventListener('click', () => handleAsk());
  inputEl?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.keyCode === 13) {
      e.preventDefault();
      handleAsk();
    }
  });
  micBtn?.addEventListener('click', toggleVoiceRecognition);

  syncOnlineState();
  window.addEventListener('online', () => {
    usingLocalFallback = false;
    syncOnlineState();
  });
  window.addEventListener('offline', syncOnlineState);
  window.addEventListener('resize', () => applyFabPosition(loadFabPosition(), false));
}
