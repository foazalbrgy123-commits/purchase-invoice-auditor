// Ultra-fast Local Storage Engine: IndexedDB + In-Memory Reactive Cache
// Sub-millisecond reads with durable offline persistence on Android Chrome.
import { normalizeArabic, normalizeUnit } from './utils.js';

const DB_NAME = 'purchase_invoice_auditor_db';
// Keep DB_VERSION at 4 so devices that opened v2.6.x/v2.7.0 never hit VersionError.
const DB_VERSION = 4;

export const DEFAULT_SETTINGS = {
  storeName: 'مؤسسة النور التجارية',
  defaultCurrency: 'YER',
  defaultTaxRate: 0,
  taxInclusive: false,
  roundingTolerance: 5,
  priceSpikeThreshold: 10,
  theme: 'light', // 'light' | 'dark' | 'auto'
  aiMode: 'auto', // 'auto' | 'netlify' | 'direct' | 'local'
  aiModelPreference: 'auto', // 'auto' | 'flash' | 'pro'
  geminiApiKey: '',
  autoUpdate: true,
  seeded: false,
  customSuppliers: [],
  customUnits: [],
  lastSaleSeq: 0,
};

export const ARCHIVE_PAGE_SIZE = 30;

let dbPromise = null;
const invoiceCache = new Map();
const salesCache = new Map();
const salePricesCache = new Map();
const customItemsCache = new Map();
const itemPacksCache = new Map();
let settingsCache = { ...DEFAULT_SETTINGS };
let initialized = false;
let allInvoicesLoaded = false;
let totalInvoicesCount = 0;
let loadingRemainingPromise = null;
// Partial-archive state: set when loading the rest of the archive fails, so
// the UI can warn (Arabic toast via 'pia:archive-load-failed') and retry
// instead of silently pretending only the first page exists.
let archiveLoadError = null;
let archivePartial = false;
const listeners = new Set();

function salePriceKey(name, unit) {
  return `${normalizeArabic(name)}__${normalizeUnit(unit || 'حبة')}`;
}

function customItemKey(name) {
  return normalizeArabic(name);
}

function itemPackKey(name) {
  return normalizeArabic(name);
}

