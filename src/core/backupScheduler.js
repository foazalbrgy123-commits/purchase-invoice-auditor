// Pure Backup Preferences, Scheduling, Images Archive & Drive Cleanup Logic
// Zero DOM dependencies so all scheduling, safety retention, prefix sanitization,
// and image-restore matching rules are fully unit-testable in Node.

import { safeImageUrl } from './utils.js';

export const DEFAULT_BACKUP_PREFIX = 'نسخة_مدقق_المشتريات_والكاشير';
export const IMAGES_BACKUP_PREFIX = 'صور_مدقق_المشتريات_والكاشير';
export const DRIVE_CLEANUP_DAYS = 180; // 6 months
export const IMAGES_BACKUP_SCHEMA_VERSION = 1;
export const IMAGES_BACKUP_TYPE = 'invoice-images-backup';

// Device-local keys (NEVER included in RESTORABLE_LOCAL_STORAGE_KEYS!)
export const BACKUP_PREFS_KEY = 'pia_bk_prefs_v1';
export const BACKUP_SCHEDULER_STATE_KEY = 'pia_bk_state_v1';
export const TELEGRAM_CONFIG_KEY = 'pia_bk_tg_config_v1';

export const DATA_INTERVAL_OPTIONS = Object.freeze([
  { id: '6h', label: 'كل 6 ساعات' },
  { id: '12h', label: 'كل 12 ساعة' },
  { id: 'daily', label: 'يومي' },
  { id: 'weekly', label: 'أسبوعي' },
]);

export const IMAGES_INTERVAL_OPTIONS = Object.freeze([
  { id: 'daily', label: 'يومي' },
  { id: 'weekly', label: 'أسبوعي' },
  { id: 'monthly', label: 'شهري' },
]);

export const DEFAULT_BACKUP_PREFS = Object.freeze({
  dailyTarget: 'drive', // 'drive' | 'telegram'
  emailDirectEnabled: false,
  emailRecipient: '',
  remindOnExit: false,
  filenamePrefix: DEFAULT_BACKUP_PREFIX,
  dataAutoEnabled: true,
  dataInterval: 'daily', // '6h' | '12h' | 'daily' | 'weekly'
  dataTime: '23:00',
  imagesAutoEnabled: false,
  imagesInterval: 'weekly', // 'daily' | 'weekly' | 'monthly'
  imagesTime: '02:00',
  imagesWifiOnly: true,
  imagesChargingOnly: false,
});

export const DEFAULT_SCHEDULER_STATE = Object.freeze({
  nextDataAt: '',
  lastDataSuccessAt: '',
  lastDataAttemptAt: '',
  lastDataAttemptOk: null,
  lastDataAttemptMsg: '',
  nextImagesAt: '',
  lastImagesSuccessAt: '',
  lastImagesAttemptAt: '',
  lastImagesAttemptOk: null,
  lastImagesAttemptMsg: '',
});

const MS_PER_HOUR = 60 * 60 * 1000;
const MS_PER_DAY = 24 * MS_PER_HOUR;

function pad2(n) {
  return String(Math.max(0, Math.floor(Number(n) || 0))).padStart(2, '0');
}

