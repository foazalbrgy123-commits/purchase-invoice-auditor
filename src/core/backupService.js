// Professional Backup, Safe Restore, Native Documents Storage, Excel Report & Google Drive Sharing Service
// Works identically across Android APK (Capacitor Filesystem + Share) and Chrome/Web/OTA (with safe dynamic fallback).
import { Capacitor } from '@capacitor/core';
import * as XLSX from 'xlsx';
import { buildItemCatalog } from './auditor.js';
import {
  buildImagesBackupObject,
  getBackupPrefs,
  getImagesBackupFilename,
  getTelegramConfig,
  isTelegramConfigured,
  planImagesRestore,
  sanitizeBackupPrefix,
  sendDocumentToTelegram,
  validateImagesBackupObject,
} from './backupScheduler.js';
import {
  exportAllIndexedDBData,
  getInvoicesSync,
  loadAllInvoicesBackground,
  replaceAllIndexedDBData,
  saveInvoicesBulk,
  saveSafetySnapshotToIdb,
} from './db.js';
import { downloadFile, escapeSpreadsheetCell, normalizeArabic, normalizeUnit, roundMoney, toNumber } from './utils.js';

// Arabic, user-facing backup folder inside Documents, easy to find in
// Samsung "My Files" (ملفاتي). The legacy English folder is still read so
// backups saved by older versions never disappear from the list.
export const BACKUP_DIR = 'نسخة مدقق المشتريات والكاشير';
export const LEGACY_BACKUP_DIR = 'Taawon_Backups';
export const BACKUP_DISPLAY_PATH = `ملفاتي ← المستندات ← ${BACKUP_DIR}`;
export const BACKUP_SAVED_MESSAGE = `تم الحفظ بنجاح في: ${BACKUP_DISPLAY_PATH}`;
export const BACKUP_APP_NAME = 'تموينات التعاون';
export const BACKUP_APP_ID = 'altaawon-invoice-auditor';
export const BACKUP_SCHEMA_VERSION = 2;

export const LAST_BACKUP_AT_KEY = 'pia_last_backup_at';
export const LAST_DRIVE_BACKUP_AT_KEY = 'pia_last_drive_backup_at';
export const LAST_SHARE_BACKUP_AT_KEY = 'pia_last_share_backup_at';
export const BACKUP_INCLUDE_API_KEY = 'pia_backup_include_api_key';

const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;
// Restore safety limits: a backup bigger than this (or with more rows in
// one table) is rejected with an Arabic error instead of freezing/OOMing
// the phone mid-restore.
export const MAX_BACKUP_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_RECORDS_PER_TABLE = 100000;

// ----------------------------------------------------------------------------
// localStorage allowlist. ONLY these keys are ever captured into a backup or
// restored from one. Device/account-bound keys are deliberately absent and
// can therefore never travel inside a backup file:
//   pia_ota_manifest_url  (update server — a restored backup must not be
//                          able to point OTA at a foreign server)
//   pia_drive_connected / pia_drive_auto_upload / pia_drive_folder_id
//                          (Drive link state of THIS device/account)
//   pia_last_* / pia_backup_include_api_key (this device's backup metadata)
//   pia_fallback_*        (mirrors of the IndexedDB tables already in the
//                          backup; cleared on restore, never captured)
//   pia_draft_*           (unsaved work of the pre-restore state)
// ----------------------------------------------------------------------------
export const RESTORABLE_LOCAL_STORAGE_KEYS = Object.freeze([
  'pia_theme',
  'pia_thermal_print_settings',
  'pia_ai_avatar_dataurl',
  'pia_ai_chat_history',
  'pia_ai_active_context',
  'pia_ai_fab_pos',
  'pia_gemini_active_model',
  'pia_gemini_models_cache',
  'pia_classic_spp_printer',
  'pia_ble_printer_meta',
]);
const RESTORABLE_LS_KEY_SET = new Set(RESTORABLE_LOCAL_STORAGE_KEYS);
// Keys cleared (but never captured/restored) during a restore so stale
// mirrors/drafts of the pre-restore state cannot resurrect old data.
const CLEARED_ON_RESTORE_PREFIXES = ['pia_fallback_', 'pia_draft_'];

// Settings-table allowlist (IndexedDB `settings` rows): the app's own
// settings only. geminiApiKey is handled separately (opt-in inclusion).
export const RESTORABLE_SETTINGS_KEYS = Object.freeze([
  'storeName',
  'defaultCurrency',
  'defaultTaxRate',
  'taxInclusive',
  'roundingTolerance',
  'priceSpikeThreshold',
  'theme',
  'aiMode',
  'aiModelPreference',
  'geminiApiKey',
  'autoUpdate',
  'seeded',
  'customSuppliers',
  'customUnits',
  'lastSaleSeq',
  'documentDesignSettings',
]);
const RESTORABLE_SETTINGS_KEY_SET = new Set(RESTORABLE_SETTINGS_KEYS);

const SECRET_KEY_PATTERN = /(api[_-]?key|secret|access[_-]?token|geminiApiKey)/i;
// Field names scrubbed recursively wherever they appear nested in backup
// data (invoices, settings values, localStorage JSON, ...).
const SECRET_FIELD_PATTERN =
  /^(geminiApiKey|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|bot[_-]?token|token|password|passwd|secret|client[_-]?secret)$/i;

/**
 * Deep-copies `value`, blanking every secret-named field at any depth.
 * With keepGeminiApiKey, only the top-level intent "user opted to include
 * the Gemini key" is honored: geminiApiKey/apiKey fields survive, while
 * tokens/passwords/other secrets are still scrubbed.
 */
export function scrubSecretsDeep(value, { keepGeminiApiKey = false } = {}) {
  if (Array.isArray(value)) return value.map((v) => scrubSecretsDeep(v, { keepGeminiApiKey }));
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, v] of Object.entries(value)) {
    const isGeminiKey = /^(geminiApiKey|api[_-]?key)$/i.test(key);
    if (SECRET_FIELD_PATTERN.test(key) && !(keepGeminiApiKey && isGeminiKey)) {
      out[key] = '';
    } else {
      out[key] = scrubSecretsDeep(v, { keepGeminiApiKey });
    }
  }
  return out;
}

/** Filters a raw localStorage dump from a backup down to the allowlist. */
export function filterRestorableLocalStorage(rawDump) {
  const out = {};
  if (!rawDump || typeof rawDump !== 'object' || Array.isArray(rawDump)) return out;
  for (const [key, value] of Object.entries(rawDump)) {
    if (!RESTORABLE_LS_KEY_SET.has(key)) continue;
    out[key] = typeof value === 'string' ? value : JSON.stringify(value);
  }
  return out;
}

/** Filters settings rows down to the allowlist (last row per key wins). */
export function filterRestorableSettingsRows(rows) {
  const byKey = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    if (!RESTORABLE_SETTINGS_KEY_SET.has(row.key)) continue;
    byKey.set(row.key, row);
  }
  return Array.from(byKey.values());
}

function getAppVersion() {
  try {
    return typeof __APP_VERSION__ !== 'undefined' ? String(__APP_VERSION__) : '2.11.7';
  } catch {
    return '2.11.7';
  }
}

function pad2(n) {
  return String(Math.max(0, Math.floor(Number(n) || 0))).padStart(2, '0');
}

export function formatLocalStamp(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const datePart = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  // HH-mm (no ':' or '/') keeps Arabic filenames safe on Android filesystems,
  // Capacitor Filesystem/Share and browser downloads alike (UTF-8).
  const timePart = `${pad2(d.getHours())}-${pad2(d.getMinutes())}`;
  return { datePart, timePart };
}

export function getBackupFilename(date = new Date(), customPrefix = null) {
  const { datePart, timePart } = formatLocalStamp(date);
  const prefix =
    customPrefix !== null && customPrefix !== undefined
      ? sanitizeBackupPrefix(customPrefix)
      : getBackupPrefs().filenamePrefix;
  return `${prefix}_${datePart}_${timePart}.json`;
}

export function getAutoSafetyFilename(date = new Date()) {
  const { datePart, timePart } = formatLocalStamp(date);
  return `نسخة_امان_مدقق_المشتريات_والكاشير_${datePart}_${timePart}.json`;
}

export function getExcelReportFilename(date = new Date()) {
  const { datePart } = formatLocalStamp(date);
  return `تقرير_مدقق_المشتريات_والكاشير_${datePart}.xlsx`;
}

/**
 * Collision-safe filename: the Arabic HH-mm base name is kept as-is unless
 * a file with that exact name already exists; only then a seconds suffix
 * (then a sequence number) is added, so a second backup in the same minute
 * never silently overwrites the first.
 */
