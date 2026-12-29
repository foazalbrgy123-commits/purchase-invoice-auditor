// Sequential Print Queue + Screen Wake Lock + Compact Top Progress Banner
// Prevents interleaved receipts when tapping "طباعة" rapidly and keeps mobile screens awake during BLE printing.

let wakeLockSentinel = null;
let visibilityBound = false;
let bannerEl = null;
let hideBannerTimer = null;

const queue = [];
let activeJob = null;
let jobCounter = 0;

function ensureVisibilityListener() {
  if (visibilityBound || typeof document === 'undefined') return;
  visibilityBound = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && isPrinting()) {
      requestScreenWakeLock();
    }
  });
}

export async function requestScreenWakeLock() {
  if (typeof navigator === 'undefined' || !navigator.wakeLock?.request) return false;
  if (wakeLockSentinel && !wakeLockSentinel.released) return true;
  try {
    const sentinel = await navigator.wakeLock.request('screen');
    wakeLockSentinel = sentinel;
    sentinel.addEventListener?.('release', () => {
      if (wakeLockSentinel === sentinel) {
        wakeLockSentinel = null;
      }
    });
    return true;
  } catch {
    // Device/browser denied or unsupported (low battery, background tab, desktop)
    return false;
  }
}

export async function releaseScreenWakeLock() {
  const sentinel = wakeLockSentinel;
  wakeLockSentinel = null;
  if (!sentinel) return;
  try {
    if (!sentinel.released) {
      await sentinel.release();
    }
  } catch {
    // ignore release errors
  }
}

function getOrCreatePrintBanner() {
  if (typeof document === 'undefined') return null;
  if (bannerEl && bannerEl.isConnected) return bannerEl;
  bannerEl = document.getElementById('pia-print-banner');
  if (!bannerEl) {
    bannerEl = document.createElement('div');
    bannerEl.id = 'pia-print-banner';
    bannerEl.className = 'pia-print-banner';
    bannerEl.setAttribute('role', 'status');
    bannerEl.setAttribute('aria-live', 'polite');
    bannerEl.innerHTML = `
      <div class="pia-pb-row">
        <span class="pia-pb-dot" aria-hidden="true"></span>
        <span class="pia-pb-text" id="pia-pb-text">جاري الطباعة... لا تغلق الشاشة</span>
        <span class="pia-pb-queue num" id="pia-pb-queue"></span>
        <span class="pia-pb-pct num" id="pia-pb-pct">0%</span>
      </div>
      <div class="pia-pb-track">
        <div class="pia-pb-fill" id="pia-pb-fill" style="width:0%;"></div>
      </div>
      <button type="button" class="pia-pb-cancel" id="pia-pb-cancel">إلغاء الطباعة</button>
    `;
    bannerEl.querySelector('#pia-pb-cancel')?.addEventListener('click', () => {
      cancelAllPrintJobs();
    });
    document.body.appendChild(bannerEl);
  }
  return bannerEl;
}

function updateBannerUI({ visible, text, percent, pendingCount = 0, state = 'printing' }) {
  const el = getOrCreatePrintBanner();
  if (!el) return;

  if (hideBannerTimer) {
    clearTimeout(hideBannerTimer);
    hideBannerTimer = null;
  }

  el.dataset.state = state;
  if (text !== undefined) {
    const t = el.querySelector('#pia-pb-text');
    if (t) t.textContent = text;
  }
  if (percent !== undefined) {
    const pct = Math.max(0, Math.min(100, Math.round(percent)));
    const pEl = el.querySelector('#pia-pb-pct');
    const fEl = el.querySelector('#pia-pb-fill');
    if (pEl) pEl.textContent = `${pct}%`;
    if (fEl) fEl.style.width = `${pct}%`;
  }
  const qEl = el.querySelector('#pia-pb-queue');
  if (qEl) {
    qEl.textContent = pendingCount > 0 ? `+${pendingCount} في الطابور` : '';
  }

  if (visible) {
    el.classList.add('open');
  } else {
    el.classList.remove('open');
  }
}

function scheduleBannerHide(delayMs = 1400) {
  if (hideBannerTimer) clearTimeout(hideBannerTimer);
  hideBannerTimer = setTimeout(() => {
    if (!isPrinting()) {
      updateBannerUI({ visible: false, percent: 0, pendingCount: 0, state: 'idle' });
    }
  }, delayMs);
}

export function isPrinting() {
  return Boolean(activeJob) || queue.length > 0;
}