function getStorage(storage) {
  if (storage) return storage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/**
 * Sanitizes a user-chosen backup filename prefix so it is safe on Android
 * filesystems, Capacitor Filesystem/Share, Telegram, and Google Drive.
 */
export function sanitizeBackupPrefix(raw) {
  const cleaned = String(raw ?? '')
    .replace(/[\u0000-\u001f/\\:*?"<>|]/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_.]+|[_.]+$/g, '')
    .slice(0, 60);
  return cleaned || DEFAULT_BACKUP_PREFIX;
}

/** Validates HH:mm (24-hour). Returns normalized HH:mm or fallback. */
export function normalizeTimeHHMM(raw, fallback = '23:00') {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(raw ?? '').trim());
  if (!m) return fallback;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return fallback;
  }
  return `${pad2(h)}:${pad2(min)}`;
}

export function normalizeBackupPrefs(raw = {}) {
  const dailyTarget = raw?.dailyTarget === 'telegram' ? 'telegram' : 'drive';
  const dataInterval = DATA_INTERVAL_OPTIONS.some((o) => o.id === raw?.dataInterval)
    ? raw.dataInterval
    : DEFAULT_BACKUP_PREFS.dataInterval;
  const imagesInterval = IMAGES_INTERVAL_OPTIONS.some((o) => o.id === raw?.imagesInterval)
    ? raw.imagesInterval
    : DEFAULT_BACKUP_PREFS.imagesInterval;

  return {
    dailyTarget,
    emailDirectEnabled: Boolean(raw?.emailDirectEnabled),
    emailRecipient: String(raw?.emailRecipient ?? '').trim().slice(0, 120),
    remindOnExit: Boolean(raw?.remindOnExit),
    filenamePrefix: sanitizeBackupPrefix(raw?.filenamePrefix),
    dataAutoEnabled:
      raw?.dataAutoEnabled === undefined ? DEFAULT_BACKUP_PREFS.dataAutoEnabled : Boolean(raw.dataAutoEnabled),
    dataInterval,
    dataTime: normalizeTimeHHMM(raw?.dataTime, DEFAULT_BACKUP_PREFS.dataTime),
    imagesAutoEnabled: Boolean(raw?.imagesAutoEnabled),
    imagesInterval,
    imagesTime: normalizeTimeHHMM(raw?.imagesTime, DEFAULT_BACKUP_PREFS.imagesTime),
    imagesWifiOnly:
      raw?.imagesWifiOnly === undefined ? DEFAULT_BACKUP_PREFS.imagesWifiOnly : Boolean(raw.imagesWifiOnly),
    imagesChargingOnly: Boolean(raw?.imagesChargingOnly),
  };
}

export function getBackupPrefs(storage) {
  const store = getStorage(storage);
  if (!store) return { ...DEFAULT_BACKUP_PREFS };
  try {
    const raw = store.getItem(BACKUP_PREFS_KEY);
    if (!raw) return { ...DEFAULT_BACKUP_PREFS };
    return normalizeBackupPrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_BACKUP_PREFS };
  }
}

export function saveBackupPrefs(patch = {}, { storage, nowMs = Date.now(), recomputeSchedule = true } = {}) {
  const store = getStorage(storage);
  const current = getBackupPrefs(store);
  const next = normalizeBackupPrefs({ ...current, ...patch });
  if (store) {
    try {
      store.setItem(BACKUP_PREFS_KEY, JSON.stringify(next));
    } catch {
      throw new Error('تعذر حفظ إعدادات النسخ الاحتياطي محلياً (تحقق من مساحة التخزين).');
    }
  }
  if (recomputeSchedule) {
    const curState = getSchedulerState(store);
    const nextDataAt = computeNextBackupAt({
      enabled: next.dataAutoEnabled,
      interval: next.dataInterval,
      preferredTime: next.dataTime,
      fromMs: nowMs,
      afterSuccess: false,
    });
    const nextImagesAt = computeNextBackupAt({
      enabled: next.imagesAutoEnabled,
      interval: next.imagesInterval,
      preferredTime: next.imagesTime,
      fromMs: nowMs,
      afterSuccess: false,
    });
    saveSchedulerState({ ...curState, nextDataAt, nextImagesAt }, store);
  }
  return next;
}

export function getSchedulerState(storage) {
  const store = getStorage(storage);
  if (!store) return { ...DEFAULT_SCHEDULER_STATE };
  try {
    const raw = store.getItem(BACKUP_SCHEDULER_STATE_KEY);
    if (!raw) return { ...DEFAULT_SCHEDULER_STATE };
    return { ...DEFAULT_SCHEDULER_STATE, ...(JSON.parse(raw) || {}) };
  } catch {
    return { ...DEFAULT_SCHEDULER_STATE };
  }
}

export function saveSchedulerState(nextState, storage) {
  const store = getStorage(storage);
  const merged = { ...DEFAULT_SCHEDULER_STATE, ...(nextState || {}) };
  if (store) {
    try {
      store.setItem(BACKUP_SCHEDULER_STATE_KEY, JSON.stringify(merged));
    } catch {
      /* ignore */
    }
  }
  return merged;
}

