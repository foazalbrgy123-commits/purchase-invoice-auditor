// Automatic Google Drive backup upload (Android app only).
//
// Authorization goes through the native GoogleDriveAuth plugin
// (Google Identity Services AuthorizationClient, scope drive.file), so the
// app can only see/manage files it created itself. The first connect shows
// Google's consent UI; afterwards a fresh access token is obtained silently,
// enabling automatic uploads with no backend and no client secret.
//
// Hardening (phase 3): 30s fetch timeout, one re-authorize+retry on 401,
// backoff retries on 429/5xx, cached-folder invalidation on 404/403 with a
// single re-search/recreate + upload retry, an upload queue so concurrent
// calls never duplicate, Arabic error messages, timestamps recorded only
// after a successful upload, and the Gemini API key never leaves the
// device in an automatic upload.
import { Capacitor, registerPlugin } from '@capacitor/core';
import {
  BACKUP_DIR,
  buildBackupPayload,
  buildExcelReportWorkbook,
  getExcelReportFilename,
  setLastBackupAt,
  setLastDriveBackupAt,
  stripSecretsFromBackupPayload,
} from './backupService.js';

const GoogleDriveAuth = registerPlugin('GoogleDriveAuth');

export const DRIVE_CONNECTED_KEY = 'pia_drive_connected';
export const DRIVE_AUTO_KEY = 'pia_drive_auto_upload';
export const DRIVE_FOLDER_ID_KEY = 'pia_drive_folder_id';

const DRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';
const DRIVE_FETCH_TIMEOUT_MS = 30000;
const DRIVE_MAX_RETRIES = 2; // 429/5xx, with backoff

function lsGet(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function lsSet(key, value) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(value));
  } catch {
    /* storage unavailable */
  }
}

/** True when the installed APK contains the native Drive auth plugin. */
export function isDriveAutoSupported() {
  try {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('GoogleDriveAuth');
  } catch {
    return false;
  }
}

export function isDriveConnected() {
  return lsGet(DRIVE_CONNECTED_KEY) === '1';
}

export function isDriveAutoEnabled() {
  return lsGet(DRIVE_AUTO_KEY) === '1';
}

export function setDriveAutoEnabled(enabled) {
  lsSet(DRIVE_AUTO_KEY, enabled ? '1' : '0');
}

async function authorizeDrive() {
  if (!isDriveAutoSupported()) {
    throw new Error('الرفع التلقائي إلى Drive يتطلب تثبيت APK الجديد الذي يحتوي مكوّن Google Drive.');
  }
  const { accessToken } = await GoogleDriveAuth.authorize();
  if (!accessToken) throw new Error('لم يتم الحصول على صلاحية Google Drive.');
  lsSet(DRIVE_CONNECTED_KEY, '1');
  return accessToken;
}

/** First-time connect: shows Google account/consent UI once. */
export async function connectGoogleDrive() {
  await authorizeDrive();
  setDriveAutoEnabled(true);
  return { ok: true };
}

/**
 * Stops Drive uploads ON THIS DEVICE only: clears the local link state.
 * It cannot revoke the permission granted inside the user's Google
 * account — that is done from Google account settings — and the UI
 * label says so honestly.
 */
export function disconnectGoogleDrive() {
  lsSet(DRIVE_CONNECTED_KEY, null);
  lsSet(DRIVE_AUTO_KEY, '0');
  lsSet(DRIVE_FOLDER_ID_KEY, null);
}

class DriveHttpError extends Error {
  constructor(status, detail = '') {
    super(driveErrorMessage(status, detail));
    this.status = status;
  }
}