export function getPrintQueueState() {
  return {
    printing: isPrinting(),
    activeJobId: activeJob?.id || null,
    activeLabel: activeJob?.label || '',
    cancelling: Boolean(activeJob?.abortController?.signal.aborted),
    pendingCount: queue.length,
    totalPendingIncludingActive: (activeJob ? 1 : 0) + queue.length,
    wakeLockActive: Boolean(wakeLockSentinel && !wakeLockSentinel.released),
  };
}

/**
 * إلغاء المهمة النشطة فعلياً عبر AbortSignal يصل لدالة التشغيل
 * (إرسال BLE يتوقف بين الحزم، وSPP الأصلي يُفصل) — لا مجرد إفراغ الطابور.
 */
export function cancelActivePrintJob() {
  if (!activeJob) return false;
  activeJob.abortController?.abort();
  updateBannerUI({
    visible: true,
    pendingCount: queue.length,
    text: 'جاري إلغاء الطباعة...',
    state: 'error',
  });
  return true;
}

export function cancelPrintJob(jobId) {
  const idx = queue.findIndex((j) => j.id === jobId);
  if (idx >= 0) {
    const [item] = queue.splice(idx, 1);
    item.reject(new Error('أُلغيت الطباعة من الطابور.'));
    return true;
  }
  if (activeJob?.id === jobId) return cancelActivePrintJob();
  return false;
}

export function cancelAllPrintJobs() {
  const hadActive = cancelActivePrintJob();
  const hadPending = queue.length > 0;
  cancelPendingPrintJobs();
  return hadActive || hadPending;
}

export function cancelPendingPrintJobs() {
  while (queue.length > 0) {
    const item = queue.shift();
    item.reject(new Error('تم إلغاء طلب الطباعة من الطابور.'));
  }
  if (activeJob) {
    updateBannerUI({
      visible: true,
      pendingCount: 0,
      text: 'جاري الطباعة... لا تغلق الشاشة',
    });
  }
}

async function processNextJob() {
  if (activeJob || queue.length === 0) {
    if (!activeJob && queue.length === 0) {
      await releaseScreenWakeLock();
    }
    return;
  }

  ensureVisibilityListener();
  activeJob = queue.shift();
  const job = activeJob;

  await requestScreenWakeLock();
  updateBannerUI({
    visible: true,
    text: job.bannerText || 'جاري الطباعة... لا تغلق الشاشة',
    percent: 0,
    pendingCount: queue.length,
    state: 'printing',
  });

  const setProgress = (percent, customText) => {
    if (activeJob !== job) return;
    updateBannerUI({
      visible: true,
      text: customText || 'جاري الطباعة... لا تغلق الشاشة',
      percent,
      pendingCount: queue.length,
      state: 'printing',
    });
  };

  job.abortController = job.abortController || new AbortController();
  try {
    // سباق مع الإلغاء: حتى لو علّقت دالة التشغيل، تتحرر المهمة من الطابور
    // بخطأ عربي واضح بدل تجميد الطباعة للأبد.
    const result = await Promise.race([
      job.run({ setProgress, jobId: job.id, signal: job.abortController.signal }),
      new Promise((_, reject) => {
        job.abortController.signal.addEventListener(
          'abort',
          () => reject(new Error('أُلغيت الطباعة.')),
          { once: true }
        );
      }),
    ]);
    job.resolve(result);
    if (queue.length === 0) {
      updateBannerUI({
        visible: true,
        text: 'تمت الطباعة بنجاح',
        percent: 100,
        pendingCount: 0,
        state: 'done',
      });
      scheduleBannerHide(1500);
    }
  } catch (err) {
    job.reject(err);
    if (queue.length === 0) {
      updateBannerUI({
        visible: true,
        text: job.abortController?.signal.aborted ? 'أُلغيت الطباعة' : 'تعذرت الطباعة',
        percent: 0,
        pendingCount: 0,
        state: 'error',
      });
      scheduleBannerHide(1800);
    }
  } finally {
    activeJob = null;
    if (queue.length > 0) {
      processNextJob();
    } else {
      await releaseScreenWakeLock();
    }
  }
}

/**
 * Enqueues a print job strictly sequentially so repeated taps never interleave.
 * Returns { position, promise } so callers can notify the user if queued behind another print job.
 */
export function enqueuePrintJob(run, { label = 'فاتورة حرارية', bannerText = 'جاري الطباعة... لا تغلق الشاشة' } = {}) {
  const position = (activeJob ? 1 : 0) + queue.length + 1;
  const id = ++jobCounter;

  const promise = new Promise((resolve, reject) => {
    queue.push({ id, label, bannerText, run, resolve, reject, abortController: new AbortController() });
    if (activeJob) {
      updateBannerUI({
        visible: true,
        pendingCount: queue.length,
        state: 'printing',
      });
    } else {
      processNextJob();
    }
  });

  return { id, position, promise };
}