export function recordBackupAttempt(kind, { ok, message = '', nowMs = Date.now(), storage } = {}) {
  const store = getStorage(storage);
  const prefs = getBackupPrefs(store);
  const cur = getSchedulerState(store);
  const iso = new Date(nowMs).toISOString();

  if (kind === 'images') {
    const next = {
      ...cur,
      lastImagesAttemptAt: iso,
      lastImagesAttemptOk: Boolean(ok),
      lastImagesAttemptMsg: String(message || (ok ? 'نجحت' : 'فشلت')),
    };
    if (ok) {
      next.lastImagesSuccessAt = iso;
      next.nextImagesAt = computeNextBackupAt({
        enabled: prefs.imagesAutoEnabled,
        interval: prefs.imagesInterval,
        preferredTime: prefs.imagesTime,
        fromMs: nowMs,
        afterSuccess: true,
      });
    } else if (prefs.imagesAutoEnabled) {
      // Retry in 1 hour on failure instead of spinning tightly.
      next.nextImagesAt = new Date(nowMs + MS_PER_HOUR).toISOString();
    }
    return saveSchedulerState(next, store);
  }

  const next = {
    ...cur,
    lastDataAttemptAt: iso,
    lastDataAttemptOk: Boolean(ok),
    lastDataAttemptMsg: String(message || (ok ? 'نجحت' : 'فشلت')),
  };
  if (ok) {
    next.lastDataSuccessAt = iso;
    next.nextDataAt = computeNextBackupAt({
      enabled: prefs.dataAutoEnabled,
      interval: prefs.dataInterval,
      preferredTime: prefs.dataTime,
      fromMs: nowMs,
      afterSuccess: true,
    });
  } else if (prefs.dataAutoEnabled) {
    next.nextDataAt = new Date(nowMs + MS_PER_HOUR).toISOString();
  }
  return saveSchedulerState(next, store);
}

// Telegram config: strictly device-local, never backed up, never logged.
export function getTelegramConfig(storage) {
  const store = getStorage(storage);
  if (!store) return { botToken: '', chatId: '' };
  try {
    const parsed = JSON.parse(store.getItem(TELEGRAM_CONFIG_KEY) || '{}');
    return {
      botToken: String(parsed?.botToken || '').trim(),
      chatId: String(parsed?.chatId || '').trim(),
    };
  } catch {
    return { botToken: '', chatId: '' };
  }
}

export function saveTelegramConfig({ botToken = '', chatId = '' } = {}, storage) {
  const store = getStorage(storage);
  const clean = {
    botToken: String(botToken || '').trim(),
    chatId: String(chatId || '').trim(),
  };
  if (store) {
    try {
      if (!clean.botToken && !clean.chatId) store.removeItem(TELEGRAM_CONFIG_KEY);
      else store.setItem(TELEGRAM_CONFIG_KEY, JSON.stringify(clean));
    } catch {
      throw new Error('تعذر حفظ إعدادات التلجرام محلياً.');
    }
  }
  return clean;
}

export function isTelegramConfigured(cfg = getTelegramConfig()) {
  return Boolean(cfg?.botToken && cfg?.chatId);
}

/**
 * Computes the next scheduled ISO timestamp for data or image backup.
 */
