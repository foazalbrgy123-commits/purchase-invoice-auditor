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
import { classifyDriveBackupFile } from './backupScheduler.js';
import {
  BACKUP_DIR,
  buildBackupPayload,
  buildExcelReportWorkbook,
  buildImagesBackupPayload,
  getExcelReportFilename,
  setLastBackupAt,
  setLastDriveBackupAt,
  stripSecretsFromBackupPayload,
} from './backupService.js';

const GoogleDriveAuth = registerPlugin('GoogleDriveAuth');

export const DRIVE_CONNECTED_KEY = 'pia_drive_connected';
export const DRIVE_AUTO_KEY = 'pia_drive_auto_upload';
export const DRIVE_FOLDER_ID_KEY = 'pia_drive_folder_id';
export const DRIVE_ACCOUNT_EMAIL_KEY = 'pia_drive_account_email';
export const DRIVE_ACCOUNT_NAME_KEY = 'pia_drive_account_name';

const DRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_ABOUT_URL = 'https://www.googleapis.com/drive/v3/about';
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

export function getDriveAccountEmail() {
  return lsGet(DRIVE_ACCOUNT_EMAIL_KEY) || '';
}

export function getDriveAccountName() {
  return lsGet(DRIVE_ACCOUNT_NAME_KEY) || '';
}

async function authorizeDrive({ forceSwitch = false } = {}) {
  if (!isDriveAutoSupported()) {
    throw new Error('الرفع التلقائي إلى Drive يتطلب تثبيت APK الجديد الذي يحتوي مكوّن Google Drive.');
  }
  const fn =
    forceSwitch && typeof GoogleDriveAuth.switchAccount === 'function'
      ? GoogleDriveAuth.switchAccount
      : GoogleDriveAuth.authorize;
  const { accessToken } = await fn.call(GoogleDriveAuth);
  if (!accessToken) throw new Error('لم يتم الحصول على صلاحية Google Drive.');
  lsSet(DRIVE_CONNECTED_KEY, '1');
  return accessToken;
}

/** First-time connect: shows Google account/consent UI once. */
export async function connectGoogleDrive() {
  const token = await authorizeDrive();
  setDriveAutoEnabled(true);
  const info = await fetchDriveAccountInfo({ token, reauthorized: false }).catch(() => ({
    email: '',
    displayName: '',
  }));
  return { ok: true, ...info };
}

/**
 * Disconnects local Drive link and asks Google Identity Services for account
 * authorization again (uses native switchAccount if the APK includes it).
 */
