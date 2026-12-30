// Settings View — AI configuration, Audit rules, Thermal Print Settings, Instant PWA updates, Install Android App, & Local Storage Manager
import {
  clearGeminiModelCache,
  setActiveGeminiModel,
} from '../core/ai.js';
import {
  BACKUP_DIR,
  BACKUP_SAVED_MESSAGE,
  buildBackupPayload,
  createAndSaveBackup,
  deleteSavedBackupFile,
  exportExcelReportFile,
  formatLastDriveBackupDisplay,
  formatLastShareBackupDisplay,
  MAX_BACKUP_FILE_BYTES,
  getBackupStatusInfo,
  getCurrentStoreSummary,
  getIncludeApiKeyPref,
  isNativeFilesystemAvailable,
  listSavedBackups,
  pruneAutoSafetyBackups,
  readSavedBackupJson,
  safeRestoreBackup,
  sendBackupToTelegramOrShare,
  setIncludeApiKeyPref,
  setLastBackupAt,
  shareBackupToDrive,
  shareImagesBackup,
  shareSavedBackupFile,
  validateAndParseBackup,
} from '../core/backupService.js';
import {
  connectGoogleDrive,
  disconnectGoogleDrive,
  getDriveAccountEmail,
  isDriveAutoEnabled,
  isDriveAutoSupported,
  isDriveConnected,
  maybeAutoUploadToDrive,
  setDriveAutoEnabled,
  uploadBackupToDriveAuto,
} from '../core/googleDrive.js';
import {
  confirmAndRestoreImagesJson,
  executeImagesBackupNow,
  openDriveRestoreModal,
  openImagesRestoreSourceModal,
} from './backupSettingsView.js';
import { icon } from '../core/icons.js';
import {
  checkAndApplyLiveUpdate,
  forceApplyPendingLiveUpdate,
  getCustomOtaUrl,
  getLiveUpdaterState,
  isNativeOtaSupported,
  resetCustomOtaUrl,
  setCustomOtaUrl,
  subscribeLiveUpdater,
  validateCustomOtaUrl,
} from '../core/liveUpdater.js';
import {
  clearDefaultClassicPrinter,
  getSavedClassicPrinterLocal,
  isClassicSppAvailable,
} from '../core/nativeBluetoothPrinter.js';
import { getCustomItemsSync } from '../core/db.js';
import { getDocFontMeta, getThermalSettings } from '../core/thermalSettings.js';
import { applyInstantUpdate, checkForUpdates, triggerInstallPrompt } from '../core/updater.js';
import { CURRENCIES, copyToClipboard, escapeHtml, formatBytes, toNumber } from '../core/utils.js';
import {
  closeModal,
  openClassicPrinterPickerModal,
  openModal,
  openThermalPreviewModal,
  showToast,
} from './modals.js';

// تعديلات إعدادات غير محفوظة: تمنع إعادة رسم المحدّث من مسحها وتُظهر
// مؤشر «تعديلات غير محفوظة» وشريط الحفظ اللاصق (المرحلة 4).
let settingsFormDirty = false;
export function isSettingsFormDirty() {
  return settingsFormDirty;
}
function setSettingsFormDirty(next) {
  settingsFormDirty = Boolean(next);
}

// Inner HTML of the Google Drive box. Re-rendered in place after
// connect/unlink so buttons/labels always match the real link state
// without leaving the settings screen.
function driveBoxInnerHtml({ driveAutoSupported, driveConnected, driveAutoOn, selectedDriveFormat }) {
  const email = getDriveAccountEmail();
  return `
            ${
              driveAutoSupported
                ? `<p class="text-xs text-muted" style="margin:0;" id="bk-drive-auto-status" aria-live="polite">${
                    driveConnected
                      ? `حساب <bdi>Google Drive</bdi> مرتبط${email ? ` (<bdi dir="ltr">${escapeHtml(email)}</bdi>)` : ''}. تُرفع النسخة تلقائياً عند إنشاء نسخة محلية جديدة (دون مفتاح Gemini أبداً).`
                      : 'اربط حساب Google مرة واحدة، وبعدها تُرفع النسخ إلى <bdi>Drive</bdi> تلقائياً دون أي خطوة يدوية.'
                  }</p>
            <button type="button" class="btn bk-drive-btn btn-block btn-sm" id="btn-drive-connect">
              ${icon('cloudUpload')} ${driveConnected ? 'رفع نسخة الآن إلى Drive تلقائياً' : 'ربط حساب <bdi>Google Drive</bdi>'}
            </button>
            <label class="row" style="gap:8px;align-items:center;font-size:0.8rem;">
              <input type="checkbox" id="chk-drive-auto" ${driveAutoOn ? 'checked' : ''} ${driveConnected ? '' : 'disabled'} />
              رفع تلقائي عند إنشاء نسخة احتياطية
            </label>
            ${
              driveConnected
                ? `<button type="button" class="btn btn-secondary btn-block btn-sm" id="btn-drive-disconnect">إيقاف الرفع على هذا الجهاز</button>
            <p class="text-xs text-muted" style="margin:0;">إيقاف الرفع يفصل هذا الجهاز فقط؛ صلاحية التطبيق داخل حساب Google تبقى كما هي ويمكن إلغاؤها من إعدادات حساب Google (الأمان ← وصول الطرف الثالث).</p>`
                : ''
            }
            <p class="text-xs text-muted" style="margin:0;">أو احفظ يدوياً عبر نافذة المشاركة:</p>`
                : `<p class="text-xs text-muted" style="margin:0;">الرفع التلقائي إلى Drive يتطلب تثبيت APK الجديد. حتى ذلك الحين يمكنك الحفظ يدوياً عبر نافذة المشاركة:</p>`
            }
            <div class="bk-format-seg" role="group" aria-label="نوع الملف المراد رفعه إلى Drive">
              <button type="button" class="bk-format-pill ${selectedDriveFormat === 'json' ? 'active' : ''}" data-bk-drive-fmt="json" aria-pressed="${selectedDriveFormat === 'json'}">ملف استعادة (<bdi>.json</bdi>)</button>
              <button type="button" class="bk-format-pill ${selectedDriveFormat === 'xlsx' ? 'active' : ''}" data-bk-drive-fmt="xlsx" aria-pressed="${selectedDriveFormat === 'xlsx'}">تقرير <bdi>Excel</bdi> (<bdi>.xlsx</bdi>)</button>
            </div>
            <button type="button" class="btn bk-drive-btn btn-block btn-sm" id="btn-backup-save-drive">
              ${icon('cloudUpload')} حفظ النسخة في <bdi>Google Drive</bdi>
            </button>
            <p class="text-xs text-muted" style="margin:0;">اختر «حفظ في Drive / Save to Drive» من القائمة لحفظ النسخة في حسابك السحابي.</p>
            <p class="text-xs text-muted" style="margin:0;">آخر رفع تلقائي إلى <bdi>Drive</bdi>: <strong class="num" id="bk-drive-last-display">${escapeHtml(formatLastDriveBackupDisplay())}</strong></p>
            <p class="text-xs text-muted" style="margin:0;">آخر مشاركة/حفظ عبر المشاركة: <strong class="num" id="bk-share-last-display">${escapeHtml(formatLastShareBackupDisplay())}</strong></p>
  `;
}