export function computeNextBackupAt({
  enabled = false,
  interval = 'daily',
  preferredTime = '23:00',
  fromMs = Date.now(),
  afterSuccess = false,
} = {}) {
  if (!enabled) return '';
  const base = Number.isFinite(fromMs) ? fromMs : Date.now();
  if (interval === '6h') return new Date(base + 6 * MS_PER_HOUR).toISOString();
  if (interval === '12h') return new Date(base + 12 * MS_PER_HOUR).toISOString();

  const normTime = normalizeTimeHHMM(preferredTime, '23:00');
  const [hour, minute] = normTime.split(':').map(Number);

  const d = new Date(base);
  const candidate = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hour, minute, 0, 0);

  if (interval === 'monthly' && afterSuccess) {
    const targetMonth = d.getMonth() + 1;
    const targetYear = d.getFullYear() + Math.floor(targetMonth / 12);
    const monthIdx = targetMonth % 12;
    const lastDay = new Date(targetYear, monthIdx + 1, 0).getDate();
    const day = Math.min(d.getDate(), lastDay);
    return new Date(targetYear, monthIdx, day, hour, minute, 0, 0).toISOString();
  }

  if (interval === 'weekly' && afterSuccess) {
    candidate.setDate(candidate.getDate() + 7);
    return candidate.toISOString();
  }

  // Daily (or initial schedule for weekly/monthly): next HH:mm strictly after `base`.
  if (candidate.getTime() <= base + 1000) {
    candidate.setDate(candidate.getDate() + 1);
  }
  return candidate.toISOString();
}

export function isBackupDueNow({ enabled = false, nextAtISO = '', nowMs = Date.now() } = {}) {
  if (!enabled) return false;
  const ts = Date.parse(nextAtISO || '');
  if (!Number.isFinite(ts)) return false;
  return ts <= nowMs;
}

/**
 * Evaluates network/charging gates for scheduled auto-backups.
 */
export function evaluateBackupConditions({
  wifiOnly = false,
  chargingOnly = false,
  isOnline = true,
  isWifi = null, // null = unknown (allow so browsers without NetInfo still work)
  isCharging = null, // null = unknown (allow when Battery API unavailable)
} = {}) {
  if (!isOnline) {
    return { allowed: false, reason: 'لا يوجد اتصال بالإنترنت حالياً' };
  }
  if (wifiOnly && isWifi === false) {
    return { allowed: false, reason: 'بانتظار اتصال WiFi حسب الإعدادات' };
  }
  if (chargingOnly && isCharging === false) {
    return { allowed: false, reason: 'بانتظار توصيل الشاحن حسب الإعدادات' };
  }
  return { allowed: true, reason: '' };
}

