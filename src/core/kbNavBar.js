// Floating Mobile Keyboard Navigation Toolbar («◀ السابق» | «التالي ▶» | «تم ✓»)
// Sits cleanly above the Android soft keyboard (works under both adjustResize & visualViewport modes).
// Never steals focus or closes the keyboard when switching fields (pointerdown/mousedown preventDefault).

const SKIP_INPUT_TYPES = new Set([
  'button',
  'submit',
  'reset',
  'checkbox',
  'radio',
  'file',
  'hidden',
  'date',
  'time',
  'datetime-local',
  'month',
  'week',
  'range',
  'color',
  'image',
]);

let initialized = false;
let barEl = null;
let prevBtn = null;
let nextBtn = null;
let doneBtn = null;
let labelEl = null;
let activeInput = null;
let hideTimer = null;
let baselineHeight = 0;
let lastWidth = 0;

export function isNavigableField(el) {
  if (!el || el.nodeType !== 1) return false;
  if (el.disabled || el.readOnly) return false;
  if (el.classList?.contains('scan-focus-sentinel')) return false;
  if (el.dataset?.kbSkip === 'true') return false;
  if (el.closest?.('#pia-ai-sheet')) return false;
  if (el.getAttribute('tabindex') === '-1') return false;

  const tag = el.tagName;
  if (tag === 'TEXTAREA') return true;
  if (tag !== 'INPUT') return false;
  const type = String(el.type || 'text').toLowerCase();
  return !SKIP_INPUT_TYPES.has(type);
}

