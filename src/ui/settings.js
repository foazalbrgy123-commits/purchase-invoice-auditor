// Settings View — AI configuration, Audit rules, Thermal Print Settings, Instant PWA updates, Install Android App, & Local Storage Manager
import {
  clearGeminiModelCache,
  discoverAvailableModels,
  getActiveGeminiModel,
  setActiveGeminiModel,
} from '../core/ai.js';
import {
  copyBackupToClipboard,
  exportBackupToFile,
  parseAndValidateBackup,
  restoreFullBackup,
} from '../core/backup.js';
import { icon } from '../core/icons.js';
import {
  checkAndApplyLiveUpdate,
  getCustomOtaUrl,
  getLiveUpdaterState,
  isNativeOtaSupported,
  setCustomOtaUrl,
  subscribeLiveUpdater,
} from '../core/liveUpdater.js';
import {
  clearDefaultClassicPrinter,
  getSavedClassicPrinterLocal,
  isClassicSppAvailable,
} from '../core/nativeBluetoothPrinter.js';
import { getDocFontMeta, getThermalSettings } from '../core/thermalSettings.js';
import { applyInstantUpdate, checkForUpdates, triggerInstallPrompt } from '../core/updater.js';
import { CURRENCIES, escapeHtml, formatBytes, toNumber } from '../core/utils.js';
import {
  clearAssistantAvatarUrl,
  compressAssistantAvatarFile,
  getAssistantAvatarUrl,
  hasCustomAssistantAvatar,
  setAssistantAvatarUrl,
} from './assistantOverlay.js';
import {
  closeModal,
  openClassicPrinterPickerModal,
  openModal,
  openThermalPreviewModal,
  showToast,
} from './modals.js';

