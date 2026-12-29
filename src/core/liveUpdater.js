// Self-Hosted Live Update (OTA) Engine via @capgo/capacitor-updater
// Uses GitHub Releases ("live-latest") by default (100% free, zero-account, zero CORS issues via Release API),
// or any optional self-hosted Netlify URL (/update-manifest.json).
// Never touches Classic Bluetooth SPP or IndexedDB local data.
import { Capacitor } from '@capacitor/core';
import { CapacitorUpdater } from '@capgo/capacitor-updater';
import { getAppBusyReasons, isAppBusy } from './leaveGuard.js';

export const DEFAULT_GITHUB_RELEASE_API =
  'https://api.github.com/repos/foazalbrgy123-commits/purchase-invoice-auditor/releases/tags/live-latest';
export const DEFAULT_GITHUB_BUNDLE_URL =
  'https://github.com/foazalbrgy123-commits/purchase-invoice-auditor/releases/download/live-latest/bundle.zip';

const CUSTOM_URL_KEY = 'pia_ota_manifest_url';
const CURRENT_VERSION = typeof __APP_VERSION__ !== 'undefined' ? String(__APP_VERSION__) : 'dev';

let state = {
  isNative: false,
  status: 'idle', // 'idle' | 'checking' | 'downloading' | 'applying' | 'up_to_date' | 'update_available' | 'offline' | 'error'
  statusText: 'جاهز للتحقق',
  currentVersion: CURRENT_VERSION,
  activeBundleVersion: CURRENT_VERSION,
  remoteVersion: '',
  progress: 0,
  lastCheckedAt: null,
  error: '',
  hasPendingBundle: false,
  busyReasons: [],
};

let checkInFlight = null;
let pendingBundle = null; // { id, version } حُمّلت وبانتظار لحظة غير مشغولة للتطبيق
let pendingToast = () => {};

function deferredStatusMessage(version, reasons = []) {
  const cleanReasons = reasons.filter(Boolean);
  if (cleanReasons.length) {
    return `التحديث (${version}) جاهز — مؤجل بسبب: ${cleanReasons.join('، ')}`;
  }
  return `التحديث (${version}) جاهز وسيُطبق بعد حفظ عملك الحالي`;
}

// تطبيق حزمة محمّلة سابقاً إذا لم يعد المستخدم مشغولاً بالتحرير/الطباعة.
async function applyPendingBundleIfIdle() {
  if (!pendingBundle || isAppBusy()) return false;
  const bundle = pendingBundle;
  pendingBundle = null;
  state = {
    ...state,
    status: 'applying',
    statusText: 'جاري تطبيق التحديث وإعادة تشغيل الواجهة...',
    progress: 100,
    hasPendingBundle: false,
    busyReasons: [],
  };
  emit();
  pendingToast('اكتمل تحميل التحديث — جاري تطبيقه الآن...', 'ok', 2200);
  await new Promise((r) => setTimeout(r, 400));
  await CapacitorUpdater.set({ id: bundle.id });
  return true;
}

/**
 * Forces immediate application of an already-downloaded OTA bundle,
 * flushing autosaved drafts first via 'pia:before-ota-apply'.
 */
export async function forceApplyPendingLiveUpdate({ onToast = () => {} } = {}) {
  if (!pendingBundle) return { status: 'none' };
  const bundle = pendingBundle;
  pendingBundle = null;
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('pia:before-ota-apply'));
    }
  } catch {
    // ignore event dispatch errors
  }
  state = {
    ...state,
    status: 'applying',
    statusText: 'جاري تطبيق التحديث وإعادة تشغيل الواجهة...',
    progress: 100,
    hasPendingBundle: false,
    busyReasons: [],
  };
  emit();
  onToast('جاري تطبيق التحديث الآن...', 'ok', 2200);
  await new Promise((r) => setTimeout(r, 350));
  await CapacitorUpdater.set({ id: bundle.id });
  return { status: 'applied', version: bundle.version };
}
let readyNotified = false;
let initialized = false;
const listeners = new Set();

