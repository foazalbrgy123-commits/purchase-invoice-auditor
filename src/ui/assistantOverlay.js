// Pure Overlay: Draggable Floating Smart Assistant Avatar (56x56) + Bottom Sheet Q&A Modal
// Zero changes to existing screens, AppBar, bottom navigation, Bluetooth engine, or IndexedDB schema.
import { Capacitor } from '@capacitor/core';
import { SpeechRecognition } from '@capacitor-community/speech-recognition';
import { icon } from '../core/icons.js';
import {
  renderAssistantMarkdown,
  stripMarkdownForShare,
} from '../core/assistantMarkdown.js';
import {
  DEFAULT_IMAGE_ANALYSIS_PROMPT,
  MAX_CHAT_HISTORY,
  OFFLINE_IMAGE_ANALYSIS_MESSAGE,
  askSmartAssistant,
  clearActiveContext,
  executeConfirmedAction,
  recordContextFromPreview,
  resolveAgentAction,
  runQuickStoreQuery,
  warmAssistantIndex,
} from '../core/smartAssistant.js';
import { escapeHtml, formatDateArabic, formatMoneyPlain } from '../core/utils.js';
import { showToast } from './modals.js';

export const DEFAULT_ASSISTANT_AVATAR = '/icons/cooperation-logo.png';
const AVATAR_KEY = 'pia_ai_avatar_dataurl';
const FAB_POS_KEY = 'pia_ai_fab_pos';
const CHAT_STORAGE_KEY = 'pia_ai_chat_history';
const DRAG_THRESHOLD_PX = 10;
const MAX_HISTORY_MESSAGES = MAX_CHAT_HISTORY; // 15 text-only messages
const MAX_UI_MESSAGES = 40;
const MAX_ATTACHMENTS = 4;
const MAX_IMG_WIDTH = 1600;
const MAX_IMG_HEIGHT = 3200;
const IMG_JPEG_QUALITY = 0.82;

const WELCOME_HTML = `
  <div class="pia-ai-welcome">
    اسأل عن أي فاتورة (مبيعات أو مشتريات)، عميل، مورد، صنف، دين، أو إعدادات:<br />
    • «فاتورة [اسم عميل أو مورد]» ← يبحث في المبيعات والمشتريات معاً<br />
    • «هي فاتورة من أمس» / «نقدية» ← يتابع سياق طلبك السابق<br />
    • «كم دين [اسم عميل]» / «آخر سعر شراء [صنف]» / «مبيعات اليوم»<br />
    • «فاتورة [عميل]: 2 كرتون ماء، 1 سكر» (بتأكيدك قبل التنفيذ)
  </div>
`;

let initialized = false;
let fabBtn = null;
let fabImg = null;
let statusDot = null;
let backdropEl = null;
let sheetEl = null;
let messagesEl = null;
let inputBarEl = null;
let previewStripEl = null;
let inputEl = null;
let attachWrapEl = null;
let attachBtn = null;
let attachMenuEl = null;
let cameraInputEl = null;
let galleryInputEl = null;
let sendBtn = null;
let micBtn = null;
let dictationBannerEl = null;
let sheetOnlinePill = null;
let chipsWrapEl = null;
let chipsToggleBtn = null;
let recognition = null;
let isListening = false;
let isContinuousDictating = false;
let dictationRestartTimer = null;
let isBusy = false;
let isCompressingImages = false;
let activeAbortController = null;
let usingLocalFallback = false;
let getSettingsFn = () => ({});
let onOpenCashierDraftFn = null;
let onOpenInvoiceFn = null;
let conversationHistory = [];
let persistedUiMessages = [];
let pendingAttachments = [];
let baselineViewportHeight = 0;
let lastViewportWidth = 0;
let assistantKbOpen = false;
let chipsExpandedInKb = false;
let assistantScrollTimer = null;
let assistantBlurSyncTimer = null;

function sanitizeInvoiceCards(cards) {
  if (!Array.isArray(cards) || !cards.length) return [];
  return cards
    .filter((c) => c && (c.kind === 'sale' || c.kind === 'purchase'))
    .slice(0, 5)
    .map((c) => ({
      kind: c.kind,
      id: String(c.id || '').slice(0, 120),
      invoiceNumber: String(c.invoiceNumber || 'بدون رقم').slice(0, 60),
      partyName: String(c.partyName || '').slice(0, 120),
      date: String(c.date || '').slice(0, 20),
      paymentType: String(c.paymentType || '').slice(0, 20),
      paymentLabel: String(c.paymentLabel || '').slice(0, 30),
      status: String(c.status || '').slice(0, 30),
      currency: String(c.currency || 'YER').slice(0, 10),
      subtotal: Number(c.subtotal) || 0,
      discount: Number(c.discount) || 0,
      total: Number(c.total) || 0,
      previousBalance: Number(c.previousBalance) || 0,
      itemsTotalCount: Number(c.itemsTotalCount) || (Array.isArray(c.items) ? c.items.length : 0),
      items: (Array.isArray(c.items) ? c.items : []).slice(0, 25).map((it) => ({
        name: String(it.name || '').slice(0, 100),
        unit: String(it.unit || 'حبة').slice(0, 30),
        qty: Number(it.qty) || 0,
        unitPrice: Number(it.unitPrice) || 0,
        lineTotal: Number(it.lineTotal) || 0,
      })),
    }));
}

function stripBinaryFromText(raw) {
  return String(raw || '')
    .replace(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+/g, '[تم إرفاق صورة]')
    .trim();
}