function isElementVisible(el) {
  if (!el || !el.isConnected) return false;
  if (el.classList?.contains('sr-only')) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function getNavigationScope(el) {
  if (!el) return document;
  const modal = el.closest('.modal-sheet, .modal-backdrop');
  if (modal) return modal;
  const cashier = el.closest('#cashier-new-view');
  if (cashier) return cashier;
  const scan = el.closest('#scan-root');
  if (scan) return scan;
  const pd = el.closest('#print-designer-root');
  if (pd) return pd;
  return el.closest('main.app-main') || document;
}

function getNavigableFields(el) {
  const scope = getNavigationScope(el);
  const candidates = scope.querySelectorAll('input, textarea');
  const fields = [];
  for (const cand of candidates) {
    if (isNavigableField(cand) && isElementVisible(cand)) {
      fields.push(cand);
    }
  }
  return fields;
}

function isNumericField(el) {
  if (!el || el.tagName !== 'INPUT') return false;
  const im = String(el.getAttribute('inputmode') || '').toLowerCase();
  const type = String(el.type || '').toLowerCase();
  return im === 'decimal' || im === 'numeric' || type === 'number';
}

function shouldSelectAllOnFocus(el) {
  if (!el) return false;
  if (isNumericField(el)) return true;
  if (el.dataset?.kbSelectAll === 'true') return true;
  // Direct unit text inputs select all for fast replacement
  if (el.tagName === 'INPUT' && (el.dataset?.cfield === 'unit' || el.dataset?.field === 'unit')) {
    return true;
  }
  return false;
}

function getFieldLabel(el) {
  if (!el) return '';
  if (el.dataset?.kbLabel) return el.dataset.kbLabel;
  const aria = el.getAttribute('aria-label');
  if (aria) return aria;
  if (el.id) {
    const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
    if (lbl?.textContent) {
      return lbl.textContent.replace(/\(.*?\)|\*/g, '').trim();
    }
  }
  return el.getAttribute('placeholder') || '';
}

let scrollTimer = null;

function scrollTargetIntoCenter(target, delayMs = 0) {
  if (!target || !target.isConnected) return;
  const run = () => {
    if (!target.isConnected || document.activeElement !== target) return;
    const anchor = target.closest('.cashier-item-card, tr') || target;
    try {
      anchor.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch {
      try {
        anchor.scrollIntoView();
      } catch {
        // ignore
      }
    }
  };
  if (delayMs > 0) {
    if (scrollTimer) {
      clearTimeout(scrollTimer);
      scrollTimer = null;
    }
    scrollTimer = setTimeout(() => {
      scrollTimer = null;
      run();
    }, delayMs);
  } else {
    run();
  }
}

function applyFocusAndCaret(target) {
  if (!target || !target.isConnected) return;
  try {
    target.focus({ preventScroll: true });
  } catch {
    target.focus();
  }

  // Scroll smoothly after any collapse/expand transition of the 4 action buttons starts settling
  scrollTargetIntoCenter(target, 0);
  scrollTargetIntoCenter(target, 210);

  const selectAll = shouldSelectAllOnFocus(target);
  setTimeout(() => {
    if (document.activeElement !== target) return;
    try {
      const val = String(target.value ?? '');
      const len = val.length;
      if (selectAll) {
        target.select?.();
        target.setSelectionRange?.(0, len);
      } else {
        target.setSelectionRange?.(len, len);
        target.scrollLeft = target.scrollWidth;
        if (target.scrollLeft === 0 && target.scrollWidth > target.clientWidth) {
          target.scrollLeft = -target.scrollWidth;
        }
      }
    } catch {
      // ignore input types that do not support selectionRange
    }
  }, 30);
}

export function dismissKeyboardNavPopups() {
  document.dispatchEvent(new CustomEvent('pia:kb-nav-dismiss-popups'));
}

function updateBarPosition() {
  if (!barEl) return;
  const curW = window.innerWidth || 0;
  if (Math.abs(curW - lastWidth) > 80) {
    lastWidth = curW;
    baselineHeight = window.innerHeight || baselineHeight;
  }
  if ((window.innerHeight || 0) > baselineHeight) {
    baselineHeight = window.innerHeight || baselineHeight;
  }

  const vv = window.visualViewport;
  if (vv) {
    const kbOffset = Math.max(0, window.innerHeight - (vv.height + vv.offsetTop));
    const roundedOffset = Math.round(kbOffset);
    barEl.style.bottom = `${roundedOffset}px`;
    barEl.style.left = `${Math.round(vv.offsetLeft || 0)}px`;
    barEl.style.width = `${Math.round(vv.width || window.innerWidth)}px`;
    document.documentElement.style.setProperty('--pia-kb-offset', `${roundedOffset}px`);
  } else {
    barEl.style.bottom = '0px';
    barEl.style.left = '0px';
    barEl.style.width = '100%';
    document.documentElement.style.setProperty('--pia-kb-offset', '0px');
  }
}

function updateBarState() {
  if (!barEl) return;
  const el = activeInput;
  if (!el || !el.isConnected || !isNavigableField(el)) {
    hideBar();
    return;
  }

  const fields = getNavigableFields(el);
  const idx = fields.indexOf(el);
  if (idx === -1) {
    hideBar();
    return;
  }

  prevBtn.disabled = idx <= 0;
  nextBtn.disabled = idx >= fields.length - 1;
  const lbl = getFieldLabel(el);
  labelEl.textContent = lbl ? `${lbl} (${idx + 1}/${fields.length})` : `${idx + 1}/${fields.length}`;

  barEl.classList.add('open');
  barEl.setAttribute('aria-hidden', 'false');
  document.body.classList.add('pia-kb-bar-open');
  updateBarPosition();
}

function hideBar() {
  if (!barEl) return;
  barEl.classList.remove('open');
  barEl.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('pia-kb-bar-open');
  document.documentElement.style.setProperty('--pia-kb-offset', '0px');
}

function stepField(delta) {
  const current =
    activeInput && activeInput.isConnected ? activeInput : document.activeElement;
  if (!current || !isNavigableField(current)) return;

  const fields = getNavigableFields(current);
  const idx = fields.indexOf(current);
  if (idx === -1) return;

  const target = fields[idx + delta];
  if (!target) return;

  // Close open autocomplete / dropdown popovers cleanly before moving focus
  dismissKeyboardNavPopups();
  activeInput = target;
  applyFocusAndCaret(target);
  updateBarState();
}

let navTapGuardTimer = null;

function activateNavTapGuard(durationMs = 450) {
  if (typeof document === 'undefined' || !document.body) return;
  document.body.classList.add('pia-nav-tap-guard');
  if (navTapGuardTimer) clearTimeout(navTapGuardTimer);
  navTapGuardTimer = setTimeout(() => {
    navTapGuardTimer = null;
    document.body.classList.remove('pia-nav-tap-guard');
  }, durationMs);
}

function handleDone() {
  // Shield bottom nav BEFORE hiding the bar or blurring so any trailing Android tap/click cannot hit Settings
  activateNavTapGuard(500);
  dismissKeyboardNavPopups();
  const el = document.activeElement;
  activeInput = null;
  hideBar();
  document.body.classList.remove('cashier-table-kb-open', 'cashier-kb-open', 'scan-kb-open');
  if (el && typeof el.blur === 'function') {
    el.blur();
  }
}

export function refreshKeyboardNavBar() {
  if (!initialized) return;
  const el = document.activeElement;
  if (isNavigableField(el)) {
    activeInput = el;
    updateBarState();
  } else {
    hideBar();
  }
}

export function initKeyboardNavBar() {
  if (initialized || typeof document === 'undefined') return;
  initialized = true;
  baselineHeight = window.innerHeight || 0;
  lastWidth = window.innerWidth || 0;

  barEl = document.createElement('div');
  barEl.id = 'pia-kb-navbar';
  barEl.className = 'pia-kb-navbar';
  barEl.dir = 'rtl';
  barEl.setAttribute('role', 'toolbar');
  barEl.setAttribute('aria-label', 'التنقل بين الحقول');
  barEl.setAttribute('aria-hidden', 'true');

  barEl.innerHTML = `
    <div class="pia-kb-nav-group">
      <button type="button" class="pia-kb-btn" data-kb-nav="prev" tabindex="-1" aria-label="الحقل السابق">
        <span aria-hidden="true">◀</span>
        <span>السابق</span>
      </button>
      <button type="button" class="pia-kb-btn" data-kb-nav="next" tabindex="-1" aria-label="الحقل التالي">
        <span>التالي</span>
        <span aria-hidden="true">▶</span>
      </button>
    </div>
    <span class="pia-kb-label" id="pia-kb-field-label"></span>
    <button type="button" class="pia-kb-btn pia-kb-done" data-kb-nav="done" tabindex="-1" aria-label="إغلاق لوحة المفاتيح">
      <span>تم</span>
      <span aria-hidden="true">✓</span>
    </button>
  `;

  document.body.appendChild(barEl);

  prevBtn = barEl.querySelector('[data-kb-nav="prev"]');
  nextBtn = barEl.querySelector('[data-kb-nav="next"]');
  doneBtn = barEl.querySelector('[data-kb-nav="done"]');
  labelEl = barEl.querySelector('#pia-kb-field-label');

  // Keep Android soft keyboard open for Prev/Next by preventing default focus steal on pointerdown/mousedown
  const bindNavButton = (btn, action) => {
    let lastHandled = 0;
    const run = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const now = Date.now();
      if (now - lastHandled < 180) return;
      lastHandled = now;
      action();
    };
    btn.addEventListener('pointerdown', run);
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const now = Date.now();
      if (now - lastHandled < 220) return;
      lastHandled = now;
      action();
    });
  };

  // For Done: trigger ONLY after finger lifts (click/pointerup) and shield bottom nav immediately on pointerdown
  // so Android WebView can NEVER pass the tap through onto the Settings icon or any nav button.
  const bindDoneButton = (btn, action) => {
    let lastHandled = 0;
    const runOnce = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const now = Date.now();
      if (now - lastHandled < 320) return;
      lastHandled = now;
      action();
    };
    btn.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      activateNavTapGuard(600);
    });
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      activateNavTapGuard(600);
    });
    btn.addEventListener('click', runOnce);
    btn.addEventListener('pointerup', (e) => {
      e.stopPropagation();
      activateNavTapGuard(600);
      // Fallback for WebViews that suppress click after mousedown preventDefault
      setTimeout(() => {
        if (barEl?.classList.contains('open')) {
          const now = Date.now();
          if (now - lastHandled >= 320) {
            lastHandled = now;
            action();
          }
        }
      }, 40);
    });
  };

  bindNavButton(prevBtn, () => stepField(-1));
  bindNavButton(nextBtn, () => stepField(1));
  bindDoneButton(doneBtn, () => handleDone());

  document.addEventListener('focusin', (e) => {
    const target = e.target;
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
    if (!isNavigableField(target)) {
      hideBar();
      return;
    }
    activeInput = target;
    // Slight defer lets DOM settle if focusin happened during a rerender
    requestAnimationFrame(() => {
      if (activeInput === target && document.activeElement === target) {
        updateBarState();
      }
    });
    // Smoothly center active table row above the slim toolbar (after collapse animation / keyboard resize)
    if (target.closest('.cashier-table, #cashier-items-body, #scan-root [data-line-idx]')) {
      scrollTargetIntoCenter(target, 210);
    }
  });

  document.addEventListener('focusout', () => {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      const current = document.activeElement;
      if (!isNavigableField(current)) {
        activeInput = null;
        hideBar();
      }
    }, 150);
  });

  window.visualViewport?.addEventListener('resize', () => {
    if (barEl?.classList.contains('open')) {
      updateBarPosition();
      if (activeInput && document.activeElement === activeInput && activeInput.closest('.cashier-table, #cashier-items-body, #scan-root [data-line-idx]')) {
        scrollTargetIntoCenter(activeInput, 90);
      }
    }
  });
  window.visualViewport?.addEventListener('scroll', () => {
    if (barEl?.classList.contains('open')) updateBarPosition();
  });
  window.addEventListener('resize', () => {
    if (barEl?.classList.contains('open')) updateBarPosition();
  });
}
