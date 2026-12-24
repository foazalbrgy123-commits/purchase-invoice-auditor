// Ultra-fast Local Storage Engine: IndexedDB + In-Memory Reactive Cache
// Sub-millisecond reads with durable offline persistence on Android Chrome.

const DB_NAME = 'purchase_invoice_auditor_db';
const DB_VERSION = 1;

export const DEFAULT_SETTINGS = {
  storeName: 'مؤسسة النور التجارية',
  defaultCurrency: 'YER',
  defaultTaxRate: 0,
  taxInclusive: false,
  roundingTolerance: 5,
  priceSpikeThreshold: 10,
  theme: 'light', // 'light' | 'dark' | 'auto'
  aiMode: 'auto', // 'auto' | 'netlify' | 'direct' | 'local'
  geminiApiKey: '',
  autoUpdate: true,
  seeded: false,
  customSuppliers: [],
  customUnits: [],
};

let dbPromise = null;
const invoiceCache = new Map();
let settingsCache = { ...DEFAULT_SETTINGS };
let initialized = false;
const listeners = new Set();

function openDatabase() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('IndexedDB غير مدعوم في هذا المتصفح'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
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
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('فشل فتح قاعدة البيانات المحلية'));
  });
  return dbPromise;
}

function txRequest(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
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

export async function initDB() {
  if (initialized) return;
  try {
    const db = await openDatabase();
    const tx = db.transaction(['invoices', 'settings'], 'readonly');
    const [rawInvoices, rawSettings] = await Promise.all([
      txRequest(tx.objectStore('invoices').getAll()),
      txRequest(tx.objectStore('settings').getAll()),
    ]);

    invoiceCache.clear();
    for (const inv of rawInvoices || []) {
      invoiceCache.set(inv.id, inv);
    }

    settingsCache = { ...DEFAULT_SETTINGS };
    for (const row of rawSettings || []) {
      if (row && row.key) {
        settingsCache[row.key] = row.value;
      }
    }
  } catch (err) {
    console.warn('IndexedDB unavailable, falling back to localStorage:', err);
    try {
      const saved = JSON.parse(localStorage.getItem('pia_fallback_invoices') || '[]');
      saved.forEach((inv) => invoiceCache.set(inv.id, inv));
      const savedSet = JSON.parse(localStorage.getItem('pia_fallback_settings') || '{}');
      settingsCache = { ...DEFAULT_SETTINGS, ...savedSet };
    } catch {
      // ignore
    }
  }
  initialized = true;
}

function persistFallback() {
  try {
    localStorage.setItem('pia_fallback_invoices', JSON.stringify(Array.from(invoiceCache.values())));
    localStorage.setItem('pia_fallback_settings', JSON.stringify(settingsCache));
  } catch {
    // quota full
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

export async function saveInvoice(invoice) {
  const now = Date.now();
  const record = {
    ...invoice,
    createdAt: invoice.createdAt || now,
    updatedAt: now,
  };
  invoiceCache.set(record.id, record);
  try {
    const db = await openDatabase();
    const tx = db.transaction('invoices', 'readwrite');
    tx.objectStore('invoices').put(record);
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

export async function saveInvoicesBulk(invoices) {
  const now = Date.now();
  const records = invoices.map((inv) => ({
    ...inv,
    createdAt: inv.createdAt || now,
    updatedAt: inv.updatedAt || now,
  }));
  records.forEach((r) => invoiceCache.set(r.id, r));
  try {
    const db = await openDatabase();
    const tx = db.transaction('invoices', 'readwrite');
    const store = tx.objectStore('invoices');
    records.forEach((r) => store.put(r));
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    persistFallback();
  }
  emit();
  return records;
}

export async function deleteInvoice(id) {
  invoiceCache.delete(id);
  try {
    const db = await openDatabase();
    const tx = db.transaction('invoices', 'readwrite');
    tx.objectStore('invoices').delete(id);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    persistFallback();
  }
  emit();
}

export async function clearAllInvoices() {
  invoiceCache.clear();
  try {
    const db = await openDatabase();
    const tx = db.transaction('invoices', 'readwrite');
    tx.objectStore('invoices').clear();
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    persistFallback();
  }
  emit();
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
    approxJsonBytes,
    usageBytes: Math.max(usageBytes, approxJsonBytes),
    quotaBytes,
  };
}
