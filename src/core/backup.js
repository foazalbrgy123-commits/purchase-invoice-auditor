// Full Backup & Restore Engine (IndexedDB + localStorage) -> Single JSON Object
// Works identically across Chrome PWA and Android APK (file export/import + clipboard text export/paste).
import { exportAllIndexedDBData, replaceAllIndexedDBData } from './db.js';
import { copyToClipboard, downloadFile, todayISO } from './utils.js';

export const BACKUP_APP_ID = 'altaawon-invoice-auditor';
export const BACKUP_SCHEMA_VERSION = 1;

export function getBackupFilename(dateStr = todayISO()) {
  const cleanDate = String(dateStr || todayISO()).slice(0, 10);
  return `altaawon-backup-${cleanDate}.json`;
}

function readAllLocalStorage() {
  const out = {};
  if (typeof localStorage === 'undefined') return out;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key) continue;
      const val = localStorage.getItem(key);
      if (val !== null) {
        out[key] = val;
      }
    }
  } catch {
    // ignore storage access errors
  }
  return out;
}

/**
 * Collects ALL app data stored locally (all 5 IndexedDB stores + all localStorage keys)
 * into a single structured JSON backup payload.
 */
export async function buildFullBackupPayload() {
  const idbData = await exportAllIndexedDBData();
  const lsData = readAllLocalStorage();
  const itemPacks = Array.isArray(idbData.itemPacks) ? idbData.itemPacks : [];
  const counts = {
    invoices: idbData.invoices.length,
    sales: idbData.sales.length,
    salePrices: idbData.salePrices.length,
    customItems: idbData.customItems.length,
    itemPacks: itemPacks.length,
    settings: idbData.settings.length,
    localStorageKeys: Object.keys(lsData).length,
  };

  return {
    app: BACKUP_APP_ID,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    counts,
    indexedDB: { ...idbData, itemPacks },
    localStorage: lsData,
  };
}

export async function buildFullBackupJson({ pretty = false } = {}) {
  const payload = await buildFullBackupPayload();
  const json = pretty ? JSON.stringify(payload, null, 2) : JSON.stringify(payload);
  return { payload, json, bytes: new Blob([json]).size, filename: getBackupFilename() };
}

export async function exportBackupToFile() {
  const { payload, json, bytes, filename } = await buildFullBackupJson({ pretty: true });
  downloadFile(json, filename, 'application/json;charset=utf-8');
  return { payload, bytes, filename };
}

export async function copyBackupToClipboard() {
  const { payload, json, bytes } = await buildFullBackupJson({ pretty: false });
  const copied = await copyToClipboard(json);
  return { ok: copied, payload, bytes, jsonLength: json.length };
}

/**
 * Parses and validates a JSON backup string.
 * Supports:
 * 1) Full v1 backup (`{ app, indexedDB: { ... }, localStorage: { ... } }`)
 * 2) Legacy object (`{ invoices: [...] }`)
 * 3) Legacy raw array of invoices (`[...]`)
 */
