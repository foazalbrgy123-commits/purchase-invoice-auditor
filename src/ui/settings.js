// Settings View — AI configuration, Audit rules, Thermal Print Settings, Instant PWA updates, Install Android App, & Local Storage Manager
import { icon } from '../core/icons.js';
import {
  DEFAULT_THERMAL_SETTINGS,
  THERMAL_FONT_FAMILIES,
  getThermalMetrics,
  getThermalSettings,
  resetThermalSettings,
  saveThermalSettings,
} from '../core/thermalSettings.js';
import { applyInstantUpdate, checkForUpdates, triggerInstallPrompt } from '../core/updater.js';
import { CURRENCIES, escapeHtml, formatBytes } from '../core/utils.js';
import { openThermalPreviewModal, showToast } from './modals.js';

export function renderSettingsView({
  settings,
  updater,
  storageStats,
  sampleInvoice = null,
  onSaveSettings,
  onLoadDemo,
  onClearAll,
}) {
  const thermalPrefs = getThermalSettings();
  const thermalMetrics = getThermalMetrics(thermalPrefs);

  const usagePct =
    storageStats.quotaBytes > 0
      ? Math.min(100, Math.max(1, (storageStats.usageBytes / storageStats.quotaBytes) * 100))
      : 1;

  const html = `
    <div class="stack view-enter">
      <div>
        <h2 class="section-title" style="font-size:1.08rem;">الإعدادات والتحديثات</h2>
        <p class="text-xs text-muted" style="margin:2px 0 0;">إدارة الذكاء الاصطناعي، قواعد التدقيق، الطباعة الحرارية، والتخزين المحلي</p>
      </div>

      <!-- PWA Install & Instant Updates -->
      <section class="card stack-sm">
        <div class="row-between">
          <h3 class="section-title">${icon('smartphone')} تطبيق الأندرويد والتحديثات الفورية</h3>
          <span class="badge ${updater.online ? 'badge-ok' : 'badge-warn'}">${updater.online ? 'متصل' : 'دون اتصال'}</span>
        </div>
        <div class="card-subtle stack-sm text-sm">
          <div class="row-between">
            <span class="text-muted">إصدار التطبيق الحالي</span>
            <strong class="num">${escapeHtml(updater.currentVersion)}</strong>
          </div>
          <div class="row-between">
            <span class="text-muted">حالة Service Worker</span>
            <span class="fw-semi" style="color:${updater.swActive ? 'var(--ok)' : 'var(--ink-muted)'};">
              ${updater.swActive ? 'نشط (تخزين فوري)' : 'وضع التطوير / جاري التهيئة'}
            </span>
          </div>
          <div class="row-between">
            <span class="text-muted">وضع التثبيت</span>
            <span class="fw-semi">${updater.isInstalled ? 'مثبت كتطبيق مستقل' : 'متاح للتثبيت كـ PWA'}</span>
          </div>
        </div>

        <div class="toggle-row">
          <div class="toggle-info">
            <div class="toggle-title">التحديث الفوري التلقائي</div>
            <div class="toggle-desc">تطبيق أي إصدار جديد يُنشر على Netlify فوراً دون تدخل</div>
          </div>
          <label class="switch">
            <input type="checkbox" id="s-auto-update" ${settings.autoUpdate ? 'checked' : ''} />
            <span class="switch-track"></span>
          </label>
        </div>

        <div class="form-grid-2">
          <button type="button" class="btn btn-soft" id="btn-check-update">
            ${icon('refresh')} ${updater.checking ? 'جاري الفحص...' : 'فحص التحديثات الآن'}
          </button>
          ${
            updater.canInstall
              ? `<button type="button" class="btn btn-primary" id="btn-install-pwa">${icon('download')} تثبيت التطبيق</button>`
              : `<button type="button" class="btn btn-secondary" id="btn-force-reload">${icon('zap')} تحديث الكاش فوراً</button>`
          }
        </div>
      </section>

      <!-- AI Configuration -->
      <section class="card stack-sm">
        <h3 class="section-title">${icon('sparkles')} تكامل الذكاء الاصطناعي (Gemini Vision)</h3>
        <div class="field">
          <label for="s-ai-mode">وضع التحليل الذكي</label>
          <select id="s-ai-mode" class="select">
            <option value="auto" ${settings.aiMode === 'auto' ? 'selected' : ''}>تلقائي ذكي (مفتاح الجهاز / Netlify / محلل محلي)</option>
            <option value="netlify" ${settings.aiMode === 'netlify' ? 'selected' : ''}>خادم Netlify الآمن (GEMINI_API_KEY)</option>
            <option value="direct" ${settings.aiMode === 'direct' ? 'selected' : ''}>مفتاح Gemini مباشر على هذا الجهاز</option>
            <option value="local" ${settings.aiMode === 'local' ? 'selected' : ''}>محلي 100% دون إنترنت (نص / يدوي)</option>
          </select>
        </div>
        <div class="field">
          <label for="s-gemini-key">مفتاح Gemini API (اختياري — يُحفظ محلياً فقط)</label>
          <input
            type="password"
            id="s-gemini-key"
            class="input"
            dir="ltr"
            placeholder="AIzaSy..."
            value="${escapeHtml(settings.geminiApiKey || '')}"
          />
          <span class="text-xs text-muted">يبدأ التطبيق بـ <code dir="ltr" style="white-space:nowrap;">gemini-3.5-flash-lite</code> ثم <code dir="ltr" style="white-space:nowrap;">gemini-3.8-flash</code> ثم <code dir="ltr" style="white-space:nowrap;">gemini-2.5-flash</code> مع اكتشاف تلقائي عبر <code dir="ltr">ListModels</code> عند حدوث 404. عند النشر على Netlify يفضّل ضبط <code dir="ltr">GEMINI_API_KEY</code> في متغيرات البيئة.</span>
        </div>
      </section>

      <!-- Thermal Print Settings (localStorage) -->
      <section class="card stack-sm" id="thermal-settings-card">
        <div class="row-between">
          <h3 class="section-title">${icon('printer')} إعدادات الطباعة الحرارية</h3>
          <span class="badge badge-neutral" id="th-settings-badge" dir="ltr">${thermalPrefs.paperSize}mm • ${thermalPrefs.fontSize}px</span>
        </div>
        <p class="text-xs text-muted" style="margin:0;">تُحفظ تلقائياً في جهازك وتُطبّق فوراً على قالب الفاتورة الحرارية قبل الطباعة أو تنزيل PDF.</p>

        <div class="field">
          <label>مقاس الورق</label>
          <div class="segmented segmented-2" role="radiogroup" aria-label="مقاس الورق الحراري">
            <button type="button" class="seg-btn ${thermalPrefs.paperSize === '80' ? 'active' : ''}" data-th-paper="80" aria-pressed="${thermalPrefs.paperSize === '80'}">80mm (576px)</button>
            <button type="button" class="seg-btn ${thermalPrefs.paperSize === '58' ? 'active' : ''}" data-th-paper="58" aria-pressed="${thermalPrefs.paperSize === '58'}">58mm (384px)</button>
          </div>
        </div>

        <div class="field">
          <label>حجم خط الجدول والأصناف</label>
          <div class="segmented segmented-3" role="radiogroup" aria-label="حجم خط الجدول والأصناف">
            <button type="button" class="seg-btn ${thermalPrefs.fontSize === 18 ? 'active' : ''}" data-th-fontsize="18" aria-pressed="${thermalPrefs.fontSize === 18}">صغير (18px)</button>
            <button type="button" class="seg-btn ${thermalPrefs.fontSize === 20 ? 'active' : ''}" data-th-fontsize="20" aria-pressed="${thermalPrefs.fontSize === 20}">متوسط (20px)</button>
            <button type="button" class="seg-btn ${thermalPrefs.fontSize === 22 ? 'active' : ''}" data-th-fontsize="22" aria-pressed="${thermalPrefs.fontSize === 22}">كبير (22px)</button>
          </div>
          <span class="text-xs text-muted" id="th-scale-hint">
            تناسب تلقائي — العنوان: <strong class="num">${thermalMetrics.base80.title}px</strong> • المتجر: <strong class="num">${thermalMetrics.base80.brand}px</strong> • التذييل: <strong class="num">${thermalMetrics.base80.footer}px</strong>
          </span>
        </div>

        <div class="field">
          <label for="s-th-font-family">نوع الخط العربي</label>
          <select id="s-th-font-family" class="select">
            ${THERMAL_FONT_FAMILIES.map(
              (f) => `<option value="${f}" ${thermalPrefs.fontFamily === f ? 'selected' : ''}>${f}</option>`
            ).join('')}
          </select>
        </div>

        <div class="field">
          <label>سماكة الخط</label>
          <div class="segmented segmented-2" role="radiogroup" aria-label="سماكة الخط">
            <button type="button" class="seg-btn ${thermalPrefs.fontWeight === 600 ? 'active' : ''}" data-th-weight="600" aria-pressed="${thermalPrefs.fontWeight === 600}">متوسط (600)</button>
            <button type="button" class="seg-btn ${thermalPrefs.fontWeight === 800 ? 'active' : ''}" data-th-weight="800" aria-pressed="${thermalPrefs.fontWeight === 800}">عريض (800)</button>
          </div>
        </div>

        <div class="form-grid-2 mt-1">
          <button type="button" class="btn btn-soft" id="btn-th-quick-preview">
            ${icon('eye')} معاينة سريعة
          </button>
          <button type="button" class="btn btn-secondary" id="btn-th-reset-defaults">
            ${icon('refresh')} استعادة الافتراضي
          </button>
        </div>
      </section>

      <!-- Store & Audit Rules -->
      <section class="card stack-sm">
        <h3 class="section-title">${icon('shield')} قواعد التدقيق الافتراضية</h3>
        <div class="field">
          <label for="s-store">اسم المنشأة / المتجر (يظهر في رسائل الموردين)</label>
          <input id="s-store" class="input" value="${escapeHtml(settings.storeName || '')}" />
        </div>
        <div class="form-grid-2">
          <div class="field">
            <label for="s-currency">العملة الافتراضية</label>
            <select id="s-currency" class="select">
              ${Object.values(CURRENCIES)
                .map((c) => `<option value="${c.code}" ${settings.defaultCurrency === c.code ? 'selected' : ''}>${c.name} (${c.symbol})</option>`)
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="s-tax">الضريبة الافتراضية %</label>
            <input id="s-tax" type="number" step="any" class="input" value="${escapeHtml(settings.defaultTaxRate ?? 0)}" />
          </div>
        </div>
        <div class="form-grid-2">
          <div class="field">
            <label for="s-tol">هامش التقريب المسموح</label>
            <input id="s-tol" type="number" step="any" class="input" value="${escapeHtml(settings.roundingTolerance ?? 5)}" />
          </div>
          <div class="field">
            <label for="s-spike">تنبيه ارتفاع السعر (%)</label>
            <input id="s-spike" type="number" step="any" class="input" value="${escapeHtml(settings.priceSpikeThreshold ?? 10)}" />
          </div>
        </div>
        <div class="field">
          <label for="s-theme">المظهر</label>
          <select id="s-theme" class="select">
            <option value="light" ${settings.theme === 'light' ? 'selected' : ''}>نهاري واضح (موصى به)</option>
            <option value="dark" ${settings.theme === 'dark' ? 'selected' : ''}>ليلي مريح للعين</option>
            <option value="auto" ${settings.theme === 'auto' ? 'selected' : ''}>تلقائي حسب الجهاز</option>
          </select>
        </div>
        <button type="button" class="btn btn-primary btn-block mt-1" id="btn-save-settings">
          ${icon('checkCircle')} حفظ الإعدادات
        </button>
      </section>

      <!-- Ultra-fast Local Storage Meter -->
      <section class="card stack-sm">
        <div class="row-between">
          <h3 class="section-title">${icon('database')} التخزين المحلي (IndexedDB)</h3>
          <span class="badge badge-neutral"><span class="num">${storageStats.count}</span> فاتورة</span>
        </div>
        <div class="meter"><span style="width:${usagePct}%;"></span></div>
        <div class="row-between text-xs text-muted">
          <span>حجم البيانات: <strong class="num">${formatBytes(storageStats.approxJsonBytes)}</strong></span>
          <span>${storageStats.quotaBytes ? `المساحة المتاحة: ${formatBytes(storageStats.quotaBytes)}` : 'سريعة ومحلية بالكامل'}</span>
        </div>
        <div class="form-grid-2 mt-1">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-load-demo">${icon('plus')} تحميل فواتير تجريبية</button>
          <button type="button" class="btn btn-danger btn-sm" id="btn-clear-all">${icon('trash')} مسح جميع الفواتير</button>
        </div>
      </section>
    </div>
  `;

  return {
    html,
    bind(root) {
      let liveThermal = getThermalSettings();

      const syncThermalUi = (next) => {
        liveThermal = next;
        const m = getThermalMetrics(next);
        const badge = root.querySelector('#th-settings-badge');
        if (badge) badge.textContent = `${next.paperSize}mm • ${next.fontSize}px`;
        const hint = root.querySelector('#th-scale-hint');
        if (hint) {
          hint.innerHTML = `تناسب تلقائي — العنوان: <strong class="num">${m.base80.title}px</strong> • المتجر: <strong class="num">${m.base80.brand}px</strong> • التذييل: <strong class="num">${m.base80.footer}px</strong>`;
        }
        root.querySelectorAll('[data-th-paper]').forEach((b) => {
          const active = b.dataset.thPaper === next.paperSize;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        root.querySelectorAll('[data-th-fontsize]').forEach((b) => {
          const active = Number(b.dataset.thFontsize) === next.fontSize;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        root.querySelectorAll('[data-th-weight]').forEach((b) => {
          const active = Number(b.dataset.thWeight) === next.fontWeight;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        const famSelect = root.querySelector('#s-th-font-family');
        if (famSelect) famSelect.value = next.fontFamily;
      };

      const applyThermalPatch = (patch, toastMsg = '') => {
        const next = saveThermalSettings(patch);
        syncThermalUi(next);
        if (toastMsg) showToast(toastMsg, 'ok', 1800);
      };

      root.querySelectorAll('[data-th-paper]').forEach((btn) => {
        btn.addEventListener('click', () => {
          applyThermalPatch({ paperSize: btn.dataset.thPaper });
        });
      });

      root.querySelectorAll('[data-th-fontsize]').forEach((btn) => {
        btn.addEventListener('click', () => {
          applyThermalPatch({ fontSize: Number(btn.dataset.thFontsize) });
        });
      });

      root.querySelectorAll('[data-th-weight]').forEach((btn) => {
        btn.addEventListener('click', () => {
          applyThermalPatch({ fontWeight: Number(btn.dataset.thWeight) });
        });
      });

      root.querySelector('#s-th-font-family')?.addEventListener('change', (e) => {
        applyThermalPatch({ fontFamily: e.target.value });
      });

      root.querySelector('#btn-th-quick-preview')?.addEventListener('click', () => {
        openThermalPreviewModal(sampleInvoice, settings, liveThermal);
      });

      root.querySelector('#btn-th-reset-defaults')?.addEventListener('click', () => {
        const next = resetThermalSettings();
        syncThermalUi(next);
        showToast(
          `تمت استعادة الافتراضي (${DEFAULT_THERMAL_SETTINGS.paperSize}mm • ${DEFAULT_THERMAL_SETTINGS.fontSize}px • ${DEFAULT_THERMAL_SETTINGS.fontFamily} • ${DEFAULT_THERMAL_SETTINGS.fontWeight})`,
          'ok'
        );
      });

      root.querySelector('#s-auto-update')?.addEventListener('change', (e) => {
        onSaveSettings({ autoUpdate: e.target.checked });
      });

      root.querySelector('#btn-check-update')?.addEventListener('click', async () => {
        const res = await checkForUpdates({ manual: true, autoApply: false });
        if (res.status === 'update_available') {
          showToast('تم العثور على إصدار جديد! اضغط تحديث الكاش لتطبيقه.', 'ok');
        } else if (res.status === 'up_to_date' || res.status === 'ok') {
          showToast('أنت تستخدم أحدث إصدار من التطبيق', 'ok');
        } else if (res.status === 'offline') {
          showToast('لا يوجد اتصال بالإنترنت لفحص التحديثات', 'warn');
        } else {
          showToast('تم التحقق — التطبيق يعمل بأحدث نسخة محلية', 'ok');
        }
      });

      root.querySelector('#btn-force-reload')?.addEventListener('click', () => {
        showToast('جاري تحديث ذاكرة التخزين المؤقت...', 'ok');
        setTimeout(() => applyInstantUpdate(), 300);
      });

      root.querySelector('#btn-install-pwa')?.addEventListener('click', async () => {
        const res = await triggerInstallPrompt();
        if (res.outcome === 'accepted') {
          showToast('جاري تثبيت التطبيق على شاشة جهازك...', 'ok');
        }
      });

      root.querySelector('#btn-save-settings')?.addEventListener('click', () => {
        onSaveSettings({
          aiMode: root.querySelector('#s-ai-mode').value,
          geminiApiKey: root.querySelector('#s-gemini-key').value.trim(),
          storeName: root.querySelector('#s-store').value.trim() || 'متجرنا',
          defaultCurrency: root.querySelector('#s-currency').value,
          defaultTaxRate: Number(root.querySelector('#s-tax').value) || 0,
          roundingTolerance: Math.max(0, Number(root.querySelector('#s-tol').value) || 0),
          priceSpikeThreshold: Math.max(1, Number(root.querySelector('#s-spike').value) || 10),
          theme: root.querySelector('#s-theme').value,
        });
        showToast('تم حفظ الإعدادات بنجاح', 'ok');
      });

      root.querySelector('#btn-load-demo')?.addEventListener('click', () => {
        onLoadDemo?.();
      });

      root.querySelector('#btn-clear-all')?.addEventListener('click', () => {
        if (confirm('تحذير: سيتم مسح جميع الفواتير المحفوظة محلياً. هل تريد المتابعة؟')) {
          onClearAll?.();
        }
      });
    },
  };
}