function openDatabase() {
  if (dbPromise) return dbPromise;
  const promise = new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !('indexedDB' in window)) {
      reject(new Error('IndexedDB غير مدعوم في هذا المتصفح'));
      return;
    }
    let req;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (err) {
      reject(err);
      return;
    }
    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains('invoices')) {
        const store = db.createObjectStore('invoices', { keyPath: 'id' });
        store.createIndex('date', 'date', { unique: false });
        store.createIndex('supplierName', 'supplierName', { unique: false });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('sales')) {
        const salesStore = db.createObjectStore('sales', { keyPath: 'id' });
        salesStore.createIndex('date', 'date', { unique: false });
        salesStore.createIndex('invoiceNumber', 'invoiceNumber', { unique: false });
        salesStore.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains('salePrices')) {
        db.createObjectStore('salePrices', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('customItems')) {
        db.createObjectStore('customItems', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('itemPacks')) {
        db.createObjectStore('itemPacks', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // If another tab upgrades/closes the DB, drop the cached promise so
      // the next operation reopens instead of hanging on a dead handle.
      db.onversionchange = () => {
        try { db.close(); } catch { /* ignore */ }
        if (dbPromise === promise) dbPromise = null;
      };
      db.onclose = () => {
        if (dbPromise === promise) dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error || new Error('فشل فتح قاعدة البيانات المحلية'));
    req.onblocked = () =>
      reject(new Error('قاعدة البيانات محجوبة بواسطة تبويب آخر — أغلق التبويبات الأخرى وحاول مجدداً'));
  });
  dbPromise = promise;
  // Reset on ANY rejection (error/blocked/abort) so a later call retries
  // with a fresh open instead of reusing a permanently rejected promise.
  promise.catch(() => {
    if (dbPromise === promise) dbPromise = null;
  });
  return dbPromise;
}

export function generateInvoiceId() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `inv_${crypto.randomUUID()}`;
    }
  } catch { /* fall through */ }
  return `inv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function readFallbackInvoices() {
  try {
    const parsed = JSON.parse(localStorage.getItem('pia_fallback_invoices') || '[]');
    return Array.isArray(parsed) ? parsed.filter((inv) => inv && inv.id) : [];
  } catch {
    return [];
  }
}

function writeFallbackInvoices(list) {
  try {
    localStorage.setItem('pia_fallback_invoices', JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

/** Removes one invoice from the localStorage fallback so it cannot resurrect. */
function removeFromFallback(id) {
  const list = readFallbackInvoices();
  const next = list.filter((inv) => inv.id !== id);
  if (next.length !== list.length) writeFallbackInvoices(next);
}

function txRequest(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function readLatestInvoicesCursor(store, limit = ARCHIVE_PAGE_SIZE) {
  return new Promise((resolve) => {
    const results = [];
    let source = store;
    try {
      if (store.indexNames.contains('date')) {
        source = store.index('date');
      }
    } catch {
      source = store;
    }

    const req = source.openCursor(null, 'prev');
    req.onsuccess = (ev) => {
      const cursor = ev.target.result;
      if (!cursor || results.length >= limit) {
        resolve(results);
        return;
      }
      if (cursor.value?.id) results.push(cursor.value);
      cursor.continue();
    };
    req.onerror = () => {
      archivePartial = true;
      archiveLoadError = req.error || new Error('تعذر تحميل جزء من أرشيف الفواتير');
      resolve(results);
    };
  });
}

function emit() {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore subscriber errors
    }
  }
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getArchiveState() {
  return {
    loadedCount: invoiceCache.size,
    totalCount: Math.max(totalInvoicesCount, invoiceCache.size),
    allLoaded: allInvoicesLoaded,
    hasMore: !allInvoicesLoaded && Math.max(totalInvoicesCount, invoiceCache.size) > invoiceCache.size,
    partial: archivePartial,
    loadError: archiveLoadError ? String(archiveLoadError.message || archiveLoadError) : null,
    canRetry: archivePartial || !allInvoicesLoaded,
  };
}

function notifyArchiveLoadFailed(err) {
  archivePartial = true;
  archiveLoadError = err instanceof Error ? err : new Error(String(err || 'تعذر تحميل الأرشيف'));
  console.warn('Partial archive load:', archiveLoadError);
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(
        new CustomEvent('pia:archive-load-failed', {
          detail: {
            message:
              'تعذر تحميل كامل أرشيف الفواتير — المعروض حالياً جزء منه فقط. أعد المحاولة من السجل.',
          },
        })
      );
    }
  } catch { /* ignore */ }
}

/**
 * Loads the rest of archived invoices from IndexedDB without blocking first paint.
 */
export async function loadAllInvoicesBackground() {
  if (allInvoicesLoaded) return getInvoicesSync();
  if (loadingRemainingPromise) return loadingRemainingPromise;

  loadingRemainingPromise = (async () => {
    try {
      const db = await openDatabase();
      if (!db.objectStoreNames.contains('invoices')) {
        allInvoicesLoaded = true;
        return getInvoicesSync();
      }
      const tx = db.transaction('invoices', 'readonly');
      const allRows = await txRequest(tx.objectStore('invoices').getAll());
      for (const inv of allRows || []) {
        if (inv?.id && !invoiceCache.has(inv.id)) {
          invoiceCache.set(inv.id, inv);
        }
      }
      totalInvoicesCount = invoiceCache.size;
      allInvoicesLoaded = true;
      archivePartial = false;
      archiveLoadError = null;
      emit();
    } catch (err) {
      // Do NOT mark as fully loaded: keep the partial flag so the UI can
      // warn and retryArchiveLoad() can actually retry.
      allInvoicesLoaded = false;
      notifyArchiveLoadFailed(err);
      emit();
    } finally {
      loadingRemainingPromise = null;
    }
    return getInvoicesSync();
  })();

  return loadingRemainingPromise;
}

/** Retries loading the full archive after a partial/failed load. */
export async function retryArchiveLoad() {
  archivePartial = false;
  archiveLoadError = null;
  return loadAllInvoicesBackground();
}

/**
 * Reads a paginated slice of archived invoices (default 30 per page) from IndexedDB/cache.
 */
export async function getInvoicesPage({ limit = ARCHIVE_PAGE_SIZE, offset = 0 } = {}) {
  if (allInvoicesLoaded || invoiceCache.size >= offset + limit) {
    const all = getInvoicesSync();
    const total = Math.max(totalInvoicesCount, all.length);
    const items = all.slice(offset, offset + limit);
    return {
      items,
      total,
      hasMore: offset + items.length < total,
      nextOffset: offset + items.length,
    };
  }

  try {
    const db = await openDatabase();
    const tx = db.transaction('invoices', 'readonly');
    const store = tx.objectStore('invoices');
    const source = store.indexNames.contains('date') ? store.index('date') : store;
    const total = await txRequest(store.count());
    totalInvoicesCount = total;

    const items = await new Promise((resolve) => {
      const out = [];
      let skipped = false;
      const req = source.openCursor(null, 'prev');
      req.onsuccess = (ev) => {
        const cursor = ev.target.result;
        if (!cursor || out.length >= limit) {
          resolve(out);
          return;
        }
        if (offset > 0 && !skipped) {
          skipped = true;
          cursor.advance(offset);
          return;
        }
        if (cursor.value?.id) {
          invoiceCache.set(cursor.value.id, cursor.value);
          out.push(cursor.value);
        }
        cursor.continue();
      };
      req.onerror = () => resolve(out);
    });

    if (invoiceCache.size >= total) {
      allInvoicesLoaded = true;
    }

    return {
      items,
      total,
      hasMore: offset + items.length < total,
      nextOffset: offset + items.length,
    };
  } catch {
    const all = getInvoicesSync();
    const items = all.slice(offset, offset + limit);
    return {
      items,
      total: all.length,
      hasMore: offset + items.length < all.length,
      nextOffset: offset + items.length,
    };
  }
}

export async function initDB({ initialInvoiceLimit = ARCHIVE_PAGE_SIZE } = {}) {
  if (initialized) return;
  try {
    const db = await openDatabase();
    const storeNames = ['invoices', 'settings', 'sales', 'salePrices', 'customItems', 'itemPacks'].filter((n) =>
      db.objectStoreNames.contains(n)
    );
    const tx = db.transaction(storeNames, 'readonly');
    const invStore = tx.objectStore('invoices');

    const [rawInvoices, invCount, rawSettings, rawSales, rawSalePrices, rawCustomItems, rawItemPacks] =
      await Promise.all([
        readLatestInvoicesCursor(invStore, initialInvoiceLimit),
        txRequest(invStore.count()),
        txRequest(tx.objectStore('settings').getAll()),
        db.objectStoreNames.contains('sales')
          ? txRequest(tx.objectStore('sales').getAll())
          : Promise.resolve([]),
        db.objectStoreNames.contains('salePrices')
          ? txRequest(tx.objectStore('salePrices').getAll())
          : Promise.resolve([]),
        db.objectStoreNames.contains('customItems')
          ? txRequest(tx.objectStore('customItems').getAll())
          : Promise.resolve([]),
        db.objectStoreNames.contains('itemPacks')
          ? txRequest(tx.objectStore('itemPacks').getAll())
          : Promise.resolve([]),
      ]);

    invoiceCache.clear();
    for (const inv of rawInvoices || []) {
      if (inv?.id) invoiceCache.set(inv.id, inv);
    }
    totalInvoicesCount = Number(invCount) || invoiceCache.size;
    allInvoicesLoaded = invoiceCache.size >= totalInvoicesCount;

    salesCache.clear();
    for (const sale of rawSales || []) {
      if (sale?.id) salesCache.set(sale.id, sale);
    }

    salePricesCache.clear();
    for (const row of rawSalePrices || []) {
      if (row?.key) salePricesCache.set(row.key, row);
    }

    customItemsCache.clear();
    for (const row of rawCustomItems || []) {
      if (row?.key) customItemsCache.set(row.key, row);
    }

    itemPacksCache.clear();
    for (const row of rawItemPacks || []) {
      if (row?.key) itemPacksCache.set(row.key, row);
    }

    settingsCache = { ...DEFAULT_SETTINGS };
    for (const row of rawSettings || []) {
      if (row && row.key) {
        settingsCache[row.key] = row.value;
      }
    }

    // Merge the localStorage fallback: invoices that only exist there (e.g.
    // saved while IndexedDB was unavailable) are imported into IndexedDB +
    // cache instead of being ignored. Existence is checked in IndexedDB
    // itself (the cache only holds the first page); a fallback copy wins
    // only when it is strictly newer than the stored record.
    try {
      const fallbackInvoices = readFallbackInvoices();
      const toImport = [];
      for (const fb of fallbackInvoices) {
        const cached = invoiceCache.get(fb.id);
        if (cached) {
          if (Number(fb.updatedAt || 0) > Number(cached.updatedAt || 0)) toImport.push(fb);
          continue;
        }
        const txCheck = db.transaction('invoices', 'readonly');
        const existing = await txRequest(txCheck.objectStore('invoices').get(fb.id));
        if (!existing || Number(fb.updatedAt || 0) > Number(existing.updatedAt || 0)) {
          toImport.push(fb);
        }
      }
      if (toImport.length > 0) {
        const txWrite = db.transaction('invoices', 'readwrite');
        const store = txWrite.objectStore('invoices');
        for (const inv of toImport) store.put(inv);
        await new Promise((resolve, reject) => {
          txWrite.oncomplete = resolve;
          txWrite.onerror = () => reject(txWrite.error);
          txWrite.onabort = () => reject(txWrite.error || new Error('تم إلغاء دمج النسخة الاحتياطية المحلية'));
        });
        let added = 0;
        for (const inv of toImport) {
          if (!invoiceCache.has(inv.id)) added += 1;
          invoiceCache.set(inv.id, inv);
        }
        totalInvoicesCount = Math.max(totalInvoicesCount + added, invoiceCache.size);
        allInvoicesLoaded = invoiceCache.size >= totalInvoicesCount;
        console.info(`Imported ${toImport.length} invoice(s) from localStorage fallback into IndexedDB.`);
      }
    } catch (mergeErr) {
      console.warn('Fallback invoice merge failed:', mergeErr);
      notifyArchiveLoadFailed(mergeErr);
    }
  } catch (err) {
    console.warn('IndexedDB unavailable, falling back to localStorage:', err);
    try {
      const saved = JSON.parse(localStorage.getItem('pia_fallback_invoices') || '[]');
      saved.forEach((inv) => invoiceCache.set(inv.id, inv));
      totalInvoicesCount = invoiceCache.size;
      allInvoicesLoaded = true;
      const savedSales = JSON.parse(localStorage.getItem('pia_fallback_sales') || '[]');
      savedSales.forEach((s) => s?.id && salesCache.set(s.id, s));
      const savedPrices = JSON.parse(localStorage.getItem('pia_fallback_sale_prices') || '[]');
      savedPrices.forEach((p) => p?.key && salePricesCache.set(p.key, p));
      const savedItems = JSON.parse(localStorage.getItem('pia_fallback_custom_items') || '[]');
      savedItems.forEach((i) => i?.key && customItemsCache.set(i.key, i));
      const savedPacks = JSON.parse(localStorage.getItem('pia_fallback_item_packs') || '[]');
      savedPacks.forEach((p) => p?.key && itemPacksCache.set(p.key, p));
      const savedSet = JSON.parse(localStorage.getItem('pia_fallback_settings') || '{}');
      settingsCache = { ...DEFAULT_SETTINGS, ...savedSet };
    } catch {
      // ignore
    }
  }
  initialized = true;
}

function persistFallback({ replaceInvoices = false } = {}) {
  try {
    // Merge-upsert: the cache may hold only the first archive page, so
    // replacing the fallback with the cache would silently drop older
    // invoices. Deletions remove their id explicitly (removeFromFallback /
    // clear-all), and full restore passes replaceInvoices.
    const byId = new Map();
    if (!replaceInvoices) {
      for (const inv of readFallbackInvoices()) byId.set(inv.id, inv);
    }
    for (const inv of invoiceCache.values()) {
      if (inv?.id) byId.set(inv.id, inv);
    }
    localStorage.setItem('pia_fallback_invoices', JSON.stringify(Array.from(byId.values())));
    localStorage.setItem('pia_fallback_sales', JSON.stringify(Array.from(salesCache.values())));
    localStorage.setItem(
      'pia_fallback_sale_prices',
      JSON.stringify(Array.from(salePricesCache.values()))
    );
    localStorage.setItem(
      'pia_fallback_custom_items',
      JSON.stringify(Array.from(customItemsCache.values()))
    );
    localStorage.setItem(
      'pia_fallback_item_packs',
      JSON.stringify(Array.from(itemPacksCache.values()))
    );
    localStorage.setItem('pia_fallback_settings', JSON.stringify(settingsCache));
    return true;
  } catch {
    return false; // quota full / storage unavailable
  }
}

export function getSettings() {
  return { ...settingsCache };
}

export async function updateSettings(patch) {
  settingsCache = { ...settingsCache, ...patch };
  try {
    if (patch.theme !== undefined) {
      localStorage.setItem('pia_theme', patch.theme);
    }
    const db = await openDatabase();
    const tx = db.transaction('settings', 'readwrite');
    const store = tx.objectStore('settings');
    for (const [key, value] of Object.entries(patch)) {
      store.put({ key, value });
    }
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    persistFallback();
  }
  emit();
  return getSettings();
}

export function getInvoicesSync() {
  return Array.from(invoiceCache.values()).sort((a, b) => {
    const dateDiff = String(b.date || '').localeCompare(String(a.date || ''));
    if (dateDiff !== 0) return dateDiff;
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });
}

export function getInvoiceSync(id) {
  return invoiceCache.get(id) || null;
}

/**
 * Saves one invoice. A missing/blank id is generated (never overwrites
 * another invoice). On IndexedDB failure the record is kept in cache +
 * localStorage fallback AND an Arabic error is thrown, so the UI can tell
 * the user instead of pretending success; if even the fallback write fails,
 * the cache change is rolled back before throwing.
 */
export async function saveInvoice(invoice) {
  if (!invoice || typeof invoice !== 'object') {
    throw new Error('تعذر حفظ الفاتورة: بيانات غير صالحة.');
  }
  const now = Date.now();
  const id = String(invoice.id || '').trim() || generateInvoiceId();
  const previous = invoiceCache.get(id) || null;
  const isNew = !previous;
  const record = {
    ...invoice,
    id,
    createdAt: invoice.createdAt || previous?.createdAt || now,
    updatedAt: now,
  };
  invoiceCache.set(record.id, record);
  if (isNew) totalInvoicesCount = Math.max(totalInvoicesCount + 1, invoiceCache.size);
  try {
    const db = await openDatabase();
    const tx = db.transaction('invoices', 'readwrite');
    tx.objectStore('invoices').put(record);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('تم إلغاء عملية الحفظ'));
    });
  } catch (err) {
    const fallbackOk = persistFallback();
    emit();
    if (!fallbackOk) {
      // Nothing durable anywhere: roll back so the UI does not show a
      // phantom invoice that would vanish on restart.
      if (previous) invoiceCache.set(id, previous);
      else {
        invoiceCache.delete(id);
        if (isNew) totalInvoicesCount = Math.max(0, totalInvoicesCount - 1);
      }
      emit();
      const failure = new Error(
        'تعذر حفظ الفاتورة في قاعدة البيانات والتخزين الاحتياطي. لم تُحفظ الفاتورة — حرّر مساحة أو أعد المحاولة.'
      );
      failure.code = 'SAVE_FAILED';
      failure.cause = err;
      throw failure;
    }
    const failure = new Error(
      'تعذر الحفظ في قاعدة البيانات الرئيسية، لكن حُفظت نسخة في التخزين الاحتياطي المحلي وستُدمج تلقائياً عند الإقلاع التالي.'
    );
    failure.code = 'SAVE_FALLBACK_ONLY';
    failure.record = record;
    failure.cause = err;
    throw failure;
  }
  emit();
  return record;
}

export async function saveInvoicesBulk(invoices) {
  const now = Date.now();
  const records = (invoices || [])
    .filter((inv) => inv && typeof inv === 'object')
    .map((inv) => ({
      ...inv,
      id: String(inv.id || '').trim() || generateInvoiceId(),
      createdAt: inv.createdAt || now,
      updatedAt: inv.updatedAt || now,
    }));
  let added = 0;
  records.forEach((r) => {
    if (!invoiceCache.has(r.id)) added += 1;
    invoiceCache.set(r.id, r);
  });
  totalInvoicesCount = Math.max(totalInvoicesCount + added, invoiceCache.size);
  try {
    const db = await openDatabase();
    const tx = db.transaction('invoices', 'readwrite');
    const store = tx.objectStore('invoices');
    records.forEach((r) => store.put(r));
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('تم إلغاء عملية الحفظ'));
    });
  } catch (err) {
    const fallbackOk = persistFallback();
    emit();
    const failure = new Error(
      fallbackOk
        ? 'تعذر الحفظ في قاعدة البيانات الرئيسية، لكن حُفظت نسخة في التخزين الاحتياطي المحلي.'
        : 'تعذر حفظ الفواتير في قاعدة البيانات والتخزين الاحتياطي.'
    );
    failure.code = fallbackOk ? 'SAVE_FALLBACK_ONLY' : 'SAVE_FAILED';
    failure.cause = err;
    throw failure;
  }
  emit();
  return records;
}

export async function deleteInvoice(id) {
  const existed = invoiceCache.delete(id);
  if (existed) totalInvoicesCount = Math.max(0, totalInvoicesCount - 1);
  let failure = null;
  try {
    const db = await openDatabase();
    const tx = db.transaction('invoices', 'readwrite');
    tx.objectStore('invoices').delete(id);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('تم إلغاء عملية الحذف'));
    });
  } catch (err) {
    failure = err;
  }
  // Always remove from the fallback too, so a deleted invoice cannot
  // resurrect on the next startup merge — even if IndexedDB failed.
  removeFromFallback(id);
  emit();
  if (failure) {
    const err = new Error('تعذر حذف الفاتورة من قاعدة البيانات الرئيسية. أعد المحاولة.');
    err.code = 'DELETE_FAILED';
    err.cause = failure;
    throw err;
  }
}

export async function clearAllInvoices() {
  invoiceCache.clear();
  totalInvoicesCount = 0;
  allInvoicesLoaded = true;
  archivePartial = false;
  archiveLoadError = null;
  let failure = null;
  try {
    const db = await openDatabase();
    const tx = db.transaction('invoices', 'readwrite');
    tx.objectStore('invoices').clear();
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('تم إلغاء عملية المسح'));
    });
  } catch (err) {
    failure = err;
  }
  // Clear the fallback invoice list explicitly so cleared invoices cannot
  // resurrect via the startup merge (other fallback stores are untouched).
  writeFallbackInvoices([]);
  emit();
  if (failure) {
    const err = new Error('تعذر مسح الفواتير من قاعدة البيانات الرئيسية. أعد المحاولة.');
    err.code = 'CLEAR_FAILED';
    err.cause = failure;
    throw err;
  }
}

export function getSupplierNames() {
  const set = new Set();
  for (const inv of invoiceCache.values()) {
    if (inv.supplierName) set.add(inv.supplierName.trim());
  }
  for (const sup of settingsCache.customSuppliers || []) {
    if (sup?.name) set.add(sup.name.trim());
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'ar'));
}

export function getCustomSuppliers() {
  return Array.isArray(settingsCache.customSuppliers) ? [...settingsCache.customSuppliers] : [];
}

export async function addCustomSupplier({ name, phone = '', notes = '' }) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('يرجى إدخال اسم المورد');
  const existing = getCustomSuppliers();
  const norm = cleanName.toLowerCase().replace(/\s+/g, ' ');
  const found = existing.find((s) => String(s?.name || '').trim().toLowerCase().replace(/\s+/g, ' ') === norm);
  if (found) {
    const updated = existing.map((s) =>
      s === found ? { ...s, name: cleanName, phone: String(phone || s.phone || '').trim(), notes: String(notes || s.notes || '').trim() } : s
    );
    await updateSettings({ customSuppliers: updated });
    return updated.find((s) => s.name === cleanName);
  }
  const entry = {
    id: `sup_${Date.now().toString(36)}`,
    name: cleanName,
    phone: String(phone || '').trim(),
    notes: String(notes || '').trim(),
    createdAt: Date.now(),
  };
  await updateSettings({ customSuppliers: [entry, ...existing] });
  return entry;
}

export async function markInvoiceAlertsResolved(invoiceId, resolved = true) {
  const inv = invoiceCache.get(invoiceId);
  if (!inv) return null;
  const updated = {
    ...inv,
    alertsResolved: Boolean(resolved),
    resolvedAt: resolved ? new Date().toISOString() : null,
  };
  return saveInvoice(updated);
}

export async function markSupplierAlertsResolved(supplierKey, normalizeFn, resolved = true) {
  const matching = [];
  for (const inv of invoiceCache.values()) {
    const key = normalizeFn(inv.supplierName || 'مورد غير محدد');
    if (key === supplierKey) {
      matching.push({
        ...inv,
        alertsResolved: Boolean(resolved),
        resolvedAt: resolved ? new Date().toISOString() : null,
      });
    }
  }
  if (matching.length === 0) return 0;
  await saveInvoicesBulk(matching);
  return matching.length;
}

export function getCustomUnits() {
  return Array.isArray(settingsCache.customUnits) ? [...settingsCache.customUnits] : [];
}

export async function addCustomUnit(unitName) {
  const clean = String(unitName || '').trim();
  if (!clean) throw new Error('يرجى إدخال اسم الوحدة');
  const existing = getCustomUnits();
  const norm = clean.toLowerCase().replace(/\s+/g, ' ');
  if (existing.some((u) => String(u).trim().toLowerCase().replace(/\s+/g, ' ') === norm)) {
    return clean;
  }
  await updateSettings({ customUnits: [...existing, clean] });
  return clean;
}

export async function getStorageStats() {
  let usageBytes = 0;
  let quotaBytes = 0;
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      usageBytes = est.usage || 0;
      quotaBytes = est.quota || 0;
    }
  } catch {
    // ignore
  }
  const approxJsonBytes = new Blob([JSON.stringify(Array.from(invoiceCache.values()))]).size;
  return {
    count: invoiceCache.size,
    salesCount: salesCache.size,
    approxJsonBytes,
    usageBytes: Math.max(usageBytes, approxJsonBytes),
    quotaBytes,
  };
}

// ============================================================================
// Quick Cashier («الكاشير السريع») — Strictly separate local IndexedDB stores
// ============================================================================

export function getSalesSync() {
  return Array.from(salesCache.values()).sort((a, b) => {
    const dateDiff = String(b.date || '').localeCompare(String(a.date || ''));
    if (dateDiff !== 0) return dateDiff;
    const seqDiff = (Number(b.seq) || 0) - (Number(a.seq) || 0);
    if (seqDiff !== 0) return seqDiff;
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });
}

export function getSalesByDateSync(isoDate) {
  const target = String(isoDate || '').slice(0, 10);
  if (!target) return getSalesSync();
  return getSalesSync().filter((s) => String(s.date || '').slice(0, 10) === target);
}

export function getSaleSync(id) {
  return salesCache.get(id) || null;
}

export function getCurrentMaxSaleSeq() {
  let maxSeq = Number(settingsCache.lastSaleSeq) || 0;
  for (const s of salesCache.values()) {
    const seq = Number(s.seq) || 0;
    if (seq > maxSeq) maxSeq = seq;
    const parsedNum = parseInt(String(s.invoiceNumber || '').replace(/\D+/g, ''), 10);
    if (Number.isFinite(parsedNum) && parsedNum > maxSeq && parsedNum < 1000000) {
      maxSeq = parsedNum;
    }
  }
  return maxSeq;
}

export async function getNextSaleNumber() {
  const nextSeq = getCurrentMaxSaleSeq() + 1;
  await updateSettings({ lastSaleSeq: nextSeq });
  return { seq: nextSeq, invoiceNumber: String(nextSeq).padStart(4, '0') };
}

export async function saveSale(sale) {
  const now = Date.now();
  const record = {
    ...sale,
    seq: Number(sale.seq) || getCurrentMaxSaleSeq() + 1,
    invoiceNumber:
      String(sale.invoiceNumber || '').trim() ||
      String(Number(sale.seq) || getCurrentMaxSaleSeq() + 1).padStart(4, '0'),
    createdAt: sale.createdAt || now,
    updatedAt: now,
  };
  salesCache.set(record.id, record);
  const seqVal = Math.max(Number(settingsCache.lastSaleSeq) || 0, Number(record.seq) || 0);
  settingsCache = { ...settingsCache, lastSaleSeq: seqVal };

  try {
    const db = await openDatabase();
    const tx = db.transaction(['sales', 'settings'], 'readwrite');
    tx.objectStore('sales').put(record);
    tx.objectStore('settings').put({ key: 'lastSaleSeq', value: seqVal });
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    persistFallback();
  }
  emit();
  return record;
}

export async function deleteSale(id) {
  salesCache.delete(id);
  try {
    const db = await openDatabase();
    const tx = db.transaction('sales', 'readwrite');
    tx.objectStore('sales').delete(id);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    persistFallback();
  }
  emit();
}

export function getSalePriceSync(name, unit) {
  const cleanName = String(name || '').trim();
  if (!cleanName) return null;
  const key = salePriceKey(cleanName, unit || 'حبة');
  return salePricesCache.get(key) || null;
}

/**
 * Finds the most recent saved sale price matching BOTH (itemName + unit) exactly.
 * Checks both `salePrices` store and saved `sales` invoices so prices from past
 * invoices (including previous free-entry sales) are also found.
 * Returns null if either name or unit is empty, or if no saved price > 0 exists.
 */
export function getLatestSavedSalePriceSync(name, unit) {
  const cleanName = String(name || '').trim();
  const cleanUnit = String(unit || '').trim();
  if (!cleanName || !cleanUnit) return null;

  const normName = normalizeArabic(cleanName);
  const canonUnit = normalizeUnit(cleanUnit);
  if (!normName || !canonUnit) return null;

  let best = null;
  const sp = salePricesCache.get(`${normName}__${canonUnit}`);
  if (sp && Number(sp.price) > 0) {
    best = {
      name: sp.name || cleanName,
      unit: sp.unit || cleanUnit,
      canonicalUnit: canonUnit,
      price: Number(sp.price),
      updatedAt: Number(sp.updatedAt) || 0,
      source: 'salePrices',
    };
  }

  // getSalesSync() is sorted newest-first (date desc, seq desc, updatedAt desc)
  const allSales = getSalesSync();
  for (const sale of allSales) {
    const items = Array.isArray(sale?.items) ? sale.items : [];
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      const itPrice = Number(it?.unitPrice);
      if (!Number.isFinite(itPrice) || itPrice <= 0) continue;
      if (
        normalizeArabic(it?.name || '') === normName &&
        normalizeUnit(it?.unit || '') === canonUnit
      ) {
        const saleTs = Number(sale.updatedAt || sale.createdAt) || 0;
        if (!best || saleTs > best.updatedAt) {
          best = {
            name: String(it.name || cleanName).trim(),
            unit: String(it.unit || cleanUnit).trim(),
            canonicalUnit: canonUnit,
            price: itPrice,
            updatedAt: saleTs,
            source: 'sales',
          };
        }
        // First match in sorted sales is the latest sale invoice match
        return best;
      }
    }
  }

  return best;
}

export function getAllSalePricesSync() {
  return Array.from(salePricesCache.values()).sort(
    (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)
  );
}

export async function saveSalePrice(name, unit, price) {
  const cleanName = String(name || '').trim();
  const numPrice = Number(price);
  if (!cleanName || !Number.isFinite(numPrice) || numPrice <= 0) return null;
  const cleanUnit = String(unit || 'حبة').trim() || 'حبة';
  const key = salePriceKey(cleanName, cleanUnit);
  const existing = salePricesCache.get(key);
  if (existing && Math.abs(Number(existing.price) - numPrice) < 1e-6) {
    return existing;
  }
  const entry = {
    key,
    name: cleanName,
    unit: cleanUnit,
    canonicalUnit: normalizeUnit(cleanUnit),
    price: numPrice,
    updatedAt: Date.now(),
  };
  salePricesCache.set(entry.key, entry);
  try {
    const db = await openDatabase();
    const tx = db.transaction('salePrices', 'readwrite');
    tx.objectStore('salePrices').put(entry);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    persistFallback();
  }
  return entry;
}

export async function saveSalePricesBulk(entries = []) {
  const now = Date.now();
  const dedupMap = new Map();
  for (const it of entries) {
    const cleanName = String(it?.name || '').trim();
    const numPrice = Number(it?.price);
    if (!cleanName || !Number.isFinite(numPrice) || numPrice <= 0) continue;
    const cleanUnit = String(it?.unit || 'حبة').trim() || 'حبة';
    const key = salePriceKey(cleanName, cleanUnit);
    dedupMap.set(key, {
      key,
      name: cleanName,
      unit: cleanUnit,
      canonicalUnit: normalizeUnit(cleanUnit),
      price: numPrice,
      updatedAt: now,
    });
  }

  const records = [];
  for (const rec of dedupMap.values()) {
    const existing = salePricesCache.get(rec.key);
    if (existing && Math.abs(Number(existing.price) - rec.price) < 1e-6) {
      continue;
    }
    salePricesCache.set(rec.key, rec);
    records.push(rec);
  }
  if (!records.length) return [];
  try {
    const db = await openDatabase();
    const tx = db.transaction('salePrices', 'readwrite');
    const store = tx.objectStore('salePrices');
    records.forEach((r) => store.put(r));
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    persistFallback();
  }
  return records;
}

export async function deleteSalePrice(name, unit) {
  const cleanName = String(name || '').trim();
  if (!cleanName) return;
  const key = salePriceKey(cleanName, unit || 'حبة');
  salePricesCache.delete(key);
  try {
    const db = await openDatabase();
    const tx = db.transaction('salePrices', 'readwrite');
    tx.objectStore('salePrices').delete(key);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    persistFallback();
  }
  emit();
}

export function getCustomItemsSync() {
  return Array.from(customItemsCache.values()).sort(
    (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)
  );
}

export function getCustomItemSync(nameOrKey) {
  const raw = String(nameOrKey || '').trim();
  if (!raw) return null;
  return customItemsCache.get(raw) || customItemsCache.get(customItemKey(raw)) || null;
}

function mergeCustomItemRecord(prev, input, now) {
  const cleanName = String(input?.name || prev?.name || '').trim();
  const key = customItemKey(cleanName);
  if (!cleanName || !key) return null;

  const cleanUnit = String(input?.unit || input?.defaultUnit || prev?.defaultUnit || 'حبة').trim() || 'حبة';
  const replaceDefaultUnit = Boolean(input?.replaceDefaultUnit);
  const replaceExtraUnits = Boolean(input?.replaceExtraUnits);
  const baseDefault = replaceDefaultUnit ? cleanUnit : (prev?.defaultUnit || cleanUnit);
  const extraUnits = replaceExtraUnits
    ? []
    : (Array.isArray(prev?.extraUnits) ? [...prev.extraUnits] : []);
  const addExtraUnit = (u) => {
    const clean = String(u || '').trim();
    if (!clean) return;
    const norm = normalizeUnit(clean);
    if (normalizeUnit(baseDefault) === norm) return;
    if (!extraUnits.some((x) => normalizeUnit(x) === norm)) {
      extraUnits.push(clean);
    }
  };
  if (replaceDefaultUnit && !replaceExtraUnits && prev?.defaultUnit) addExtraUnit(prev.defaultUnit);
  if (!replaceExtraUnits) addExtraUnit(cleanUnit);
  if (Array.isArray(input?.extraUnits)) {
    input.extraUnits.forEach(addExtraUnit);
  }

  const nextBarcode =
    input?.barcode !== undefined
      ? String(input.barcode || '').trim()
      : String(prev?.barcode || '').trim();
  const nextCategory =
    input?.category !== undefined
      ? String(input.category || '').trim()
      : String(prev?.category || '').trim();
  const nextCurrency =
    input?.purchaseCurrency !== undefined || input?.currency !== undefined
      ? String(input.purchaseCurrency || input.currency || 'YER').trim() || 'YER'
      : String(prev?.purchaseCurrency || 'YER').trim() || 'YER';

  let nextPurchasePrice = Number(prev?.purchasePrice) > 0 ? Number(prev.purchasePrice) : 0;
  if (input?.purchasePrice !== undefined) {
    const p = Number(input.purchasePrice);
    if (Number.isFinite(p) && p > 0) {
      nextPurchasePrice = p;
    } else if (input?.clearPurchasePrice || input?.purchasePrice === null || input?.purchasePrice === 0 || input?.purchasePrice === '') {
      if (input?.clearPurchasePrice || input?.replaceMeta) nextPurchasePrice = 0;
    }
  }

  const nextSource = input?.source || prev?.source || 'manual';

  const rec = {
    key,
    name: replaceDefaultUnit || input?.replaceName ? cleanName : (prev?.name || cleanName),
    defaultUnit: baseDefault,
    ...(extraUnits.length ? { extraUnits } : {}),
    ...(nextBarcode ? { barcode: nextBarcode } : {}),
    ...(nextPurchasePrice > 0 ? { purchasePrice: nextPurchasePrice, purchaseCurrency: nextCurrency } : {}),
    ...(nextCategory ? { category: nextCategory } : {}),
    ...(nextSource ? { source: nextSource } : {}),
    updatedAt: now,
  };
  return rec;
}

export async function addCustomItem(name, defaultUnit = 'حبة', meta = {}) {
  const cleanName = String(name || '').trim();
  if (!cleanName) return null;
  const key = customItemKey(cleanName);
  if (!key) return null;
  const prev = customItemsCache.get(key);
  const entry = mergeCustomItemRecord(prev, { ...meta, name: cleanName, defaultUnit }, Date.now());
  if (!entry) return null;
  customItemsCache.set(key, entry);
  try {
    const db = await openDatabase();
    const tx = db.transaction('customItems', 'readwrite');
    tx.objectStore('customItems').put(entry);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    persistFallback();
  }
  emit();
  return entry;
}

export async function addCustomItemsBulk(items = [], { emitEvent = false } = {}) {
  const now = Date.now();
  const recordsByKey = new Map();
  for (const it of items) {
    const cleanName = String(it?.name || '').trim();
    const key = customItemKey(cleanName);
    if (!cleanName || !key) continue;
    const prev = recordsByKey.get(key) || customItemsCache.get(key);
    const rec = mergeCustomItemRecord(prev, it, now);
    if (!rec) continue;
    recordsByKey.set(key, rec);
    customItemsCache.set(key, rec);
  }
  const records = Array.from(recordsByKey.values());
  if (!records.length) return [];
  try {
    const db = await openDatabase();
    const tx = db.transaction('customItems', 'readwrite');
    const store = tx.objectStore('customItems');
    records.forEach((r) => store.put(r));
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    persistFallback();
  }
  if (emitEvent) emit();
  return records;
}

export async function deleteCustomItem(nameOrKey) {
  const raw = String(nameOrKey || '').trim();
  if (!raw) return;
  const key = customItemsCache.has(raw) ? raw : customItemKey(raw);
  if (!key) return;
  customItemsCache.delete(key);
  try {
    const db = await openDatabase();
    const tx = db.transaction('customItems', 'readwrite');
    tx.objectStore('customItems').delete(key);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    persistFallback();
  }
  emit();
}

export async function clearAllCatalogItems({
  includeSalePrices = true,
  includeItemPacks = true,
} = {}) {
  const counts = {
    customItems: customItemsCache.size,
    salePrices: includeSalePrices ? salePricesCache.size : 0,
    itemPacks: includeItemPacks ? itemPacksCache.size : 0,
  };
  customItemsCache.clear();
  if (includeSalePrices) salePricesCache.clear();
  if (includeItemPacks) itemPacksCache.clear();

  try {
    const db = await openDatabase();
    const targetStores = ['customItems'];
    if (includeSalePrices) targetStores.push('salePrices');
    if (includeItemPacks) targetStores.push('itemPacks');
    const presentStores = targetStores.filter((name) => db.objectStoreNames.contains(name));
    if (presentStores.length) {
      const tx = db.transaction(presentStores, 'readwrite');
      for (const name of presentStores) {
        tx.objectStore(name).clear();
      }
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('تعذر مسح قائمة الأصناف'));
      });
    } else {
      persistFallback();
    }
  } catch {
    persistFallback();
  }
  emit();
  return counts;
}

// ============================================================================
// Self-Learning Pack Memory («حاسبة الوحدة الصغرى ذاتية التعلّم»)
// ============================================================================

export function getItemPackSync(name) {
  const key = itemPackKey(name);
  if (!key) return null;
  return itemPacksCache.get(key) || null;
}

export function getAllItemPacksSync() {
  return Array.from(itemPacksCache.values()).sort(
    (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)
  );
}

export async function saveItemPack(
  name,
  packSize,
  subUnit = 'حبة',
  { parentUnit = '', source = 'manual' } = {}
) {
  const cleanName = String(name || '').trim();
  const numPack = Math.round(Number(packSize));
  if (!cleanName || !Number.isFinite(numPack) || numPack <= 0) return null;
  const key = itemPackKey(cleanName);
  if (!key) return null;
  const prev = itemPacksCache.get(key);
  const entry = {
    key,
    name: cleanName || prev?.name || '',
    packSize: numPack,
    subUnit: String(subUnit || prev?.subUnit || 'حبة').trim() || 'حبة',
    parentUnit: String(parentUnit || prev?.parentUnit || '').trim(),
    source: source || 'manual',
    updatedAt: Date.now(),
  };
  itemPacksCache.set(key, entry);
  try {
    const db = await openDatabase();
    if (db.objectStoreNames.contains('itemPacks')) {
      const tx = db.transaction('itemPacks', 'readwrite');
      tx.objectStore('itemPacks').put(entry);
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } else {
      persistFallback();
    }
  } catch {
    persistFallback();
  }
  emit();
  return entry;
}

export async function saveItemPacksBulk(entries = [], { preserveManual = true } = {}) {
  const now = Date.now();
  const records = [];
  for (const it of entries) {
    const cleanName = String(it?.name || '').trim();
    const numPack = Math.round(Number(it?.packSize));
    if (!cleanName || !Number.isFinite(numPack) || numPack <= 0) continue;
    const key = itemPackKey(cleanName);
    if (!key) continue;
    const prev = itemPacksCache.get(key);
    const incomingSource = it?.source || 'extracted';
    if (
      preserveManual &&
      incomingSource === 'extracted' &&
      prev &&
      (prev.source === 'manual' || prev.source === 'user' || prev.source === 'chat')
    ) {
      continue;
    }
    const entry = {
      key,
      name: cleanName || prev?.name || '',
      packSize: numPack,
      subUnit: String(it?.subUnit || prev?.subUnit || 'حبة').trim() || 'حبة',
      parentUnit: String(it?.parentUnit || prev?.parentUnit || '').trim(),
      source: incomingSource,
      updatedAt: now,
    };
    itemPacksCache.set(key, entry);
    records.push(entry);
  }
  if (!records.length) return [];
  try {
    const db = await openDatabase();
    if (db.objectStoreNames.contains('itemPacks')) {
      const tx = db.transaction('itemPacks', 'readwrite');
      const store = tx.objectStore('itemPacks');
      records.forEach((r) => store.put(r));
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } else {
      persistFallback();
    }
  } catch {
    persistFallback();
  }
  emit();
  return records;
}

export async function deleteItemPack(name) {
  const key = itemPackKey(name);
  if (!key) return;
  itemPacksCache.delete(key);
  try {
    const db = await openDatabase();
    if (db.objectStoreNames.contains('itemPacks')) {
      const tx = db.transaction('itemPacks', 'readwrite');
      tx.objectStore('itemPacks').delete(key);
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } else {
      persistFallback();
    }
  } catch {
    persistFallback();
  }
  emit();
}

// ============================================================================
// Full Backup & Restore — Atomic export / replace across all 6 IndexedDB stores
// ============================================================================

const ALL_STORE_NAMES = ['invoices', 'settings', 'sales', 'salePrices', 'customItems', 'itemPacks'];

export async function exportAllIndexedDBData() {
  await loadAllInvoicesBackground();
  try {
    const db = await openDatabase();
    const dynamicStores = Array.from(db.objectStoreNames || []);
    const presentStores = Array.from(new Set([...ALL_STORE_NAMES.filter((n) => dynamicStores.includes(n)), ...dynamicStores]));
    const tx = db.transaction(presentStores, 'readonly');
    const entries = await Promise.all(
      presentStores.map(async (name) => [name, (await txRequest(tx.objectStore(name).getAll())) || []])
    );
    const out = {
      invoices: [],
      settings: [],
      sales: [],
      salePrices: [],
      customItems: [],
      itemPacks: [],
    };
    for (const [name, rows] of entries) {
      out[name] = rows;
    }
    return out;
  } catch {
    return {
      invoices: Array.from(invoiceCache.values()),
      settings: Object.entries(settingsCache).map(([key, value]) => ({ key, value })),
      sales: Array.from(salesCache.values()),
      salePrices: Array.from(salePricesCache.values()),
      customItems: Array.from(customItemsCache.values()),
      itemPacks: Array.from(itemPacksCache.values()),
    };
  }
}

export async function replaceAllIndexedDBData(dump = {}) {
  const safeDump = {
    invoices: Array.isArray(dump.invoices) ? dump.invoices.filter((r) => r && r.id) : [],
    settings: Array.isArray(dump.settings) ? dump.settings.filter((r) => r && r.key) : [],
    sales: Array.isArray(dump.sales) ? dump.sales.filter((r) => r && r.id) : [],
    salePrices: Array.isArray(dump.salePrices) ? dump.salePrices.filter((r) => r && r.key) : [],
    customItems: Array.isArray(dump.customItems) ? dump.customItems.filter((r) => r && r.key) : [],
    itemPacks: Array.isArray(dump.itemPacks) ? dump.itemPacks.filter((r) => r && r.key) : [],
  };

  // Unknown extra tables in a backup are IGNORED, never restored: only the
  // six known stores above may be written by a restore.

  // Update in-memory caches first (keep backup snapshot in case transaction fails!)
  const prevInvoices = new Map(invoiceCache);
  const prevSales = new Map(salesCache);
  const prevSalePrices = new Map(salePricesCache);
  const prevCustomItems = new Map(customItemsCache);
  const prevItemPacks = new Map(itemPacksCache);
  const prevSettings = { ...settingsCache };
  const prevTotalCount = totalInvoicesCount;
  const prevLoaded = allInvoicesLoaded;

  invoiceCache.clear();
  for (const inv of safeDump.invoices) invoiceCache.set(inv.id, inv);
  totalInvoicesCount = invoiceCache.size;
  allInvoicesLoaded = true;

  salesCache.clear();
  for (const sale of safeDump.sales) salesCache.set(sale.id, sale);

  salePricesCache.clear();
  for (const sp of safeDump.salePrices) salePricesCache.set(sp.key, sp);

  customItemsCache.clear();
  for (const ci of safeDump.customItems) customItemsCache.set(ci.key, ci);

  itemPacksCache.clear();
  for (const pk of safeDump.itemPacks) itemPacksCache.set(pk.key, pk);

  settingsCache = { ...DEFAULT_SETTINGS };
  for (const row of safeDump.settings) settingsCache[row.key] = row.value;

  try {
    const db = await openDatabase();
    const dynamicStores = Array.from(db.objectStoreNames || []);
    const presentStores = dynamicStores.filter((n) => Array.isArray(safeDump[n]));
    if (presentStores.length > 0) {
      const tx = db.transaction(presentStores, 'readwrite');
      for (const name of presentStores) {
        const store = tx.objectStore(name);
        store.clear();
        for (const row of safeDump[name]) {
          store.put(row);
        }
      }
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('تم إلغاء عملية الاستعادة في IndexedDB'));
      });
    } else {
      persistFallback({ replaceInvoices: true });
    }
  } catch (err) {
    // Only use localStorage fallback when IndexedDB itself is unavailable; roll back on real tx abort/error!
    if (err?.message && err.message.includes('IndexedDB غير مدعوم')) {
      persistFallback({ replaceInvoices: true });
    } else if (typeof window === 'undefined' || !('indexedDB' in window)) {
      persistFallback({ replaceInvoices: true });
    } else {
      invoiceCache.clear();
      for (const [k, v] of prevInvoices) invoiceCache.set(k, v);
      salesCache.clear();
      for (const [k, v] of prevSales) salesCache.set(k, v);
      salePricesCache.clear();
      for (const [k, v] of prevSalePrices) salePricesCache.set(k, v);
      customItemsCache.clear();
      for (const [k, v] of prevCustomItems) customItemsCache.set(k, v);
      itemPacksCache.clear();
      for (const [k, v] of prevItemPacks) itemPacksCache.set(k, v);
      settingsCache = prevSettings;
      totalInvoicesCount = prevTotalCount;
      allInvoicesLoaded = prevLoaded;
      throw err;
    }
  }

  writeFallbackInvoices(safeDump.invoices);
  emit();
  return {
    invoices: safeDump.invoices.length,
    settings: safeDump.settings.length,
    sales: safeDump.sales.length,
    salePrices: safeDump.salePrices.length,
    customItems: safeDump.customItems.length,
    itemPacks: safeDump.itemPacks.length,
  };
}


// ============================================================================
// Pre-restore safety snapshots — a DEDICATED IndexedDB database, separate
// from the app database, so replaceAllIndexedDBData() can never wipe the
// snapshot taken immediately before a restore, and a browser download that
// the user may have cancelled is not the only copy on the web.
// ============================================================================
const SAFETY_DB_NAME = 'purchase_invoice_auditor_safety';
const SAFETY_STORE = 'snapshots';
export const SAFETY_SNAPSHOT_KEEP_COUNT = 5;

function openSafetyDatabase() {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !('indexedDB' in window)) {
      reject(new Error('IndexedDB غير مدعوم في هذا المتصفح'));
      return;
    }
    let req;
    try {
      req = indexedDB.open(SAFETY_DB_NAME, 1);
    } catch (err) {
      reject(err);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SAFETY_STORE)) {
        db.createObjectStore(SAFETY_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('تعذر فتح قاعدة نسخ الأمان'));
    req.onblocked = () => reject(new Error('قاعدة نسخ الأمان محجوبة بواسطة تبويب آخر'));
  });
}

/**
 * Stores one pre-restore safety snapshot ({ id, createdAtISO, json }) and
 * prunes to the newest SAFETY_SNAPSHOT_KEEP_COUNT. Throws on failure so the
 * caller can abort the restore instead of proceeding without a way back.
 */
export async function saveSafetySnapshotToIdb({ id, createdAtISO, json }) {
  const db = await openSafetyDatabase();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(SAFETY_STORE, 'readwrite');
      tx.objectStore(SAFETY_STORE).put({ id, createdAtISO, json: String(json || '') });
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error('تعذر حفظ نسخة الأمان'));
      tx.onabort = () => reject(tx.error || new Error('تعذر حفظ نسخة الأمان'));
    });
    // Prune older snapshots (best-effort; a prune failure must not fail
    // the snapshot that was just stored).
    try {
      const all = await new Promise((resolve, reject) => {
        const req = db.transaction(SAFETY_STORE, 'readonly').objectStore(SAFETY_STORE).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
      const sorted = [...all].sort((a, b) => String(b.createdAtISO).localeCompare(String(a.createdAtISO)));
      const stale = sorted.slice(SAFETY_SNAPSHOT_KEEP_COUNT);
      if (stale.length) {
        await new Promise((resolve, reject) => {
          const tx = db.transaction(SAFETY_STORE, 'readwrite');
          const store = tx.objectStore(SAFETY_STORE);
          for (const row of stale) store.delete(row.id);
          tx.oncomplete = resolve;
          tx.onerror = () => reject(tx.error);
        });
      }
    } catch {
      /* keep the snapshot; pruning is housekeeping only */
    }
    return { ok: true, id };
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

/** Latest stored safety snapshot, or null. */
export async function getLatestSafetySnapshotFromIdb() {
  const db = await openSafetyDatabase();
  try {
    const all = await new Promise((resolve, reject) => {
      const req = db.transaction(SAFETY_STORE, 'readonly').objectStore(SAFETY_STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    if (!all.length) return null;
    return [...all].sort((a, b) => String(b.createdAtISO).localeCompare(String(a.createdAtISO)))[0];
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}