export function parseAndValidateBackup(rawInput) {
  const text = String(rawInput || '').trim();
  if (!text) {
    return { ok: false, error: 'لم يتم إدخال أو اختيار أي نص للنسخة الاحتياطية.' };
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      ok: false,
      error: 'تنسيق النص أو الملف غير صالح (JSON غير سليم). تأكد من نسخ كامل النص دون نقص.',
    };
  }

  let idb = null;
  let ls = {};
  let exportedAt = '';
  let format = 'full';

  if (Array.isArray(parsed)) {
    format = 'legacy-array';
    idb = {
      invoices: parsed,
      settings: [],
      sales: [],
      salePrices: [],
      customItems: [],
      itemPacks: [],
    };
  } else if (parsed && typeof parsed === 'object' && parsed.indexedDB && typeof parsed.indexedDB === 'object') {
    format = 'full';
    idb = {
      invoices: Array.isArray(parsed.indexedDB.invoices) ? parsed.indexedDB.invoices : [],
      settings: Array.isArray(parsed.indexedDB.settings) ? parsed.indexedDB.settings : [],
      sales: Array.isArray(parsed.indexedDB.sales) ? parsed.indexedDB.sales : [],
      salePrices: Array.isArray(parsed.indexedDB.salePrices) ? parsed.indexedDB.salePrices : [],
      customItems: Array.isArray(parsed.indexedDB.customItems) ? parsed.indexedDB.customItems : [],
      itemPacks: Array.isArray(parsed.indexedDB.itemPacks) ? parsed.indexedDB.itemPacks : [],
    };
    if (parsed.localStorage && typeof parsed.localStorage === 'object' && !Array.isArray(parsed.localStorage)) {
      ls = parsed.localStorage;
    }
    exportedAt = typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '';
  } else if (parsed && typeof parsed === 'object' && (Array.isArray(parsed.invoices) || Array.isArray(parsed.sales))) {
    format = 'legacy-object';
    const settingsArr = Array.isArray(parsed.settings)
      ? parsed.settings
      : parsed.settings && typeof parsed.settings === 'object'
        ? Object.entries(parsed.settings).map(([key, value]) => ({ key, value }))
        : [];
    idb = {
      invoices: Array.isArray(parsed.invoices) ? parsed.invoices : [],
      settings: settingsArr,
      sales: Array.isArray(parsed.sales) ? parsed.sales : [],
      salePrices: Array.isArray(parsed.salePrices) ? parsed.salePrices : [],
      customItems: Array.isArray(parsed.customItems) ? parsed.customItems : [],
      itemPacks: Array.isArray(parsed.itemPacks) ? parsed.itemPacks : [],
    };
    if (parsed.localStorage && typeof parsed.localStorage === 'object' && !Array.isArray(parsed.localStorage)) {
      ls = parsed.localStorage;
    }
    exportedAt = typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '';
  } else {
    return {
      ok: false,
      error: 'هذا الملف لا يبدو نسخة احتياطية صالحة من تطبيق مدقق الفواتير والكاشير.',
    };
  }

  const counts = {
    invoices: idb.invoices.length,
    sales: idb.sales.length,
    salePrices: idb.salePrices.length,
    customItems: idb.customItems.length,
    itemPacks: idb.itemPacks.length,
    settings: idb.settings.length,
    localStorageKeys: Object.keys(ls).length,
  };

  const totalRecords =
    counts.invoices +
    counts.sales +
    counts.salePrices +
    counts.customItems +
    counts.itemPacks +
    counts.settings +
    counts.localStorageKeys;

  if (totalRecords === 0) {
    return { ok: false, error: 'النسخة الاحتياطية فارغة ولا تحتوي على أي بيانات لاستعادتها.' };
  }

  return {
    ok: true,
    format,
    exportedAt,
    counts,
    payload: {
      app: BACKUP_APP_ID,
      schemaVersion: BACKUP_SCHEMA_VERSION,
      exportedAt,
      indexedDB: idb,
      localStorage: ls,
    },
  };
}

/**
 * Replaces ALL local IndexedDB stores & app localStorage keys from a validated backup payload.
 */
export async function restoreFullBackup(validatedPayload) {
  const idbDump = validatedPayload?.indexedDB || {};
  const lsDump = validatedPayload?.localStorage || {};

  // 1. Restore all 5 IndexedDB stores atomically
  const restoredCounts = await replaceAllIndexedDBData(idbDump);

  // 2. Restore localStorage cleanly (clear previous pia_* keys first if full localStorage map is supplied)
  let restoredLsKeys = 0;
  if (typeof localStorage !== 'undefined') {
    const incomingEntries = Object.entries(lsDump);
    if (incomingEntries.length > 0) {
      const toRemove = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('pia_')) toRemove.push(k);
      }
      for (const k of toRemove) {
        localStorage.removeItem(k);
      }
      for (const [k, v] of incomingEntries) {
        if (!k) continue;
        localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
        restoredLsKeys += 1;
      }
    }

    // Ensure critical settings mirrored cleanly into localStorage if present only in IDB settings
    const settingsRows = Array.isArray(idbDump.settings) ? idbDump.settings : [];
    const themeRow = settingsRows.find((r) => r?.key === 'theme');
    if (themeRow?.value && !localStorage.getItem('pia_theme')) {
      localStorage.setItem('pia_theme', String(themeRow.value));
    }
    const designRow = settingsRows.find((r) => r?.key === 'documentDesignSettings');
    if (designRow?.value && !localStorage.getItem('pia_thermal_print_settings')) {
      try {
        localStorage.setItem('pia_thermal_print_settings', JSON.stringify(designRow.value));
      } catch {
        // ignore quota error
      }
    }
  }

  return {
    ok: true,
    counts: {
      ...restoredCounts,
      localStorageKeys: restoredLsKeys,
    },
  };
}