function emit() {
  const snap = { ...state };
  for (const fn of listeners) {
    try {
      fn(snap);
    } catch {
      // ignore subscriber errors
    }
  }
}

export function subscribeLiveUpdater(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getLiveUpdaterState() {
  return { ...state, isNative: isNativeOtaSupported() };
}

export function isNativeOtaSupported() {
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

/**
 * Validates a custom OTA manifest URL. HTTPS only: an http:// (or any
 * other scheme) update server could be spoofed on the network and push a
 * malicious bundle, so it is rejected outright. Empty means "use the
 * default GitHub Releases server". Returns { ok, url, error }.
 */
export function validateCustomOtaUrl(rawUrl) {
  const clean = String(rawUrl || '').trim();
  if (!clean) return { ok: true, url: '', error: '' };
  const normalized = clean.endsWith('.json')
    ? clean
    : `${clean.replace(/\/+$/, '')}/update-manifest.json`;
  let parsed;
  try {
    parsed = new URL(normalized);
  } catch {
    return { ok: false, url: '', error: 'رابط خادم التحديثات غير صالح. أدخل رابطاً كاملاً يبدأ بـ https://' };
  }
  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      url: '',
      error: 'رابط خادم التحديثات يجب أن يكون HTTPS فقط لحماية التطبيق من تحديثات مزيفة.',
    };
  }
  return { ok: true, url: normalized, error: '' };
}

export function getCustomOtaUrl() {
  try {
    const stored = localStorage.getItem(CUSTOM_URL_KEY) || '';
    if (!stored) return '';
    // A non-HTTPS URL stored by an older version (or a restored backup
    // from before the allowlist) is ignored and removed, never used.
    const { ok, url } = validateCustomOtaUrl(stored);
    if (!ok) {
      localStorage.removeItem(CUSTOM_URL_KEY);
      return '';
    }
    return url;
  } catch {
    return '';
  }
}

/** Saves a validated custom OTA URL; returns '' when cleared or rejected. */
export function setCustomOtaUrl(rawUrl) {
  const { ok, url } = validateCustomOtaUrl(rawUrl);
  if (!ok) return '';
  try {
    if (!url) {
      localStorage.removeItem(CUSTOM_URL_KEY);
      return '';
    }
    localStorage.setItem(CUSTOM_URL_KEY, url);
    return url;
  } catch {
    return '';
  }
}

/** Clears the custom OTA URL, back to the default GitHub Releases server. */
export function resetCustomOtaUrl() {
  return setCustomOtaUrl('');
}

/**
 * Compares version strings:
 * - Supports 14-digit build timestamps (e.g. "20261226183500" > "20261226162500")
 * - Supports semantic versions (e.g. "1.2.3" > "1.2.0")
 */
export function isRemoteVersionNewer(remoteVersion, localVersion) {
  const r = String(remoteVersion || '').trim();
  const l = String(localVersion || '').trim();
  if (!r || r === l) return false;
  if (!l || l === 'dev' || l === 'builtin') return true;

  const isLegacyTs = (v) => /^\d{12,}$/.test(v);
  const isSemver = (v) => /^v?\d+\.\d+(?:\.\d+)?/i.test(v);

  // Legacy 14-digit timestamp -> new semver (e.g. 20261226183358 -> 1.1.0)
  if (isLegacyTs(l) && isSemver(r)) {
    return true;
  }
  if (isSemver(l) && isLegacyTs(r)) {
    return false;
  }

  // Timestamp numeric comparison (YYYYMMDDHHMMSS)
  if (isLegacyTs(r) && isLegacyTs(l)) {
    return r > l;
  }

  // Semver comparison
  const rParts = r.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const lParts = l.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(rParts.length, lParts.length);
  for (let i = 0; i < len; i++) {
    const rv = rParts[i] || 0;
    const lv = lParts[i] || 0;
    if (rv !== lv) return rv > lv;
  }
  return r !== l;
}