export function renderSettingsView({
  settings,
  updater,
  storageStats,
  sampleInvoice = null,
  onSaveSettings,
  onOpenPrintDesigner,
  onLoadDemo,
  onClearAll,
}) {
  const thermalPrefs = getThermalSettings();
  const bodyFontLabel = getDocFontMeta(thermalPrefs.bodyFont).label;
  const tplLabel =
    thermalPrefs.templateStyle === 'compact'
      ? 'مضغوط'
      : thermalPrefs.templateStyle === 'receipt'
        ? 'إيصال'
        : 'كلاسيكي';
  const layoutLabels = {
    classic: 'كلاسيكي',
    cards: 'بطاقات',
    bar: 'شريط',
    formal: 'رسمي',
    'two-col': 'عمودان',
    simple: 'بسيط',
  };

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

      <!-- App Updates (Self-Hosted Live OTA for APK + Instant SW for PWA) -->
      ${(() => {
        const isApkOta = isNativeOtaSupported();
        const ota = getLiveUpdaterState();
        const displayVersion = isApkOta ? ota.activeBundleVersion || updater.currentVersion : updater.currentVersion;
        const customOtaUrl = getCustomOtaUrl();
        const statusColor =
          ota.status === 'up_to_date'
            ? 'var(--ok)'
            : ota.status === 'downloading' || ota.status === 'applying' || ota.status === 'checking'
              ? 'var(--brand)'
              : ota.status === 'error'
                ? 'var(--danger)'
                : 'var(--ink-muted)';
        const statusLabel = isApkOta
          ? ota.statusText || 'جاهز للتحقق'
          : updater.updateReady
            ? 'يتوفر تحديث جديد جاهز للتطبيق'
            : updater.checking
              ? 'جاري التحقق من وجود تحديثات...'
              : 'التطبيق يعمل بأحدث نسخة';
        return `
      <section class="card stack-sm" id="ota-updates-card">
        <div class="row-between">
          <h3 class="section-title">${icon('smartphone')} تطبيق الأندرويد والتحديثات المباشرة (OTA)</h3>
          <span class="badge ${updater.online ? 'badge-ok' : 'badge-warn'}">${updater.online ? 'متصل' : 'دون اتصال'}</span>
        </div>
        <div class="card-subtle stack-sm text-sm">
          <div class="row-between">
            <span class="text-muted">إصدار التطبيق الحالي</span>
            <strong class="num" id="ota-current-version">${escapeHtml(displayVersion)}</strong>
          </div>
          <div class="row-between">
            <span class="text-muted">حالة التحديث</span>
            <span class="fw-semi" id="ota-status-label" style="color:${statusColor};">
              ${escapeHtml(statusLabel)}
            </span>
          </div>
          <div class="row-between">
            <span class="text-muted">وضع التحديث</span>
            <span class="fw-semi">${isApkOta ? 'تحديث مباشر ذاتي الاستضافة (APK OTA)' : updater.isInstalled ? 'PWA مثبت (Service Worker)' : 'متصفح / متاح للتثبيت كـ PWA'}</span>
          </div>
          <div id="ota-progress-wrap" style="display:${ota.status === 'downloading' || ota.status === 'applying' ? 'block' : 'none'};margin-top:2px;">
            <div style="width:100%;height:7px;background:var(--border);border-radius:999px;overflow:hidden;">
              <div id="ota-progress-bar" style="width:${ota.progress || 0}%;height:100%;background:var(--brand);transition:width 140ms linear;"></div>
            </div>
          </div>
        </div>

        <div class="toggle-row">
          <div class="toggle-info">
            <div class="toggle-title">التحديث التلقائي المباشر</div>
            <div class="toggle-desc">${isApkOta ? 'يفحص ويثبّت تحديثات الواجهة في الخلفية عند توفر الإنترنت فقط' : 'تطبيق أي إصدار جديد يُنشر على Netlify فوراً دون تدخل'}</div>
          </div>
          <label class="switch">
            <input type="checkbox" id="s-auto-update" ${settings.autoUpdate ? 'checked' : ''} />
            <span class="switch-track"></span>
          </label>
        </div>

        ${
          isApkOta
            ? `<div class="field">
                <label for="s-ota-url">رابط خادم التحديثات (اختياري — Netlify)</label>
                <input
                  type="url"
                  id="s-ota-url"
                  class="input"
                  dir="ltr"
                  placeholder="اتركه فارغاً لاستخدام GitHub Releases تلقائياً"
                  value="${escapeHtml(customOtaUrl)}"
                />
              </div>`
            : ''
        }

        <div class="form-grid-2">
          <button type="button" class="btn btn-soft" id="btn-check-update">
            ${icon('refresh')} <span>${ota.status === 'checking' || ota.status === 'downloading' || updater.checking ? 'جاري الفحص...' : 'التحقق من وجود تحديثات'}</span>
          </button>
          ${
            updater.canInstall && !isApkOta
              ? `<button type="button" class="btn btn-primary" id="btn-install-pwa">${icon('download')} تثبيت التطبيق</button>`
              : `<button type="button" class="btn btn-secondary" id="btn-force-reload">${icon('zap')} تحديث الكاش فوراً</button>`
          }
        </div>
      </section>`;
      })()}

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
          <span class="text-xs text-muted">يكتشف التطبيق تلقائياً أحدث نموذج مستقر عبر <code dir="ltr">/v1beta/models</code> مع تبديل صامت تلقائي عند أخطاء <code dir="ltr">404 / 429 / 503</code>. عند النشر على Netlify يفضّل ضبط <code dir="ltr">GEMINI_API_KEY</code> في متغيرات البيئة.</span>
        </div>
        <div class="field">
          <label for="s-ai-model-pref">نموذج الذكاء الاصطناعي</label>
          <select id="s-ai-model-pref" class="select">
            <option value="auto" ${(settings.aiModelPreference || 'auto') === 'auto' ? 'selected' : ''}>تلقائي (أحدث نموذج متاح)</option>
            <option value="flash" ${settings.aiModelPreference === 'flash' ? 'selected' : ''}>سريع (Flash) — الأفضل للكاشير والردود الفورية</option>
            <option value="pro" ${settings.aiModelPreference === 'pro' ? 'selected' : ''}>احترافي (Pro) — الأفضل لتدقيق الفواتير المعقدة والتحليل</option>
          </select>
          <div class="row-between" style="gap:8px;align-items:center;margin-top:4px;flex-wrap:wrap;">
            <span class="text-xs text-muted">
              النموذج النشط حالياً:
              <code id="s-active-model-name" dir="ltr" style="font-weight:700;color:var(--primary);">${escapeHtml(getActiveGeminiModel() || 'لم يُكتشف بعد (سيُحدّد تلقائياً)')}</code>
            </span>
            <button type="button" class="btn btn-outlined btn-sm" id="btn-refresh-ai-model" style="padding:2px 8px;min-height:28px;font-size:11px;">
              ${icon('refresh')} تحديث القائمة
            </button>
          </div>
        </div>
        <div class="divider"></div>
        <div class="row-between wrap" style="gap:10px;align-items:center;">
          <div class="row" style="gap:10px;align-items:center;min-width:0;">
            <img
              id="s-ai-avatar-preview"
              src="${escapeHtml(getAssistantAvatarUrl())}"
              alt="صورة المساعد"
              style="width:44px;height:44px;border-radius:999px;object-fit:cover;border:2px solid #0d3b94;box-shadow:0 0 0 2px rgba(229,125,0,0.4);flex-shrink:0;background:#fff;"
            />
            <div style="min-width:0;">
              <div class="text-sm fw-bold">صورة الأيقونة العائمة</div>
              <div class="text-xs text-muted">غيّر صورة المساعد الذكي من معرض هاتفك</div>
            </div>
          </div>
          <div class="row" style="gap:8px;">
            <button type="button" class="btn btn-soft btn-sm" id="btn-pick-ai-avatar">
              ${icon('image')} تغيير الصورة
            </button>
            <button type="button" class="btn btn-outlined btn-sm" id="btn-reset-ai-avatar" style="${hasCustomAssistantAvatar() ? '' : 'display:none;'}">
              افتراضي
            </button>
            <input type="file" id="input-ai-avatar-file" accept="image/*" class="sr-only" />
          </div>
        </div>
      </section>

      <!-- Document Design & Preview Entry Card -->
      <section class="card stack-sm" id="thermal-settings-card">
        <div class="row-between">
          <h3 class="section-title">${icon('printer')} تصميم المستندات والمعاينة</h3>
          <span class="badge badge-neutral" id="th-settings-badge" dir="ltr">${thermalPrefs.paperSize === 'a4' ? 'A4' : `${thermalPrefs.paperSize}mm`} • ${escapeHtml(bodyFontLabel)}</span>
        </div>
        <p class="text-xs text-muted" style="margin:0;">
          تحكم كامل بقالب البكرة، شكل الخلايا، التخطيط، إطار الصفحة، الشعار، الخطوط الـ 9، عرض البيانات، الكلمات الدلالية والتواقيع لـ <strong>فاتورة المبيعات</strong> و<strong>سند مدقق المشتريات</strong>.
        </p>
        <div class="card-subtle row-between text-xs" style="gap:8px;flex-wrap:wrap;">
          <span>القالب: <strong>${tplLabel}</strong></span>
          <span>التخطيط: <strong>${layoutLabels[thermalPrefs.docLayout] || 'عمودان'}</strong></span>
          <span>الخط: <strong>${escapeHtml(bodyFontLabel)}</strong></span>
          <span>الشعار: <strong>${thermalPrefs.logoBase64 ? 'مرفوع' : 'بدون'}</strong></span>
        </div>
        <div class="form-grid-2 mt-1">
          <button type="button" class="btn btn-primary" id="btn-open-print-designer">
            ${icon('edit')} فتح تصميم المستندات
          </button>
          <button type="button" class="btn btn-soft" id="btn-th-quick-preview">
            ${icon('eye')} معاينة سريعة
          </button>
        </div>
      </section>

      <!-- Classic Bluetooth SPP Printer (APK Mode) / Auto-Switch Status -->
      ${(() => {
        const isApk = isClassicSppAvailable();
        const savedPrinter = getSavedClassicPrinterLocal();
        return `
      <section class="card stack-sm" id="classic-bt-settings-card">
        <div class="row-between">
          <h3 class="section-title">${icon('printer')} طابعة البلوتوث الكلاسيكي (SPP)</h3>
          <span class="badge ${isApk ? 'badge-ok' : 'badge-neutral'}">${isApk ? 'وضع APK — فائق السرعة' : 'وضع المتصفح — Web BLE'}</span>
        </div>
        <div class="card-subtle stack-sm text-xs">
          <div class="row-between">
            <span class="text-muted">محرك الطباعة النشط تلقائياً</span>
            <strong>${isApk ? 'Classic Bluetooth SPP (2048B / خيط خلفي)' : 'Web Bluetooth (100B / 20ms مؤكّد)'}</strong>
          </div>
          <div class="row-between">
            <span class="text-muted">الطابعة الافتراضية</span>
            <strong id="classic-bt-saved-label" dir="auto">${savedPrinter ? `${escapeHtml(savedPrinter.name)} (${escapeHtml(savedPrinter.address)})` : 'غير محددة بعد'}</strong>
          </div>
        </div>
        ${
          isApk
            ? `<div class="form-grid-2">
                <button type="button" class="btn btn-primary btn-sm" id="btn-pick-classic-bt">
                  ${icon('printer')} ${savedPrinter ? 'تغيير الطابعة المقترنة' : 'اختيار الطابعة المقترنة'}
                </button>
                <button type="button" class="btn btn-secondary btn-sm" id="btn-clear-classic-bt" ${savedPrinter ? '' : 'disabled'}>
                  ${icon('trash')} مسح الافتراضية
                </button>
              </div>`
            : `<p class="text-xs text-muted" style="margin:0;">
                عند فتح التطبيق كـ <strong>APK</strong> مثبّت، يتحوّل زر «طباعة» تلقائياً للبلوتوث الكلاسيكي المباشر (SPP) مع خدمة أمامية و<code>PARTIAL_WAKE_LOCK</code> لطباعة الفاتورة في 1–2 ثانية حتى عند إطفاء الشاشة.
              </p>`
        }
      </section>`;
      })()}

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
            <input id="s-tax" type="text" inputmode="decimal" enterkeyhint="next" data-kb-label="الضريبة الافتراضية" class="input num" value="${escapeHtml(settings.defaultTaxRate ?? 0)}" />
          </div>
        </div>
        <div class="form-grid-2">
          <div class="field">
            <label for="s-tol">هامش التقريب المسموح</label>
            <input id="s-tol" type="text" inputmode="decimal" enterkeyhint="next" data-kb-label="هامش التقريب" class="input num" value="${escapeHtml(settings.roundingTolerance ?? 5)}" />
          </div>
          <div class="field">
            <label for="s-spike">تنبيه ارتفاع السعر (%)</label>
            <input id="s-spike" type="text" inputmode="decimal" enterkeyhint="done" data-kb-label="نسبة ارتفاع السعر" class="input num" value="${escapeHtml(settings.priceSpikeThreshold ?? 10)}" />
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

      <!-- Full Backup & Restore (All IndexedDB Stores + localStorage) -->
      <section class="card stack-sm" id="backup-restore-card">
        <div class="row-between">
          <h3 class="section-title">${icon('download')} النسخ الاحتياطي واستعادة البيانات</h3>
          <span class="badge badge-info">JSON شامل</span>
        </div>
        <p class="text-xs text-muted" style="margin:0;">
          ينقل جميع بيانات التطبيق بالكامل (فواتير المشتريات، الأصناف، سجل الكاشير، أسعار البيع، وإعدادات الطباعة والتطبيق) بين المتصفح ونسخة الـ APK أو أي جهاز آخر.
        </p>

        <div class="stack-sm">
          <div class="text-xs fw-bold" style="color:var(--ink-secondary);">التصدير (حفظ نسخة احتياطية):</div>
          <div class="form-grid-2">
            <button type="button" class="btn btn-primary btn-sm" id="btn-backup-export-file">
              ${icon('download')} تصدير ملف (.json)
            </button>
            <button type="button" class="btn btn-soft btn-sm" id="btn-backup-copy-text">
              ${icon('copy')} نسخ كنص (للحافظة)
            </button>
          </div>
        </div>

        <div class="divider" style="margin:4px 0;"></div>

        <div class="stack-sm">
          <div class="text-xs fw-bold" style="color:var(--ink-secondary);">الاستيراد والاستعادة:</div>
          <button type="button" class="btn btn-secondary btn-block btn-sm" id="btn-backup-import-file">
            ${icon('upload')} استعادة من ملف (.json)
          </button>
          <input type="file" id="backup-file-input" accept=".json,application/json,text/plain" class="sr-only" />

          <div class="field" style="margin-top:4px;">
            <label for="backup-paste-input">أو لصق نص النسخة الاحتياطية</label>
            <textarea
              id="backup-paste-input"
              class="textarea"
              dir="ltr"
              placeholder='{"app":"altaawon-invoice-auditor","indexedDB":{...},"localStorage":{...}}'
              style="min-height:84px;font-size:0.74rem;font-family:monospace;"
            ></textarea>
          </div>
          <button type="button" class="btn btn-primary btn-block btn-sm" id="btn-backup-restore-text">
            ${icon('checkCircle')} استعادة الآن
          </button>
        </div>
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
      root.querySelector('#btn-open-print-designer')?.addEventListener('click', () => {
        onOpenPrintDesigner?.();
      });

      root.querySelector('#btn-th-quick-preview')?.addEventListener('click', () => {
        openThermalPreviewModal(sampleInvoice, settings, getThermalSettings());
      });

      root.querySelector('#btn-pick-classic-bt')?.addEventListener('click', () => {
        openClassicPrinterPickerModal({
          onSelect(printer) {
            const lbl = root.querySelector('#classic-bt-saved-label');
            if (lbl) lbl.textContent = `${printer.name} (${printer.address})`;
            const clearBtn = root.querySelector('#btn-clear-classic-bt');
            if (clearBtn) clearBtn.disabled = false;
            const pickBtn = root.querySelector('#btn-pick-classic-bt');
            if (pickBtn) pickBtn.innerHTML = `${icon('printer')} تغيير الطابعة المقترنة`;
            showToast(`تم حفظ "${printer.name}" كطابعة افتراضية`, 'ok');
          },
        });
      });

      root.querySelector('#btn-clear-classic-bt')?.addEventListener('click', async () => {
        await clearDefaultClassicPrinter();
        const lbl = root.querySelector('#classic-bt-saved-label');
        if (lbl) lbl.textContent = 'غير محددة بعد';
        const clearBtn = root.querySelector('#btn-clear-classic-bt');
        if (clearBtn) clearBtn.disabled = true;
        const pickBtn = root.querySelector('#btn-pick-classic-bt');
        if (pickBtn) pickBtn.innerHTML = `${icon('printer')} اختيار الطابعة المقترنة`;
        showToast('تم مسح الطابعة الافتراضية', 'default');
      });

      // ===== Full Backup & Restore Handlers (IndexedDB + localStorage) =====
      const confirmAndRestoreBackup = (rawJsonText, sourceLabel = 'النسخة الاحتياطية') => {
        const check = parseAndValidateBackup(rawJsonText);
        if (!check.ok) {
          showToast(check.error, 'danger', 4200);
          return;
        }
        const { counts, exportedAt, payload } = check;
        const exportedDisplay = exportedAt
          ? new Date(exportedAt).toLocaleString('ar-YE', {
              year: 'numeric',
              month: 'short',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            })
          : 'غير محدد';

        openModal({
          title: 'تأكيد استعادة النسخة الاحتياطية',
          bodyHtml: `
            <div class="stack-sm">
              <div class="alert-item warn">
                ${icon('alertTriangle')}
                <div>
                  <div class="alert-title">تنبيه: سيتم استبدال البيانات الحالية</div>
                  <div class="alert-desc">عند التأكيد سيتم مسح البيانات المحلية الحالية على هذا الجهاز واستبدالها بمحتوى <strong>${escapeHtml(sourceLabel)}</strong>، ثم إعادة تحميل التطبيق تلقائياً.</div>
                </div>
              </div>
              <div class="card-subtle stack-sm text-xs">
                <div class="row-between"><span>تاريخ النسخة</span><strong>${escapeHtml(exportedDisplay)}</strong></div>
                <div class="row-between"><span>فواتير المشتريات</span><strong class="num">${counts.invoices}</strong></div>
                <div class="row-between"><span>مبيعات الكاشير</span><strong class="num">${counts.sales}</strong></div>
                <div class="row-between"><span>أسعار البيع المحفوظة</span><strong class="num">${counts.salePrices}</strong></div>
                <div class="row-between"><span>الأصناف المضافة يدوياً</span><strong class="num">${counts.customItems}</strong></div>
                <div class="row-between"><span>إعدادات قاعدة البيانات</span><strong class="num">${counts.settings}</strong></div>
                <div class="row-between"><span>مفاتيح localStorage (الطباعة والمظهر)</span><strong class="num">${counts.localStorageKeys}</strong></div>
              </div>
            </div>
          `,
          footerHtml: `
            <div style="display:flex;gap:8px;width:100%;">
              <button type="button" class="btn btn-primary flex-1" id="btn-confirm-restore-go">
                ${icon('checkCircle')} تأكيد الاستعادة الآن
              </button>
              <button type="button" class="btn btn-secondary" data-modal-close>إلغاء</button>
            </div>
          `,
          onMount(modalRoot) {
            modalRoot.querySelector('#btn-confirm-restore-go')?.addEventListener('click', async (ev) => {
              const btn = ev.currentTarget;
              btn.disabled = true;
              btn.innerHTML = '<span class="spinner"></span> جاري الاستعادة...';
              try {
                await restoreFullBackup(payload);
                closeModal();
                showToast('تمت استعادة جميع البيانات بنجاح — جاري إعادة التحميل...', 'ok', 2500);
                setTimeout(() => {
                  window.location.reload();
                }, 550);
              } catch (err) {
                btn.disabled = false;
                btn.innerHTML = `${icon('checkCircle')} تأكيد الاستعادة الآن`;
                showToast(err?.message || 'حدث خطأ أثناء الاستعادة', 'danger', 4000);
              }
            });
          },
        });
      };

      root.querySelector('#btn-backup-export-file')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        try {
          const { filename, bytes } = await exportBackupToFile();
          showToast(`تم تنزيل ${filename} (${formatBytes(bytes)})`, 'ok', 3500);
        } catch (err) {
          showToast(err?.message || 'تعذر تصدير النسخة الاحتياطية', 'danger');
        } finally {
          btn.disabled = false;
        }
      });

      root.querySelector('#btn-backup-copy-text')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        try {
          const res = await copyBackupToClipboard();
          if (res.ok) {
            showToast(`تم نسخ النسخة الاحتياطية كاملة إلى الحافظة (${formatBytes(res.bytes)})`, 'ok', 3500);
          } else {
            showToast('تعذر النسخ التلقائي للحافظة — استخدم تصدير ملف (.json)', 'warn', 3800);
          }
        } catch (err) {
          showToast(err?.message || 'تعذر نسخ النسخة الاحتياطية', 'danger');
        } finally {
          btn.disabled = false;
        }
      });

      const backupFileInput = root.querySelector('#backup-file-input');
      root.querySelector('#btn-backup-import-file')?.addEventListener('click', () => {
        backupFileInput?.click();
      });
      backupFileInput?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const text = await file.text();
          confirmAndRestoreBackup(text, file.name || 'ملف النسخة الاحتياطية');
        } catch {
          showToast('تعذر قراءة الملف المختار', 'danger');
        } finally {
          e.target.value = '';
        }
      });

      root.querySelector('#btn-backup-restore-text')?.addEventListener('click', () => {
        const text = root.querySelector('#backup-paste-input')?.value || '';
        confirmAndRestoreBackup(text, 'النص الملصوق');
      });

      root.querySelector('#s-auto-update')?.addEventListener('change', (e) => {
        onSaveSettings({ autoUpdate: e.target.checked });
      });

      // Live OTA status subscription (updates version, status label & progress bar in place)
      const otaUrlInput = root.querySelector('#s-ota-url');
      otaUrlInput?.addEventListener('change', (e) => {
        const saved = setCustomOtaUrl(e.target.value);
        e.target.value = saved;
        showToast(saved ? 'تم حفظ رابط خادم التحديثات المخصص' : 'تمت العودة إلى GitHub Releases تلقائياً', 'ok');
      });

      const unsubscribeOta = subscribeLiveUpdater((ota) => {
        const verEl = root.querySelector('#ota-current-version');
        if (verEl && ota.activeBundleVersion) verEl.textContent = ota.activeBundleVersion;

        const lbl = root.querySelector('#ota-status-label');
        if (lbl) {
          lbl.textContent = ota.statusText || 'جاهز للتحقق';
          lbl.style.color =
            ota.status === 'up_to_date'
              ? 'var(--ok)'
              : ota.status === 'downloading' || ota.status === 'applying' || ota.status === 'checking'
                ? 'var(--brand)'
                : ota.status === 'error'
                  ? 'var(--danger)'
                  : 'var(--ink-muted)';
        }

        const pWrap = root.querySelector('#ota-progress-wrap');
        const pBar = root.querySelector('#ota-progress-bar');
        const showBar = ota.status === 'downloading' || ota.status === 'applying';
        if (pWrap) pWrap.style.display = showBar ? 'block' : 'none';
        if (pBar) pBar.style.width = `${Math.max(0, Math.min(100, ota.progress || 0))}%`;

        const checkBtnSpan = root.querySelector('#btn-check-update span');
        const checkBtn = root.querySelector('#btn-check-update');
        const busy = ota.status === 'checking' || ota.status === 'downloading' || ota.status === 'applying';
        if (checkBtn) checkBtn.disabled = busy;
        if (checkBtnSpan) {
          checkBtnSpan.textContent = busy
            ? ota.status === 'downloading'
              ? `جاري التحميل... ${ota.progress || 0}%`
              : 'جاري الفحص...'
            : 'التحقق من وجود تحديثات';
        }
      });

      root.querySelector('#btn-check-update')?.addEventListener('click', async () => {
        if (isNativeOtaSupported()) {
          if (otaUrlInput) {
            setCustomOtaUrl(otaUrlInput.value);
          }
          const res = await checkAndApplyLiveUpdate({
            manual: true,
            autoApply: true,
            onToast: showToast,
          });
          if (res.status === 'up_to_date') {
            showToast('التطبيق محدّث لآخر إصدار', 'ok');
          } else if (res.status === 'offline') {
            showToast('لا يوجد اتصال بالإنترنت لفحص التحديثات', 'warn');
          } else if (res.status === 'error') {
            showToast(res.error || 'تعذر التحقق من التحديثات', 'danger', 3800);
          }
          return;
        }

        const res = await checkForUpdates({ manual: true, autoApply: false });
        if (res.status === 'update_available') {
          showToast('تم العثور على إصدار جديد! اضغط تحديث الكاش لتطبيقه.', 'ok');
        } else if (res.status === 'up_to_date' || res.status === 'ok') {
          showToast('التطبيق محدّث لآخر إصدار', 'ok');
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

      ['#s-tax', '#s-tol', '#s-spike'].forEach((sel) => {
        const el = root.querySelector(sel);
        el?.addEventListener('focus', () => {
          setTimeout(() => {
            if (document.activeElement !== el) return;
            try {
              el.select();
              el.setSelectionRange?.(0, String(el.value || '').length);
            } catch {
              // ignore
            }
          }, 30);
        });
      });

      // Floating Smart Assistant avatar picker
      const aiAvatarInput = root.querySelector('#input-ai-avatar-file');
      const aiAvatarPreview = root.querySelector('#s-ai-avatar-preview');
      const aiAvatarResetBtn = root.querySelector('#btn-reset-ai-avatar');
      root.querySelector('#btn-pick-ai-avatar')?.addEventListener('click', () => {
        aiAvatarInput?.click();
      });
      aiAvatarInput?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        try {
          const dataUrl = await compressAssistantAvatarFile(file);
          setAssistantAvatarUrl(dataUrl);
          if (aiAvatarPreview) aiAvatarPreview.src = dataUrl;
          if (aiAvatarResetBtn) aiAvatarResetBtn.style.display = '';
          showToast('تم تحديث صورة المساعد العائم', 'ok');
        } catch (err) {
          showToast(err?.message || 'تعذر تحديث الصورة', 'danger');
        }
      });
      aiAvatarResetBtn?.addEventListener('click', () => {
        clearAssistantAvatarUrl();
        if (aiAvatarPreview) aiAvatarPreview.src = getAssistantAvatarUrl();
        aiAvatarResetBtn.style.display = 'none';
        showToast('تمت استعادة الصورة الافتراضية', 'ok');
      });

      const modelPrefSelect = root.querySelector('#s-ai-model-pref');
      const geminiKeyInput = root.querySelector('#s-gemini-key');
      const refreshModelBtn = root.querySelector('#btn-refresh-ai-model');

      const updateActiveModelLabel = (text) => {
        const labelEl = document.getElementById('s-active-model-name');
        if (labelEl) labelEl.textContent = text;
      };

      const probeActiveModel = async ({ forceRefresh = false, showFeedback = false, apiKeyOverride = null, prefOverride = null } = {}) => {
        const apiKey = String(apiKeyOverride !== null ? apiKeyOverride : geminiKeyInput?.value || '').trim();
        const preference = prefOverride !== null ? prefOverride : modelPrefSelect?.value || 'auto';
        if (apiKey.length <= 10) {
          if (showFeedback) showToast('أدخل مفتاح Gemini API أولاً لاكتشاف النماذج المتاحة', 'warn');
          return;
        }
        if (!navigator.onLine) {
          if (showFeedback) showToast('لا يوجد اتصال بالإنترنت لفحص النماذج حالياً', 'warn');
          return;
        }
        if (refreshModelBtn) refreshModelBtn.disabled = true;
        updateActiveModelLabel('جاري الفحص...');
        try {
          const models = await discoverAvailableModels(apiKey, { preference, forceRefresh });
          if (models.length > 0) {
            setActiveGeminiModel(models[0]);
            updateActiveModelLabel(models[0]);
            if (showFeedback) showToast(`تم تحديد أحدث نموذج متاح: ${models[0]}`, 'ok');
          } else {
            const fallbackLabel = getActiveGeminiModel() || 'لم يُكتشف بعد (سيُحدّد تلقائياً)';
            updateActiveModelLabel(fallbackLabel);
            if (showFeedback) showToast('تعذر جلب قائمة النماذج — تأكد من صلاحية مفتاح API', 'warn');
          }
        } finally {
          const btnNow = document.getElementById('btn-refresh-ai-model');
          if (btnNow) btnNow.disabled = false;
        }
      };

      modelPrefSelect?.addEventListener('change', () => {
        const apiKey = String(geminiKeyInput?.value || '').trim();
        if (apiKey.length > 10 && navigator.onLine) {
          probeActiveModel({ forceRefresh: false, showFeedback: false });
        }
      });

      refreshModelBtn?.addEventListener('click', () => {
        probeActiveModel({ forceRefresh: true, showFeedback: true });
      });

      root.querySelector('#btn-save-settings')?.addEventListener('click', () => {
        if (otaUrlInput) {
          setCustomOtaUrl(otaUrlInput.value);
        }
        const nextKey = root.querySelector('#s-gemini-key').value.trim();
        const nextPref = root.querySelector('#s-ai-model-pref')?.value || 'auto';
        const keyChanged = nextKey !== String(settings.geminiApiKey || '').trim();
        const prefChanged = nextPref !== String(settings.aiModelPreference || 'auto');
        if (keyChanged) clearGeminiModelCache();

        onSaveSettings({
          aiMode: root.querySelector('#s-ai-mode').value,
          aiModelPreference: nextPref,
          geminiApiKey: nextKey,
          storeName: root.querySelector('#s-store').value.trim() || 'متجرنا',
          defaultCurrency: root.querySelector('#s-currency').value,
          defaultTaxRate: Math.max(0, toNumber(root.querySelector('#s-tax').value, 0)),
          roundingTolerance: Math.max(0, toNumber(root.querySelector('#s-tol').value, 0)),
          priceSpikeThreshold: Math.max(1, toNumber(root.querySelector('#s-spike').value, 10)),
          theme: root.querySelector('#s-theme').value,
        });
        showToast('تم حفظ الإعدادات بنجاح', 'ok');

        if ((keyChanged || prefChanged) && nextKey.length > 10 && navigator.onLine) {
          setTimeout(() => {
            probeActiveModel({
              forceRefresh: keyChanged,
              showFeedback: false,
              apiKeyOverride: nextKey,
              prefOverride: nextPref,
            });
          }, 80);
        }
      });

      root.querySelector('#btn-load-demo')?.addEventListener('click', () => {
        onLoadDemo?.();
      });

      root.querySelector('#btn-clear-all')?.addEventListener('click', () => {
        if (confirm('تحذير: سيتم مسح جميع الفواتير المحفوظة محلياً. هل تريد المتابعة؟')) {
          onClearAll?.();
        }
      });

      return () => {
        unsubscribeOta();
      };
    },
  };
}
