// Automatic Google Drive backup upload (Android app only).
//
// Authorization goes through the native GoogleDriveAuth plugin
// (Google Identity Services AuthorizationClient, scope drive.file), so the
// app can only see/manage files it created itself. The first connect shows
// Google's consent UI; afterwards a fresh access token is obtained silently,
// enabling automatic uploads with no backend and no client secret.
import { Capacitor, registerPlugin } from '@capacitor/core';
import {
  BACKUP_DIR,
  buildBackupPayload,
  buildExcelReportWorkbook,
  getExcelReportFilename,
  getIncludeApiKeyPref,
  setLastBackupAt,
  setLastDriveBackupAt,
} from './backupService.js';

const GoogleDriveAuth = registerPlugin('GoogleDriveAuth');

export const DRIVE_CONNECTED_KEY = 'pia_drive_connected';
export const DRIVE_AUTO_KEY = 'pia_drive_auto_upload';
export const DRIVE_FOLDER_ID_KEY = 'pia_drive_folder_id';

const DRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';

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

export function disconnectGoogleDrive() {
  lsSet(DRIVE_CONNECTED_KEY, null);
  lsSet(DRIVE_AUTO_KEY, '0');
  lsSet(DRIVE_FOLDER_ID_KEY, null);
}

async function driveFetch(token, url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, ...(options.headers || {}) },
  });
  if (!res.ok) {
    let detail = '';
    try {
      const body = await res.json();
      detail = body?.error?.message || '';
    } catch {
      /* ignore */
    }
    throw new Error(`Google Drive (${res.status})${detail ? `: ${detail}` : ''}`);
  }
  return res;
}

/** Finds (or creates) the app's Arabic backup folder in Drive. */
async function ensureDriveFolder(token) {
  const cached = lsGet(DRIVE_FOLDER_ID_KEY);
  if (cached) return cached;
  const query = encodeURIComponent(
    `name='${BACKUP_DIR.replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and trashed=false`
  );
  const listRes = await driveFetch(token, `${DRIVE_FILES_URL}?q=${query}&fields=files(id,name)`);
  const list = await listRes.json();
  let folderId = list?.files?.[0]?.id || '';
  if (!folderId) {
    const createRes = await driveFetch(token, DRIVE_FILES_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: BACKUP_DIR, mimeType: 'application/vnd.google-apps.folder' }),
    });
    folderId = (await createRes.json())?.id || '';
  }
  if (folderId) lsSet(DRIVE_FOLDER_ID_KEY, folderId);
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

/**
 * Generates the requested backup file and uploads it straight to the app's
 * Drive folder. No share sheet, no manual step after the first connect.
 */
export async function uploadBackupToDriveAuto({
  format = 'json',
  includeApiKey = getIncludeApiKeyPref(),
} = {}) {
  const token = await authorizeDrive();
  const folderId = await ensureDriveFolder(token);

  let filename;
  let mimeType;
  let bytes;
  if (format === 'xlsx') {
    const built = await buildExcelReportWorkbook();
    filename = built.filename || getExcelReportFilename();
    mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    bytes = built.binaryBytes;
  } else {
    const built = await buildBackupPayload({ includeApiKey });
    filename = built.filename;
    mimeType = 'application/json';
    bytes = new TextEncoder().encode(built.json);
    setLastBackupAt(built.payload.meta.createdAtISO);
  }

  const metadata = { name: filename, mimeType, ...(folderId ? { parents: [folderId] } : {}) };
  const { body, boundary } = buildMultipartBody(metadata, mimeType, bytes);
  const res = await driveFetch(token, DRIVE_UPLOAD_URL, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
  const uploaded = await res.json();
  setLastDriveBackupAt(new Date().toISOString());
  return { ok: true, filename, fileId: uploaded?.id || '', folder: BACKUP_DIR };
}

/**
 * Fire-and-forget automatic upload after a local backup is created, when the
 * user connected Drive and left auto-upload on. Never blocks the local save.
 */
export async function maybeAutoUploadToDrive() {
  if (!isDriveAutoSupported() || !isDriveConnected() || !isDriveAutoEnabled()) {
    return { skipped: true };
  }
  try {
    return await uploadBackupToDriveAuto({ format: 'json' });
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}