/**
 * MUST be called immediately on app startup inside native Android APK
 * so @capgo/capacitor-updater confirms the current bundle booted cleanly and never rolls back.
 */
export async function notifyNativeAppReady() {
  if (readyNotified || !isNativeOtaSupported()) return false;
  readyNotified = true;
  state.isNative = true;
  try {
    await CapacitorUpdater.notifyAppReady();
    try {
      const cur = await CapacitorUpdater.current();
      const activeVer = cur?.bundle?.version;
      if (activeVer && activeVer !== 'builtin') {
        state.activeBundleVersion = String(activeVer);
      }
    } catch {
      // keep bundled build version
    }
    emit();
    return true;
  } catch (err) {
    console.warn('CapacitorUpdater.notifyAppReady warning:', err);
    return false;
  }
}

async function fetchJsonWithTimeout(url, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      cache: 'no-store',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function normalizeSha256(raw) {
  const clean = String(raw || '').trim().toLowerCase().replace(/^sha256:/, '');
  return /^[0-9a-f]{64}$/.test(clean) ? clean : '';
}

/**
 * Fetches remote update manifest from custom Netlify URL (if configured)
 * or public GitHub Releases ("live-latest") API (zero CORS issues, free forever).
 */
export async function fetchRemoteUpdateManifest() {
  const customUrl = getCustomOtaUrl();
  const ts = Date.now();

  if (customUrl) {
    const sep = customUrl.includes('?') ? '&' : '?';
    const data = await fetchJsonWithTimeout(`${customUrl}${sep}ts=${ts}`);
    if (!data?.version || !data?.url) {
      throw new Error('ملف update-manifest.json غير مكتمل (ينقصه version أو url).');
    }
    const sha256 = normalizeSha256(data.sha256 || data.checksum);
    if (!sha256) {
      throw new Error('ملف update-manifest.json ينقصه بصمة التحقق sha256 المطلوبة.');
    }
    if (!/^https:\/\//i.test(String(data.url))) {
      throw new Error('رابط حزمة التحديث في ملف update-manifest.json يجب أن يكون HTTPS فقط.');
    }
    return {
      version: String(data.version),
      url: String(data.url),
      sha256,
      builtAt: data.builtAt || '',
      notes: data.notes || '',
      source: 'custom',
    };
  }

  // Default: public GitHub Release "live-latest" metadata (body contains update-manifest.json)
  const release = await fetchJsonWithTimeout(`${DEFAULT_GITHUB_RELEASE_API}?ts=${ts}`);
  let manifest = null;
  if (typeof release?.body === 'string' && release.body.trim().startsWith('{')) {
    try {
      manifest = JSON.parse(release.body);
    } catch {
      manifest = null;
    }
  }

  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const bundleAsset = assets.find((a) => a?.name === 'bundle.zip');
  const downloadUrl =
    manifest?.url || bundleAsset?.browser_download_url || DEFAULT_GITHUB_BUNDLE_URL;
  const version =
    manifest?.version || String(release?.published_at || '').replace(/[:.TZ-]/g, '').slice(0, 14);
  const sha256 = normalizeSha256(manifest?.sha256 || manifest?.checksum || bundleAsset?.digest);

  if (!version) {
    throw new Error('لا يوجد إصدار تحديث منشور بعد على الخادم.');
  }
  if (!/^https:\/\//i.test(String(downloadUrl))) {
    throw new Error('رابط حزمة التحديث يجب أن يكون HTTPS فقط.');
  }
  if (!sha256) {
    throw new Error('حزمة التحديث على GitHub Releases تنقصها بصمة التحقق SHA-256.');
  }

  return {
    version: String(version),
    url: String(downloadUrl),
    sha256,
    builtAt: manifest?.builtAt || release?.published_at || '',
    notes: manifest?.notes || '',
    source: 'github-releases',
  };
}

/**
 * Checks update-manifest.json in the background.
 * When offline, returns immediately with zero delay so offline startup is instantaneous.
 * When running inside Android APK and a newer version exists, downloads bundle.zip and applies it via set().
 */
export async function checkAndApplyLiveUpdate({
  manual = false,
  autoApply = true,
  onToast = () => {},
} = {}) {
  if (!isNativeOtaSupported()) {
    return { status: 'web' };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    state = {
      ...state,
      status: 'offline',
      statusText: 'وضع عدم الاتصال — لا يوجد إنترنت حالياً',
      error: '',
    };
    emit();
    return { status: 'offline' };
  }

  if (checkInFlight) return checkInFlight;

  // تحديث محمّل ومؤجل بسبب الانشغال: طبّقه الآن إن أصبح المستخدم حراً.
  if (pendingBundle) {
    pendingToast = onToast;
    const reasons = getAppBusyReasons();
    if (reasons.length > 0) {
      const msg = deferredStatusMessage(pendingBundle.version, reasons);
      state = {
        ...state,
        status: 'update_available',
        statusText: msg,
        hasPendingBundle: true,
        busyReasons: reasons,
      };
      emit();
      if (manual) onToast(`${msg} — يمكنك الضغط على «تطبيق التحديث الآن».`, 'warn', 3800);
      return { status: 'deferred_busy', version: pendingBundle.version, reasons };
    }
    await applyPendingBundleIfIdle();
    return { status: 'updated', version: state.remoteVersion };
  }

  checkInFlight = (async () => {
    state = {
      ...state,
      status: 'checking',
      statusText: 'جاري التحقق من وجود تحديثات...',
      progress: 0,
      error: '',
    };
    emit();

    let downloadListener = null;
    try {
      const remote = await fetchRemoteUpdateManifest();
      const localVersion =
        state.activeBundleVersion && state.activeBundleVersion !== 'builtin'
          ? state.activeBundleVersion
          : CURRENT_VERSION;

      const hasNewer = isRemoteVersionNewer(remote.version, localVersion);
      if (!hasNewer) {
        state = {
          ...state,
          status: 'up_to_date',
          statusText: 'التطبيق محدّث لآخر إصدار',
          remoteVersion: remote.version,
          lastCheckedAt: new Date().toISOString(),
          progress: 0,
          error: '',
          hasPendingBundle: false,
          busyReasons: [],
        };
        emit();
        return { status: 'up_to_date', version: localVersion };
      }

      state = {
        ...state,
        status: 'downloading',
        statusText: `جاري تحميل التحديث (${remote.version})...`,
        remoteVersion: remote.version,
        progress: 5,
        error: '',
      };
      emit();

      if (manual) {
        onToast(`تم العثور على تحديث جديد (${remote.version}) — جاري التحميل...`, 'ok', 2800);
      }

      try {
        downloadListener = await CapacitorUpdater.addListener('download', (ev) => {
          const pct = Math.max(0, Math.min(100, Math.round(Number(ev?.percent) || 0)));
          state = {
            ...state,
            status: 'downloading',
            statusText: `جاري تحميل التحديث... ${pct}%`,
            progress: pct,
          };
          emit();
        });
      } catch {
        // continue downloading even if progress event listener fails
      }

      const bundle = await CapacitorUpdater.download({
        url: remote.url,
        version: remote.version,
        checksum: remote.sha256,
      });

      if (!bundle?.id) {
        throw new Error('تعذر تثبيت حزمة التحديث بعد التحميل.');
      }

      if (autoApply && isAppBusy()) {
        // لا نعيد تحميل الواجهة أثناء إدخال فاتورة/طباعة/استعادة؛
        // الحزمة محمّلة وستُطبق عند أول فحص/ظهور تالٍ أو بالضغط على «تطبيق الآن».
        const reasons = getAppBusyReasons();
        const msg = deferredStatusMessage(remote.version, reasons);
        pendingBundle = { id: bundle.id, version: remote.version };
        pendingToast = onToast;
        state = {
          ...state,
          status: 'update_available',
          statusText: msg,
          progress: 100,
          lastCheckedAt: new Date().toISOString(),
          hasPendingBundle: true,
          busyReasons: reasons,
        };
        emit();
        onToast(`${msg} — يمكنك الضغط على «تطبيق التحديث الآن».`, 'warn', 3800);
        return { status: 'deferred_busy', version: remote.version, bundleId: bundle.id, reasons };
      }

      if (autoApply) {
        state = {
          ...state,
          status: 'applying',
          statusText: 'جاري تطبيق التحديث وإعادة تشغيل الواجهة...',
          progress: 100,
        };
        emit();
        onToast('اكتمل تحميل التحديث — جاري تطبيقه الآن...', 'ok', 2200);
        await new Promise((r) => setTimeout(r, 400));
        await CapacitorUpdater.set({ id: bundle.id });
      } else {
        state = {
          ...state,
          status: 'update_available',
          statusText: `التحديث (${remote.version}) جاهز للتطبيق`,
          progress: 100,
        };
        emit();
      }

      return { status: 'updated', version: remote.version, bundleId: bundle.id };
    } catch (err) {
      const detail = [err?.message, err?.cause?.message, err?.error]
        .filter((s) => typeof s === 'string' && s.trim())
        .filter((s, i, arr) => arr.indexOf(s) === i)
        .join(' — ');
      const msg = err?.name === 'AbortError'
        ? 'انتهت مهلة الاتصال بخادم التحديثات.'
        : detail || 'تعذر التحقق من التحديثات حالياً.';
      state = {
        ...state,
        status: 'error',
        statusText: manual ? msg : 'لم يتوفر تحديث جديد',
        error: msg,
        lastCheckedAt: new Date().toISOString(),
      };
      emit();
      return { status: 'error', error: msg };
    } finally {
      if (downloadListener?.remove) {
        try {
          await downloadListener.remove();
        } catch {
          // ignore
        }
      }
      checkInFlight = null;
    }
  })();

  return checkInFlight;
}

/**
 * Starts silent background OTA checks when running inside the Android APK.
 * Zero delay offline; skips immediately when navigator.onLine is false.
 */
export function initLiveUpdater({ getAutoUpdate = () => true, onToast = () => {} } = {}) {
  if (initialized || !isNativeOtaSupported()) return;
  initialized = true;
  state.isNative = true;

  // Non-blocking background check shortly after first paint (only when online)
  if (navigator.onLine) {
    setTimeout(() => {
      if (navigator.onLine && getAutoUpdate()) {
        checkAndApplyLiveUpdate({ manual: false, autoApply: true, onToast });
      }
    }, 1800);
  }

  window.addEventListener('online', () => {
    if (getAutoUpdate()) {
      checkAndApplyLiveUpdate({ manual: false, autoApply: true, onToast });
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && navigator.onLine && getAutoUpdate()) {
      // تحديث مؤجل بسبب الانشغال يُطبق فور عودة الواجهة والمستخدم حر.
      if (pendingBundle) {
        pendingToast = onToast;
        applyPendingBundleIfIdle();
        return;
      }
      const lastMs = state.lastCheckedAt ? Date.parse(state.lastCheckedAt) : 0;
      // Avoid hammering GitHub API on quick app switches (min 2 min gap for silent checks)
      if (Date.now() - lastMs > 2 * 60 * 1000) {
        checkAndApplyLiveUpdate({ manual: false, autoApply: true, onToast });
      }
    }
  });

  // إعادة محاولة دورية لتطبيق تحديث مؤجل متى أصبح المستخدم حراً.
  setInterval(() => {
    if (pendingBundle && document.visibilityState === 'visible') {
      pendingToast = onToast;
      applyPendingBundleIfIdle();
    }
  }, 60 * 1000);
}
