// Pure Overlay: Draggable Floating Smart Assistant Avatar (56x56) + Bottom Sheet Q&A Modal
// Zero changes to existing screens, AppBar, bottom navigation, Bluetooth engine, or IndexedDB schema.
import { icon } from '../core/icons.js';
import { askSmartAssistant, runQuickStoreQuery } from '../core/smartAssistant.js';
import { escapeHtml } from '../core/utils.js';
import { showToast } from './modals.js';

export const DEFAULT_ASSISTANT_AVATAR = '/icons/cooperation-logo.png';
const AVATAR_KEY = 'pia_ai_avatar_dataurl';
const FAB_POS_KEY = 'pia_ai_fab_pos';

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
let sheetOnlinePill = null;
let recognition = null;
let isListening = false;
let isBusy = false;
let getSettingsFn = () => ({});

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
  if (statusDot) {
    statusDot.classList.toggle('offline', !online);
    statusDot.title = online ? 'متصل — المساعد الذكي جاهز' : 'أوفلاين — البحث المحلي متاح';
  }
  if (sheetOnlinePill) {
    sheetOnlinePill.className = `pia-ai-net-pill ${online ? 'online' : 'offline'}`;
    sheetOnlinePill.textContent = online ? 'متصل' : 'أوفلاين';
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

function appendMessage({ role, title = '', text = '', canShare = false, isError = false }) {
  if (!messagesEl) return null;
  const welcome = messagesEl.querySelector('.pia-ai-welcome');
  if (welcome) welcome.remove();

  const card = document.createElement('div');
  card.className = `pia-ai-msg ${role}${isError ? ' error' : ''}`;

  if (role === 'user') {
    card.textContent = text;
  } else {
    const safeTitle = title ? `<div class="pia-ai-msg-title">${escapeHtml(title)}</div>` : '';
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
  return card;
}

function appendLoadingBubble() {
  if (!messagesEl) return null;
  const welcome = messagesEl.querySelector('.pia-ai-welcome');
  if (welcome) welcome.remove();
  const el = document.createElement('div');
  el.className = 'pia-ai-msg assistant loading';
  el.innerHTML = `<span class="spinner"></span><span>جاري البحث وحساب الأرقام من السجل...</span>`;
  messagesEl.appendChild(el);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return el;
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
}

async function handleAsk(rawQuery) {
  const q = String(rawQuery ?? inputEl?.value ?? '').trim();
  if (!q || isBusy) return;
  if (inputEl) inputEl.value = '';
  appendMessage({ role: 'user', text: q });
  const loader = appendLoadingBubble();
  setBusy(true);
  try {
    const res = await askSmartAssistant({ question: q, settings: getSettingsFn() });
    loader?.remove();
    appendMessage({
      role: 'assistant',
      title: res.title || (res.ok ? 'إجابة المساعد الذكي' : 'تنبيه'),
      text: res.text,
      canShare: Boolean(res.text),
      isError: !res.ok && !res.offline,
    });
  } catch (err) {
    loader?.remove();
    appendMessage({
      role: 'assistant',
      title: 'حدث خطأ',
      text: err?.message || 'تعذر تنفيذ السؤال حالياً.',
      isError: true,
    });
  } finally {
    setBusy(false);
  }
}

function stopVoiceRecognition() {
  if (recognition && isListening) {
    try {
      recognition.stop();
    } catch {
      // ignore
    }
  }
  isListening = false;
  micBtn?.classList.remove('listening');
}

function toggleVoiceRecognition() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    showToast('البحث الصوتي غير مدعوم في هذا المتصفح', 'warn', 2800);
    return;
  }
  if (isListening) {
    stopVoiceRecognition();
    return;
  }

  try {
    recognition = new SR();
    recognition.lang = 'ar-YE';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      isListening = true;
      micBtn?.classList.add('listening');
      showToast('تحدث الآن بالعربية...', 'default', 1800);
    };

    recognition.onresult = (event) => {
      const transcript = event?.results?.[0]?.[0]?.transcript?.trim() || '';
      if (transcript && inputEl) {
        inputEl.value = transcript;
        inputEl.focus();
      }
    };

    recognition.onerror = () => {
      stopVoiceRecognition();
      showToast('تعذر التقاط الصوت — تأكد من إذن المايكروفون', 'warn', 2600);
    };

    recognition.onend = () => {
      isListening = false;
      micBtn?.classList.remove('listening');
    };

    recognition.start();
  } catch {
    stopVoiceRecognition();
    showToast('تعذر تشغيل المايكروفون', 'warn');
  }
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

  fabBtn.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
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
    if (!dragged && Math.hypot(dx, dy) >= 8) {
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

  const finishPointer = (e) => {
    if (e.pointerId !== pointerId) return;
    pointerId = null;
    fabBtn.classList.remove('dragging');
    if (dragged) {
      const rect = fabBtn.getBoundingClientRect();
      const vw = window.innerWidth || 390;
      const vh = window.innerHeight || 844;
      const centerX = rect.left + rect.width / 2;
      const side = centerX >= vw / 2 ? 'right' : 'left';
      const yRatio = Math.max(0.08, Math.min(0.88, rect.top / vh));
      const pos = { side, yRatio };
      saveFabPosition(pos);
      applyFabPosition(pos, true);
    } else {
      openSheet();
    }
  };

  fabBtn.addEventListener('pointerup', finishPointer);
  fabBtn.addEventListener('pointercancel', finishPointer);
}