export function resolveUniqueBackupFilename(filename, existingNames = [], date = new Date()) {
  const taken = new Set(existingNames || []);
  if (!taken.has(filename)) return filename;
  const dot = filename.lastIndexOf('.');
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  const ext = dot > 0 ? filename.slice(dot) : '';
  const d = date instanceof Date ? date : new Date(date);
  const withSeconds = `${stem}_${pad2(d.getSeconds())}${ext}`;
  if (!taken.has(withSeconds)) return withSeconds;
  for (let n = 2; ; n++) {
    const candidate = `${stem}_${pad2(d.getSeconds())}_${n}${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
}

// Saved files are grouped in the UI by kind so manual backups, automatic
// pre-restore safety snapshots, image archives and Excel reports never blur together.
export const BACKUP_FILE_KINDS = {
  manual: { kind: 'manual', label: 'نسخ يدوية' },
  images: { kind: 'images', label: 'صور الفواتير' },
  safety: { kind: 'safety', label: 'نسخ أمان تلقائية' },
  excel: { kind: 'excel', label: 'تقارير Excel' },
  other: { kind: 'other', label: 'ملفات أخرى' },
};

export function classifySavedBackupFile(filename) {
  const name = String(filename || '');
  // Arabic names (current) and legacy Taawon_* names (older versions).
  if (/^(نسخة_امان_|Taawon_AutoSafety_).*\.json$/i.test(name)) return { ...BACKUP_FILE_KINDS.safety };
  if (/(^|_)صور_|^Taawon_Images_/i.test(name) && /\.json$/i.test(name)) return { ...BACKUP_FILE_KINDS.images };
  if (/^(نسخة_مدقق_|Taawon_Backup_).*\.json$/i.test(name)) return { ...BACKUP_FILE_KINDS.manual };
  if (/\.xlsx$/i.test(name)) return { ...BACKUP_FILE_KINDS.excel };
  if (/\.json$/i.test(name)) return { ...BACKUP_FILE_KINDS.manual };
  return { ...BACKUP_FILE_KINDS.other };
}

export const AUTO_SAFETY_KEEP_COUNT = 5;

/**
 * Pure retention selector: given saved-file entries (newest first, as
 * listSavedBackups returns them), returns the automatic safety snapshots
 * beyond the newest `keep` that are safe to delete. Manual backups and
 * Excel reports are never selected.
 */
export function selectAutoSafetyFilesToPrune(files = [], keep = AUTO_SAFETY_KEEP_COUNT) {
  const keepCount = Math.max(0, Math.floor(Number(keep) || 0));
  return (Array.isArray(files) ? files : [])
    .filter((f) => classifySavedBackupFile(f?.name).kind === 'safety')
    .slice(keepCount);
}

// ============================================================================
// Pure FIPS 180-4 SHA-256 fallback (produces identical hex digest to WebCrypto)
// ============================================================================
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256PureJs(bytes) {
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  const len = bytes.length;
  const bitLen = len * 8;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((x) => x.toString(16).padStart(8, '0'))
    .join('');
}

export async function computeSha256Hex(text, { forceFallback = false } = {}) {
  const str = String(text ?? '');
  const bytes = new TextEncoder().encode(str);
  if (!forceFallback && globalThis.crypto?.subtle?.digest) {
    try {
      const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch {
      // fall through to pure JS SHA-256
    }
  }
  return sha256PureJs(bytes);
}

// ============================================================================
// Preferences: Last Backup / Drive Upload Timestamps & API Key Inclusion
// ============================================================================
export function getLastBackupAt() {
  try {
    return localStorage.getItem(LAST_BACKUP_AT_KEY) || '';
  } catch {
    return '';
  }
}

export function setLastBackupAt(iso = new Date().toISOString()) {
  try {
    localStorage.setItem(LAST_BACKUP_AT_KEY, String(iso));
  } catch {
    // ignore
  }
}

export function getLastDriveBackupAt() {
  try {
    return localStorage.getItem(LAST_DRIVE_BACKUP_AT_KEY) || '';
  } catch {
    return '';
  }
}

export function setLastDriveBackupAt(iso = new Date().toISOString()) {
  try {
    localStorage.setItem(LAST_DRIVE_BACKUP_AT_KEY, String(iso));
  } catch {
    // ignore
  }
}

export function getLastShareBackupAt() {
  try {
    return localStorage.getItem(LAST_SHARE_BACKUP_AT_KEY) || '';
  } catch {
    return '';
  }
}

export function setLastShareBackupAt(iso = new Date().toISOString()) {
  try {
    localStorage.setItem(LAST_SHARE_BACKUP_AT_KEY, String(iso));
  } catch {
    // ignore
  }
}

export function formatLastShareBackupDisplay(iso = getLastShareBackupAt()) {
  const ts = Date.parse(iso || '');
  if (!Number.isFinite(ts)) return 'لم تتم المشاركة بعد';
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatLastDriveBackupDisplay(iso = getLastDriveBackupAt()) {
  const ts = Date.parse(iso || '');
  if (!Number.isFinite(ts)) return 'لم يتم الرفع بعد';
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function getIncludeApiKeyPref() {
  try {
    return localStorage.getItem(BACKUP_INCLUDE_API_KEY) === '1';
  } catch {
    return false;
  }
}

export function setIncludeApiKeyPref(include) {
  try {
    localStorage.setItem(BACKUP_INCLUDE_API_KEY, include ? '1' : '0');
  } catch {
    // ignore
  }
  return Boolean(include);
}

export function getBackupStatusInfo(lastIso = getLastBackupAt(), nowMs = Date.now()) {
  if (!lastIso) {
    return {
      status: 'never',
      isFresh: false,
      lastBackupAt: '',
      display: 'لم يتم إنشاء نسخة احتياطية بعد',
      badgeText: 'يُنصح بالنسخ الآن',
      badgeClass: 'warn',
      ageDays: null,
    };
  }
  const ts = Date.parse(lastIso);
  if (!Number.isFinite(ts)) {
    return {
      status: 'never',
      isFresh: false,
      lastBackupAt: '',
      display: 'لم يتم إنشاء نسخة احتياطية بعد',
      badgeText: 'يُنصح بالنسخ الآن',
      badgeClass: 'warn',
      ageDays: null,
    };
  }
  const ageMs = Math.max(0, nowMs - ts);
  const ageDays = Math.floor(ageMs / (24 * 60 * 60 * 1000));
  const isFresh = ageMs <= THREE_DAYS_MS;
  const d = new Date(ts);
  const display = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

  return {
    status: isFresh ? 'fresh' : 'stale',
    isFresh,
    lastBackupAt: lastIso,
    display,
    badgeText: isFresh ? 'نسخة محدثة ✓' : `قديمة (${ageDays} يوم) — خذ نسخة`,
    badgeClass: isFresh ? 'ok' : 'warn',
    ageDays,
  };
}

// ============================================================================
// Native Capacitor Plugin Discovery (Safe on Web, OTA & Older APKs)
// ============================================================================
export function isNativeFilesystemAvailable() {
  try {
    return (
      typeof Capacitor !== 'undefined' &&
      Boolean(Capacitor.isNativePlatform?.()) &&
      Boolean(Capacitor.isPluginAvailable?.('Filesystem'))
    );
  } catch {
    return false;
  }
}

export function isNativeShareAvailable() {
  try {
    return (
      typeof Capacitor !== 'undefined' &&
      Boolean(Capacitor.isNativePlatform?.()) &&
      Boolean(Capacitor.isPluginAvailable?.('Share'))
    );
  } catch {
    return false;
  }
}

async function loadFilesystemPlugin() {
  if (!isNativeFilesystemAvailable()) return null;
  try {
    return await import('@capacitor/filesystem');
  } catch {
    return null;
  }
}

async function loadSharePlugin() {
  if (!isNativeShareAvailable()) return null;
  try {
    return await import('@capacitor/share');
  } catch {
    return null;
  }
}

function uint8ToBase64(uint8) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < uint8.length; i += chunk) {
    binary += String.fromCharCode(...uint8.subarray(i, i + chunk));
  }
  return btoa(binary);
}

// ============================================================================
// Aggregation & Structured v2 Backup Builder
// ============================================================================
function readLocalStorageFiltered({ includeApiKey = false } = {}) {
  const out = {};
  if (typeof localStorage === 'undefined') return out;
  // Allowlist only: OTA URL, Drive link state and backup metadata of this
  // device are never captured into a backup file.
  for (const key of RESTORABLE_LOCAL_STORAGE_KEYS) {
    let val;
    try {
      val = localStorage.getItem(key);
    } catch {
      continue;
    }
    if (val === null) continue;
    // Recursively scrub secret fields embedded in JSON values (e.g. the
    // fallback settings mirror) unless the user opted to include the key.
    try {
      const parsed = JSON.parse(val);
      if (parsed && typeof parsed === 'object') {
        val = JSON.stringify(scrubSecretsDeep(parsed, { keepGeminiApiKey: includeApiKey }));
      }
    } catch {
      // leave non-JSON strings untouched
    }
    out[key] = val;
  }
  return out;
}

// رصيد عميل بعد فاتورة بيع واحدة: الآجل يضيف مبلغ الفاتورة للرصيد السابق،
// والنقدي يبقي الرصيد السابق كما هو (0 = سُدّد/لا رصيد).
export function saleBalanceDue(sale) {
  const isCredit = sale?.paymentType === 'credit' || sale?.paymentType === 'آجل';
  const prevBal = Math.max(0, toNumber(sale?.previousBalance, 0));
  const total = toNumber(sale?.total, 0);
  return roundMoney(isCredit ? prevBal + total : prevBal, 2);
}

function saleTimestamp(sale) {
  // زمن الإنشاء/تاريخ البيع يحدد «الأحدث»، لا زمن تعديل لاحق لفاتورة قديمة.
  const created = Number(sale?.createdAt || 0);
  if (Number.isFinite(created) && created > 0) return created;
  const parsed = Date.parse(String(sale?.date || ''));
  if (Number.isFinite(parsed)) return parsed;
  const updated = Number(sale?.updatedAt || 0);
  return Number.isFinite(updated) ? updated : 0;
}

/**
 * ديون العملاء من آخر رصيد لكل عميل وعملة فقط — لا مجموع تاريخي تراكمي
 * (السداد اللاحق يخفض الدين فعلاً). creditSalesTotal معلومة تاريخية فقط
 * ولا تدخل في إجمالي الديون (المرحلة 4).
 */
export function buildCustomersAndDebts(sales = []) {
  const byCustomer = new Map();
  for (const s of Array.isArray(sales) ? sales : []) {
    const customerName = String(s?.customerName || 'عميل نقدي').trim() || 'عميل نقدي';
    const currency = String(s?.currency || 'YER').trim() || 'YER';
    const norm = normalizeArabic(customerName) || customerName;
    const key = `${norm}__${currency}`;
    const isCredit = s?.paymentType === 'credit' || s?.paymentType === 'آجل';
    const prevBal = Math.max(0, toNumber(s?.previousBalance, 0));
    const prev = byCustomer.get(key) || {
      key,
      customerName,
      currency,
      creditInvoicesCount: 0,
      creditSalesTotal: 0,
      latestPreviousBalance: 0,
      latestBalanceDue: 0,
      latestDate: '',
      latestInvoiceNumber: '',
      latestTs: -1,
      hasDebtHistory: false,
    };
    if (isCredit) {
      prev.creditInvoicesCount += 1;
      prev.creditSalesTotal = roundMoney(prev.creditSalesTotal + toNumber(s?.total, 0), 2);
    }
    if (isCredit || prevBal > 0) prev.hasDebtHistory = true;
    const ts = saleTimestamp(s);
    if (ts >= prev.latestTs) {
      prev.latestTs = ts;
      prev.latestDate = String(s?.date || prev.latestDate);
      prev.latestInvoiceNumber = String(s?.invoiceNumber || prev.latestInvoiceNumber);
      prev.latestPreviousBalance = prevBal;
      prev.latestBalanceDue = saleBalanceDue(s);
    }
    byCustomer.set(key, prev);
  }
  return Array.from(byCustomer.values())
    .filter((d) => d.hasDebtHistory)
    .map(({ hasDebtHistory, ...rest }) => rest)
    .sort((a, b) => b.latestBalanceDue - a.latestBalanceDue);
}

// الإجمالي المطبوع: null/فارغ/غير رقمي يبقى null (لا يتحول صفراً).
export function statedPurchaseTotal(inv) {
  const raw = inv?.statedTotal;
  if (raw === null || raw === undefined || raw === '') return null;
  const value = toNumber(raw, NaN);
  return Number.isFinite(value) ? roundMoney(value, 2) : null;
}

// الإجمالي المصحح/المتوقع من التدقيق، وإلا المطبوع، وإلا null.
export function correctedPurchaseTotal(inv) {
  const computed = toNumber(inv?.audit?.computedTotal, NaN);
  if (Number.isFinite(computed)) return roundMoney(computed, 2);
  return statedPurchaseTotal(inv);
}

// تجميع مجاميع لكل عملة على حدة — لا خلط عملات في رقم واحد.
export function groupTotalsByCurrency(rows, getCurrency, getAmount) {
  const byCurrency = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const amount = getAmount(row);
    if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) continue;
    const currency = String(getCurrency(row) || 'YER').trim() || 'YER';
    const prev = byCurrency.get(currency) || { currency, total: 0, count: 0 };
    prev.total = roundMoney(prev.total + Number(amount), 2);
    prev.count += 1;
    byCurrency.set(currency, prev);
  }
  return Array.from(byCurrency.values()).sort((a, b) => a.currency.localeCompare(b.currency));
}

export function computeTotalsByCurrency({ invoices = [], sales = [], debts = [] } = {}) {
  return {
    purchases: groupTotalsByCurrency(invoices, (i) => i?.currency, (i) => correctedPurchaseTotal(i)),
    sales: groupTotalsByCurrency(sales, (s) => s?.currency, (s) => toNumber(s?.total, NaN)),
    debts: groupTotalsByCurrency(
      debts,
      (d) => d?.currency,
      (d) => (toNumber(d?.latestBalanceDue, 0) > 0 ? toNumber(d.latestBalanceDue, 0) : null)
    ),
  };
}

function computeDatasetStats(data = {}) {
  const invoices = Array.isArray(data.invoices) ? data.invoices : [];
  const sales = Array.isArray(data.sales) ? data.sales : [];
  const salePrices = Array.isArray(data.salePrices) ? data.salePrices : [];
  const customItems = Array.isArray(data.customItems) ? data.customItems : [];
  const itemPacks = Array.isArray(data.itemPacks) ? data.itemPacks : [];
  const debts = Array.isArray(data.customersAndDebts)
    ? data.customersAndDebts
    : buildCustomersAndDebts(sales);

  let purchaseItems = 0;
  for (const inv of invoices) {
    purchaseItems += Array.isArray(inv?.items) ? inv.items.length : 0;
  }

  const byCurrency = computeTotalsByCurrency({ invoices, sales, debts });
  const sumGroups = (groups) => roundMoney(groups.reduce((acc, g) => acc + g.total, 0), 2);

  return {
    counts: {
      purchaseInvoices: invoices.length,
      purchaseItems,
      customItems: customItems.length,
      itemPacks: itemPacks.length,
      salePrices: salePrices.length,
      sales: sales.length,
      debts: debts.filter((d) => toNumber(d?.latestBalanceDue, 0) > 0).length,
    },
    totals: {
      // أرقام إجمالية للتوافق مع واجهة مقارنة الاستعادة؛ التفصيل الصحيح
      // لكل عملة في byCurrency وهو المعتمد في تقرير Excel.
      totalPurchases: sumGroups(byCurrency.purchases),
      totalSales: sumGroups(byCurrency.sales),
      totalDebts: sumGroups(byCurrency.debts),
      byCurrency,
    },
  };
}

export async function buildBackupPayload({ includeApiKey = false } = {}) {
  const idbData = await exportAllIndexedDBData();
  // Settings rows: allowlist only; the Gemini key is blanked unless the
  // user explicitly opted to include it.
  const settingsRows = filterRestorableSettingsRows(idbData.settings).map((row) => {
    const clean = scrubSecretsDeep(row, { keepGeminiApiKey: includeApiKey });
    if (!includeApiKey && clean.key === 'geminiApiKey') return { key: clean.key, value: '' };
    return clean;
  });

  const scrubTable = (rows) =>
    (Array.isArray(rows) ? rows : []).map((row) =>
      scrubSecretsDeep(row, { keepGeminiApiKey: includeApiKey })
    );
  const invoices = scrubTable(idbData.invoices);
  const sales = scrubTable(idbData.sales);
  const salePrices = scrubTable(idbData.salePrices);
  const customItems = scrubTable(idbData.customItems);
  const itemPacks = scrubTable(idbData.itemPacks);
  const customersAndDebts = buildCustomersAndDebts(sales);
  const localStorageDump = readLocalStorageFiltered({ includeApiKey });

  // Only the known tables are captured. Unknown/dynamic object stores are
  // not part of the backup format and would be ignored on restore anyway.
  const data = {
    invoices,
    sales,
    salePrices,
    customItems,
    itemPacks,
    settings: settingsRows,
    customersAndDebts,
    localStorage: localStorageDump,
  };

  const { counts, totals } = computeDatasetStats(data);
  const canonicalDataJson = JSON.stringify(data);
  const sha256 = await computeSha256Hex(canonicalDataJson);

  const createdAtISO = new Date().toISOString();
  const payload = {
    meta: {
      schemaVersion: BACKUP_SCHEMA_VERSION,
      appName: BACKUP_APP_NAME,
      appId: BACKUP_APP_ID,
      appVersion: getAppVersion(),
      createdAtISO,
      includesApiKey: Boolean(includeApiKey),
      counts,
      totals,
    },
    data,
    integrity: {
      algorithm: 'sha256',
      sha256,
    },
  };

  const json = JSON.stringify(payload, null, 2);
  const bytes = new Blob([json]).size;
  return {
    payload,
    json,
    bytes,
    filename: getBackupFilename(),
  };
}

/**
 * Returns a copy of a built backup payload with every secret removed
 * (Gemini key included) and a fresh integrity hash. Used so automatic
 * Drive uploads never carry the API key even when the local backup the
 * user just saved was created with "include key" enabled.
 */
export async function stripSecretsFromBackupPayload(payload) {
  const data = scrubSecretsDeep(payload?.data || {}, { keepGeminiApiKey: false });
  if (data.localStorage && typeof data.localStorage === 'object') {
    for (const [k, v] of Object.entries(data.localStorage)) {
      if (typeof v !== 'string') continue;
      try {
        const parsed = JSON.parse(v);
        if (parsed && typeof parsed === 'object') {
          data.localStorage[k] = JSON.stringify(scrubSecretsDeep(parsed));
        }
      } catch {
        /* non-JSON string value */
      }
    }
  }
  if (Array.isArray(data.settings)) {
    data.settings = data.settings.map((row) =>
      row?.key === 'geminiApiKey' ? { key: row.key, value: '' } : row
    );
  }
  const sha256 = await computeSha256Hex(JSON.stringify(data));
  const cleanPayload = {
    ...payload,
    meta: { ...payload?.meta, includesApiKey: false },
    data,
    integrity: { algorithm: 'sha256', sha256 },
  };
  return { payload: cleanPayload, json: JSON.stringify(cleanPayload, null, 2) };
}

export async function getCurrentStoreSummary() {
  const { payload } = await buildBackupPayload({ includeApiKey: false });
  return {
    createdAtISO: payload.meta.createdAtISO,
    counts: payload.meta.counts,
    totals: payload.meta.totals,
  };
}

// ============================================================================
// Save, List, Read, Delete & Share Backup Files
// ============================================================================
async function ensureNativeBackupDir(fsMod) {
  const { Filesystem, Directory } = fsMod;
  try {
    await Filesystem.mkdir({
      path: BACKUP_DIR,
      directory: Directory.Documents,
      recursive: true,
    });
  } catch (err) {
    const msg = String(err?.message || '').toLowerCase();
    if (!msg.includes('exist')) {
      // Ignore if already exists; other errors will surface on write
    }
  }
}

// Names already handed to a browser download this session, so a second
// backup in the same minute gets a seconds suffix instead of relying on
// the browser's own "(1)" renaming (or silently replacing on some setups).
const webDownloadedNames = new Set();

export async function saveFileToStorageOrDownload({
  filename: requestedFilename,
  content,
  binaryBytes = null,
  mimeType = 'application/json;charset=utf-8',
}) {
  const byteSize = binaryBytes ? binaryBytes.byteLength : new Blob([String(content || '')]).size;
  const fsMod = await loadFilesystemPlugin();
  let filename = requestedFilename;

  if (fsMod?.Filesystem && fsMod?.Directory) {
    try {
      await ensureNativeBackupDir(fsMod);
      // Never overwrite an existing backup: suffix only on real collision.
      try {
        const existing = await readBackupDirEntries(fsMod, BACKUP_DIR);
        filename = resolveUniqueBackupFilename(
          requestedFilename,
          existing.map((f) => f.name)
        );
      } catch {
        filename = requestedFilename;
      }
      const relPath = `${BACKUP_DIR}/${filename}`;
      if (binaryBytes) {
        const b64 = uint8ToBase64(binaryBytes);
        await fsMod.Filesystem.writeFile({
          path: relPath,
          data: b64,
          directory: fsMod.Directory.Documents,
          recursive: true,
        });
      } else {
        await fsMod.Filesystem.writeFile({
          path: relPath,
          data: String(content || ''),
          directory: fsMod.Directory.Documents,
          encoding: fsMod.Encoding?.UTF8 || 'utf8',
          recursive: true,
        });
      }

      let uri = '';
      try {
        const uriRes = await fsMod.Filesystem.getUri({
          path: relPath,
          directory: fsMod.Directory.Documents,
        });
        uri = uriRes?.uri || '';
      } catch {
        uri = '';
      }

      return {
        ok: true,
        mode: 'native',
        filename,
        path: `المستندات/${relPath}`,
        displayPath: BACKUP_DISPLAY_PATH,
        uri,
        bytes: byteSize,
      };
    } catch (err) {
      // فشل الحفظ الأصلي (APK) يُعلَن كخطأ عربي ولا يُخفى بتنزيل متصفح
      // قد لا يصل لأي مكان فيُوهِم المستخدم بنجاح الحفظ (المرحلة 4).
      throw new Error(
        `تعذّر حفظ الملف في المستندات على الجهاز${err?.message ? `: ${err.message}` : ''}. تحقق من مساحة التخزين والصلاحيات ثم حاول مرة أخرى.`
      );
    }
  }

  // Browser / fallback direct download to Downloads
  filename = resolveUniqueBackupFilename(requestedFilename, [...webDownloadedNames]);
  webDownloadedNames.add(filename);
  if (binaryBytes) {
    downloadFile(new Blob([binaryBytes], { type: mimeType }), filename, mimeType);
  } else {
    downloadFile(String(content || ''), filename, mimeType);
  }
  return {
    ok: true,
    mode: 'web',
    filename,
    path: `Downloads/${filename}`,
    uri: '',
    bytes: byteSize,
  };
}

export async function createAndSaveBackup({ includeApiKey = getIncludeApiKeyPref(), recordTimestamp = true } = {}) {
  const built = await buildBackupPayload({ includeApiKey });
  const saved = await saveFileToStorageOrDownload({
    filename: built.filename,
    content: built.json,
    mimeType: 'application/json;charset=utf-8',
  });
  if (recordTimestamp && saved.ok) {
    setLastBackupAt(built.payload.meta.createdAtISO);
  }
  return {
    ...saved,
    payload: built.payload,
    json: built.json,
  };
}

function resolveBackupDir(dir) {
  return dir === LEGACY_BACKUP_DIR ? LEGACY_BACKUP_DIR : BACKUP_DIR;
}

function assertSafeBackupFilename(filename) {
  const name = String(filename || '');
  if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) {
    throw new Error('اسم ملف النسخة غير صالح.');
  }
  return name;
}

async function readBackupDirEntries(fsMod, dir) {
  try {
    const res = await fsMod.Filesystem.readdir({
      path: dir,
      directory: fsMod.Directory.Documents,
    });
    const rawFiles = Array.isArray(res?.files) ? res.files : [];
    return rawFiles
      .map((entry) => {
        if (typeof entry === 'string') {
          return { name: entry, size: 0, mtime: 0, type: 'file' };
        }
        return {
          name: String(entry?.name || ''),
          size: Number(entry?.size || 0),
          mtime: Number(entry?.mtime || 0),
          type: entry?.type || 'file',
          uri: entry?.uri || '',
        };
      })
      .filter((f) => f.name && /\.(json|xlsx)$/i.test(f.name))
      .map((f) => {
        const { kind, label } = classifySavedBackupFile(f.name);
        const legacyDir = dir === LEGACY_BACKUP_DIR;
        return {
          ...f,
          kind,
          kindLabel: label,
          dir,
          legacyDir,
          dirLabel: legacyDir ? 'المجلد القديم' : 'المستندات',
        };
      });
  } catch {
    // A missing legacy folder (or unreadable one) must not hide new backups.
    return [];
  }
}

export async function listSavedBackups() {
  const fsMod = await loadFilesystemPlugin();
  const dirPath = `المستندات/${BACKUP_DIR}`;
  if (!fsMod?.Filesystem || !fsMod?.Directory) {
    return { available: false, dirPath, files: [] };
  }
  await ensureNativeBackupDir(fsMod);
  const [currentFiles, legacyFiles] = await Promise.all([
    readBackupDirEntries(fsMod, BACKUP_DIR),
    readBackupDirEntries(fsMod, LEGACY_BACKUP_DIR),
  ]);
  const files = [...currentFiles, ...legacyFiles].sort(
    (a, b) => (b.mtime || 0) - (a.mtime || 0) || b.name.localeCompare(a.name)
  );
  return { available: true, dirPath, files };
}

export async function readSavedBackupJson(filename, dir = BACKUP_DIR) {
  const fsMod = await loadFilesystemPlugin();
  if (!fsMod?.Filesystem || !fsMod?.Directory) {
    throw new Error('الوصول للمجلد الداخلي متاح على تطبيق أندرويد فقط.');
  }
  const relPath = `${resolveBackupDir(dir)}/${assertSafeBackupFilename(filename)}`;
  const res = await fsMod.Filesystem.readFile({
    path: relPath,
    directory: fsMod.Directory.Documents,
    encoding: fsMod.Encoding?.UTF8 || 'utf8',
  });
  return String(res?.data || '');
}

export async function deleteSavedBackupFile(filename, dir = BACKUP_DIR) {
  const fsMod = await loadFilesystemPlugin();
  if (!fsMod?.Filesystem || !fsMod?.Directory) {
    throw new Error('حذف الملفات المحلية متاح على تطبيق أندرويد فقط.');
  }
  await fsMod.Filesystem.deleteFile({
    path: `${resolveBackupDir(dir)}/${assertSafeBackupFilename(filename)}`,
    directory: fsMod.Directory.Documents,
  });
  return { ok: true };
}

/**
 * Deletes automatic pre-restore safety snapshots beyond the newest `keep`.
 * Manual backups and Excel reports are never touched. No-op off Android,
 * where the saved-backups folder is not listable.
 */
export async function pruneAutoSafetyBackups({ keep = AUTO_SAFETY_KEEP_COUNT } = {}) {
  const { available, files } = await listSavedBackups();
  if (!available) return { ok: true, available: false, deleted: [], kept: 0 };
  const toDelete = selectAutoSafetyFilesToPrune(files, keep);
  const deleted = [];
  for (const file of toDelete) {
    try {
      await deleteSavedBackupFile(file.name, file.dir);
      deleted.push(file.name);
    } catch {
      // A single undeletable snapshot must not block the rest.
    }
  }
  const safetyCount = files.filter((f) => f.kind === 'safety').length;
  return { ok: true, available: true, deleted, kept: safetyCount - deleted.length };
}

export async function shareSavedBackupFile(filename, dir = BACKUP_DIR) {
  const fsMod = await loadFilesystemPlugin();
  const shareMod = await loadSharePlugin();
  if (!fsMod?.Filesystem || !fsMod?.Directory || !shareMod?.Share) {
    return { ok: false, error: 'مشاركة الملفات المباشرة متاحة داخل تطبيق أندرويد.' };
  }
  const relPath = `${resolveBackupDir(dir)}/${assertSafeBackupFilename(filename)}`;
  const uriRes = await fsMod.Filesystem.getUri({
    path: relPath,
    directory: fsMod.Directory.Documents,
  });
  const { datePart } = formatLocalStamp();
  const title = `نسخة احتياطية - تموينات التعاون (${datePart})`;
  const textLines = [`نسخة احتياطية من تطبيق مدقق فواتير تموينات التعاون`, `الملف: ${filename}`];

  await shareMod.Share.share({
    title,
    text: textLines.join('\n'),
    files: uriRes?.uri ? [uriRes.uri] : undefined,
    url: uriRes?.uri || undefined,
    dialogTitle: 'مشاركة النسخة الاحتياطية',
  });
  return { ok: true };
}

// ============================================================================
// Administrative Excel Report (.xlsx — 5 Arabic RTL Sheets)
// ============================================================================
// Formula-injection guard for every sheet: text cells starting with
// = + - @ (or tab/CR) are apostrophe-prefixed; numeric cells stay numeric.
function escapeSheetRows(rows) {
  return rows.map((row) => row.map((cell) => escapeSpreadsheetCell(cell)));
}

function setSheetRtlAndCols(ws, colWidths = []) {
  ws['!views'] = [{ rightToLeft: true }];
  ws['!cols'] = colWidths.map((wch) => ({ wch }));
  return ws;
}

export async function buildExcelReportWorkbook() {
  const { payload } = await buildBackupPayload({ includeApiKey: false });
  const { meta, data } = payload;
  const { datePart } = formatLocalStamp();
  const invoices = Array.isArray(data.invoices) ? data.invoices : [];
  const sales = Array.isArray(data.sales) ? data.sales : [];
  const salePrices = Array.isArray(data.salePrices) ? data.salePrices : [];
  const customItems = Array.isArray(data.customItems) ? data.customItems : [];
  const itemPacks = Array.isArray(data.itemPacks) ? data.itemPacks : [];
  const packMap = new Map(itemPacks.map((p) => [normalizeArabic(p?.name || p?.key || ''), p]));
  const catalog = buildItemCatalog(invoices);

  const wb = XLSX.utils.book_new();
  wb.Workbook = { Views: [{ RTL: true }] };

  const debts = Array.isArray(data.customersAndDebts)
    ? data.customersAndDebts
    : buildCustomersAndDebts(sales);
  const byCurrency =
    meta.totals?.byCurrency || computeTotalsByCurrency({ invoices, sales, debts });
  const currencyTotalRows = (label, groups) =>
    groups.length
      ? groups.map((g) => [`${label} (${g.currency})`, g.total, g.currency])
      : [[label, 0, 'YER']];

  // Sheet 1: ملخص_المحل — المجاميع لكل عملة على حدة مع عمود عملة
  const summaryRows = [
    ['البيان', 'القيمة', 'العملة'],
    ['اسم المحل', BACKUP_APP_NAME, ''],
    ['تاريخ التقرير', datePart, ''],
    ['إصدار التطبيق', meta.appVersion, ''],
    ['عدد فواتير المشتريات', meta.counts.purchaseInvoices, ''],
    ['عدد بنود المشتريات', meta.counts.purchaseItems, ''],
    ['عدد الأصناف المضافة يدوياً', meta.counts.customItems, ''],
    ['عدد تعبئات الأصناف (packSize)', meta.counts.itemPacks, ''],
    ['عدد فواتير المبيعات', meta.counts.sales, ''],
    ['عدد حسابات الديون والآجل (رصيد قائم)', meta.counts.debts, ''],
    ...currencyTotalRows('إجمالي المشتريات (المصحح)', byCurrency.purchases),
    ...currencyTotalRows('إجمالي المبيعات', byCurrency.sales),
    ...currencyTotalRows('إجمالي الديون والآجل (آخر رصيد)', byCurrency.debts),
  ];
  const wsSummary = setSheetRtlAndCols(XLSX.utils.aoa_to_sheet(escapeSheetRows(summaryRows)), [36, 22, 12]);
  XLSX.utils.book_append_sheet(wb, wsSummary, 'ملخص_المحل');

  // Sheet 2: فواتير_المشتريات — عملة + مطبوع (فارغ إن null) + مصحح/متوقع
  const purchaseInvRows = [
    ['رقم الفاتورة', 'المورد', 'التاريخ', 'عدد البنود', 'العملة', 'الإجمالي المطبوع', 'الإجمالي المصحح'],
    ...invoices.map((inv) => {
      const stated = statedPurchaseTotal(inv);
      const corrected = correctedPurchaseTotal(inv);
      return [
        String(inv?.invoiceNumber || 'بدون رقم'),
        String(inv?.supplierName || 'مورد غير محدد'),
        String(inv?.date || ''),
        Array.isArray(inv?.items) ? inv.items.length : 0,
        String(inv?.currency || 'YER'),
        stated === null ? '' : stated,
        corrected === null ? '' : corrected,
      ];
    }),
    ...byCurrency.purchases.map((g) => [
      'إجمالي المشتريات المصحح',
      '',
      '',
      g.count,
      g.currency,
      '',
      g.total,
    ]),
  ];
  const wsPurchaseInv = setSheetRtlAndCols(XLSX.utils.aoa_to_sheet(escapeSheetRows(purchaseInvRows)), [18, 28, 15, 12, 10, 18, 18]);
  XLSX.utils.book_append_sheet(wb, wsPurchaseInv, 'فواتير_المشتريات');

  // Sheet 3: بنود_المشتريات — مع عملة الفاتورة
  const purchaseItemRows = [['رقم الفاتورة', 'الصنف', 'الكمية', 'الوحدة', 'السعر', 'الإجمالي', 'العملة']];
  for (const inv of invoices) {
    const invNo = String(inv?.invoiceNumber || 'بدون رقم');
    const currency = String(inv?.currency || 'YER');
    for (const it of Array.isArray(inv?.items) ? inv.items : []) {
      const qty = toNumber(it?.qty, 0);
      const price = toNumber(it?.unitPrice, 0);
      const lineTotal = roundMoney(
        it?.lineTotal !== '' && it?.lineTotal !== undefined && it?.lineTotal !== null
          ? toNumber(it.lineTotal, qty * price)
          : qty * price,
        2
      );
      purchaseItemRows.push([
        invNo,
        String(it?.name || ''),
        qty,
        String(it?.unit || 'حبة'),
        roundMoney(price, 2),
        lineTotal,
        currency,
      ]);
    }
  }
  const wsPurchaseItems = setSheetRtlAndCols(XLSX.utils.aoa_to_sheet(escapeSheetRows(purchaseItemRows)), [16, 32, 12, 14, 15, 16, 10]);
  XLSX.utils.book_append_sheet(wb, wsPurchaseItems, 'بنود_المشتريات');

  // Sheet 4: الأصناف_والأسعار — مفتاح يشمل العملة حتى لا تختلط الأسعار
  const mergedItems = new Map();
  const upsertItem = (name, unit, patch = {}) => {
    const cleanName = String(name || '').trim();
    if (!cleanName) return;
    const cleanUnit = String(unit || 'حبة').trim() || 'حبة';
    const currency = String(patch.currency || 'YER').trim() || 'YER';
    const key = `${normalizeArabic(cleanName)}__${normalizeUnit(cleanUnit)}__${currency}`;
    const prev = mergedItems.get(key) || {
      name: cleanName,
      unit: cleanUnit,
      currency,
      packText: '',
      lastBuy: '',
      salePrice: '',
    };
    const pk = packMap.get(normalizeArabic(cleanName));
    if (pk?.packSize >= 2) {
      prev.packText = `${pk.packSize} ${pk.subUnit || 'حبة'}`;
    }
    if (patch.lastBuy !== undefined && patch.lastBuy !== '') prev.lastBuy = roundMoney(toNumber(patch.lastBuy, 0), 2);
    if (patch.salePrice !== undefined && patch.salePrice !== '') prev.salePrice = roundMoney(toNumber(patch.salePrice, 0), 2);
    mergedItems.set(key, prev);
  };

  for (const cat of catalog) upsertItem(cat.name, cat.unit, { lastBuy: cat.unitPrice, currency: cat.currency });
  for (const sp of salePrices) upsertItem(sp.name, sp.unit, { salePrice: sp.price, currency: sp.currency });
  for (const ci of customItems) upsertItem(ci.name, ci.defaultUnit || 'حبة', { currency: ci.currency });

  const itemPriceRows = [
    ['الصنف', 'الوحدة', 'التعبئة', 'آخر سعر شراء', 'سعر البيع', 'العملة'],
    ...Array.from(mergedItems.values()).map((row) => [
      row.name,
      row.unit,
      row.packText || '—',
      row.lastBuy === '' ? '' : row.lastBuy,
      row.salePrice === '' ? '' : row.salePrice,
      row.currency,
    ]),
  ];
  const wsItems = setSheetRtlAndCols(XLSX.utils.aoa_to_sheet(escapeSheetRows(itemPriceRows)), [32, 14, 16, 16, 16, 10]);
  XLSX.utils.book_append_sheet(wb, wsItems, 'الأصناف_والأسعار');

  // Sheet 5: المبيعات_والديون — عملة لكل صف، ثم ملخص ديون بآخر رصيد لكل عميل
  const salesRows = [
    ['العميل', 'النوع', 'التاريخ', 'المبلغ', 'المتبقي بعد الفاتورة', 'العملة'],
    ...sales.map((s) => {
      const isCredit = s?.paymentType === 'credit' || s?.paymentType === 'آجل';
      return [
        String(s?.customerName || 'عميل نقدي'),
        isCredit ? 'آجل' : 'نقدي',
        String(s?.date || ''),
        roundMoney(toNumber(s?.total, 0), 2),
        saleBalanceDue(s),
        String(s?.currency || 'YER'),
      ];
    }),
    [],
    ['ملخص الديون — آخر رصيد لكل عميل وعملة'],
    ['العميل', 'العملة', 'آخر رصيد مستحق', 'آخر تاريخ', 'آخر فاتورة', 'فواتير آجلة'],
    ...debts
      .filter((d) => toNumber(d?.latestBalanceDue, 0) > 0)
      .map((d) => [
        String(d.customerName || 'عميل نقدي'),
        String(d.currency || 'YER'),
        roundMoney(toNumber(d.latestBalanceDue, 0), 2),
        String(d.latestDate || ''),
        String(d.latestInvoiceNumber || ''),
        d.creditInvoicesCount || 0,
      ]),
    ...byCurrency.debts.map((g) => ['إجمالي الديون', g.currency, g.total, '', '', g.count]),
  ];
  const wsSales = setSheetRtlAndCols(XLSX.utils.aoa_to_sheet(escapeSheetRows(salesRows)), [28, 12, 15, 16, 20, 10]);
  XLSX.utils.book_append_sheet(wb, wsSales, 'المبيعات_والديون');

  const arrayOut = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  const binaryBytes = new Uint8Array(arrayOut);
  return {
    workbook: wb,
    binaryBytes,
    filename: getExcelReportFilename(),
    meta,
  };
}

export async function exportExcelReportFile() {
  const { binaryBytes, filename, meta } = await buildExcelReportWorkbook();
  const saved = await saveFileToStorageOrDownload({
    filename,
    binaryBytes,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  return { ...saved, meta };
}

// ============================================================================
// Google Drive Backup Saving via the native share sheet (JSON or Excel —
// the user picks "Save to Drive" there). Automatic OAuth upload lives in
// googleDrive.js; this path is the manual share-sheet fallback.
// ============================================================================
export function buildDriveBackupSummary({ meta, filename }) {
  const { datePart } = formatLocalStamp();
  const title = `نسخة احتياطية - تموينات التعاون (${datePart})`;
  const text = [
    `نسخة احتياطية من تطبيق مدقق فواتير تموينات التعاون`,
    `الملف: ${filename}`,
    `فواتير المشتريات: ${meta.counts.purchaseInvoices} | المبيعات: ${meta.counts.sales} | حسابات الآجل: ${meta.counts.debts}`,
    `اختر «حفظ في Drive / Save to Drive» لحفظها في حسابك السحابي.`,
  ].join('\n');
  return { title, text };
}

/**
 * Generates the requested backup file, saves it locally (Documents/
 * the Arabic backup folder on Android, Downloads on web), then opens the native
 * share sheet with the file attached so the user can choose
 * "Save to Drive". Returns mode: 'native-share' | 'web-share' |
 * 'cancelled' | 'downloaded' (share unavailable; file saved locally for
 * manual upload). Completing the share sheet records the last-SHARE
 * timestamp (آخر مشاركة/حفظ عبر المشاركة) — not a Drive upload, since the
 * app cannot know the user actually picked Drive in the sheet.
 */
export async function shareBackupToDrive({
  format = 'json',
  includeApiKey = getIncludeApiKeyPref(),
} = {}) {
  let saved;
  let meta;
  let mimeType;
  let binaryBytes = null;

  if (format === 'xlsx') {
    const built = await buildExcelReportWorkbook();
    binaryBytes = built.binaryBytes;
    meta = built.meta;
    mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    saved = await saveFileToStorageOrDownload({
      filename: built.filename,
      binaryBytes,
      mimeType,
    });
  } else {
    const built = await buildBackupPayload({ includeApiKey });
    meta = built.payload.meta;
    mimeType = 'application/json';
    binaryBytes = new TextEncoder().encode(built.json);
    saved = await saveFileToStorageOrDownload({
      filename: built.filename,
      content: built.json,
      mimeType: 'application/json;charset=utf-8',
    });
    setLastBackupAt(meta.createdAtISO);
  }

  const { title, text } = buildDriveBackupSummary({ meta, filename: saved.filename });
  const recordShareCompleted = () => setLastShareBackupAt(new Date().toISOString());

  // 1) Native Capacitor Share with file attachment (Android share sheet,
  //    where Google Drive offers "Save to Drive").
  const shareMod = await loadSharePlugin();
  if (shareMod?.Share && saved.uri) {
    try {
      await shareMod.Share.share({
        title,
        text,
        files: [saved.uri],
        dialogTitle: 'حفظ النسخة في Google Drive',
      });
      recordShareCompleted();
      return { ok: true, mode: 'native-share', filename: saved.filename, path: saved.path };
    } catch (err) {
      const m = String(err?.message || '').toLowerCase();
      if (m.includes('cancel')) {
        return { ok: true, mode: 'cancelled', filename: saved.filename, path: saved.path };
      }
      // continue to web share fallback
    }
  }

  // 2) Web Share API with files support.
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof File !== 'undefined' && binaryBytes) {
    try {
      const fileObj = new File([binaryBytes], saved.filename, { type: mimeType });
      if (!navigator.canShare || navigator.canShare({ files: [fileObj] })) {
        await navigator.share({ title, text, files: [fileObj] });
        recordShareCompleted();
        return { ok: true, mode: 'web-share', filename: saved.filename, path: saved.path };
      }
    } catch (err) {
      if (err?.name === 'AbortError') {
        return { ok: true, mode: 'cancelled', filename: saved.filename, path: saved.path };
      }
      // fall through to downloaded fallback
    }
  }

  // 3) No share sheet available: the file is already saved locally
  //    (Downloads / Documents) for manual upload to Drive.
  return {
    ok: true,
    mode: 'downloaded',
    filename: saved.filename,
    path: saved.path,
  };
}

// ============================================================================
// Backup Validation (v2 SHA-256 + legacy v1/array/object conversion) &
// Safe Restore (+ Auto Safety Snapshot)
// ============================================================================
// Identity field per known IndexedDB store. Rows without one cannot be
// restored (replaceAllIndexedDBData drops them), so validation normalizes
// them away up front and the preview counts match what will actually land.
const STORE_IDENTITY_FIELDS = {
  invoices: 'id',
  sales: 'id',
  settings: 'key',
  salePrices: 'key',
  customItems: 'key',
  itemPacks: 'key',
};

function normalizeStoreRows(rows, identityField) {
  const byIdentity = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const identity = row[identityField];
    if (identity === undefined || identity === null || identity === '') continue;
    // Last occurrence wins, mirroring IndexedDB put() during restore.
    byIdentity.set(String(identity), row);
  }
  return Array.from(byIdentity.values());
}

function normalizeLocalStorageDump(rawDump, { keepGeminiApiKey = false } = {}) {
  // Allowlist only: a backup can never restore the OTA update-server URL,
  // Drive link state, or any other device-bound/arbitrary key.
  const filtered = filterRestorableLocalStorage(rawDump);
  const out = {};
  for (const [key, value] of Object.entries(filtered)) {
    let val = value;
    try {
      const parsed = JSON.parse(val);
      if (parsed && typeof parsed === 'object') {
        val = JSON.stringify(scrubSecretsDeep(parsed, { keepGeminiApiKey }));
      }
    } catch {
      // non-JSON string value stays as-is
    }
    out[key] = val;
  }
  return out;
}

/**
 * Normalizes raw backup `data` into the canonical v2 shape. Returns
 * { data, ignoredTables } or { error } when a known store has an invalid
 * type or exceeds the per-table record limit. Unknown extra tables are
 * ignored (never restored) and reported for the preview note.
 */
function normalizeBackupData(rawData, { keepGeminiApiKey = false } = {}) {
  const data = {};
  for (const [storeName, identityField] of Object.entries(STORE_IDENTITY_FIELDS)) {
    const rows = rawData?.[storeName];
    if (rows !== undefined && !Array.isArray(rows)) {
      return { error: `بيانات جدول «${storeName}» في النسخة الاحتياطية غير صالحة.` };
    }
    if (Array.isArray(rows) && rows.length > MAX_RECORDS_PER_TABLE) {
      return {
        error: `تم رفض النسخة: جدول «${storeName}» يحتوي ${rows.length} سجلاً، وهو أكثر من الحد الأقصى المسموح (${MAX_RECORDS_PER_TABLE}) لاستعادة آمنة.`,
      };
    }
    let normalized = normalizeStoreRows(rows, identityField);
    if (storeName === 'settings') {
      normalized = filterRestorableSettingsRows(normalized).map((row) => {
        const clean = scrubSecretsDeep(row, { keepGeminiApiKey });
        if (!keepGeminiApiKey && clean.key === 'geminiApiKey') {
          return { key: clean.key, value: '' };
        }
        return clean;
      });
    } else {
      normalized = normalized.map((row) => scrubSecretsDeep(row, { keepGeminiApiKey }));
    }
    data[storeName] = normalized;
  }
  const ignoredTables = Object.keys(rawData || {}).filter(
    (name) =>
      !(name in STORE_IDENTITY_FIELDS) && name !== 'customersAndDebts' && name !== 'localStorage'
  );
  // Derived data is always rebuilt from sales, never trusted from the file.
  data.customersAndDebts = buildCustomersAndDebts(data.sales);
  data.localStorage = normalizeLocalStorageDump(rawData?.localStorage, { keepGeminiApiKey });
  return { data, ignoredTables };
}

function countBackupRecords(data) {
  let total = Object.keys(data.localStorage || {}).length;
  for (const storeName of Object.keys(STORE_IDENTITY_FIELDS)) {
    total += Array.isArray(data[storeName]) ? data[storeName].length : 0;
  }
  return total;
}

function detectIncludesApiKey(data) {
  const settingsRow = (Array.isArray(data?.settings) ? data.settings : []).find(
    (r) => r?.key === 'geminiApiKey'
  );
  if (typeof settingsRow?.value === 'string' && settingsRow.value) return true;
  return Object.keys(data?.localStorage || {}).some((k) => SECRET_KEY_PATTERN.test(k));
}

async function buildValidatedBackupResult({ data, meta, format, integrityOk, ignoredTables = [] }) {
  const stats = computeDatasetStats(data);
  const sha256 = await computeSha256Hex(JSON.stringify(data));
  const fullMeta = { ...meta, counts: stats.counts, totals: stats.totals, ignoredTables };
  return {
    ok: true,
    format,
    legacy: format !== 'v2',
    integrityOk,
    sha256,
    meta: fullMeta,
    payload: {
      meta: fullMeta,
      data,
      integrity: { algorithm: 'sha256', sha256 },
    },
  };
}

/**
 * Converts pre-v2 backup shapes into canonical v2 data:
 * 1) v1 full backup ({ app, schemaVersion: 1, indexedDB: {...}, localStorage })
 * 2) Legacy object ({ invoices: [...], sales: [...], settings: {...}|[...] })
 * 3) Legacy raw array of invoices ([...])
 * Returns { rawData, createdAtISO, sourceSchemaVersion, format },
 * { error } for a recognizable-but-foreign file, or null when unrecognized.
 */
function convertLegacyBackup(parsed) {
  if (Array.isArray(parsed)) {
    return {
      format: 'legacy-array',
      sourceSchemaVersion: 'legacy',
      createdAtISO: '',
      rawData: { invoices: parsed },
    };
  }
  if (!parsed || typeof parsed !== 'object') return null;

  if (parsed.indexedDB && typeof parsed.indexedDB === 'object' && !Array.isArray(parsed.indexedDB)) {
    if (parsed.app && parsed.app !== BACKUP_APP_ID) {
      return { error: 'تم رفض الملف: هذه النسخة الاحتياطية صادرة من تطبيق مختلف.' };
    }
    return {
      format: 'v1',
      sourceSchemaVersion: 1,
      createdAtISO: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '',
      rawData: { ...parsed.indexedDB, localStorage: parsed.localStorage },
    };
  }

  if (Array.isArray(parsed.invoices) || Array.isArray(parsed.sales)) {
    const settings = Array.isArray(parsed.settings)
      ? parsed.settings
      : parsed.settings && typeof parsed.settings === 'object'
        ? Object.entries(parsed.settings).map(([key, value]) => ({ key, value }))
        : [];
    return {
      format: 'legacy-object',
      sourceSchemaVersion: 'legacy',
      createdAtISO: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '',
      rawData: { ...parsed, settings },
    };
  }

  return null;
}

export async function validateAndParseBackup(rawInput) {
  const text = String(rawInput || '').trim();
  if (!text) {
    return { ok: false, error: 'لم يتم اختيار أو لصق أي بيانات للنسخة الاحتياطية.' };
  }
  const byteLength = new Blob([text]).size;
  if (byteLength > MAX_BACKUP_FILE_BYTES) {
    return {
      ok: false,
      error: `تم رفض الملف: حجم النسخة (${(byteLength / (1024 * 1024)).toFixed(1)}MB) أكبر من الحد الأقصى المسموح (${MAX_BACKUP_FILE_BYTES / (1024 * 1024)}MB) لاستعادة آمنة.`,
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: 'الملف تالف أو ليس بصيغة JSON صالحة.' };
  }

  const meta = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed.meta : null;
  const rawData = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed.data : null;

  // --- Legacy shapes (no v2 meta/data envelope): convert, then validate. ---
  if (!meta || !rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
    const legacy = convertLegacyBackup(parsed);
    if (!legacy) {
      return {
        ok: false,
        error: 'هذا الملف لا يبدو نسخة احتياطية صالحة من تطبيق مدقق الفواتير والكاشير.',
      };
    }
    if (legacy.error) return { ok: false, error: legacy.error };

    const legacyIncludesKey = detectIncludesApiKey(legacy.rawData);
    const normalized = normalizeBackupData(legacy.rawData, {
      keepGeminiApiKey: legacyIncludesKey,
    });
    if (normalized.error) return { ok: false, error: normalized.error };
    if (countBackupRecords(normalized.data) === 0) {
      return { ok: false, error: 'النسخة الاحتياطية فارغة ولا تحتوي على أي بيانات لاستعادتها.' };
    }
    return buildValidatedBackupResult({
      data: normalized.data,
      ignoredTables: normalized.ignoredTables,
      format: legacy.format,
      // Legacy files carry no integrity hash; the UI must say so instead of
      // claiming a SHA-256 verification that never happened.
      integrityOk: false,
      meta: {
        schemaVersion: BACKUP_SCHEMA_VERSION,
        sourceSchemaVersion: legacy.sourceSchemaVersion,
        appName: BACKUP_APP_NAME,
        appId: BACKUP_APP_ID,
        appVersion: 'legacy',
        createdAtISO: legacy.createdAtISO,
        includesApiKey: legacyIncludesKey,
      },
    });
  }

  // --- Current v2 envelope: strict identity, schema and SHA-256 checks. ---
  if (meta.appName !== BACKUP_APP_NAME && meta.appId !== BACKUP_APP_ID) {
    return {
      ok: false,
      error: 'تم رفض الملف: هذه النسخة الاحتياطية صادرة من تطبيق مختلف.',
    };
  }

  const schemaVersion = Number(meta.schemaVersion);
  if (Number.isFinite(schemaVersion) && schemaVersion > BACKUP_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `هذه النسخة من إصدار أحدث (v${schemaVersion}) — حدّث التطبيق أولاً ثم أعد الاستعادة.`,
    };
  }
  if (schemaVersion !== BACKUP_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `إصدار مخطط النسخة غير مدعوم (${meta.schemaVersion ?? 'غير معروف'}).`,
    };
  }

  const claimedHash = String(parsed.integrity?.sha256 || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(claimedHash)) {
    return {
      ok: false,
      error: 'تم رفض الملف: بصمة السلامة (integrity.sha256) مفقودة أو غير صالحة.',
    };
  }

  const computedHash = await computeSha256Hex(JSON.stringify(rawData));
  if (computedHash !== claimedHash) {
    return {
      ok: false,
      error: 'تم رفض الملف: فشل التحقق من بصمة السلامة (SHA-256) — الملف تالف أو تم تعديل بياناته.',
    };
  }

  // Only an explicit opt-in flag keeps the key: a key smuggled into a
  // backup whose meta says includesApiKey=false is scrubbed, not restored.
  const v2IncludesKey = Boolean(meta.includesApiKey);
  const normalized = normalizeBackupData(rawData, { keepGeminiApiKey: v2IncludesKey });
  if (normalized.error) return { ok: false, error: normalized.error };
  if (countBackupRecords(normalized.data) === 0) {
    return { ok: false, error: 'النسخة الاحتياطية فارغة ولا تحتوي على أي بيانات لاستعادتها.' };
  }

  return buildValidatedBackupResult({
    data: normalized.data,
    ignoredTables: normalized.ignoredTables,
    format: 'v2',
    integrityOk: true,
    meta: {
      ...meta,
      schemaVersion: BACKUP_SCHEMA_VERSION,
      sourceSchemaVersion: BACKUP_SCHEMA_VERSION,
      includesApiKey: v2IncludesKey,
    },
  });
}

/**
 * Atomically applies the allowlisted localStorage portion of a restore:
 * snapshots every current pia_* key first, clears allowlisted keys plus
 * stale fallback mirrors/drafts (device-bound keys — OTA URL, Drive state,
 * backup metadata — are never touched), writes the incoming values, and
 * rolls the whole thing back on any write failure. `storage` is injectable
 * for tests. Returns the number of restored keys.
 */
export function applyLocalStorageRestore(lsDump, storage) {
  const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!store) return 0;
  const incoming = filterRestorableLocalStorage(lsDump);

  // Pre-check size before mutating anything.
  const incomingBytes = Object.entries(incoming).reduce(
    (sum, [k, v]) => sum + k.length + String(v).length,
    0
  );
  if (incomingBytes > 10 * 1024 * 1024) {
    throw new Error(
      'تم إلغاء الاستعادة: إعدادات النسخة أكبر من مساحة التخزين المحلي المتاحة، فلم يتم تغيير أي شيء.'
    );
  }

  // Snapshot current state of every key we might clear or overwrite.
  const snapshot = new Map();
  const remember = (key) => {
    if (!snapshot.has(key)) snapshot.set(key, store.getItem(key));
  };
  for (const key of RESTORABLE_LOCAL_STORAGE_KEYS) remember(key);
  const toClear = [];
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (!key) continue;
    if (
      RESTORABLE_LS_KEY_SET.has(key) ||
      CLEARED_ON_RESTORE_PREFIXES.some((prefix) => key.startsWith(prefix))
    ) {
      remember(key);
      toClear.push(key);
    }
  }

  try {
    for (const key of toClear) store.removeItem(key);
    let restored = 0;
    for (const [key, value] of Object.entries(incoming)) {
      store.setItem(key, value);
      restored += 1;
    }
    return restored;
  } catch (err) {
    // Roll back to the exact pre-restore snapshot.
    try {
      for (const key of toClear) store.removeItem(key);
      for (const [key, value] of snapshot.entries()) {
        if (value === null || value === undefined) store.removeItem(key);
        else store.setItem(key, value);
      }
    } catch {
      // Best effort: the safety snapshot in IndexedDB/file still exists.
    }
    throw new Error(
      'تم إلغاء الاستعادة: تعذّرت كتابة الإعدادات في التخزين المحلي (ربما امتلأت المساحة)، وتم التراجع عن أي تغيير. حرّر مساحة ثم أعد المحاولة.'
    );
  }
}

export async function safeRestoreBackup(validatedResult, { saveSafetySnapshot = true } = {}) {
  const payload = validatedResult?.payload || validatedResult;
  if (!payload || !payload.data || !payload.integrity?.sha256) {
    throw new Error('بيانات النسخة الاحتياطية غير صالحة للاستعادة.');
  }

  // Re-verify SHA-256 right before mutating local data
  const checkHash = await computeSha256Hex(JSON.stringify(payload.data));
  if (checkHash !== String(payload.integrity.sha256).toLowerCase()) {
    throw new Error('تم إلغاء الاستعادة: فشل التحقق من سلامة البيانات (SHA-256).');
  }

  // 1. Preserve current API key if incoming backup excluded it
  let currentApiKey = '';
  try {
    const curIdb = await exportAllIndexedDBData();
    const curRow = (curIdb.settings || []).find((r) => r?.key === 'geminiApiKey');
    currentApiKey = typeof curRow?.value === 'string' ? curRow.value : '';
  } catch {
    currentApiKey = '';
  }

  // 2. Save an automatic emergency safety snapshot of CURRENT state before
  // replacing anything. It is stored in a dedicated IndexedDB database
  // (always, including on the web where a browser download may have been
  // cancelled and cannot be assumed saved) AND a file save is attempted.
  // Restore proceeds only if at least one copy is durably stored; a web
  // download alone does not count as durable.
  let safetySnapshot = null;
  if (saveSafetySnapshot) {
    const safetyBuilt = await buildBackupPayload({ includeApiKey: false });
    const safetyId = `safety-${Date.now()}`;
    let idbStored = false;
    try {
      await saveSafetySnapshotToIdb({
        id: safetyId,
        createdAtISO: safetyBuilt.payload.meta.createdAtISO,
        json: safetyBuilt.json,
      });
      idbStored = true;
    } catch {
      idbStored = false;
    }
    let fileSaved = null;
    try {
      fileSaved = await saveFileToStorageOrDownload({
        filename: getAutoSafetyFilename(),
        content: safetyBuilt.json,
        mimeType: 'application/json;charset=utf-8',
      });
    } catch {
      fileSaved = null;
    }
    const fileDurable = Boolean(fileSaved?.ok && fileSaved.mode === 'native');
    if (!idbStored && !fileDurable) {
      throw new Error(
        'تم إلغاء الاستعادة: تعذر حفظ نسخة الأمان من بياناتك الحالية أولاً، فلم يتم تغيير أي شيء. حرّر مساحة أو جرّب حفظ نسخة يدوية ثم أعد المحاولة.'
      );
    }
    safetySnapshot = {
      ok: true,
      idbStored,
      safetyId: idbStored ? safetyId : '',
      filename: fileSaved?.filename || '',
      mode: fileSaved?.mode || 'indexeddb',
      path: fileSaved?.path || '',
    };
  }

  // 3. Prepare the IndexedDB dump (known tables + allowlisted settings).
  const data = payload.data;
  const incomingSettings = filterRestorableSettingsRows(
    Array.isArray(data.settings) ? data.settings : []
  );
  if (!payload.meta?.includesApiKey && currentApiKey) {
    const idx = incomingSettings.findIndex((r) => r?.key === 'geminiApiKey');
    if (idx >= 0) {
      if (!incomingSettings[idx].value) incomingSettings[idx] = { key: 'geminiApiKey', value: currentApiKey };
    } else {
      incomingSettings.push({ key: 'geminiApiKey', value: currentApiKey });
    }
  }

  const idbDump = {
    invoices: Array.isArray(data.invoices) ? data.invoices : [],
    sales: Array.isArray(data.sales) ? data.sales : [],
    salePrices: Array.isArray(data.salePrices) ? data.salePrices : [],
    customItems: Array.isArray(data.customItems) ? data.customItems : [],
    itemPacks: Array.isArray(data.itemPacks) ? data.itemPacks : [],
    settings: incomingSettings,
  };

  // 4. localStorage first (atomic, with rollback): if it fails, IndexedDB
  // has not been touched yet. Mirror critical settings that may exist
  // only in IndexedDB (legacy backups) into the keys the UI reads first.
  const lsDump = { ...filterRestorableLocalStorage(data.localStorage) };
  const themeRow = incomingSettings.find((r) => r?.key === 'theme');
  if (themeRow?.value && !lsDump.pia_theme) lsDump.pia_theme = String(themeRow.value);
  const designRow = incomingSettings.find((r) => r?.key === 'documentDesignSettings');
  if (designRow?.value && !lsDump.pia_thermal_print_settings) {
    try {
      lsDump.pia_thermal_print_settings = JSON.stringify(designRow.value);
    } catch {
      // ignore unserializable design settings
    }
  }
  const previousLsDump = {};
  if (typeof localStorage !== 'undefined') {
    for (const key of RESTORABLE_LOCAL_STORAGE_KEYS) {
      const v = localStorage.getItem(key);
      if (v !== null) previousLsDump[key] = v;
    }
  }
  const restoredLsKeys = applyLocalStorageRestore(lsDump);

  // 5. IndexedDB replace (itself transactional with cache rollback). If it
  // fails, put the previous localStorage settings back too.
  let restoredCounts;
  try {
    restoredCounts = await replaceAllIndexedDBData(idbDump);
  } catch (err) {
    try {
      applyLocalStorageRestore(previousLsDump);
    } catch {
      // safety snapshot still exists in IndexedDB/file
    }
    throw err;
  }

  // Retention: keep only the newest safety snapshot files so the folder
  // does not grow without bound across repeated restores.
  let prunedSafetySnapshots = 0;
  if (saveSafetySnapshot) {
    try {
      const pruned = await pruneAutoSafetyBackups();
      prunedSafetySnapshots = pruned.deleted.length;
    } catch {
      prunedSafetySnapshots = 0;
    }
  }

  return {
    ok: true,
    safetySnapshot,
    prunedSafetySnapshots,
    counts: {
      ...payload.meta.counts,
      ...restoredCounts,
      localStorageKeys: restoredLsKeys,
    },
  };
}

// ============================================================================
// Invoice Attached Photos Backup, Sharing & Non-Destructive Restore
// ============================================================================
export async function buildImagesBackupPayload({ invoices = null } = {}) {
  let sourceInvoices = invoices;
  if (!Array.isArray(sourceInvoices)) {
    try {
      await loadAllInvoicesBackground();
    } catch {
      /* fall back to loaded invoices */
    }
    sourceInvoices = getInvoicesSync();
  }
  const prefix = getBackupPrefs().filenamePrefix;
  const createdAtISO = new Date().toISOString();
  const baseObj = buildImagesBackupObject({
    invoices: sourceInvoices,
    appName: BACKUP_APP_NAME,
    appId: BACKUP_APP_ID,
    appVersion: getAppVersion(),
    createdAtISO,
  });
  const sha256 = await computeSha256Hex(JSON.stringify(baseObj.images));
  const payload = {
    ...baseObj,
    integrity: {
      algorithm: 'sha256',
      sha256,
    },
  };
  const json = JSON.stringify(payload);
  const bytes = new Blob([json]).size;
  return {
    payload,
    json,
    bytes,
    filename: getImagesBackupFilename(prefix, new Date(createdAtISO)),
  };
}

export async function createAndSaveImagesBackup() {
  const built = await buildImagesBackupPayload();
  if (built.payload.meta.totalImages === 0) {
    throw new Error('لا توجد صور مرفقة بالفواتير حالياً لنسخها احتياطياً.');
  }
  const saved = await saveFileToStorageOrDownload({
    filename: built.filename,
    content: built.json,
    mimeType: 'application/json;charset=utf-8',
  });
  return {
    ...saved,
    payload: built.payload,
    json: built.json,
    totalImages: built.payload.meta.totalImages,
    invoicesWithImages: built.payload.meta.invoicesWithImages,
  };
}

async function shareExistingFileOrBlob({ saved, title, text, mimeType, binaryBytes, dialogTitle }) {
  const shareMod = await loadSharePlugin();
  if (shareMod?.Share && saved.uri) {
    try {
      await shareMod.Share.share({
        title,
        text,
        files: [saved.uri],
        dialogTitle,
      });
      setLastShareBackupAt(new Date().toISOString());
      return { ok: true, mode: 'native-share', filename: saved.filename, path: saved.path };
    } catch (err) {
      const m = String(err?.message || '').toLowerCase();
      if (m.includes('cancel')) {
        return { ok: true, mode: 'cancelled', filename: saved.filename, path: saved.path };
      }
    }
  }
  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof File !== 'undefined' &&
    binaryBytes
  ) {
    try {
      const fileObj = new File([binaryBytes], saved.filename, { type: mimeType });
      if (!navigator.canShare || navigator.canShare({ files: [fileObj] })) {
        await navigator.share({ title, text, files: [fileObj] });
        setLastShareBackupAt(new Date().toISOString());
        return { ok: true, mode: 'web-share', filename: saved.filename, path: saved.path };
      }
    } catch (err) {
      if (err?.name === 'AbortError') {
        return { ok: true, mode: 'cancelled', filename: saved.filename, path: saved.path };
      }
    }
  }
  return { ok: true, mode: 'downloaded', filename: saved.filename, path: saved.path };
}

export async function shareImagesBackup() {
  const saved = await createAndSaveImagesBackup();
  const binaryBytes = new TextEncoder().encode(saved.json);
  const res = await shareExistingFileOrBlob({
    saved,
    title: `نسخة صور الفواتير - ${BACKUP_APP_NAME}`,
    text: `نسخة احتياطية لصور الفواتير (${saved.totalImages} صورة في ${saved.invoicesWithImages} فاتورة).\nالملف: ${saved.filename}`,
    mimeType: 'application/json',
    binaryBytes,
    dialogTitle: 'مشاركة نسخة صور الفواتير',
  });
  return { ...res, totalImages: saved.totalImages, invoicesWithImages: saved.invoicesWithImages };
}

export async function validateAndParseImagesBackup(rawInput) {
  const text = String(rawInput || '').trim();
  if (!text) return { ok: false, error: 'الملف المختار فارغ.' };
  const byteLength = new Blob([text]).size;
  if (byteLength > MAX_BACKUP_FILE_BYTES) {
    return {
      ok: false,
      error: `حجم ملف الصور (${(byteLength / (1024 * 1024)).toFixed(1)}MB) أكبر من الحد المسموح (${MAX_BACKUP_FILE_BYTES / (1024 * 1024)}MB).`,
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: 'ملف نسخة الصور تالف أو ليس بصيغة JSON صالحة.' };
  }
  const check = validateImagesBackupObject(parsed, BACKUP_APP_ID);
  if (!check.ok) return check;
  if (parsed.integrity?.sha256) {
    const computed = await computeSha256Hex(JSON.stringify(parsed.images));
    if (computed !== String(parsed.integrity.sha256).toLowerCase()) {
      return { ok: false, error: 'فشل التحقق من سلامة ملف الصور (SHA-256) — الملف تالف أو معدل.' };
    }
  }
  return { ...check, integrityOk: Boolean(parsed.integrity?.sha256) };
}

export async function previewImagesRestorePlan(validated) {
  try {
    await loadAllInvoicesBackground();
  } catch {
    /* proceed with loaded invoices */
  }
  return planImagesRestore(getInvoicesSync(), validated?.images || []);
}

export async function applyImagesRestore(plan) {
  if (!plan || !Array.isArray(plan.updates) || plan.updates.length === 0) {
    return { ok: true, restoredInvoices: 0, totalImagesToRestore: 0 };
  }
  await saveInvoicesBulk(plan.updates);
  return {
    ok: true,
    restoredInvoices: plan.updates.length,
    totalImagesToRestore: plan.totalImagesToRestore || 0,
  };
}

// ============================================================================
// Telegram & Email Backup Helpers
// ============================================================================
export async function sendBackupToTelegramOrShare({
  includeApiKey = false,
  kind = 'data',
  prebuilt = null,
  automatic = false,
} = {}) {
  let filename;
  let json;
  let caption;
  let backupCreatedAtISO = '';
  if (kind === 'images') {
    const built = prebuilt || (await buildImagesBackupPayload());
    if (built.payload.meta.totalImages === 0) {
      throw new Error('لا توجد صور مرفقة بالفواتير لإرسالها إلى تلجرام.');
    }
    filename = built.filename;
    json = built.json;
    caption = `نسخة صور الفواتير (${built.payload.meta.totalImages} صورة) — ${BACKUP_APP_NAME}`;
  } else {
    const built = prebuilt || (await buildBackupPayload({ includeApiKey: automatic ? false : includeApiKey }));
    filename = built.filename;
    backupCreatedAtISO = built.payload?.meta?.createdAtISO || '';
    if (automatic && built.payload?.meta?.includesApiKey) {
      const stripped = await stripSecretsFromBackupPayload(built.payload);
      json = stripped.json;
    } else {
      json = built.json;
    }
    caption = `نسخة احتياطية — ${BACKUP_APP_NAME} (${built.payload?.meta?.counts?.purchaseInvoices || 0} فاتورة مشتريات / ${built.payload?.meta?.counts?.sales || 0} مبيعات)`;
  }

  const tgCfg = getTelegramConfig();
  if (isTelegramConfigured(tgCfg)) {
    await sendDocumentToTelegram({
      botToken: tgCfg.botToken,
      chatId: tgCfg.chatId,
      filename,
      content: json,
      mimeType: 'application/json',
      caption,
    });
    if (backupCreatedAtISO) setLastBackupAt(backupCreatedAtISO);
    return { ok: true, mode: 'telegram-bot', filename };
  }

  if (automatic) {
    throw new Error('إعدادات بوت التلجرام غير مضبوطة (أدخل Bot Token و Chat ID من إعدادات النسخ الاحتياطي).');
  }

  // Fallback for manual press when Bot API isn't configured: save + share sheet so user picks Telegram.
  const saved = await saveFileToStorageOrDownload({
    filename,
    content: json,
    mimeType: 'application/json;charset=utf-8',
  });
  if (backupCreatedAtISO) setLastBackupAt(backupCreatedAtISO);
  const res = await shareExistingFileOrBlob({
    saved,
    title: caption,
    text: `${caption}\nاختر تطبيق تلجرام لإرسال الملف.`,
    mimeType: 'application/json',
    binaryBytes: new TextEncoder().encode(json),
    dialogTitle: 'إرسال النسخة إلى تلجرام',
  });
  return { ...res, mode: res.mode === 'downloaded' ? 'downloaded' : 'telegram-share' };
}

export async function shareBackupViaEmail({ recipient = '', includeApiKey = false } = {}) {
  const built = await buildBackupPayload({ includeApiKey });
  const saved = await saveFileToStorageOrDownload({
    filename: built.filename,
    content: built.json,
    mimeType: 'application/json;charset=utf-8',
  });
  setLastBackupAt(built.payload.meta.createdAtISO);
  const subject = `نسخة احتياطية - ${BACKUP_APP_NAME} (${formatLocalStamp().datePart})`;
  const bodyText = `نسخة احتياطية من مدقق فواتير المشتريات والكاشير.\nالملف: ${saved.filename}\nعدد الفواتير: ${built.payload.meta.counts.purchaseInvoices}`;
  const res = await shareExistingFileOrBlob({
    saved,
    title: subject,
    text: bodyText,
    mimeType: 'application/json',
    binaryBytes: new TextEncoder().encode(built.json),
    dialogTitle: 'إرسال النسخة عبر البريد الإلكتروني',
  });
  if (res.mode === 'downloaded' && typeof window !== 'undefined' && recipient) {
    const mailto = `mailto:${encodeURIComponent(recipient)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(`${bodyText}\n\n(أرفق الملف المحفوظ: ${saved.filename})`)}`;
    try {
      window.location.href = mailto;
    } catch {
      /* ignore */
    }
    return { ...res, mailtoOpened: true };
  }
  return res;
}