export async function switchGoogleDriveAccount() {
  disconnectGoogleDrive();
  try {
    if (isDriveAutoSupported() && typeof GoogleDriveAuth.clearToken === 'function') {
      await GoogleDriveAuth.clearToken();
    }
  } catch {
    /* non-fatal */
  }
  const token = await authorizeDrive({ forceSwitch: true });
  setDriveAutoEnabled(true);
  const info = await fetchDriveAccountInfo({ token, reauthorized: false }).catch(() => ({
    email: '',
    displayName: '',
  }));
  return { ok: true, ...info };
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
  lsSet(DRIVE_ACCOUNT_EMAIL_KEY, null);
  lsSet(DRIVE_ACCOUNT_NAME_KEY, null);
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

/**
 * Reads the connected Google account's email and display name via Drive v3
 * `about.get` (works under drive.file scope without extra OAuth scopes).
 */
export async function fetchDriveAccountInfo(session = null) {
  const s = session || { token: await authorizeDrive(), reauthorized: false };
  try {
    const res = await driveRequest(s, `${DRIVE_ABOUT_URL}?fields=user(emailAddress,displayName)`);
    const body = await res.json();
    const email = String(body?.user?.emailAddress || '').trim();
    const displayName = String(body?.user?.displayName || '').trim();
    if (email) lsSet(DRIVE_ACCOUNT_EMAIL_KEY, email);
    if (displayName) lsSet(DRIVE_ACCOUNT_NAME_KEY, displayName);
    return { email, displayName };
  } catch {
    return { email: getDriveAccountEmail(), displayName: getDriveAccountName() };
  }
}

/**
 * Lists non-trashed files inside the app's Google Drive backup folder.
 * Optionally filters by classified kind: 'all' | 'data' | 'images' | 'excel'.
 */
export async function listDriveBackups({ kind = 'all' } = {}) {
  const session = { token: await authorizeDrive(), reauthorized: false };
  const folderId = await ensureDriveFolder(session);
  const fields = encodeURIComponent('files(id,name,mimeType,size,createdTime,modifiedTime,trashed)');
  const orderBy = encodeURIComponent('createdTime desc');

  const fetchList = async (fid) => {
    const q = encodeURIComponent(`'${fid}' in parents and trashed=false`);
    const res = await driveRequest(
      session,
      `${DRIVE_FILES_URL}?q=${q}&pageSize=100&orderBy=${orderBy}&fields=${fields}`
    );
    return res.json();
  };

  let data;
  try {
    data = await fetchList(folderId);
  } catch (err) {
    if (err?.status !== 404 && err?.status !== 403) throw err;
    const freshFolderId = await ensureDriveFolder(session, { forceRefresh: true });
    data = await fetchList(freshFolderId);
  }

  const files = (Array.isArray(data?.files) ? data.files : [])
    .map((f) => ({
      id: String(f.id || ''),
      name: String(f.name || ''),
      mimeType: String(f.mimeType || ''),
      size: Math.max(0, Number(f.size) || 0),
      createdTime: String(f.createdTime || f.modifiedTime || ''),
      modifiedTime: String(f.modifiedTime || f.createdTime || ''),
      trashed: Boolean(f.trashed),
      kind: classifyDriveBackupFile(f.name),
    }))
    .filter((f) => f.id && !f.trashed && (kind === 'all' || f.kind === kind));

  return { ok: true, folderId, folderName: BACKUP_DIR, files };
}

/** Downloads raw text content of a Drive file created by this app. */
export async function downloadDriveBackup(fileId) {
  const id = String(fileId || '').trim();
  if (!id) throw new Error('معرّف ملف النسخة في Google Drive غير صالح.');
  const session = { token: await authorizeDrive(), reauthorized: false };
  const res = await driveRequest(
    session,
    `${DRIVE_FILES_URL}/${encodeURIComponent(id)}?alt=media`
  );
  return res.text();
}

/** Uploads the invoice-images JSON archive to the app's Drive folder. */
export function uploadImagesBackupToDriveAuto({ prebuilt = null } = {}) {
  return enqueueUpload(async () => {
    const built = prebuilt || (await buildImagesBackupPayload());
    if (!built?.payload?.meta?.totalImages) {
      throw new Error('لا توجد صور مرفقة بالفواتير حالياً لرفعها إلى Google Drive.');
    }
    const session = { token: await authorizeDrive(), reauthorized: false };
    const bytes = new TextEncoder().encode(built.json);
    const uploaded = await uploadBytesToDrive(session, {
      filename: built.filename,
      mimeType: 'application/json',
      bytes,
    });
    return {
      ok: true,
      filename: built.filename,
      fileId: uploaded?.id || '',
      folder: BACKUP_DIR,
      totalImages: built.payload.meta.totalImages,
      invoicesWithImages: built.payload.meta.invoicesWithImages,
    };
  });
}

/**
 * Moves selected Google Drive files to Trash (`trashed: true`).
 * Never permanently deletes files, so they remain recoverable for 30 days.
 */
export async function trashDriveFiles(fileIds = []) {
  const ids = (Array.isArray(fileIds) ? fileIds : []).map((id) => String(id || '').trim()).filter(Boolean);
  if (!ids.length) return { ok: true, trashed: [], failed: [] };
  const session = { token: await authorizeDrive(), reauthorized: false };
  const trashed = [];
  const failed = [];

  for (const id of ids) {
    try {
      await driveRequest(session, `${DRIVE_FILES_URL}/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trashed: true }),
      });
      trashed.push(id);
    } catch (err) {
      failed.push({ id, error: err?.message || 'فشل النقل إلى سلة المهملات' });
    }
  }
  return { ok: failed.length === 0, trashed, failed };
}

/**
 * Checks whether Android battery optimizations are ignored for this app.
 * Returns { supported: false } on Web/PWA or older APKs without the new Java method.
 */
export async function getBatteryOptimizationStatus() {
  if (!isDriveAutoSupported() || typeof GoogleDriveAuth.getBatteryOptimizationStatus !== 'function') {
    return { supported: false, ignoring: null };
  }
  try {
    const res = await GoogleDriveAuth.getBatteryOptimizationStatus();
    if (!res || res.supported === false) return { supported: false, ignoring: null };
    return { supported: true, ignoring: Boolean(res.ignoring) };
  } catch {
    return { supported: false, ignoring: null };
  }
}

/** Opens the Android battery-optimization exemption prompt when supported. */
export async function requestIgnoreBatteryOptimizations() {
  if (!isDriveAutoSupported() || typeof GoogleDriveAuth.requestIgnoreBatteryOptimizations !== 'function') {
    return { supported: false, opened: false };
  }
  try {
    const res = await GoogleDriveAuth.requestIgnoreBatteryOptimizations();
    return { supported: true, opened: Boolean(res?.opened), ignoring: Boolean(res?.ignoring) };
  } catch (err) {
    return { supported: true, opened: false, error: err?.message || String(err) };
  }
}

/**
 * Reads current online/WiFi/charging state for scheduled auto-backups.
 * Falls back gracefully to Web APIs when the native plugin method is unavailable.
 */
export async function getNetworkAndPowerStatus() {
  if (isDriveAutoSupported() && typeof GoogleDriveAuth.getNetworkAndPowerStatus === 'function') {
    try {
      const res = await GoogleDriveAuth.getNetworkAndPowerStatus();
      return {
        isOnline: res?.isOnline !== false,
        isWifi: typeof res?.isWifi === 'boolean' ? res.isWifi : null,
        isCharging: typeof res?.isCharging === 'boolean' ? res.isCharging : null,
      };
    } catch {
      /* fall through to Web APIs */
    }
  }
  const isOnline = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
  let isWifi = null;
  try {
    const conn = navigator?.connection || navigator?.mozConnection || navigator?.webkitConnection;
    if (conn?.type) {
      isWifi = conn.type === 'wifi' || conn.type === 'ethernet';
    }
  } catch {
    isWifi = null;
  }
  let isCharging = null;
  try {
    if (typeof navigator?.getBattery === 'function') {
      const bat = await navigator.getBattery();
      if (typeof bat?.charging === 'boolean') isCharging = bat.charging;
    }
  } catch {
    isCharging = null;
  }
  return { isOnline, isWifi, isCharging };
}