export function initAssistantOverlay({ getSettings = () => ({}) } = {}) {
  getSettingsFn = getSettings;
  if (initialized || typeof document === 'undefined') return;
  initialized = true;

  // 1. Floating circular draggable avatar button (56x56)
  fabBtn = document.createElement('button');
  fabBtn.type = 'button';
  fabBtn.id = 'pia-ai-fab';
  fabBtn.className = 'pia-ai-fab';
  fabBtn.setAttribute('aria-label', 'المساعد والبحث الذكي');
  fabBtn.title = 'المساعد والبحث الذكي (اسحب لتحريكه)';

  const imgWrap = document.createElement('span');
  imgWrap.className = 'pia-ai-fab-ring';
  fabImg = document.createElement('img');
  fabImg.src = getAssistantAvatarUrl();
  fabImg.alt = 'المساعد الذكي';
  fabImg.draggable = false;
  imgWrap.appendChild(fabImg);

  statusDot = document.createElement('span');
  statusDot.className = 'pia-ai-fab-dot';
  statusDot.setAttribute('aria-hidden', 'true');

  fabBtn.appendChild(imgWrap);
  fabBtn.appendChild(statusDot);
  document.body.appendChild(fabBtn);

  applyFabPosition(loadFabPosition(), false);
  bindDragAndTap();

  // 2. Backdrop + Bottom Sheet Modal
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
          <div class="pia-ai-sheet-title">المساعد والبحث الذكي</div>
          <div class="pia-ai-sheet-sub">
            <span id="pia-ai-net-pill" class="pia-ai-net-pill online">متصل</span>
            <span>إجابات دقيقة من السجل المحلي</span>
          </div>
        </div>
      </div>
      <button type="button" class="icon-btn light pia-ai-close" id="pia-ai-close" aria-label="إغلاق">
        ${icon('close')}
      </button>
    </div>

    <div class="pia-ai-chips" role="toolbar" aria-label="بحث سريع">
      <button type="button" class="pia-ai-chip" data-qkey="today_sales" data-qlabel="مبيعات اليوم">مبيعات اليوم</button>
      <button type="button" class="pia-ai-chip" data-qkey="price_spikes" data-qlabel="زيادات الأسعار">زيادات الأسعار</button>
      <button type="button" class="pia-ai-chip" data-qkey="credit_debts" data-qlabel="الآجل والديون">الآجل والديون</button>
      <button type="button" class="pia-ai-chip" data-qkey="recent_invoices" data-qlabel="آخر الفواتير">آخر الفواتير</button>
    </div>

    <div class="pia-ai-messages" id="pia-ai-messages">
      <div class="pia-ai-welcome">
        اسأل مباشرة عن بيانات متجرك، مثل:<br />
        • «كم سعر الصنف الفلاني؟»<br />
        • «من أي مورد اشترينا السكر آخر مرة؟»<br />
        • «كم مبيعات اليوم؟»<br />
        • «كم إجمالي الآجل على العميل فلان؟»
      </div>
    </div>

    <div class="pia-ai-input-bar">
      <button type="button" class="pia-ai-mic-btn" id="pia-ai-mic" aria-label="بحث بالصوت" title="تحدث بالعربية">
        ${icon('mic')}
      </button>
      <input
        type="text"
        id="pia-ai-input"
        class="pia-ai-input"
        dir="rtl"
        placeholder="اسأل عن سعر، مورد، مبيعات..."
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
  sheetOnlinePill = sheetEl.querySelector('#pia-ai-net-pill');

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
  window.addEventListener('online', syncOnlineState);
  window.addEventListener('offline', syncOnlineState);
  window.addEventListener('resize', () => applyFabPosition(loadFabPosition(), false));
}