function driveErrorMessage(status, detail = '') {
  const suffix = detail ? ` (${detail})` : '';
  if (status === 401) return `انتهت صلاحية Google Drive — أعد ربط الحساب من الإعدادات.${suffix}`;
  if (status === 403) return `رفض Google Drive الطلب: لا توجد صلاحية كافية أو تم تجاوز حصة الاستخدام.${suffix}`;
  if (status === 404) return `لم يعثر Google Drive على المجلد أو الملف المطلوب (ربما حُذف).${suffix}`;
  if (status === 429) return `Google Drive مشغول حالياً (طلبات كثيرة) — حاول بعد قليل.${suffix}`;
  if (status >= 500) return `خطأ مؤقت في خوادم Google Drive (${status}) — حاول بعد قليل.${suffix}`;
  return `تعذر الاتصال بـ Google Drive (${status}).${suffix}`;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function driveFetchOnce(token, url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DRIVE_FETCH_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: { Authorization: `Bearer ${token}`, ...(options.headers || {}) },
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('انتهت مهلة الاتصال بـ Google Drive (٣٠ ثانية) — تحقق من الإنترنت وحاول مجدداً.');
    }
    throw new Error('تعذر الاتصال بـ Google Drive — تحقق من اتصال الإنترنت وحاول مجدداً.');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    let detail = '';
    let retryAfterMs = 0;
    try {
      const body = await res.json();
      detail = body?.error?.message || '';
    } catch {
      /* ignore */
    }
    const retryAfter = Number(res.headers?.get?.('Retry-After'));
    if (Number.isFinite(retryAfter) && retryAfter > 0) {
      retryAfterMs = Math.min(retryAfter * 1000, 10000);
    }
    const err = new DriveHttpError(res.status, detail);
    err.retryAfterMs = retryAfterMs;
    throw err;
  }
  return res;
}

/**
 * One logical Drive request with the retry policy: 401 -> re-authorize
 * once and retry; 429/5xx -> up to DRIVE_MAX_RETRIES backoff retries.
 * `session` is { token, reauthorized } and is mutated on re-authorize so
 * later requests in the same upload reuse the fresh token.
 */
async function driveRequest(session, url, options = {}) {
  let retries = 0;
  for (;;) {
    try {
      return await driveFetchOnce(session.token, url, options);
    } catch (err) {
      if (err?.status === 401 && !session.reauthorized) {
        session.reauthorized = true;
        session.token = await authorizeDrive();
        continue;
      }
      const retryable = err?.status === 429 || (err?.status >= 500 && err?.status < 600);
      if (retryable && retries < DRIVE_MAX_RETRIES) {
        retries += 1;
        await sleep(err.retryAfterMs || 1000 * 2 ** (retries - 1));
        continue;
      }
      throw err;
    }
  }
}

/** Finds (or creates) the app's Arabic backup folder in Drive. */
async function ensureDriveFolder(session, { forceRefresh = false } = {}) {
  if (!forceRefresh) {
    const cached = lsGet(DRIVE_FOLDER_ID_KEY);
    if (cached) return cached;
  } else {
    lsSet(DRIVE_FOLDER_ID_KEY, null);
  }
  const query = encodeURIComponent(
    `name='${BACKUP_DIR.replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and trashed=false`
  );
  const listRes = await driveRequest(session, `${DRIVE_FILES_URL}?q=${query}&fields=files(id,name)`);
  const list = await listRes.json();
  let folderId = list?.files?.[0]?.id || '';
  if (!folderId) {
    const createRes = await driveRequest(session, DRIVE_FILES_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: BACKUP_DIR, mimeType: 'application/vnd.google-apps.folder' }),
    });
    folderId = (await createRes.json())?.id || '';
  }
  if (!folderId) {
    // Never fall back to uploading into the Drive root.
    throw new Error('تعذر إنشاء مجلد النسخ الاحتياطية في Google Drive — لم يتم رفع أي ملف.');
  }
  lsSet(DRIVE_FOLDER_ID_KEY, folderId);
  return folderId;
}

function buildMultipartBody(metadata, contentType, bytes) {
  const boundary = `pia-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const head = new TextEncoder().encode(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${contentType}\r\n\r\n`
  );
  const tail = new TextEncoder().encode(`\r\n--${boundary}--`);
  const body = new Uint8Array(head.length + bytes.length + tail.length);
  body.set(head, 0);
  body.set(bytes, head.length);
  body.set(tail, head.length + bytes.length);
  return { body, boundary };
}