function saveChatState() {
  try {
    if (typeof localStorage === 'undefined') return;
    const safeHistory = conversationHistory.slice(-MAX_HISTORY_MESSAGES).map((m) => ({
      role: m.role === 'model' || m.role === 'assistant' ? 'model' : 'user',
      text: stripBinaryFromText(m.text).slice(0, 1200),
    }));
    const safeMessages = persistedUiMessages.slice(-MAX_UI_MESSAGES).map((m) => ({
      role: m.role === 'user' ? 'user' : 'assistant',
      title: String(m.title || '').slice(0, 120),
      text: stripBinaryFromText(m.text).slice(0, 2200),
      canShare: Boolean(m.canShare),
      isError: Boolean(m.isError),
      modeBadge: String(m.modeBadge || '').slice(0, 60),
      invoiceCards: sanitizeInvoiceCards(m.invoiceCards),
    }));
    localStorage.setItem(
      CHAT_STORAGE_KEY,
      JSON.stringify({
        history: safeHistory,
        messages: safeMessages,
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
            text: stripBinaryFromText(m.text).slice(0, 1200),
          }));
      }
      if (Array.isArray(raw.messages)) {
        persistedUiMessages = raw.messages
          .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string')
          .slice(-MAX_UI_MESSAGES)
          .map((m) => ({
            ...m,
            text: stripBinaryFromText(m.text).slice(0, 2200),
          }));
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
  clearPendingAttachments({ revoke: true });
  closeAttachMenu();
  if (inputEl) {
    inputEl.value = '';
    resizeAssistantInput();
  }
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
  const clean = stripBinaryFromText(text);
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
  const clean = String(text || '').trim();
  if (!clean) {
    showToast('لا يوجد نص للمشاركة عبر واتساب', 'warn', 2200);
    return;
  }
  const encoded = encodeURIComponent(clean);
  const url = `https://wa.me/?text=${encoded}`;
  const win = window.open(url, '_blank', 'noopener,noreferrer');
  if (!win) {
    copyText(clean);
    showToast('تم نسخ النص — افتح واتساب والصقه يدوياً', 'warn', 3200);
  }
}

function scrollMessagesToBottom({ delayedMs = 0 } = {}) {
  if (!messagesEl) return;
  const run = () => {
    if (!messagesEl) return;
    messagesEl.scrollTop = messagesEl.scrollHeight;
  };
  requestAnimationFrame(run);
  if (delayedMs > 0) {
    if (assistantScrollTimer) {
      clearTimeout(assistantScrollTimer);
      assistantScrollTimer = null;
    }
    assistantScrollTimer = setTimeout(() => {
      assistantScrollTimer = null;
      run();
    }, delayedMs);
  }
}

function resizeAssistantInput() {
  if (!inputEl) return;
  const prevH = inputEl.offsetHeight || 0;
  inputEl.style.height = 'auto';
  const scrollH = Number(inputEl.scrollHeight) || 0;
  const targetH = Math.min(Math.max(scrollH, 44), 120);
  inputEl.style.height = `${targetH}px`;
  inputEl.style.overflowY = scrollH > 120 ? 'auto' : 'hidden';
  if (Math.abs(targetH - prevH) > 2 && isAssistantOpen()) {
    scrollMessagesToBottom();
  }
}

function formatImageAttachmentMarker(count) {
  const n = Math.max(0, Number(count) || 0);
  if (n === 1) return '[تم إرفاق 1 صورة]';
  if (n === 2) return '[تم إرفاق 2 صور]';
  return `[تم إرفاق ${n} صور]`;
}

function revokeObjectUrlSafe(url) {
  if (!url || typeof url !== 'string') return;
  try {
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function' && url.startsWith('blob:')) {
      URL.revokeObjectURL(url);
    }
  } catch {
    // ignore
  }
}

function base64ToObjectUrl(base64Data, mimeType = 'image/jpeg') {
  try {
    if (typeof atob !== 'function' || typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return '';
    }
    const binary = atob(base64Data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  } catch {
    return '';
  }
}

function revokePendingObjectUrls() {
  for (const att of pendingAttachments) {
    if (att?.objectUrl) {
      revokeObjectUrlSafe(att.objectUrl);
      att.objectUrl = '';
    }
  }
}

function ensurePendingObjectUrls() {
  for (const att of pendingAttachments) {
    if (att && !att.objectUrl && att.base64Data) {
      att.objectUrl = base64ToObjectUrl(att.base64Data, att.mimeType || 'image/jpeg');
    }
  }
}

function syncSendButtonState() {
  const disabled = isBusy || isCompressingImages;
  if (sendBtn) {
    sendBtn.disabled = disabled;
    sendBtn.classList.toggle('compressing', isCompressingImages);
    sendBtn.innerHTML = isCompressingImages
      ? `<span class="spinner pia-ai-send-spinner"></span>`
      : icon('share');
  }
  if (attachBtn) {
    attachBtn.disabled = disabled;
  }
}

function closeAttachMenu() {
  if (attachMenuEl) {
    attachMenuEl.classList.remove('open');
    attachMenuEl.setAttribute('aria-hidden', 'true');
  }
  if (attachBtn) {
    attachBtn.setAttribute('aria-expanded', 'false');
  }
}

function toggleAttachMenu() {
  if (!attachMenuEl || !attachBtn || isBusy || isCompressingImages) return;
  const willOpen = !attachMenuEl.classList.contains('open');
  attachMenuEl.classList.toggle('open', willOpen);
  attachMenuEl.setAttribute('aria-hidden', willOpen ? 'false' : 'true');
  attachBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
}

function renderAttachmentPreview() {
  if (!previewStripEl) return;
  const hasItems = pendingAttachments.length > 0;
  previewStripEl.classList.toggle('has-items', hasItems);
  inputBarEl?.classList.toggle('has-preview', hasItems);

  if (!hasItems) {
    previewStripEl.innerHTML = '';
    return;
  }

  ensurePendingObjectUrls();
  previewStripEl.innerHTML = pendingAttachments
    .map((att) => {
      const src = att.objectUrl || `data:${att.mimeType || 'image/jpeg'};base64,${att.base64Data}`;
      return `
        <div class="pia-ai-preview-item" data-att-id="${escapeHtml(att.id)}">
          <img class="pia-ai-preview-thumb" src="${escapeHtml(src)}" alt="صورة مرفقة" />
          <button type="button" class="pia-ai-preview-remove" data-att-remove="${escapeHtml(att.id)}" aria-label="حذف الصورة">×</button>
        </div>`;
    })
    .join('');

  previewStripEl.querySelectorAll('[data-att-remove]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      removePendingAttachment(btn.dataset.attRemove);
    });
  });
}