export function formatScheduleDateTime(iso) {
  const ts = Date.parse(iso || '');
  if (!Number.isFinite(ts)) return '';
  const d = new Date(ts);
  return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function getImagesBackupFilename(prefix = DEFAULT_BACKUP_PREFIX, date = new Date()) {
  const cleanPrefix = sanitizeBackupPrefix(prefix);
  const d = date instanceof Date ? date : new Date(date);
  const datePart = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const timePart = `${pad2(d.getHours())}-${pad2(d.getMinutes())}`;
  // Clear Arabic marker `_صور_` so Drive cleanup classifies image backups separately.
  return `${cleanPrefix}_صور_${datePart}_${timePart}.json`;
}

/**
 * Classifies a file stored inside the app's Google Drive folder so
 * 6-month cleanup keeps at least the newest copy of EACH type.
 */
export function classifyDriveBackupFile(name = '') {
  const str = String(name || '');
  if (/\.xlsx$/i.test(str)) return 'excel';
  if (/(^|_)صور_|^Taawon_Images_/i.test(str) && /\.json$/i.test(str)) return 'images';
  if (/\.json$/i.test(str)) return 'data';
  return 'other';
}

export function getDriveBackupKindLabel(kind) {
  if (kind === 'images') return 'صور الفواتير';
  if (kind === 'excel') return 'تقارير Excel';
  if (kind === 'data') return 'نسخ البيانات';
  return 'ملفات أخرى';
}

/**
 * Pure retention selector for Google Drive cleanup:
 * Selects non-trashed files older than `olderThanDays` (default 180 = 6 months),
 * ALWAYS preserving at least the newest copy of EACH kind (data / images / excel / other).
 */
export function selectOldDriveBackupsToTrash(
  files = [],
  { olderThanDays = DRIVE_CLEANUP_DAYS, nowMs = Date.now() } = {}
) {
  const cutoffMs = nowMs - Math.max(1, Number(olderThanDays) || DRIVE_CLEANUP_DAYS) * MS_PER_DAY;
  const groups = new Map();

  for (const file of Array.isArray(files) ? files : []) {
    if (!file?.id || file.trashed) continue;
    const kind = file.kind || classifyDriveBackupFile(file.name);
    const ts = Date.parse(file.createdTime || file.modifiedTime || '');
    const enriched = {
      ...file,
      kind,
      ts: Number.isFinite(ts) ? ts : 0,
      sizeBytes: Math.max(0, Number(file.size) || 0),
    };
    if (!groups.has(kind)) groups.set(kind, []);
    groups.get(kind).push(enriched);
  }

  const toTrash = [];
  const keptNewest = [];

  for (const [kind, list] of groups.entries()) {
    list.sort((a, b) => b.ts - a.ts);
    // Index 0 is ALWAYS kept — regardless of age!
    if (list.length > 0) keptNewest.push({ ...list[0], kind });
    for (let i = 1; i < list.length; i++) {
      const f = list[i];
      if (f.ts > 0 && f.ts < cutoffMs) {
        toTrash.push(f);
      }
    }
  }

  toTrash.sort((a, b) => a.ts - b.ts);
  const totalBytes = toTrash.reduce((sum, f) => sum + f.sizeBytes, 0);
  return { toTrash, keptNewest, totalBytes };
}

// ============================================================================
// Invoice Attached Photos Archive (extract / validate / non-destructive restore)
// ============================================================================
export function extractInvoiceImages(invoices = []) {
  const entries = [];
  let totalImages = 0;
  let approxBytes = 0;

  for (const inv of Array.isArray(invoices) ? invoices : []) {
    if (!inv || !inv.id) continue;
    const mainImg = safeImageUrl(inv.imageUrl || '');
    const extras = (Array.isArray(inv.extraImages) ? inv.extraImages : [])
      .map((u) => safeImageUrl(u))
      .filter(Boolean);
    if (!mainImg && extras.length === 0) continue;

    entries.push({
      invoiceId: String(inv.id),
      invoiceNumber: String(inv.invoiceNumber || ''),
      supplierName: String(inv.supplierName || ''),
      date: String(inv.date || ''),
      imageUrl: mainImg,
      extraImages: extras,
    });
    if (mainImg) {
      totalImages += 1;
      approxBytes += mainImg.length;
    }
    for (const u of extras) {
      totalImages += 1;
      approxBytes += u.length;
    }
  }

  return { entries, totalImages, approxBytes };
}

export function buildImagesBackupObject({
  invoices = [],
  appName = 'تموينات التعاون',
  appId = 'altaawon-invoice-auditor',
  appVersion = '2.9.0',
  createdAtISO = new Date().toISOString(),
} = {}) {
  const { entries, totalImages, approxBytes } = extractInvoiceImages(invoices);
  return {
    meta: {
      type: IMAGES_BACKUP_TYPE,
      schemaVersion: IMAGES_BACKUP_SCHEMA_VERSION,
      appName,
      appId,
      appVersion,
      createdAtISO,
      invoicesWithImages: entries.length,
      totalImages,
      approxBytes,
    },
    images: entries,
  };
}

export function validateImagesBackupObject(parsed, appId = 'altaawon-invoice-auditor') {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'الملف ليس نسخة احتياطية صالحة لصور الفواتير.' };
  }
  if (parsed.meta?.type !== IMAGES_BACKUP_TYPE || !Array.isArray(parsed.images)) {
    return { ok: false, error: 'صيغة ملف نسخ الصور غير معروفة — اختر ملف صور الفواتير الصحيح.' };
  }
  if (parsed.meta.appId && parsed.meta.appId !== appId) {
    return { ok: false, error: 'هذا الملف صادر من تطبيق مختلف.' };
  }
  const cleanImages = parsed.images
    .filter((item) => item && typeof item === 'object' && (item.invoiceId || item.invoiceNumber))
    .map((item) => ({
      invoiceId: String(item.invoiceId || ''),
      invoiceNumber: String(item.invoiceNumber || ''),
      supplierName: String(item.supplierName || ''),
      date: String(item.date || ''),
      imageUrl: safeImageUrl(item.imageUrl || ''),
      extraImages: (Array.isArray(item.extraImages) ? item.extraImages : [])
        .map((u) => safeImageUrl(u))
        .filter(Boolean),
    }))
    .filter((item) => item.imageUrl || item.extraImages.length > 0);

  if (!cleanImages.length) {
    return { ok: false, error: 'نسخة الصور المختارة لا تحتوي على أي صور صالحة.' };
  }
  return {
    ok: true,
    meta: parsed.meta,
    images: cleanImages,
  };
}