async function uploadBytesToDrive(session, { filename, mimeType, bytes }) {
  const attempt = async (folderId) => {
    const metadata = { name: filename, mimeType, parents: [folderId] };
    const { body, boundary } = buildMultipartBody(metadata, mimeType, bytes);
    const res = await driveRequest(session, DRIVE_UPLOAD_URL, {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    });
    return res.json();
  };

  const folderId = await ensureDriveFolder(session);
  try {
    return await attempt(folderId);
  } catch (err) {
    // Cached folder was deleted / access revoked: invalidate it,
    // re-search or recreate once, and retry the upload exactly once.
    if (err?.status !== 404 && err?.status !== 403) throw err;
    const freshFolderId = await ensureDriveFolder(session, { forceRefresh: true });
    return attempt(freshFolderId);
  }
}

// Upload queue: concurrent calls are serialized so two uploads can never
// race (duplicate files / folder creation). Each caller still gets its
// own result; a failed upload does not block the next one.
let uploadQueueTail = Promise.resolve();
function enqueueUpload(task) {
  const run = uploadQueueTail.then(task, task);
  uploadQueueTail = run.catch(() => {});
  return run;
}

/**
 * Uploads a backup to the app's Drive folder. No share sheet, no manual
 * step after the first connect.
 *
 * - `prebuilt` ({ payload, json, filename }) reuses the exact payload of
 *   the local backup just saved, instead of building a second one.
 * - `automatic: true` (auto-upload after a local backup) NEVER includes
 *   the Gemini API key, even if the local payload contains it.
 * - Timestamps are recorded only after the upload succeeds.
 */
export function uploadBackupToDriveAuto({
  format = 'json',
  includeApiKey = false,
  automatic = false,
  prebuilt = null,
} = {}) {
  return enqueueUpload(async () => {
    const session = { token: await authorizeDrive(), reauthorized: false };

    let filename;
    let mimeType;
    let bytes;
    let backupCreatedAtISO = '';
    if (format === 'xlsx') {
      const built = await buildExcelReportWorkbook();
      filename = built.filename || getExcelReportFilename();
      mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      bytes = built.binaryBytes;
    } else if (prebuilt?.json) {
      filename = prebuilt.filename;
      mimeType = 'application/json';
      backupCreatedAtISO = prebuilt.payload?.meta?.createdAtISO || '';
      if (automatic && prebuilt.payload?.meta?.includesApiKey) {
        const stripped = await stripSecretsFromBackupPayload(prebuilt.payload);
        bytes = new TextEncoder().encode(stripped.json);
      } else {
        bytes = new TextEncoder().encode(prebuilt.json);
      }
    } else {
      const built = await buildBackupPayload({
        includeApiKey: automatic ? false : Boolean(includeApiKey),
      });
      filename = built.filename;
      mimeType = 'application/json';
      bytes = new TextEncoder().encode(built.json);
      backupCreatedAtISO = built.payload.meta.createdAtISO;
    }

    const uploaded = await uploadBytesToDrive(session, { filename, mimeType, bytes });
    // Only now — after Drive confirmed the upload — record timestamps.
    if (backupCreatedAtISO) setLastBackupAt(backupCreatedAtISO);
    setLastDriveBackupAt(new Date().toISOString());
    return { ok: true, filename, fileId: uploaded?.id || '', folder: BACKUP_DIR };
  });
}

/**
 * Fire-and-forget automatic upload after a local backup is created, when the
 * user connected Drive and left auto-upload on. Never blocks the local save.
 * Pass the local backup's { payload, json, filename } so Drive receives the
 * same payload (minus the API key, which automatic uploads never include).
 */
let autoUploadInFlight = null;
export function maybeAutoUploadToDrive(prebuilt = null) {
  if (!isDriveAutoSupported() || !isDriveConnected() || !isDriveAutoEnabled()) {
    return Promise.resolve({ skipped: true });
  }
  // Concurrent auto-upload triggers share one upload instead of duplicating.
  if (autoUploadInFlight) return autoUploadInFlight;
  autoUploadInFlight = (async () => {
    try {
      return await uploadBackupToDriveAuto({ format: 'json', automatic: true, prebuilt });
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    } finally {
      autoUploadInFlight = null;
    }
  })();
  return autoUploadInFlight;
}