function removePendingAttachment(id) {
  const idx = pendingAttachments.findIndex((a) => a.id === id);
  if (idx < 0) return;
  const [removed] = pendingAttachments.splice(idx, 1);
  if (removed?.objectUrl) revokeObjectUrlSafe(removed.objectUrl);
  renderAttachmentPreview();
}

function clearPendingAttachments({ revoke = true } = {}) {
  if (revoke) revokePendingObjectUrls();
  pendingAttachments = [];
  renderAttachmentPreview();
}

async function compressImageFile(file) {
  let tempUrl = '';
  try {
    if (!file || (file.type && !file.type.startsWith('image/'))) {
      throw new Error('نوع الملف غير مدعوم');
    }
    tempUrl = URL.createObjectURL(file);
    const img = await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('تعذرت قراءة الصورة'));
      image.src = tempUrl;
    });

    const srcW = Number(img.naturalWidth || img.width || 0);
    const srcH = Number(img.naturalHeight || img.height || 0);
    if (!srcW || !srcH) {
      throw new Error('أبعاد الصورة غير صالحة');
    }

    const scale = Math.min(1, MAX_IMG_WIDTH / srcW, MAX_IMG_HEIGHT / srcH);
    const dstW = Math.max(1, Math.round(srcW * scale));
    const dstH = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = dstW;
    canvas.height = dstH;
    let dataUrl = '';
    let blob = null;
    try {
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('تعذر تجهيز مساحة ضغط الصورة');
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, dstW, dstH);
      ctx.drawImage(img, 0, 0, dstW, dstH);
      dataUrl = canvas.toDataURL('image/jpeg', IMG_JPEG_QUALITY);
      if (typeof canvas.toBlob === 'function') {
        blob = await new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/jpeg', IMG_JPEG_QUALITY));
      }
    } finally {
      // Zero canvas dimensions immediately to avoid OOM leaks on mobile WebView
      canvas.width = 0;
      canvas.height = 0;
    }

    const commaIdx = dataUrl.indexOf(',');
    const base64Data = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
    if (!base64Data) {
      throw new Error('تعذر ضغط الصورة إلى JPEG');
    }

    const previewUrl = blob ? URL.createObjectURL(blob) : '';
    return {
      id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      objectUrl: previewUrl,
      mimeType: 'image/jpeg',
      base64Data,
      width: dstW,
      height: dstH,
    };
  } finally {
    if (tempUrl) revokeObjectUrlSafe(tempUrl);
  }
}

async function handlePickedImageFiles(fileList) {
  const incoming = Array.from(fileList || []).filter(Boolean);
  if (!incoming.length) return;

  const remaining = MAX_ATTACHMENTS - pendingAttachments.length;
  if (incoming.length > remaining) {
    showToast('الحد الأقصى 4 صور لكل رسالة', 'warn', 2800);
  }
  const toProcess = incoming.slice(0, Math.max(0, remaining));
  if (!toProcess.length) return;

  isCompressingImages = true;
  syncSendButtonState();
  try {
    // Strictly sequential compression (one file at a time) for mobile memory safety
    for (const file of toProcess) {
      try {
        const compressed = await compressImageFile(file);
        pendingAttachments.push(compressed);
        renderAttachmentPreview();
      } catch (err) {
        const nameHint = file?.name ? ` «${file.name}»` : '';
        showToast(`تعذرت قراءة الصورة${nameHint}: ${err?.message || 'ملف غير مدعوم'}`, 'warn', 3200);
      }
    }
  } finally {
    isCompressingImages = false;
    syncSendButtonState();
    renderAttachmentPreview();
  }
}

