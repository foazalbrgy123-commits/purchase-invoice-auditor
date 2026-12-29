// Instant PWA Update Engine & Android Install Prompt Manager
import { isAppBusy } from './leaveGuard.js';

const CURRENT_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev';
const BUILT_AT = typeof __APP_BUILD_DATE__ !== 'undefined' ? __APP_BUILD_DATE__ : new Date().toISOString();

let registration = null;
let waitingWorker = null;
let deferredInstallPrompt = null;
let updateAvailableInfo = null;
let checking = false;
let toastFn = () => {};
let pendingApply = false; // تحديث جاهز مؤجل لأن المستخدم مشغول بالتحرير

function deferApplyIfBusy() {
  if (!isAppBusy()) return false;
  pendingApply = true;
  toastFn('التحديث جاهز وسيُطبق تلقائياً بعد حفظ عملك الحالي.', 'warn', 3400);
  return true;
}

async function applyPendingIfIdle() {
  if (!pendingApply || isAppBusy()) return;
  pendingApply = false;
  await applyInstantUpdate();
}
const statusListeners = new Set();

function notify() {
  const snap = getUpdaterState();
  for (const fn of statusListeners) {
    try {
      fn(snap);
    } catch {
      // ignore
    }
  }
}

export function subscribeUpdater(fn) {
  statusListeners.add(fn);
  return () => statusListeners.delete(fn);
}

export function getUpdaterState() {
  return {
    currentVersion: CURRENT_VERSION,
    builtAt: BUILT_AT,
    online: navigator.onLine,
    updateReady: Boolean(waitingWorker || updateAvailableInfo),
    updateVersion: updateAvailableInfo?.version || '',
    checking,
    canInstall: Boolean(deferredInstallPrompt),
    isInstalled:
      window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true,
    swActive: Boolean(registration?.active),
  };
}

export async function triggerInstallPrompt() {
  if (!deferredInstallPrompt) return { outcome: 'unavailable' };
  deferredInstallPrompt.prompt();
  const choice = await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  notify();
  return choice;
}

export async function applyInstantUpdate() {
  // حتى التطبيق اليدوي لا يعيد التحميل أثناء تحرير/طباعة؛ يُؤجل ويُطبق لاحقاً.
  if (deferApplyIfBusy()) return;
  pendingApply = false;
  // Ask waiting service worker to skip waiting immediately
  if (waitingWorker) {
    waitingWorker.postMessage({ type: 'SKIP_WAITING' });
    return;
  }
  // Otherwise purge old caches and reload from network
  try {
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
    if (registration) {
      await registration.update();
    }
  } catch {
    // ignore
  }
  window.location.reload();
}

export async function checkForUpdates({ manual = false, autoApply = false } = {}) {
  if (checking || !navigator.onLine) {
    return { status: navigator.onLine ? 'busy' : 'offline' };
  }
  checking = true;
  notify();

  try {
    if (registration) {
      await registration.update();
    }

    // Bypass HTTP & SW cache to detect newly deployed Netlify builds immediately
    const res = await fetch(`/version.json?ts=${Date.now()}`, {
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.version && CURRENT_VERSION !== 'dev' && data.version !== CURRENT_VERSION) {
        updateAvailableInfo = data;
        notify();
        if (autoApply && waitingWorker && !deferApplyIfBusy()) {
          waitingWorker.postMessage({ type: 'SKIP_WAITING' });
        }
        return { status: 'update_available', version: data.version };
      }
    }
    return { status: manual ? 'up_to_date' : 'ok', version: CURRENT_VERSION };
  } catch {
    return { status: 'error' };
  } finally {
    checking = false;
    notify();
  }
}

export function initPWAUpdater({ getAutoUpdate = () => true, onToast = () => {} } = {}) {
  toastFn = onToast;
  // إعادة محاولة تطبيق تحديث مؤجل عند عودة الواجهة أو دورياً متى أصبح المستخدم حراً.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') applyPendingIfIdle();
  });
  setInterval(() => {
    if (document.visibilityState === 'visible') applyPendingIfIdle();
  }, 60 * 1000);
  // Capture Android beforeinstallprompt
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    notify();
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    onToast('تم تثبيت التطبيق على جهازك بنجاح', 'ok');
    notify();
  });

  window.addEventListener('online', () => {
    notify();
    checkForUpdates({ autoApply: getAutoUpdate() });
  });

  window.addEventListener('offline', () => {
    notify();
  });

  // Check for new Netlify deploys every time the user returns to the Android app
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checkForUpdates({ autoApply: getAutoUpdate() });
    }
  });

  if (!('serviceWorker' in navigator)) return;

  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshing) return;
    refreshing = true;
    window.location.reload();
  });

  window.addEventListener('load', async () => {
    try {
      registration = await navigator.serviceWorker.register('/sw.js', {
        updateViaCache: 'none',
      });

      if (registration.waiting) {
        waitingWorker = registration.waiting;
        updateAvailableInfo = { version: 'new' };
        notify();
      }

      registration.addEventListener('updatefound', () => {
        const newWorker = registration.installing;
        if (!newWorker) return;
        newWorker.addEventListener('statechange', () => {
          if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
            waitingWorker = newWorker;
            updateAvailableInfo = updateAvailableInfo || { version: 'new' };
            notify();
            if (getAutoUpdate()) {
              if (deferApplyIfBusy()) {
                // سيُطبق عند أول لحظة حرية عبر applyPendingIfIdle.
              } else {
                onToast('جاري تطبيق تحديث جديد تلقائياً...', 'ok');
                setTimeout(() => {
                  if (!deferApplyIfBusy()) newWorker.postMessage({ type: 'SKIP_WAITING' });
                }, 900);
              }
            }
          }
        });
      });

      notify();
      // Periodic silent check every 5 minutes while app stays open
      setInterval(() => {
        if (navigator.onLine && document.visibilityState === 'visible') {
          checkForUpdates({ autoApply: getAutoUpdate() });
        }
      }, 5 * 60 * 1000);
    } catch (err) {
      console.warn('SW registration skipped:', err);
    }
  });
}