export function renderSettingsView({
  settings,
  updater,
  storageStats,
  sampleInvoice = null,
  onSaveSettings,
  onOpenPrintDesigner,
  onOpenBackupSettings,
  onOpenItems,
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

  const bkStatus = getBackupStatusInfo();
  const driveAutoSupported = isDriveAutoSupported();
  const driveConnected = isDriveConnected();
  const driveAutoOn = isDriveAutoEnabled();
  const bkIncludeApiKey = getIncludeApiKeyPref();
  const hasNativeBackupFs = isNativeFilesystemAvailable();
  const catalogItemsCount = getCustomItemsSync().length;

  const html = `
    <div class="stack view-enter settings-pro-view">
      <div class="sap-settings-tophead">
        <span class="sap-settings-tophead-ic">${icon('settings')}</span>
        <div style="min-width:0;">
          <h2 class="sap-settings-title">الإعدادات</h2>
          <p class="sap-settings-sub">تهيئة المنشأة، الأصناف، النسخ الاحتياطي، الطباعة، الذكاء الاصطناعي والنظام</p>
        </div>
      </div>

      <div class="sap-group-label">الإعدادات العامة والمنشأة</div>

      <!-- Items Catalog & Smart Accountant Pro Excel Import -->
      <button type="button" class="sap-nav-row" id="btn-open-items-settings">
        <span class="sap-nav-row-ic">${icon('package')}</span>
        <span class="sap-nav-row-body">
          <span class="sap-nav-row-title">الأصناف واستيراد إكسل</span>
          <span class="sap-nav-row-sub">رفع قائمة المحاسب الذكي برو (<bdi>.xlsx</bdi>) • <span class="num">${catalogItemsCount}</span> صنف محفوظ</span>
        </span>
        <span class="sap-nav-row-chev">${icon('chevronLeft')}</span>
      </button>

      <!-- Store & Audit Rules -->
      <section class="card stack-sm" data-acc="audit" data-acc-open="true">
        <h3 class="section-title">${icon('shield')} قواعد التدقيق الافتراضية والمنشأة</h3>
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
            <input id="s-tax" type="text" inputmode="decimal" min="0" max="100" aria-describedby="s-tax-hint" enterkeyhint="next" data-kb-label="الضريبة الافتراضية" class="input num" value="${escapeHtml(settings.defaultTaxRate ?? 0)}" />
            <span class="text-xs text-muted" id="s-tax-hint">بين 0 و100٪</span>
          </div>
        </div>
        <div class="form-grid-2">
          <div class="field">
            <label for="s-tol">هامش التقريب المسموح</label>
            <input id="s-tol" type="text" inputmode="decimal" min="0" max="100000" aria-describedby="s-tol-hint" enterkeyhint="next" data-kb-label="هامش التقريب" class="input num" value="${escapeHtml(settings.roundingTolerance ?? 5)}" />
            <span class="text-xs text-muted" id="s-tol-hint">بين 0 و100000 من العملة الافتراضية</span>
          </div>
          <div class="field">
            <label for="s-spike">تنبيه ارتفاع السعر (%)</label>
            <input id="s-spike" type="text" inputmode="decimal" min="0" max="1000" aria-describedby="s-spike-hint" enterkeyhint="done" data-kb-label="نسبة ارتفاع السعر" class="input num" value="${escapeHtml(settings.priceSpikeThreshold ?? 10)}" />
            <span class="text-xs text-muted" id="s-spike-hint">بين 0 و1000٪</span>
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
        <p class="settings-dirty-indicator" data-dirty-indicator hidden aria-live="polite">تعديلات غير محفوظة</p>
        <button type="button" class="btn btn-primary btn-block mt-1" id="btn-save-settings">
          ${icon('checkCircle')} حفظ الإعدادات
        </button>
      </section>

      <div class="sap-group-label">النسخ الاحتياطي والسحابة</div>

      <!-- Professional Backup & Restore (Grouped Menu matching requested layout + v2/SHA-256 + Excel + Native Folder) -->
      <section class="card stack-sm" id="backup-restore-card" data-acc="backup" data-acc-open="true">
        <div class="row-between wrap" style="gap:6px;">
          <h3 class="section-title">${icon('shield')} النسخ الاحتياطي والاستعادة</h3>
          <span class="bk-status-badge ${bkStatus.badgeClass}" id="bk-status-badge">${escapeHtml(bkStatus.badgeText)}</span>
        </div>

        <div class="bk-meta-strip">
          <span>آخر نسخة: <strong class="num" id="bk-last-display">${escapeHtml(bkStatus.display)}</strong></span>
          <span class="text-xs text-muted">SHA-256 • v2</span>
        </div>

        <!-- Grouped Quick Menu (Screenshot 1 layout) -->
        <div class="bkm-group">
          <div class="bkm-group-title">النسخ الإحتياطي</div>
          <div class="bkm-list">
            <button type="button" class="bkm-row" id="btn-backup-export-file">
              <span class="bkm-ic">${icon('database')}</span>
              <span class="bkm-label">حفظ نسخة احتياطية على الهاتف</span>
              <span class="bkm-chev">${icon('chevronLeft')}</span>
            </button>
            <button type="button" class="bkm-row" id="btn-backup-telegram">
              <span class="bkm-ic">${icon('telegram')}</span>
              <span class="bkm-label">حفظ نسخة احتياطية على التلجرام</span>
              <span class="bkm-chev">${icon('chevronLeft')}</span>
            </button>
            <button type="button" class="bkm-row" id="btn-backup-share-menu">
              <span class="bkm-ic">${icon('share')}</span>
              <span class="bkm-label">مشاركة نسخة احتياطية</span>
              <span class="bkm-chev">${icon('chevronLeft')}</span>
            </button>
            <button type="button" class="bkm-row" id="btn-backup-import-file">
              <span class="bkm-ic">${icon('upload')}</span>
              <span class="bkm-label">إستعادة نسخة احتياطية</span>
              <span class="bkm-chev">${icon('chevronLeft')}</span>
            </button>
          </div>
        </div>

        <div class="bkm-group">
          <div class="bkm-group-title">جوجل درايف</div>
          <div class="bkm-list">
            <button type="button" class="bkm-row" id="btn-backup-drive-quick">
              <span class="bkm-ic bkm-ic-brand">${icon('googleDrive')}</span>
              <span class="bkm-label">جوجل درايف</span>
              <span class="bkm-chev">${icon('chevronLeft')}</span>
            </button>
            <button type="button" class="bkm-row" id="btn-open-backup-settings">
              <span class="bkm-ic bkm-ic-accent">${icon('settings')}</span>
              <span class="bkm-label">إعدادات جوجل درايف</span>
              <span class="bkm-chev">${icon('chevronLeft')}</span>
            </button>
            <button type="button" class="bkm-row" id="btn-restore-from-drive">
              <span class="bkm-ic bkm-ic-brand">${icon('cloudUpload')}</span>
              <span class="bkm-label">إستعادة نسخة احتياطية من جوجل درايف</span>
              <span class="bkm-chev">${icon('chevronLeft')}</span>
            </button>
          </div>
        </div>

        <div class="bkm-group">
          <div class="bkm-group-title">ملفات الصور المرفقة</div>
          <div class="bkm-list">
            <button type="button" class="bkm-row" id="btn-images-backup-drive">
              <span class="bkm-ic bkm-ic-brand">${icon('googleDrive')}</span>
              <span class="bkm-label">نسخ مجلد الصور الى جوجل درايف</span>
              <span class="bkm-chev">${icon('chevronLeft')}</span>
            </button>
            <button type="button" class="bkm-row" id="btn-images-share">
              <span class="bkm-ic">${icon('share')}</span>
              <span class="bkm-label">مشاركة مجلد الصور</span>
              <span class="bkm-chev">${icon('chevronLeft')}</span>
            </button>
            <button type="button" class="bkm-row" id="btn-images-restore">
              <span class="bkm-ic">${icon('image')}</span>
              <span class="bkm-label">إستعادة نسخة احتياطية للصور</span>
              <span class="bkm-chev">${icon('chevronLeft')}</span>
            </button>
          </div>
        </div>

        <input type="file" id="backup-file-input" accept=".json,application/json,text/plain" class="sr-only" />
        <input type="file" id="backup-images-file-input" accept=".json,application/json,text/plain" class="sr-only" />

        <!-- Extra Backup Tools (Excel / Copy / Paste / API Key / Manual Drive Share) -->
        <details class="bkm-details">
          <summary class="text-xs fw-bold text-muted" style="cursor:pointer;padding:6px 0;">خيارات إضافية (Excel • الحافظة • لصق JSON • مفتاح API)</summary>
          <div class="stack-sm mt-1">
            <label class="bk-api-toggle">
              <input type="checkbox" id="bk-include-api-key" ${bkIncludeApiKey ? 'checked' : ''} />
              <span>تضمين مفتاح <bdi>Gemini API</bdi> داخل ملف النسخة (اختياري)</span>
            </label>
            <div class="form-grid-2">
              <button type="button" class="btn btn-soft btn-sm" id="btn-backup-export-excel">
                ${icon('fileSpreadsheet')} تصدير <bdi>Excel</bdi> (<bdi>.xlsx</bdi>)
              </button>
              <button type="button" class="btn btn-secondary btn-sm" id="btn-backup-copy-text">
                ${icon('copy')} نسخ كنص
              </button>
            </div>
            <div class="bk-drive-box" id="bk-drive-box">
              ${driveBoxInnerHtml({ driveAutoSupported, driveConnected, driveAutoOn, selectedDriveFormat: 'json' })}
            </div>
            <textarea
              id="backup-paste-input"
              class="textarea"
              dir="ltr"
              placeholder='{"meta":{"schemaVersion":2,...},"data":{...},"integrity":{"sha256":"..."}}'
              style="min-height:76px;font-size:0.74rem;font-family:monospace;"
            ></textarea>
            <button type="button" class="btn btn-primary btn-block btn-sm" id="btn-backup-restore-text">
              ${icon('checkCircle')} فحص واستعادة النص
            </button>
          </div>
        </details>

        <!-- Saved backups on device (Arabic Documents folder + legacy folder) -->
        <div class="bk-section">
          <div class="row-between wrap" style="gap:6px;">
            <h4 class="bk-section-title" style="margin:0;">النسخ المحفوظة على الجهاز (المستندات / ${BACKUP_DIR})</h4>
            ${
              hasNativeBackupFs
                ? `<span class="row" style="gap:6px;">
                    <button type="button" class="btn btn-secondary btn-sm bk-small-act" id="btn-bk-prune-safety">${icon('trash')} تنظيف نسخ الأمان</button>
                    <button type="button" class="btn btn-secondary btn-sm bk-small-act" id="btn-bk-refresh-folder">${icon('refresh')} تحديث</button>
                  </span>`
                : ''
            }
          </div>
          <div id="bk-folder-list" class="bk-folder-list">
            ${
              hasNativeBackupFs
                ? `<div class="text-xs text-muted">جاري قراءة النسخ المحفوظة...</div>`
                : `<div class="text-xs text-muted">على المتصفح تُحفظ الملفات مباشرة في مجلد <strong>Downloads</strong>. تظهر قائمة المجلد الداخلي وإدارتها (مشاركة / استعادة / حذف) تلقائياً داخل تطبيق أندرويد.</div>`
            }
          </div>
        </div>
      </section>

      <div class="sap-group-label">الطباعة وتصميم المستندات</div>

      <!-- Classic Bluetooth SPP Printer (APK Mode) / Auto-Switch Status -->
      ${(() => {
        const isApk = isClassicSppAvailable();
        const savedPrinter = getSavedClassicPrinterLocal();
        return `
      <section class="card stack-sm" id="classic-bt-settings-card" data-acc="bluetooth-printer">
        <div class="row-between">
          <h3 class="section-title">${icon('printer')} طابعة البلوتوث الكلاسيكي (<bdi>SPP</bdi>)</h3>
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

      <!-- Document Design & Preview Entry Card -->
      <section class="card stack-sm" id="thermal-settings-card" data-acc="document-design">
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

      <div class="sap-group-label">الذكاء الاصطناعي</div>

      <!-- AI Configuration -->
      <section class="card stack-sm" data-acc="ai">
        <h3 class="section-title">${icon('sparkles')} تكامل الذكاء الاصطناعي (<bdi>Gemini Vision</bdi>)</h3>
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
          <label for="s-gemini-key">مفتاح <bdi>Gemini API</bdi> (اختياري — يُحفظ محلياً فقط)</label>
          <input
            type="password"
            id="s-gemini-key"
            class="input"
            dir="ltr"
            placeholder="AIzaSy..."
            value="${escapeHtml(settings.geminiApiKey || '')}"
          />
          <span class="text-xs text-muted">يعمل التطبيق مباشرة على النموذج السريع والمستقر <code dir="ltr">gemini-3.5-flash-lite</code> مع بديل طوارئ واحد فقط <code dir="ltr">gemini-3.8-flash</code> ومهلة 20 ثانية. عند النشر على Netlify يفضّل ضبط <code dir="ltr">GEMINI_API_KEY</code> في متغيرات البيئة.</span>
        </div>
        <div class="field">
          <label for="s-ai-model-pref">نموذج الذكاء الاصطناعي</label>
          <select id="s-ai-model-pref" class="select">
            <option value="auto" ${(settings.aiModelPreference || 'auto') === 'auto' ? 'selected' : ''}>تلقائي — سريع ومستقر (gemini-3.5-flash-lite)</option>
            <option value="flash" ${settings.aiModelPreference === 'flash' ? 'selected' : ''}>سريع (Flash) — الأفضل للكاشير والشات الفوري</option>
            <option value="pro" ${settings.aiModelPreference === 'pro' ? 'selected' : ''}>احترافي (Pro) — لتدقيق الفواتير المعقدة</option>
          </select>
          <div class="row-between" style="gap:8px;align-items:center;margin-top:4px;flex-wrap:wrap;">
            <span class="text-xs text-muted">
              النموذج النشط حالياً:
              <code id="s-active-model-name" dir="ltr" style="font-weight:700;color:var(--primary);">${escapeHtml(settings.aiModelPreference === 'pro' ? 'gemini-2.5-pro' : 'gemini-3.5-flash-lite')}</code>
            </span>
          </div>
        </div>
        <p class="settings-dirty-indicator" data-dirty-indicator hidden aria-live="polite">تعديلات غير محفوظة</p>
        <button type="button" class="btn btn-primary btn-block mt-1" id="btn-save-settings-ai">
          ${icon('checkCircle')} حفظ الإعدادات
        </button>
      </section>

      <!-- Maintenance: OTA updates + local storage -->
      <h3 class="settings-group-title">النظام والصيانة</h3>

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
      <section class="card stack-sm" id="ota-updates-card" data-acc="ota-updates">
        <div class="row-between">
          <h3 class="section-title">${icon('smartphone')} تطبيق الأندرويد والتحديثات المباشرة (OTA)</h3>
          <span class="badge ${updater.online ? 'badge-ok' : 'badge-warn'}">${updater.online ? 'متصل' : 'دون اتصال'}</span>
        </div>
        <div class="card-subtle stack-sm text-sm">
          <div class="row-between" style="flex-wrap:wrap;gap:4px 10px;">
            <span class="text-muted" style="white-space:nowrap;">إصدار التطبيق الحالي</span>
            <strong class="num" id="ota-current-version">${escapeHtml(displayVersion)}</strong>
          </div>
          <div class="row-between" style="flex-wrap:wrap;gap:4px 10px;align-items:flex-start;">
            <span class="text-muted" style="white-space:nowrap;">حالة التحديث</span>
            <span class="fw-semi" id="ota-status-label" aria-live="polite" style="color:${statusColor};min-width:0;text-align:start;line-height:1.45;">
              ${escapeHtml(statusLabel)}
            </span>
          </div>
          <div class="row-between" style="flex-wrap:wrap;gap:4px 10px;">
            <span class="text-muted" style="white-space:nowrap;">وضع التحديث</span>
            <span class="fw-semi" style="min-width:0;">${isApkOta ? 'تحديث مباشر ذاتي الاستضافة (APK OTA)' : updater.isInstalled ? 'PWA مثبت (Service Worker)' : 'متصفح / متاح للتثبيت كـ PWA'}</span>
          </div>
          <div id="ota-progress-wrap" style="display:${ota.status === 'downloading' || ota.status === 'applying' ? 'block' : 'none'};margin-top:2px;">
            <div id="ota-progress-track" role="progressbar" aria-label="تقدم تنزيل التحديث" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.max(0, Math.min(100, Math.round(ota.progress || 0)))}" style="width:100%;height:7px;background:var(--border);border-radius:999px;overflow:hidden;">
              <div id="ota-progress-bar" style="width:${ota.progress || 0}%;height:100%;background:var(--brand);transition:width 140ms linear;"></div>
            </div>
          </div>
          ${
            isApkOta && ota.hasPendingBundle
              ? `<button type="button" class="btn btn-primary mt-1" id="btn-apply-ota-now" style="width:100%;">
                  ${icon('refresh')} تطبيق التحديث الآن (${escapeHtml(ota.remoteVersion || 'الجديد')})
                </button>`
              : ''
          }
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
                <label for="s-ota-url">رابط خادم التحديثات (اختياري — Netlify، HTTPS فقط)</label>
                <input
                  type="url"
                  id="s-ota-url"
                  class="input"
                  dir="ltr"
                  placeholder="اتركه فارغاً لاستخدام GitHub Releases تلقائياً"
                  value="${escapeHtml(customOtaUrl)}"
                />
                <button type="button" class="btn btn-secondary btn-sm mt-1" id="btn-ota-url-reset">
                  ${icon('refresh')} إعادة الرابط للافتراضي (GitHub Releases)
                </button>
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

      <!-- Ultra-fast Local Storage Meter -->
      <section class="card stack-sm" data-acc="local-storage">
        <div class="row-between" style="flex-wrap:wrap;gap:6px 8px;">
          <h3 class="section-title" style="white-space:nowrap;">${icon('database')} التخزين المحلي <bdi dir="ltr">(IndexedDB)</bdi></h3>
          <span class="badge badge-neutral" style="white-space:nowrap;"><span class="num">${storageStats.count}</span> فاتورة</span>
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

      <div class="settings-save-bar" id="settings-save-bar" hidden>
        <span class="settings-dirty-indicator" data-dirty-indicator aria-live="polite">تعديلات غير محفوظة</span>
        <button type="button" class="btn btn-primary" id="btn-save-settings-sticky">
          ${icon('checkCircle')} حفظ الإعدادات
        </button>
      </div>
    </div>
  `;

  return {
    html,
    bind(root) {
      // Accordion cards: real <button> inside the heading with
      // aria-expanded/aria-controls + role=region body (المرحلة 4).
      // Audit rules and backup start open; the rest start folded.
      root.querySelectorAll('section.card[data-acc]').forEach((card) => {
        if (card.dataset.accBound) return;
        card.dataset.accBound = '1';
        const head = card.firstElementChild;
        if (!head) return;
        const body = document.createElement('div');
        body.className = 'acc-body';
        body.id = `acc-body-${card.dataset.acc}`;
        body.setAttribute('role', 'region');
        while (head.nextSibling) body.appendChild(head.nextSibling);
        card.appendChild(body);

        const heading = head.tagName === 'H3' ? head : head.querySelector('h3') || head;
        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'acc-toggle-btn';
        toggleBtn.id = `acc-btn-${card.dataset.acc}`;
        toggleBtn.setAttribute('aria-controls', body.id);
        body.setAttribute('aria-labelledby', toggleBtn.id);
        while (heading.firstChild) toggleBtn.appendChild(heading.firstChild);
        const chevron = document.createElement('span');
        chevron.className = 'acc-chevron';
        chevron.setAttribute('aria-hidden', 'true');
        chevron.innerHTML = icon('chevronDown');
        toggleBtn.appendChild(chevron);
        heading.appendChild(toggleBtn);
        head.classList.add('acc-head');

        const setOpen = (open, animate = true) => {
          card.classList.toggle('is-open', open);
          toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
          if (!animate) {
            body.style.maxHeight = open ? 'none' : '0px';
            body.style.opacity = open ? '1' : '0';
            body.style.visibility = open ? 'visible' : 'hidden';
            return;
          }
          if (open) {
            body.style.visibility = 'visible';
            body.style.opacity = '1';
            body.style.maxHeight = `${body.scrollHeight}px`;
            body.addEventListener('transitionend', function done(ev) {
              if (ev.propertyName !== 'max-height') return;
              body.removeEventListener('transitionend', done);
              if (card.classList.contains('is-open')) body.style.maxHeight = 'none';
            });
          } else {
            body.style.maxHeight = `${body.scrollHeight}px`;
            requestAnimationFrame(() => {
              body.style.maxHeight = '0px';
              body.style.opacity = '0';
              body.style.visibility = 'hidden';
            });
          }
        };
        setOpen(card.dataset.accOpen === 'true', false);
        toggleBtn.addEventListener('click', () => setOpen(!card.classList.contains('is-open')));
      });

      // ===== معالج موحّد للعمليات غير المتزامنة: تعطيل أثناء التشغيل،
      // خطأ عربي، وإعادة تفعيل دائماً (المرحلة 4) =====
      const runSettingsOp = async (btn, fn, errorMessage = 'تعذّرت العملية — حاول مرة أخرى') => {
        if (btn?.disabled) return undefined;
        if (btn) btn.disabled = true;
        try {
          return await fn();
        } catch (err) {
          if (errorMessage) showToast(err?.message || errorMessage, 'danger', 4600);
          return undefined;
        } finally {
          if (btn && btn.isConnected) btn.disabled = false;
        }
      };

      // ===== تتبّع التعديلات غير المحفوظة + مؤشر/شريط الحفظ =====
      const SETTINGS_FIELD_IDS = [
        's-store', 's-currency', 's-tax', 's-tol', 's-spike', 's-theme',
        's-ai-mode', 's-gemini-key', 's-ai-model-pref',
      ];
      const refreshDirtyUi = () => {
        root.querySelectorAll('[data-dirty-indicator]').forEach((el) => {
          el.hidden = !settingsFormDirty;
        });
        const bar = root.querySelector('#settings-save-bar');
        if (bar) bar.hidden = !settingsFormDirty;
      };
      const markSettingsDirty = () => {
        if (!settingsFormDirty) {
          setSettingsFormDirty(true);
          refreshDirtyUi();
        }
      };
      SETTINGS_FIELD_IDS.forEach((id) => {
        const el = root.querySelector(`#${id}`);
        el?.addEventListener('input', markSettingsDirty);
        el?.addEventListener('change', markSettingsDirty);
      });
      refreshDirtyUi();

      root.querySelector('#btn-open-items-settings')?.addEventListener('click', () => {
        onOpenItems?.();
      });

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

      root.querySelector('#btn-clear-classic-bt')?.addEventListener('click', (ev) => {
        runSettingsOp(ev.currentTarget, async () => {
          await clearDefaultClassicPrinter();
          const lbl = root.querySelector('#classic-bt-saved-label');
          if (lbl) lbl.textContent = 'غير محددة بعد';
          const pickBtn = root.querySelector('#btn-pick-classic-bt');
          if (pickBtn) pickBtn.innerHTML = `${icon('printer')} اختيار الطابعة المقترنة`;
          showToast('تم مسح الطابعة الافتراضية', 'default');
        }, 'تعذّر مسح الطابعة الافتراضية').then(() => {
          const clearBtn = root.querySelector('#btn-clear-classic-bt');
          if (clearBtn && !getSavedClassicPrinterLocal()) clearBtn.disabled = true;
        });
      });

      // ===== Professional Backup & Restore Handlers (Schema v2 + SHA-256 + Excel + Drive + Native Folder) =====
      let selectedDriveFormat = 'json';

      const refreshBackupStatusUi = () => {
        const st = getBackupStatusInfo();
        const badgeEl = root.querySelector('#bk-status-badge');
        if (badgeEl) {
          badgeEl.className = `bk-status-badge ${st.badgeClass}`;
          badgeEl.textContent = st.badgeText;
        }
        const lastEl = root.querySelector('#bk-last-display');
        if (lastEl) lastEl.textContent = st.display;
      };

      const renderSavedBackupsFolder = async () => {
        const listEl = root.querySelector('#bk-folder-list');
        if (!listEl || !hasNativeBackupFs) return;
        const { files } = await listSavedBackups();
        if (!files.length) {
          listEl.innerHTML = `<div class="text-xs text-muted">لا توجد نسخ محفوظة بعد في «المستندات / ${BACKUP_DIR}». اضغط «حفظ نسخة (<bdi>.json</bdi>)» لإنشاء أول نسخة.</div>`;
          return;
        }
        const fileItemHtml = (f) => {
          const isJson = /\.json$/i.test(f.name);
          const dateStr = f.mtime
            ? new Date(f.mtime).toLocaleString('ar-YE-u-nu-latn', {
                year: 'numeric',
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
                numberingSystem: 'latn',
              })
            : 'محفوظ محلياً';
          const sizeStr = f.size > 0 ? formatBytes(f.size) : '';
          return `
            <div class="bk-file-item" data-bk-file="${escapeHtml(f.name)}">
              <div class="bk-file-info">
                <div class="bk-file-name" dir="auto">${escapeHtml(f.name)}</div>
                <div class="bk-file-meta">${escapeHtml(dateStr)}${sizeStr ? ` • ${escapeHtml(sizeStr)}` : ''}${f.legacyDir ? ' • المجلد القديم' : ''}</div>
              </div>
              <div class="bk-file-actions">
                <button type="button" class="bk-icon-act" data-bk-act="share" data-bk-name="${escapeHtml(f.name)}" data-bk-dir="${escapeHtml(f.dir || '')}" title="مشاركة" aria-label="مشاركة ${escapeHtml(f.name)}">${icon('share')}</button>
                ${isJson ? `<button type="button" class="bk-icon-act" data-bk-act="restore" data-bk-name="${escapeHtml(f.name)}" data-bk-dir="${escapeHtml(f.dir || '')}" title="استعادة" aria-label="استعادة ${escapeHtml(f.name)}">${icon('upload')}</button>` : ''}
                <button type="button" class="bk-icon-act danger" data-bk-act="delete" data-bk-name="${escapeHtml(f.name)}" data-bk-dir="${escapeHtml(f.dir || '')}" title="حذف" aria-label="حذف ${escapeHtml(f.name)}">${icon('trash')}</button>
              </div>
            </div>
          `;
        };

        // Grouped by kind (manual / auto-safety / Excel) so safety snapshots
        // never bury the backups the user deliberately created.
        const groupOrder = ['manual', 'images', 'safety', 'excel', 'other'];
        const perGroupLimit = 10;
        listEl.innerHTML = groupOrder
          .map((kind) => {
            const groupFiles = files.filter((f) => (f.kind || 'other') === kind);
            if (!groupFiles.length) return '';
            const label = groupFiles[0].kindLabel || kind;
            const shown = groupFiles.slice(0, perGroupLimit);
            const hiddenCount = groupFiles.length - shown.length;
            return `
              <div class="bk-file-group-title">
                <span>${escapeHtml(label)}</span>
                <span class="bk-file-group-count num">${groupFiles.length}</span>
              </div>
              ${shown.map(fileItemHtml).join('')}
              ${hiddenCount > 0 ? `<div class="text-xs text-muted">و${hiddenCount} ملفاً أقدم في هذا القسم (الأحدث أولاً).</div>` : ''}
            `;
          })
          .join('');

        listEl.querySelectorAll('[data-bk-act]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const act = btn.dataset.bkAct;
            const fileName = btn.dataset.bkName;
            const fileDir = btn.dataset.bkDir || undefined;
            if (!fileName) return;
            if (act === 'share') {
              try {
                const res = await shareSavedBackupFile(fileName, fileDir);
                if (!res.ok) showToast(res.error || 'تعذرت المشاركة', 'warn');
              } catch (err) {
                const msg = String(err?.message || '').toLowerCase();
                if (!msg.includes('cancel')) showToast(err?.message || 'تعذرت مشاركة الملف', 'danger');
              }
            } else if (act === 'restore') {
              try {
                const rawJson = await readSavedBackupJson(fileName, fileDir);
                await confirmAndRestoreBackup(rawJson, fileName);
              } catch (err) {
                showToast(err?.message || 'تعذرت قراءة ملف النسخة', 'danger');
              }
            } else if (act === 'delete') {
              if (!confirm(`هل تريد حذف الملف "${fileName}" من مجلد النسخ؟`)) return;
              try {
                await deleteSavedBackupFile(fileName, fileDir);
                showToast('تم حذف النسخة من المجلد', 'ok');
                await renderSavedBackupsFolder();
              } catch (err) {
                showToast(err?.message || 'تعذر حذف الملف', 'danger');
              }
            }
          });
        });
      };

      const confirmAndRestoreBackup = async (rawJsonText, sourceLabel = 'النسخة الاحتياطية') => {
        const check = await validateAndParseBackup(rawJsonText);
        if (!check.ok) {
          showToast(check.error, 'danger', 4800);
          return;
        }
        const current = await getCurrentStoreSummary();
        const incoming = check.meta;
        const fmtDt = (iso) =>
          iso
            ? new Date(iso).toLocaleString('ar-YE-u-nu-latn', {
                year: 'numeric',
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
                numberingSystem: 'latn',
              })
            : 'غير محدد';
        const fmtNum = (v) => (Number(v) || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });

        openModal({
          title: 'معاينة وتأكيد الاستعادة الآمنة',
          bodyHtml: `
            <div class="stack-sm">
              <div class="alert-item warn">
                ${icon('shield')}
                <div>
                  <div class="alert-title">${check.integrityOk ? 'تم التحقق من بصمة السلامة (SHA-256) بنجاح ✓' : 'نسخة قديمة — تم تحويلها للصيغة الحالية'}</div>
                  <div class="alert-desc">${check.integrityOk ? '' : 'هذه النسخة من إصدار أقدم ولا تحمل بصمة سلامة، لذا راجع الأعداد أدناه بعناية قبل التأكيد. '}قبل استبدال بياناتك بـ <strong>${escapeHtml(sourceLabel)}</strong>، سيقوم التطبيق تلقائياً بحفظ نسخة أمان طارئة من وضعك الحالي باسم <code>نسخة_امان_مدقق_المشتريات_والكاشير_*.json</code>، وسيتوقف إن تعذّر حفظها.</div>
                </div>
              </div>
              ${
                check.meta.ignoredTables?.length
                  ? `<div class="alert-item warn">${icon('alertTriangle')}<div><div class="alert-title">جداول غير معروفة ستُتجاهل</div><div class="alert-desc">تحتوي النسخة على جداول لا يعرفها التطبيق (${escapeHtml(check.meta.ignoredTables.join('، '))}) ولن تُستعاد.</div></div></div>`
                  : ''
              }
              <table class="bk-compare-table">
                <thead>
                  <tr>
                    <th>البيان</th>
                    <th>بياناتك الحالية</th>
                    <th>النسخة المختارة</th>
                  </tr>
                </thead>
                <tbody>
                  <tr><td>التاريخ</td><td>الآن</td><td>${escapeHtml(fmtDt(incoming.createdAtISO))}</td></tr>
                  <tr><td>فواتير المشتريات</td><td class="num">${current.counts.purchaseInvoices}</td><td class="num fw-bold">${incoming.counts.purchaseInvoices}</td></tr>
                  <tr><td>بنود المشتريات</td><td class="num">${current.counts.purchaseItems}</td><td class="num fw-bold">${incoming.counts.purchaseItems}</td></tr>
                  <tr><td>الأصناف المضافة يدوياً</td><td class="num">${current.counts.customItems}</td><td class="num fw-bold">${incoming.counts.customItems}</td></tr>
                  <tr><td>تعبئات الأصناف</td><td class="num">${current.counts.itemPacks}</td><td class="num fw-bold">${incoming.counts.itemPacks}</td></tr>
                  <tr><td>فواتير المبيعات</td><td class="num">${current.counts.sales}</td><td class="num fw-bold">${incoming.counts.sales}</td></tr>
                  <tr><td>حسابات الديون والآجل</td><td class="num">${current.counts.debts}</td><td class="num fw-bold">${incoming.counts.debts}</td></tr>
                  <tr><td>إجمالي المشتريات</td><td class="num">${fmtNum(current.totals.totalPurchases)}</td><td class="num fw-bold">${fmtNum(incoming.totals.totalPurchases)}</td></tr>
                  <tr><td>إجمالي المبيعات</td><td class="num">${fmtNum(current.totals.totalSales)}</td><td class="num fw-bold">${fmtNum(incoming.totals.totalSales)}</td></tr>
                  <tr><td>إجمالي الديون</td><td class="num">${fmtNum(current.totals.totalDebts)}</td><td class="num fw-bold">${fmtNum(incoming.totals.totalDebts)}</td></tr>
                </tbody>
              </table>
            </div>
          `,
          footerHtml: `
            <div style="display:flex;gap:8px;width:100%;">
              <button type="button" class="btn btn-primary flex-1" id="btn-confirm-restore-go">
                ${icon('checkCircle')} تأكيد الاستعادة الآمنة
              </button>
              <button type="button" class="btn btn-secondary" data-modal-close>إلغاء</button>
            </div>
          `,
          onMount(modalRoot) {
            modalRoot.querySelector('#btn-confirm-restore-go')?.addEventListener('click', async (ev) => {
              const btn = ev.currentTarget;
              btn.disabled = true;
              btn.innerHTML = '<span class="spinner"></span> جاري حفظ نسخة الأمان والاستعادة...';
              window.__piaRestoreInProgress = true; // يؤجل OTA حتى تنتهي الاستعادة
              try {
                const res = await safeRestoreBackup(check, { saveSafetySnapshot: true });
                closeModal();
                const safetyMsg = res.safetySnapshot?.filename
                  ? ` (تم حفظ نسخة أمان: ${res.safetySnapshot.filename})`
                  : '';
                showToast(`تمت الاستعادة بنجاح${safetyMsg} — جاري التحديث...`, 'ok', 3000);
                setTimeout(() => {
                  window.location.reload();
                }, 650);
              } catch (err) {
                window.__piaRestoreInProgress = false;
                btn.disabled = false;
                btn.innerHTML = `${icon('checkCircle')} تأكيد الاستعادة الآمنة`;
                showToast(err?.message || 'حدث خطأ أثناء الاستعادة', 'danger', 4500);
              }
            });
          },
        });
      };

      root.querySelector('#bk-include-api-key')?.addEventListener('change', (e) => {
        setIncludeApiKeyPref(Boolean(e.target.checked));
      });

      root.querySelector('#btn-backup-export-file')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        try {
          const includeApiKey = Boolean(root.querySelector('#bk-include-api-key')?.checked);
          const res = await createAndSaveBackup({ includeApiKey, recordTimestamp: true });
          refreshBackupStatusUi();
          await renderSavedBackupsFolder();
          showToast(
            res.mode === 'native'
              ? `${BACKUP_SAVED_MESSAGE} (${res.filename} • ${formatBytes(res.bytes)})`
              : `تم تنزيل النسخة الاحتياطية في مجلد Downloads (${res.filename} • ${formatBytes(res.bytes)})`,
            'ok',
            5200
          );
          // Same payload as the local backup just saved (the API key is
          // stripped inside the automatic upload, always).
          const autoRes = await maybeAutoUploadToDrive({
            payload: res.payload,
            json: res.json,
            filename: res.filename,
          });
          if (autoRes?.ok) {
            const lastEl = root.querySelector('#bk-drive-last-display');
            if (lastEl) lastEl.textContent = formatLastDriveBackupDisplay();
            showToast(`ورُفعت النسخة تلقائياً إلى Google Drive (${autoRes.filename})`, 'ok', 4600);
          } else if (autoRes && !autoRes.skipped && autoRes.error) {
            showToast(`حُفظت النسخة محلياً، لكن تعذّر الرفع التلقائي إلى Drive: ${autoRes.error}`, 'danger', 5200);
          }
        } catch (err) {
          showToast(err?.message || 'تعذر حفظ النسخة الاحتياطية', 'danger');
        } finally {
          btn.disabled = false;
        }
      });

      root.querySelector('#btn-backup-export-excel')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        try {
          const res = await exportExcelReportFile();
          await renderSavedBackupsFolder();
          showToast(
            res.mode === 'native'
              ? `${BACKUP_SAVED_MESSAGE} (${res.filename})`
              : `تم تنزيل تقرير Excel (5 تبويبات) في مجلد Downloads (${res.filename})`,
            'ok',
            5200
          );
        } catch (err) {
          showToast(err?.message || 'تعذر تصدير تقرير Excel', 'danger');
        } finally {
          btn.disabled = false;
        }
      });

      root.querySelector('#btn-backup-copy-text')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        try {
          const includeApiKey = Boolean(root.querySelector('#bk-include-api-key')?.checked);
          const built = await buildBackupPayload({ includeApiKey });
          const copied = await copyToClipboard(built.json);
          if (copied) {
            // A copied backup is a backup: refresh the staleness badge too.
            setLastBackupAt(built.payload.meta.createdAtISO);
            refreshBackupStatusUi();
            showToast(`تم نسخ النسخة (v2 + SHA-256) للحافظة (${formatBytes(built.bytes)})`, 'ok', 3500);
          } else {
            showToast('تعذر النسخ التلقائي للحافظة — استخدم حفظ نسخة (<bdi>.json</bdi>)', 'warn', 3800);
          }
        } catch (err) {
          showToast(err?.message || 'تعذر نسخ النسخة الاحتياطية', 'danger');
        } finally {
          btn.disabled = false;
        }
      });

      // Google Drive automatic upload: connect once, then silent uploads.
      // The whole box re-renders after connect/unlink so the unlink button
      // appears/disappears in the same screen without a reload.
      const confirmIncludeKeyForDrive = () => {
        const includeApiKey = Boolean(root.querySelector('#bk-include-api-key')?.checked);
        if (!includeApiKey || selectedDriveFormat !== 'json') return includeApiKey;
        const ok = confirm(
          'تحذير: خيار «تضمين مفتاح Gemini API» مفعّل، وسيُرفع المفتاح داخل ملف النسخة إلى Google Drive. من يحصل على هذا الملف يستطيع استخدام مفتاحك. هل تريد المتابعة؟'
        );
        return ok ? true : null; // null = user cancelled the upload
      };

      const refreshDriveBox = () => {
        const box = root.querySelector('#bk-drive-box');
        if (!box) return;
        box.innerHTML = driveBoxInnerHtml({
          driveAutoSupported: isDriveAutoSupported(),
          driveConnected: isDriveConnected(),
          driveAutoOn: isDriveAutoEnabled(),
          selectedDriveFormat,
        });
        bindDriveHandlers();
      };

      const bindDriveHandlers = () => {
        const btnDriveConnect = root.querySelector('#btn-drive-connect');
        btnDriveConnect?.addEventListener('click', async () => {
          const includeApiKey = confirmIncludeKeyForDrive();
          if (includeApiKey === null) return;
          btnDriveConnect.disabled = true;
          try {
            if (!isDriveConnected()) {
              await connectGoogleDrive();
              refreshDriveBox();
              showToast('تم ربط حساب <bdi>Google Drive</bdi>. جارٍ رفع أول نسخة تلقائياً…', 'ok', 4600);
            }
            const res = await uploadBackupToDriveAuto({ format: selectedDriveFormat, includeApiKey });
            const lastEl = root.querySelector('#bk-drive-last-display');
            if (lastEl) lastEl.textContent = formatLastDriveBackupDisplay();
            refreshBackupStatusUi();
            showToast(`تم رفع النسخة تلقائياً إلى Google Drive (${res.filename})`, 'ok', 4600);
          } catch (err) {
            showToast(err?.message || 'تعذّر الرفع إلى Google Drive', 'danger', 5200);
          } finally {
            const btn = root.querySelector('#btn-drive-connect');
            if (btn) btn.disabled = false;
          }
        });

        root.querySelector('#chk-drive-auto')?.addEventListener('change', (e) => {
          setDriveAutoEnabled(Boolean(e.target.checked));
          showToast(e.target.checked ? 'تم تفعيل الرفع التلقائي إلى Drive' : 'تم إيقاف الرفع التلقائي إلى Drive', 'ok');
        });

        root.querySelector('#btn-drive-disconnect')?.addEventListener('click', () => {
          disconnectGoogleDrive();
          refreshDriveBox();
          showToast('تم إيقاف رفع Drive على هذا الجهاز (صلاحية حساب Google لم تتغير)', 'ok', 4200);
        });

        root.querySelectorAll('[data-bk-drive-fmt]').forEach((pill) => {
          pill.addEventListener('click', () => {
            selectedDriveFormat = pill.dataset.bkDriveFmt === 'xlsx' ? 'xlsx' : 'json';
            root.querySelectorAll('[data-bk-drive-fmt]').forEach((pl) => {
              const active = pl.dataset.bkDriveFmt === selectedDriveFormat;
              pl.classList.toggle('active', active);
              pl.setAttribute('aria-pressed', String(active));
            });
          });
        });

        root.querySelector('#btn-backup-save-drive')?.addEventListener('click', async (ev) => {
          const includeApiKey = confirmIncludeKeyForDrive();
          if (includeApiKey === null) return;
          const btn = ev.currentTarget;
          btn.disabled = true;
          try {
            const res = await shareBackupToDrive({
              format: selectedDriveFormat,
              includeApiKey,
            });
            refreshBackupStatusUi();
            await renderSavedBackupsFolder();
            const shareLastEl = root.querySelector('#bk-share-last-display');
            if (shareLastEl) shareLastEl.textContent = formatLastShareBackupDisplay();
            if (res.mode === 'cancelled') {
              showToast('أُلغيت المشاركة — لم تُحفظ النسخة عبر المشاركة', 'warn', 3400);
            } else if (res.mode === 'downloaded') {
              showToast(`تم تنزيل ${res.filename} — ارفعه يدوياً إلى Google Drive`, 'ok', 4800);
            } else {
              showToast('اختر «حفظ في Drive» من القائمة لإتمام الحفظ في حسابك', 'ok', 4200);
            }
          } catch (err) {
            showToast(err?.message || 'تعذر تجهيز النسخة للحفظ على Google Drive', 'danger');
          } finally {
            btn.disabled = false;
          }
        });
      };
      bindDriveHandlers();

      root.querySelector('#btn-bk-refresh-folder')?.addEventListener('click', (ev) => {
        runSettingsOp(ev.currentTarget, () => renderSavedBackupsFolder(), 'تعذّر تحديث قائمة النسخ المحفوظة');
      });

      root.querySelector('#btn-bk-prune-safety')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        if (!confirm('سيتم حذف نسخ الأمان التلقائية القديمة والإبقاء على أحدث 5 منها. النسخ اليدوية وتقارير Excel لن تُمس. متابعة؟')) return;
        btn.disabled = true;
        try {
          const res = await pruneAutoSafetyBackups({ keep: 5 });
          showToast(
            res.deleted.length
              ? `تم حذف ${res.deleted.length} نسخة أمان قديمة (المتبقي ${res.kept})`
              : 'لا توجد نسخ أمان قديمة لحذفها',
            'ok',
            3600
          );
          await renderSavedBackupsFolder();
        } catch (err) {
          showToast(err?.message || 'تعذر تنظيف نسخ الأمان', 'danger');
        } finally {
          btn.disabled = false;
        }
      });

      const backupFileInput = root.querySelector('#backup-file-input');
      root.querySelector('#btn-backup-import-file')?.addEventListener('click', () => {
        backupFileInput?.click();
      });

      const backupImagesFileInput = root.querySelector('#backup-images-file-input');
      backupImagesFileInput?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        if (file.size > MAX_BACKUP_FILE_BYTES) {
          showToast(
            `تم رفض ملف الصور: حجمه أكبر من الحد المسموح (${MAX_BACKUP_FILE_BYTES / (1024 * 1024)}MB).`,
            'danger',
            5000
          );
          e.target.value = '';
          return;
        }
        try {
          const text = await file.text();
          await confirmAndRestoreImagesJson(text, file.name || 'ملف صور الفواتير');
        } catch {
          showToast('تعذر قراءة ملف صور الفواتير', 'danger');
        } finally {
          e.target.value = '';
        }
      });

      root.querySelector('#btn-backup-telegram')?.addEventListener('click', (ev) => {
        runSettingsOp(ev.currentTarget, async () => {
          const res = await sendBackupToTelegramOrShare({ includeApiKey: false, kind: 'data' });
          await renderSavedBackupsFolder();
          if (res.mode === 'telegram-bot') {
            showToast(`تم إرسال النسخة إلى تلجرام (${res.filename}) ✓`, 'ok', 4600);
          } else if (res.mode === 'downloaded') {
            showToast(`تم تنزيل ${res.filename} — أرسله عبر تطبيق تلجرام.`, 'ok', 4600);
          } else {
            showToast('اختر تطبيق تلجرام من قائمة المشاركة لإرسال النسخة.', 'ok', 4200);
          }
        }, 'تعذر تجهيز النسخة لتلجرام');
      });

      root.querySelector('#btn-backup-share-menu')?.addEventListener('click', (ev) => {
        runSettingsOp(ev.currentTarget, async () => {
          const includeApiKey = confirmIncludeKeyForDrive();
          if (includeApiKey === null) return;
          const res = await shareBackupToDrive({ format: 'json', includeApiKey });
          refreshBackupStatusUi();
          await renderSavedBackupsFolder();
          if (res.mode === 'cancelled') {
            showToast('أُلغيت المشاركة.', 'warn', 3000);
          } else if (res.mode === 'downloaded') {
            showToast(`تم تنزيل النسخة (${res.filename}) — يمكنك مشاركتها يدوياً.`, 'ok', 4400);
          } else {
            showToast('اختر التطبيق المطلوب لمشاركة النسخة الاحتياطية.', 'ok', 3800);
          }
        }, 'تعذر مشاركة النسخة الاحتياطية');
      });

      root.querySelector('#btn-backup-drive-quick')?.addEventListener('click', (ev) => {
        runSettingsOp(ev.currentTarget, async () => {
          if (!isDriveAutoSupported()) {
            const res = await shareBackupToDrive({ format: 'json', includeApiKey: false });
            refreshBackupStatusUi();
            await renderSavedBackupsFolder();
            if (res.mode === 'downloaded') {
              showToast(`تم تنزيل ${res.filename} — ارفعه يدوياً إلى Google Drive.`, 'ok', 4600);
            } else if (res.mode !== 'cancelled') {
              showToast('اختر «حفظ في Drive» من القائمة لإتمام الحفظ.', 'ok', 4200);
            }
            return;
          }
          if (!isDriveConnected()) {
            await connectGoogleDrive();
            refreshDriveBox();
          }
          const res = await uploadBackupToDriveAuto({ format: 'json', includeApiKey: false });
          refreshBackupStatusUi();
          const lastEl = root.querySelector('#bk-drive-last-display');
          if (lastEl) lastEl.textContent = formatLastDriveBackupDisplay();
          showToast(`تم رفع النسخة إلى Google Drive (${res.filename}) ✓`, 'ok', 4600);
        }, 'تعذر الحفظ على Google Drive');
      });

      root.querySelector('#btn-open-backup-settings')?.addEventListener('click', () => {
        onOpenBackupSettings?.();
      });

      root.querySelector('#btn-restore-from-drive')?.addEventListener('click', () => {
        openDriveRestoreModal({
          kind: 'data',
          onSelectJson: (json, name) => confirmAndRestoreBackup(json, name),
        });
      });

      root.querySelector('#btn-images-backup-drive')?.addEventListener('click', (ev) => {
        runSettingsOp(ev.currentTarget, async () => {
          const res = await executeImagesBackupNow({ target: 'drive', automatic: false });
          await renderSavedBackupsFolder();
          const total = res.built.payload.meta.totalImages;
          if (res.target === 'drive') {
            showToast(`تم رفع نسخة صور الفواتير (${total} صورة) إلى Google Drive ✓`, 'ok', 4600);
          } else {
            showToast(`تم حفظ نسخة صور الفواتير محلياً (${total} صورة). اربط Google Drive للرفع المباشر.`, 'ok', 4800);
          }
        }, 'تعذر نسخ صور الفواتير');
      });

      root.querySelector('#btn-images-share')?.addEventListener('click', (ev) => {
        runSettingsOp(ev.currentTarget, async () => {
          const res = await shareImagesBackup();
          await renderSavedBackupsFolder();
          if (res.mode === 'cancelled') {
            showToast('أُلغيت مشاركة الصور.', 'warn', 3000);
          } else if (res.mode === 'downloaded') {
            showToast(`تم تنزيل نسخة الصور (${res.totalImages} صورة) في Downloads.`, 'ok', 4600);
          } else {
            showToast(`تم تجهيز ${res.totalImages} صورة للمشاركة ✓`, 'ok', 3800);
          }
        }, 'تعذر مشاركة صور الفواتير');
      });

      root.querySelector('#btn-images-restore')?.addEventListener('click', () => {
        openImagesRestoreSourceModal({
          onPickLocalFile: () => backupImagesFileInput?.click(),
        });
      });
      backupFileInput?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        if (file.size > MAX_BACKUP_FILE_BYTES) {
          showToast(
            `تم رفض الملف: حجمه أكبر من الحد الأقصى المسموح (${MAX_BACKUP_FILE_BYTES / (1024 * 1024)}MB) لاستعادة آمنة.`,
            'danger',
            5200
          );
          e.target.value = '';
          return;
        }
        try {
          const text = await file.text();
          await confirmAndRestoreBackup(text, file.name || 'ملف النسخة الاحتياطية');
        } catch {
          showToast('تعذر قراءة الملف المختار', 'danger');
        } finally {
          e.target.value = '';
        }
      });

      root.querySelector('#btn-backup-restore-text')?.addEventListener('click', (ev) => {
        runSettingsOp(ev.currentTarget, async () => {
          const text = root.querySelector('#backup-paste-input')?.value || '';
          if (!text.trim()) {
            showToast('الصق نص النسخة الاحتياطية أولاً', 'warn');
            return;
          }
          await confirmAndRestoreBackup(text, 'النص الملصوق');
        }, 'تعذّرت استعادة النص الملصوق');
      });

      if (hasNativeBackupFs) {
        renderSavedBackupsFolder();
      }

      root.querySelector('#s-auto-update')?.addEventListener('change', async (e) => {
        const el = e.currentTarget;
        const next = el.checked;
        el.disabled = true;
        try {
          await onSaveSettings({ autoUpdate: next });
        } catch {
          el.checked = !next;
          showToast('تعذّر حفظ خيار التحديث التلقائي', 'danger');
        } finally {
          el.disabled = false;
        }
      });

      // Live OTA status subscription (updates version, status label & progress bar in place)
      const otaUrlInput = root.querySelector('#s-ota-url');
      const applyOtaUrlInput = () => {
        if (!otaUrlInput) return true;
        const { ok, error } = validateCustomOtaUrl(otaUrlInput.value);
        if (!ok) {
          showToast(error, 'danger', 4600);
          otaUrlInput.value = getCustomOtaUrl();
          return false;
        }
        const saved = setCustomOtaUrl(otaUrlInput.value);
        otaUrlInput.value = saved;
        return true;
      };
      otaUrlInput?.addEventListener('change', () => {
        if (applyOtaUrlInput()) {
          showToast(
            otaUrlInput.value ? 'تم حفظ رابط خادم التحديثات المخصص' : 'تمت العودة إلى GitHub Releases تلقائياً',
            'ok'
          );
        }
      });
      root.querySelector('#btn-ota-url-reset')?.addEventListener('click', () => {
        resetCustomOtaUrl();
        if (otaUrlInput) otaUrlInput.value = '';
        showToast('تمت إعادة رابط التحديثات للافتراضي (GitHub Releases)', 'ok');
      });

      const handleApplyOtaNow = async () => {
        const cur = getLiveUpdaterState();
        const reasons = Array.isArray(cur.busyReasons) ? cur.busyReasons : [];
        const hasCriticalJob = reasons.some((r) => /طباعة|استعادة/.test(r));
        const promptMsg = hasCriticalJob
          ? `توجد عملية (${reasons.join('، ')}). يُفضّل انتظارها أولاً — هل تريد تطبيق التحديث الآن على أي حال؟`
          : reasons.length
            ? `سيُحفظ عملك (${reasons.join('، ')}) تلقائياً ويُعاد تحميل الواجهة لتطبيق التحديث (${cur.remoteVersion || 'الجديد'}). متابعة؟`
            : '';
        if (promptMsg && typeof globalThis.confirm === 'function' && !globalThis.confirm(promptMsg)) {
          return;
        }
        try {
          await forceApplyPendingLiveUpdate({ onToast: showToast });
        } catch (err) {
          showToast(err?.message || 'تعذر تطبيق التحديث حالياً', 'danger', 3800);
        }
      };
      root.querySelector('#btn-apply-ota-now')?.addEventListener('click', handleApplyOtaNow);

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
        const pTrack = root.querySelector('#ota-progress-track');
        const showBar = ota.status === 'downloading' || ota.status === 'applying';
        const pct = Math.max(0, Math.min(100, Math.round(ota.progress || 0)));
        if (pWrap) pWrap.style.display = showBar ? 'block' : 'none';
        if (pBar) pBar.style.width = `${pct}%`;
        if (pTrack) pTrack.setAttribute('aria-valuenow', String(pct));

        let applyBtn = root.querySelector('#btn-apply-ota-now');
        if (isNativeOtaSupported() && ota.hasPendingBundle) {
          if (!applyBtn) {
            const box = root.querySelector('#ota-updates-card .card-subtle');
            if (box) {
              applyBtn = document.createElement('button');
              applyBtn.type = 'button';
              applyBtn.id = 'btn-apply-ota-now';
              applyBtn.className = 'btn btn-primary mt-1';
              applyBtn.style.width = '100%';
              applyBtn.addEventListener('click', handleApplyOtaNow);
              box.appendChild(applyBtn);
            }
          }
          if (applyBtn) {
            applyBtn.innerHTML = `${icon('refresh')} تطبيق التحديث الآن (${escapeHtml(ota.remoteVersion || 'الجديد')})`;
          }
        } else if (applyBtn) {
          applyBtn.remove();
        }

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
          if (!applyOtaUrlInput()) return;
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

      root.querySelector('#btn-install-pwa')?.addEventListener('click', (ev) => {
        runSettingsOp(ev.currentTarget, async () => {
          const res = await triggerInstallPrompt();
          if (res?.outcome === 'accepted') {
            showToast('جاري تثبيت التطبيق على شاشة جهازك...', 'ok');
          } else if (res?.outcome === 'dismissed') {
            showToast('أُلغي تثبيت التطبيق', 'warn');
          }
        }, 'تعذّر بدء تثبيت التطبيق');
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

      const modelPrefSelect = root.querySelector('#s-ai-model-pref');

      const updateActiveModelLabel = (pref) => {
        const labelEl = document.getElementById('s-active-model-name');
        const nextModel = pref === 'pro' ? 'gemini-2.5-pro' : 'gemini-3.5-flash-lite';
        setActiveGeminiModel(nextModel);
        if (labelEl) labelEl.textContent = nextModel;
      };

      modelPrefSelect?.addEventListener('change', () => {
        updateActiveModelLabel(modelPrefSelect.value || 'auto');
      });

      // حفظ الإعدادات: تحقق رقمي بحدود عربية واضحة (لا قيم افتراضية صامتة)،
      // وانتظار اكتمال الحفظ قبل إعلان النجاح (المرحلة 4).
      const parseBoundedSetting = (sel, { label, min, max }) => {
        const el = root.querySelector(sel);
        const raw = String(el?.value ?? '').trim();
        const value = raw === '' ? NaN : toNumber(raw, NaN);
        if (!Number.isFinite(value) || value < min || value > max) {
          el?.classList.add('input-invalid');
          el?.setAttribute('aria-invalid', 'true');
          el?.focus();
          throw new Error(`${label} يجب أن تكون رقماً بين ${min} و${max}. لم يُحفظ أي تعديل.`);
        }
        el?.classList.remove('input-invalid');
        el?.removeAttribute('aria-invalid');
        return value;
      };

      const saveSettingsFromForm = async (btn) => {
        await runSettingsOp(btn, async () => {
          if (!applyOtaUrlInput()) return;
          const defaultTaxRate = parseBoundedSetting('#s-tax', { label: 'الضريبة الافتراضية', min: 0, max: 100 });
          const roundingTolerance = parseBoundedSetting('#s-tol', { label: 'هامش التقريب المسموح', min: 0, max: 100000 });
          const priceSpikeThreshold = parseBoundedSetting('#s-spike', { label: 'تنبيه ارتفاع السعر', min: 0, max: 1000 });
          const nextKey = root.querySelector('#s-gemini-key').value.trim();
          const nextPref = root.querySelector('#s-ai-model-pref')?.value || 'auto';
          const keyChanged = nextKey !== String(settings.geminiApiKey || '').trim();
          if (keyChanged) clearGeminiModelCache();
          updateActiveModelLabel(nextPref);
          await onSaveSettings({
            aiMode: root.querySelector('#s-ai-mode').value,
            aiModelPreference: nextPref,
            geminiApiKey: nextKey,
            storeName: root.querySelector('#s-store').value.trim() || 'متجرنا',
            defaultCurrency: root.querySelector('#s-currency').value,
            defaultTaxRate,
            roundingTolerance,
            priceSpikeThreshold,
            theme: root.querySelector('#s-theme').value,
          });
          setSettingsFormDirty(false);
          refreshDirtyUi();
          showToast('تم حفظ الإعدادات بنجاح', 'ok');
        }, 'تعذّر حفظ الإعدادات — حاول مرة أخرى');
      };
      ['#btn-save-settings', '#btn-save-settings-ai', '#btn-save-settings-sticky'].forEach((sel) => {
        root.querySelector(sel)?.addEventListener('click', (ev) => saveSettingsFromForm(ev.currentTarget));
      });

      root.querySelector('#btn-load-demo')?.addEventListener('click', (ev) => {
        // التعطيل أثناء التشغيل يمنع النقر المزدوج؛ ومنع التكرار نفسه في main.
        runSettingsOp(ev.currentTarget, () => onLoadDemo?.(), null);
      });

      root.querySelector('#btn-clear-all')?.addEventListener('click', (ev) => {
        const count = storageStats?.count ?? 0;
        const ok = confirm(
          `تحذير: سيتم مسح جميع الفواتير المحفوظة محلياً (${count} فاتورة) نهائياً ولا يمكن التراجع.\n\nيُنصح بشدة بإنشاء نسخة احتياطية أولاً من قسم «النسخ الاحتياطي والاستعادة» أعلاه.\n\nهل تريد المتابعة بالمسح؟`
        );
        if (!ok) return;
        runSettingsOp(ev.currentTarget, () => onClearAll?.(), null);
      });

      return () => {
        unsubscribeOta();
      };
    },
  };
}