function buildInvoiceCardsHtml(cards = []) {
  const safeCards = sanitizeInvoiceCards(cards);
  if (!safeCards.length) return '';
  return `<div class="pia-ai-inv-cards">${safeCards
    .map((c, idx) => {
      const cur = c.currency || 'YER';
      const badgeCls =
        c.kind === 'sale'
          ? c.paymentType === 'credit'
            ? 'credit'
            : 'cash'
          : c.status === 'فرق حسابي'
            ? 'danger'
            : c.status === 'تنبيه'
              ? 'warn'
              : c.status === 'سليمة' || c.status === 'معالجة'
                ? 'ok'
                : 'purchase';
      const badgeLbl =
        c.kind === 'sale'
          ? `مبيعات • ${c.paymentLabel || (c.paymentType === 'credit' ? 'آجل' : 'نقدي')}`
          : `مشتريات • ${c.status || 'مدققة'}`;
      const rowsHtml = c.items.length
        ? `<div class="pia-md-table-wrap">
            <table class="pia-md-table">
              <thead><tr><th>الصنف</th><th>الكمية</th><th>السعر</th><th>الإجمالي</th></tr></thead>
              <tbody>
                ${c.items
                  .map(
                    (it) => `<tr>
                      <td class="pia-td-name">${escapeHtml(it.name || '—')}</td>
                      <td class="pia-td-qty"><span class="num">${it.qty}</span> ${escapeHtml(it.unit || 'حبة')}</td>
                      <td class="pia-td-num"><span class="num" dir="ltr">${escapeHtml(formatMoneyPlain(it.unitPrice, cur).replace(/\s+\S+$/, ''))}</span></td>
                      <td class="pia-td-num"><strong><span class="num" dir="ltr">${escapeHtml(formatMoneyPlain(it.lineTotal, cur).replace(/\s+\S+$/, ''))}</span></strong></td>
                    </tr>`
                  )
                  .join('')}
              </tbody>
            </table>
          </div>`
        : `<div class="text-xs text-muted">لا توجد بنود مسجلة في هذه الفاتورة.</div>`;
      const extraCount = c.itemsTotalCount > c.items.length
        ? `<div class="text-xs text-muted">وعدد ${c.itemsTotalCount - c.items.length} أصناف إضافية (اضغط فتح الفاتورة لعرض الكل)</div>`
        : '';
      const discHtml = c.discount > 0
        ? `<div class="text-xs" style="color:var(--danger);">خصم: - ${escapeHtml(formatMoneyPlain(c.discount, cur))}</div>`
        : '';
      const balHtml = c.previousBalance > 0
        ? `<div class="text-xs" style="color:var(--warn);">رصيد سابق: ${escapeHtml(formatMoneyPlain(c.previousBalance, cur))}</div>`
        : '';
      return `
        <article class="pia-ai-inv-card" data-inv-card-idx="${idx}">
          <div class="pia-ai-inv-head">
            <div class="pia-ai-inv-title-col">
              <strong class="pia-ai-inv-party">${escapeHtml(c.partyName || '—')}</strong>
              <span class="pia-ai-inv-meta">#${escapeHtml(c.invoiceNumber || '—')} • ${escapeHtml(formatDateArabic(c.date))}</span>
            </div>
            <span class="pia-ai-inv-badge ${badgeCls}">${escapeHtml(badgeLbl)}</span>
          </div>
          ${rowsHtml}
          ${extraCount}
          ${discHtml}
          ${balHtml}
          <div class="pia-ai-inv-foot">
            <span class="pia-ai-inv-total">الإجمالي: ${escapeHtml(formatMoneyPlain(c.total, cur))}</span>
            <button type="button" class="pia-ai-open-inv-btn" data-open-inv-idx="${idx}">
              ${icon('eye')}
              <span>فتح الفاتورة</span>
            </button>
          </div>
        </article>`;
    })
    .join('')}</div>`;
}