/**
 * Matches archived images back to existing invoices WITHOUT touching any
 * financial numbers, items, dates, or supplier fields.
 */
export function planImagesRestore(existingInvoices = [], imageEntries = []) {
  const byId = new Map();
  const bySignature = new Map();

  for (const inv of Array.isArray(existingInvoices) ? existingInvoices : []) {
    if (!inv?.id) continue;
    byId.set(String(inv.id), inv);
    if (inv.invoiceNumber && inv.supplierName && inv.date) {
      const sig = `${inv.invoiceNumber}__${inv.supplierName}__${inv.date}`;
      const list = bySignature.get(sig) || [];
      list.push(inv);
      bySignature.set(sig, list);
    }
  }

  const updates = [];
  let unmatchedCount = 0;
  let totalImagesToRestore = 0;

  for (const entry of Array.isArray(imageEntries) ? imageEntries : []) {
    let target = entry.invoiceId ? byId.get(String(entry.invoiceId)) : null;
    if (!target && entry.invoiceNumber && entry.supplierName && entry.date) {
      const sig = `${entry.invoiceNumber}__${entry.supplierName}__${entry.date}`;
      const matches = bySignature.get(sig) || [];
      if (matches.length === 1) target = matches[0];
    }
    if (!target) {
      unmatchedCount += 1;
      continue;
    }
    const nextMain = entry.imageUrl || safeImageUrl(target.imageUrl || '');
    const mergedExtras = Array.from(
      new Set([
        ...(Array.isArray(target.extraImages) ? target.extraImages.map((u) => safeImageUrl(u)).filter(Boolean) : []),
        ...(Array.isArray(entry.extraImages) ? entry.extraImages.map((u) => safeImageUrl(u)).filter(Boolean) : []),
      ])
    ).filter((u) => u !== nextMain);

    const imgCount = (entry.imageUrl ? 1 : 0) + (entry.extraImages?.length || 0);
    totalImagesToRestore += imgCount;
    updates.push({
      ...target,
      imageUrl: nextMain,
      extraImages: mergedExtras,
    });
  }

  return {
    matchedCount: updates.length,
    unmatchedCount,
    totalImagesToRestore,
    updates,
  };
}

// ============================================================================
// Telegram Bot API Direct Document Upload (Optional, Device-Local Token)
// ============================================================================
export async function sendDocumentToTelegram({
  botToken,
  chatId,
  filename,
  content,
  mimeType = 'application/json',
  caption = '',
  fetchImpl = globalThis.fetch,
} = {}) {
  const token = String(botToken || '').trim();
  const chat = String(chatId || '').trim();
  if (!token || !chat) {
    throw new Error('إعدادات التلجرام غير مكتملة (أدخل Bot Token و Chat ID من إعدادات النسخ الاحتياطي).');
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('الاتصال بالإنترنت غير متاح في هذه البيئة.');
  }
  const form = new FormData();
  form.append('chat_id', chat);
  if (caption) form.append('caption', String(caption).slice(0, 1000));
  const blob =
    content instanceof Blob
      ? content
      : new Blob([content], { type: mimeType });
  form.append('document', blob, filename || 'backup.json');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetchImpl(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendDocument`, {
      method: 'POST',
      body: form,
      signal: controller.signal,
    });
    if (!res.ok) {
      let desc = '';
      try {
        const body = await res.json();
        desc = body?.description || '';
      } catch {
        /* ignore */
      }
      throw new Error(`رفض تلجرام رفع النسخة (${res.status})${desc ? `: ${desc}` : ''}`);
    }
    return { ok: true, filename };
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('انتهت مهلة الإرسال إلى تلجرام (٣٠ ثانية) — تحقق من الإنترنت.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export function isValidEmailAddress(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s);
}