function appendMessage({
  role,
  title = '',
  text = '',
  sessionImages = [],
  invoiceCards = [],
  canShare = false,
  isError = false,
  modeBadge = '',
  persist = true,
  persistText = null,
}) {
  if (!messagesEl) return null;
  const welcome = messagesEl.querySelector('.pia-ai-welcome');
  if (welcome) welcome.remove();

  const card = document.createElement('div');
  const cleanCards = sanitizeInvoiceCards(invoiceCards);
  card.className = `pia-ai-msg ${role}${isError ? ' error' : ''}${cleanCards.length ? ' has-inv-cards' : ''}`;

  if (role === 'user') {
    const validSessionImgs = Array.isArray(sessionImages)
      ? sessionImages.filter((img) => img && img.base64Data)
      : [];
    if (validSessionImgs.length > 0) {
      const thumbs = document.createElement('div');
      thumbs.className = 'pia-ai-msg-thumbs';
      for (const img of validSessionImgs) {
        const elImg = document.createElement('img');
        elImg.className = 'pia-ai-msg-thumb';
        elImg.src = `data:${img.mimeType || 'image/jpeg'};base64,${img.base64Data}`;
        elImg.alt = 'صورة مرفقة';
        thumbs.appendChild(elImg);
      }
      card.appendChild(thumbs);
      if (text) {
        const textSpan = document.createElement('div');
        textSpan.textContent = text;
        card.appendChild(textSpan);
      }
    } else {
      card.textContent = text;
    }
  } else {
    const badgeHtml = modeBadge
      ? `<span class="pia-ai-mode-badge">${escapeHtml(modeBadge)}</span>`
      : '';
    const safeTitle =
      title || badgeHtml
        ? `<div class="pia-ai-msg-title-row">${title ? `<span class="pia-ai-msg-title">${escapeHtml(title)}</span>` : ''}${badgeHtml}</div>`
        : '';
    const safeBody = `<div class="pia-ai-msg-body">${renderAssistantMarkdown(text)}</div>`;
    const cardsHtml = buildInvoiceCardsHtml(cleanCards);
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
    card.innerHTML = `${safeTitle}${safeBody}${cardsHtml}${actions}`;

    card.querySelectorAll('[data-open-inv-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        try {
          const idx = Number(btn.dataset.openInvIdx);
          const target = cleanCards[idx];
          if (!target) {
            showToast('تعذر فتح الفاتورة: بيانات البطاقة غير متوفرة', 'warn');
            return;
          }
          if (typeof onOpenInvoiceFn !== 'function') {
            showToast('تعذر فتح الفاتورة: إجراء الفتح غير مهيأ', 'warn');
            return;
          }
          onOpenInvoiceFn(target);
        } catch (err) {
          showToast(`تعذر فتح الفاتورة: ${err?.message || 'خطأ غير متوقع'}`, 'danger', 4200);
        }
      });
    });

    if (canShare) {
      const shareText = stripMarkdownForShare(text);
      card.querySelector('[data-ai-copy]')?.addEventListener('click', () => copyText(shareText));
      card.querySelector('[data-ai-wa]')?.addEventListener('click', () => shareOnWhatsApp(shareText));
    }
  }

  messagesEl.appendChild(card);
  messagesEl.scrollTop = messagesEl.scrollHeight;

  if (persist) {
    const savedText = persistText !== null ? persistText : text;
    persistedUiMessages.push({
      role: role === 'user' ? 'user' : 'assistant',
      title: String(title || '').slice(0, 120),
      text: stripBinaryFromText(savedText).slice(0, 2200),
      canShare: Boolean(canShare),
      isError: Boolean(isError),
      modeBadge: String(modeBadge || '').slice(0, 60),
      invoiceCards: cleanCards,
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
  if (inputEl) inputEl.disabled = val;
  syncSendButtonState();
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
        async onOpenCashierDraft(draftPatch) {
          // قد يرفض الحارس استبدال مسودة كاشير غير محفوظة؛ عندها تبقى الورقة مفتوحة.
          if ((await onOpenCashierDraftFn?.(draftPatch)) !== false) closeSheet();
        },
      });
      if (execRes.ok === false) {
        confirmBtn.disabled = false;
        cancelBtn.disabled = false;
        showToast(execRes.message || 'أُلغيت العملية', 'warn', 3400);
        return;
      }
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
  const hasImages = pendingAttachments.length > 0;
  if ((!q && !hasImages) || isBusy || isCompressingImages) return;

  closeAttachMenu();
  const outgoingAttachments = hasImages ? pendingAttachments.map((a) => ({ ...a })) : [];
  const marker = hasImages ? formatImageAttachmentMarker(outgoingAttachments.length) : '';
  const historyUserText = hasImages ? (q ? `${marker}\n${q}` : marker) : q;
  const effectiveQuestion = q || (hasImages ? DEFAULT_IMAGE_ANALYSIS_PROMPT : '');

  // Offline image protection: show alert and keep text + images intact in input bar
  if (hasImages && typeof navigator !== 'undefined' && navigator.onLine === false) {
    showToast(OFFLINE_IMAGE_ANALYSIS_MESSAGE, 'warn', 3600);
    appendMessage({
      role: 'assistant',
      title: 'مطلوب إنترنت لتحليل الصور',
      text: OFFLINE_IMAGE_ANALYSIS_MESSAGE,
      isError: true,
      persist: false,
    });
    return;
  }

  // For text-only messages, clear input & show user bubble immediately; for images, hold draft until success
  if (!hasImages) {
    if (inputEl) {
      inputEl.value = '';
      resizeAssistantInput();
    }
    appendMessage({ role: 'user', text: q });
  }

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
      question: effectiveQuestion,
      history: conversationHistory.slice(-MAX_HISTORY_MESSAGES),
      images: outgoingAttachments.map((a) => ({
        mimeType: a.mimeType || 'image/jpeg',
        data: a.base64Data,
      })),
      settings,
      signal: abortController.signal,
      onStatus: (msg) => {
        if (typeof loader?.setStatus === 'function') {
          loader.setStatus(msg);
        }
      },
    });
    if (typeof loader?.remove === 'function') loader.remove();

    // If image request failed (offline / network error / timeout / abort), keep draft intact!
    if (hasImages && (!res.ok || res.imageOffline || res.aborted)) {
      if (res.imageOffline || res.networkError || res.offline) {
        showToast(OFFLINE_IMAGE_ANALYSIS_MESSAGE, 'warn', 3600);
      }
      appendMessage({
        role: 'assistant',
        title: res.aborted ? 'تم الإلغاء' : (res.title || 'تعذر تحليل الصورة'),
        text: res.aborted ? 'تم إلغاء الطلب.' : (res.text || OFFLINE_IMAGE_ANALYSIS_MESSAGE),
        isError: !res.aborted,
        persist: false,
      });
      return;
    }

    if (hasImages) {
      appendMessage({
        role: 'user',
        text: q,
        sessionImages: outgoingAttachments,
        persist: true,
        persistText: historyUserText,
      });
      if (inputEl) {
        inputEl.value = '';
        resizeAssistantInput();
      }
      clearPendingAttachments({ revoke: true });
    }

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
      invoiceCards: Array.isArray(res.invoiceCards) ? res.invoiceCards : [],
      modeBadge: res.modeBadge || (res.offline && res.localEngine ? 'الوضع المحلي (أوفلاين)' : ''),
      canShare: Boolean(res.text) && !res.actionPreview && !res.aborted,
      isError: !res.ok && !res.offline && !res.aborted,
    });
    if (res.actionPreview) {
      appendActionPreview(res.actionPreview);
    }
    if (!res.aborted) {
      pushHistory('user', historyUserText);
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
    const msg =
      abortController.signal.aborted
        ? 'تم إلغاء الطلب.'
        : hasImages
          ? OFFLINE_IMAGE_ANALYSIS_MESSAGE
          : err?.message || 'تعذر تنفيذ السؤال حالياً.';
    if (hasImages && !abortController.signal.aborted) {
      showToast(OFFLINE_IMAGE_ANALYSIS_MESSAGE, 'warn', 3600);
    }
    appendMessage({
      role: 'assistant',
      title: abortController.signal.aborted ? 'تم الإلغاء' : (hasImages ? 'تعذر تحليل الصورة' : 'حدث خطأ'),
      text: msg,
      isError: !abortController.signal.aborted,
      persist: !hasImages,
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
  const rawPrev = String(inputEl.value || '');
  if (!rawPrev.trim()) {
    inputEl.value = clean;
  } else if (rawPrev.endsWith('\n')) {
    inputEl.value = `${rawPrev}${clean}`;
  } else {
    inputEl.value = `${rawPrev.trimEnd()} ${clean}`;
  }
  resizeAssistantInput();
  inputEl.scrollTop = inputEl.scrollHeight;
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

function syncChipsExpandedUi() {
  const expanded = Boolean(assistantKbOpen && chipsExpandedInKb);
  sheetEl?.classList.toggle('chips-expanded', expanded);
  if (chipsToggleBtn) {
    chipsToggleBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    const lbl = chipsToggleBtn.querySelector('.pia-ai-chips-toggle-lbl');
    if (lbl) lbl.textContent = expanded ? 'إخفاء الاختصارات السريعة' : 'اختصارات سريعة';
  }
}

function resetSheetViewport() {
  assistantKbOpen = false;
  chipsExpandedInKb = false;
  if (assistantBlurSyncTimer) {
    clearTimeout(assistantBlurSyncTimer);
    assistantBlurSyncTimer = null;
  }
  document.body.classList.remove('pia-ai-kb-open');
  if (sheetEl) {
    sheetEl.classList.remove('kb-open', 'chips-expanded');
    sheetEl.style.bottom = '';
    sheetEl.style.height = '';
    sheetEl.style.maxHeight = '';
  }
  if (backdropEl) {
    backdropEl.style.bottom = '';
  }
  syncChipsExpandedUi();
}

function syncSheetViewport({ forceScroll = false } = {}) {
  if (!sheetEl || !isAssistantOpen()) return;
  const vv = window.visualViewport;
  const winW = window.innerWidth || 0;
  const winH = window.innerHeight || 0;
  const vvH = vv ? vv.height : winH;
  const vvTop = vv ? vv.offsetTop : 0;

  if (Math.abs(winW - lastViewportWidth) > 80) {
    lastViewportWidth = winW;
    baselineViewportHeight = Math.max(winH, vvH);
  }
  if (Math.max(winH, vvH) > baselineViewportHeight) {
    baselineViewportHeight = Math.max(winH, vvH);
  }

  // Distance between layout viewport bottom and visual viewport bottom:
  // > 0 when OS overlays keyboard without resizing window (e.g. older Android WebViews / overlay mode)
  const kbBottomInset = Math.max(0, Math.round(winH - (vvH + vvTop)));
  const shrunkVsBaseline = baselineViewportHeight > 0 && (baselineViewportHeight - vvH) > 110;
  const inputFocused = Boolean(inputEl && document.activeElement === inputEl);
  const wasKbOpen = assistantKbOpen;
  const kbOpen = kbBottomInset > 80 || (shrunkVsBaseline && (inputFocused || wasKbOpen));

  assistantKbOpen = kbOpen;
  document.body.classList.toggle('pia-ai-kb-open', kbOpen);
  sheetEl.classList.toggle('kb-open', kbOpen);

  if (kbOpen) {
    const topGap = 8;
    const availH = Math.max(220, Math.round(vvH - topGap));
    sheetEl.style.bottom = `${kbBottomInset}px`;
    sheetEl.style.height = `${availH}px`;
    sheetEl.style.maxHeight = `${availH}px`;
    if (backdropEl) {
      backdropEl.style.bottom = `${kbBottomInset}px`;
    }
    if (!wasKbOpen) {
      chipsExpandedInKb = false;
    }
    syncChipsExpandedUi();
    scrollMessagesToBottom({ delayedMs: 120 });
  } else {
    sheetEl.style.bottom = '';
    sheetEl.style.height = '';
    sheetEl.style.maxHeight = '';
    if (backdropEl) {
      backdropEl.style.bottom = '';
    }
    if (wasKbOpen) {
      chipsExpandedInKb = false;
      syncChipsExpandedUi();
    }
    if (forceScroll) {
      scrollMessagesToBottom();
    }
  }
}

export function isAssistantKeyboardOpen() {
  if (!isAssistantOpen()) return false;
  if (assistantKbOpen) return true;
  if (inputEl && document.activeElement === inputEl) {
    const vv = window.visualViewport;
    const winH = window.innerHeight || 0;
    const vvH = vv ? vv.height : winH;
    const vvTop = vv ? vv.offsetTop : 0;
    if (winH - (vvH + vvTop) > 80) return true;
    if (baselineViewportHeight > 0 && baselineViewportHeight - vvH > 110) return true;
  }
  return false;
}

export function dismissAssistantKeyboard() {
  if (inputEl && document.activeElement === inputEl) {
    inputEl.blur();
  } else if (sheetEl && document.activeElement && sheetEl.contains(document.activeElement)) {
    document.activeElement.blur();
  }
  resetSheetViewport();
}

function openSheet() {
  if (!backdropEl || !sheetEl) return;
  // Blur any previously focused input from another screen so kbNavBar never lingers over the assistant
  if (document.activeElement && !sheetEl.contains(document.activeElement) && typeof document.activeElement.blur === 'function') {
    document.activeElement.blur();
  }
  const winW = window.innerWidth || 0;
  const maxNowH = Math.max(window.innerHeight || 0, window.visualViewport?.height || 0);
  if (!baselineViewportHeight || Math.abs(winW - lastViewportWidth) > 80 || maxNowH > baselineViewportHeight) {
    lastViewportWidth = winW;
    baselineViewportHeight = maxNowH;
  }
  syncOnlineState();
  refreshAssistantAvatarDom();
  warmAssistantIndex(getSettingsFn());
  resizeAssistantInput();
  if (pendingAttachments.length > 0) {
    renderAttachmentPreview();
  }
  backdropEl.classList.add('open');
  sheetEl.classList.add('open');
  backdropEl.setAttribute('aria-hidden', 'false');
  sheetEl.setAttribute('aria-hidden', 'false');
  document.body.classList.add('pia-ai-sheet-open');
  syncSheetViewport({ forceScroll: true });
  scrollMessagesToBottom({ delayedMs: 260 });
}

export function openAssistantSheet({ startVoice = false } = {}) {
  ['cashier-floating-ac', 'cashier-ac-backdrop', 'cashier-floating-popover', 'scan-floating-ac', 'scan-ac-backdrop', 'scan-floating-popover'].forEach((id) => {
    document.getElementById(id)?.remove();
  });
  document.querySelectorAll('.ac-active-input').forEach((el) => el.classList.remove('ac-active-input'));
  document.querySelectorAll('.ac-active-wrap').forEach((el) => el.classList.remove('ac-active-wrap'));
  openSheet();
  if (startVoice && !isContinuousDictating && !isListening) {
    setTimeout(() => {
      if (!isContinuousDictating && !isListening) {
        toggleVoiceRecognition();
      }
    }, 180);
  }
}

export function isAssistantOpen() {
  return Boolean(sheetEl?.classList.contains('open'));
}

export function closeAssistantSheet() {
  if (!isAssistantOpen()) return false;
  closeSheet();
  return true;
}

function closeSheet() {
  stopVoiceRecognition();
  closeAttachMenu();
  revokePendingObjectUrls();
  if (!backdropEl || !sheetEl) return;
  resetSheetViewport();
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
  onOpenInvoice = null,
} = {}) {
  getSettingsFn = typeof getSettings === 'function' ? getSettings : () => ({});
  onOpenCashierDraftFn = typeof onOpenCashierDraft === 'function' ? onOpenCashierDraft : null;
  onOpenInvoiceFn = typeof onOpenInvoice === 'function' ? onOpenInvoice : null;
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

    <div class="pia-ai-chips-bar" id="pia-ai-chips-bar">
      <button type="button" class="pia-ai-chips-toggle" id="pia-ai-chips-toggle" aria-expanded="false" aria-controls="pia-ai-chips">
        <span class="pia-ai-chips-toggle-lbl">اختصارات سريعة</span>
        <span class="pia-ai-chips-toggle-chev" aria-hidden="true">▾</span>
      </button>
      <div class="pia-ai-chips" id="pia-ai-chips" role="toolbar" aria-label="بحث سريع">
        <button type="button" class="pia-ai-chip" data-qkey="today_sales" data-qlabel="مبيعات اليوم">مبيعات اليوم</button>
        <button type="button" class="pia-ai-chip" data-qkey="price_spikes" data-qlabel="زيادات الأسعار">زيادات الأسعار</button>
        <button type="button" class="pia-ai-chip" data-qkey="credit_debts" data-qlabel="الآجل والديون">الآجل والديون</button>
        <button type="button" class="pia-ai-chip" data-qkey="recent_invoices" data-qlabel="آخر الفواتير">آخر الفواتير</button>
      </div>
    </div>

    <div class="pia-ai-messages" id="pia-ai-messages">
      ${WELCOME_HTML}
    </div>

    <button type="button" class="pia-ai-dictation-bar" id="pia-ai-dictation-bar" aria-label="إيقاف الإملاء المستمر">
      <span class="pia-ai-dictation-dot" aria-hidden="true"></span>
      <span>جاري الاستماع... اضغط للإيقاف</span>
    </button>

    <div class="pia-ai-attach-preview" id="pia-ai-attach-preview" aria-label="معاينة الصور المرفقة"></div>

    <div class="pia-ai-input-bar" id="pia-ai-input-bar">
      <button type="button" class="pia-ai-mic-btn" id="pia-ai-mic" aria-label="إملاء صوتي مستمر" title="اضغط لبدء الإملاء المستمر">
        ${icon('mic')}
      </button>
      <div class="pia-ai-attach-wrap" id="pia-ai-attach-wrap">
        <button type="button" class="pia-ai-attach-btn" id="pia-ai-attach" aria-label="إرفاق صورة فاتورة" aria-haspopup="menu" aria-expanded="false" title="تصوير أو رفع صورة">
          ${icon('camera')}
        </button>
        <div class="pia-ai-attach-menu" id="pia-ai-attach-menu" role="menu" aria-hidden="true">
          <button type="button" class="pia-ai-attach-option" id="pia-ai-pick-camera" role="menuitem">
            ${icon('camera')}
            <span>تصوير بالكاميرا</span>
          </button>
          <button type="button" class="pia-ai-attach-option" id="pia-ai-pick-gallery" role="menuitem">
            ${icon('image')}
            <span>اختيار من المعرض</span>
          </button>
        </div>
      </div>
      <input type="file" id="pia-ai-camera-input" accept="image/*" capture="environment" hidden />
      <input type="file" id="pia-ai-gallery-input" accept="image/*" multiple hidden />
      <textarea
        id="pia-ai-input"
        class="pia-ai-input"
        rows="1"
        dir="rtl"
        data-kb-skip="true"
        placeholder="اسأل أو اطلب عملية..."
        enterkeyhint="enter"
        autocomplete="off"
      ></textarea>
      <button type="button" class="pia-ai-send-btn" id="pia-ai-send" aria-label="إرسال السؤال">
        ${icon('share')}
      </button>
    </div>
  `;

  document.body.appendChild(backdropEl);
  document.body.appendChild(sheetEl);

  messagesEl = sheetEl.querySelector('#pia-ai-messages');
  inputBarEl = sheetEl.querySelector('#pia-ai-input-bar');
  previewStripEl = sheetEl.querySelector('#pia-ai-attach-preview');
  inputEl = sheetEl.querySelector('#pia-ai-input');
  attachWrapEl = sheetEl.querySelector('#pia-ai-attach-wrap');
  attachBtn = sheetEl.querySelector('#pia-ai-attach');
  attachMenuEl = sheetEl.querySelector('#pia-ai-attach-menu');
  cameraInputEl = sheetEl.querySelector('#pia-ai-camera-input');
  galleryInputEl = sheetEl.querySelector('#pia-ai-gallery-input');
  sendBtn = sheetEl.querySelector('#pia-ai-send');
  micBtn = sheetEl.querySelector('#pia-ai-mic');
  dictationBannerEl = sheetEl.querySelector('#pia-ai-dictation-bar');
  sheetOnlinePill = sheetEl.querySelector('#pia-ai-net-pill');
  chipsWrapEl = sheetEl.querySelector('#pia-ai-chips');
  chipsToggleBtn = sheetEl.querySelector('#pia-ai-chips-toggle');

  baselineViewportHeight = Math.max(window.innerHeight || 0, window.visualViewport?.height || 0);
  lastViewportWidth = window.innerWidth || 0;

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
  chipsToggleBtn?.addEventListener('pointerdown', (e) => {
    // Keep soft keyboard open while expanding/collapsing quick shortcuts
    e.preventDefault();
  });
  chipsToggleBtn?.addEventListener('mousedown', (e) => {
    e.preventDefault();
  });
  chipsToggleBtn?.addEventListener('click', () => {
    chipsExpandedInKb = !chipsExpandedInKb;
    syncChipsExpandedUi();
    scrollMessagesToBottom({ delayedMs: 180 });
  });
  sheetEl.querySelectorAll('[data-qkey]').forEach((chip) => {
    chip.addEventListener('click', () => {
      handleQuickAction(chip.dataset.qkey, chip.dataset.qlabel);
    });
  });

  attachBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleAttachMenu();
  });
  sheetEl.querySelector('#pia-ai-pick-camera')?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeAttachMenu();
    cameraInputEl?.click();
  });
  sheetEl.querySelector('#pia-ai-pick-gallery')?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeAttachMenu();
    galleryInputEl?.click();
  });

  const onFileInputChange = async (e) => {
    const input = e?.target;
    const files = Array.from(input?.files || []);
    if (input) input.value = '';
    if (files.length > 0) {
      await handlePickedImageFiles(files);
    }
  };
  cameraInputEl?.addEventListener('change', onFileInputChange);
  galleryInputEl?.addEventListener('change', onFileInputChange);

  document.addEventListener('click', (e) => {
    if (attachMenuEl?.classList.contains('open') && (!attachWrapEl || !attachWrapEl.contains(e.target))) {
      closeAttachMenu();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && attachMenuEl?.classList.contains('open')) {
      closeAttachMenu();
    }
  });

  sendBtn?.addEventListener('click', () => handleAsk());
  inputEl?.addEventListener('input', resizeAssistantInput);
  inputEl?.addEventListener('focus', () => {
    if (assistantBlurSyncTimer) {
      clearTimeout(assistantBlurSyncTimer);
      assistantBlurSyncTimer = null;
    }
    syncSheetViewport({ forceScroll: true });
    scrollMessagesToBottom({ delayedMs: 220 });
  });
  inputEl?.addEventListener('blur', () => {
    if (assistantBlurSyncTimer) clearTimeout(assistantBlurSyncTimer);
    assistantBlurSyncTimer = setTimeout(() => {
      assistantBlurSyncTimer = null;
      syncSheetViewport();
    }, 120);
  });
  inputEl?.addEventListener('keydown', (e) => {
    // Plain Enter inserts a newline naturally; Ctrl+Enter / Cmd+Enter sends on desktop only
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      handleAsk();
    }
  });
  micBtn?.addEventListener('click', toggleVoiceRecognition);
  resizeAssistantInput();

  syncOnlineState();
  window.addEventListener('online', () => {
    usingLocalFallback = false;
    syncOnlineState();
  });
  window.addEventListener('offline', syncOnlineState);
  window.visualViewport?.addEventListener('resize', () => {
    if (isAssistantOpen()) syncSheetViewport();
  });
  window.visualViewport?.addEventListener('scroll', () => {
    if (isAssistantOpen()) syncSheetViewport();
  });
  window.addEventListener('resize', () => {
    applyFabPosition(loadFabPosition(), false);
    if (isAssistantOpen()) syncSheetViewport();
  });
}
