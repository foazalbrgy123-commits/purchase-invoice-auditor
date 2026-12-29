// Dedicated «إعدادات النسخ الاحتياطي» sub-view & shared Google Drive / Images / Telegram modals.
// Styled strictly with the app's Fintech Clean Royal Blue (#13367A) & Orange (#F56407) theme
// with full Light/Dark mode support and honest capability reporting (OTA vs signed APK).

import {
  DATA_INTERVAL_OPTIONS,
  DEFAULT_BACKUP_PREFIX,
  DRIVE_CLEANUP_DAYS,
  IMAGES_INTERVAL_OPTIONS,
  evaluateBackupConditions,
  extractInvoiceImages,
  formatScheduleDateTime,
  getBackupPrefs,
  getDriveBackupKindLabel,
  getSchedulerState,
  getTelegramConfig,
  isBackupDueNow,
  isTelegramConfigured,
  isValidEmailAddress,
  recordBackupAttempt,
  sanitizeBackupPrefix,
  saveBackupPrefs,
  saveTelegramConfig,
  selectOldDriveBackupsToTrash,
} from '../core/backupScheduler.js';
import {
  applyImagesRestore,
  buildImagesBackupPayload,
  createAndSaveBackup,
  createAndSaveImagesBackup,
  MAX_BACKUP_FILE_BYTES,
  previewImagesRestorePlan,
  sendBackupToTelegramOrShare,
  shareBackupViaEmail,
  validateAndParseImagesBackup,
} from '../core/backupService.js';
import { getInvoicesSync } from '../core/db.js';
import {
  connectGoogleDrive,
  disconnectGoogleDrive,
  downloadDriveBackup,
  fetchDriveAccountInfo,
  getBatteryOptimizationStatus,
  getDriveAccountEmail,
  getNetworkAndPowerStatus,
  isDriveAutoSupported,
  isDriveConnected,
  listDriveBackups,
  requestIgnoreBatteryOptimizations,
  switchGoogleDriveAccount,
  trashDriveFiles,
  uploadBackupToDriveAuto,
  uploadImagesBackupToDriveAuto,
} from '../core/googleDrive.js';
import { icon } from '../core/icons.js';
import { escapeHtml, formatBytes } from '../core/utils.js';
import { closeModal, openModal, showToast } from './modals.js';

let autoBackupTickRunning = false;

/**
 * Executes a full data backup (local save + upload to Drive or Telegram).
 */
export async function executeDataBackupNow({
  target = getBackupPrefs().dailyTarget,
  includeApiKey = false,
  automatic = false,
} = {}) {
  const localSaved = await createAndSaveBackup({
    includeApiKey: automatic ? false : includeApiKey,
    recordTimestamp: true,
  });

  if (target === 'telegram') {
    const tgRes = await sendBackupToTelegramOrShare({
      includeApiKey: false,
      kind: 'data',
      prebuilt: { payload: localSaved.payload, json: localSaved.json, filename: localSaved.filename },
      automatic,
    });
    recordBackupAttempt('data', { ok: true, message: tgRes.mode === 'telegram-bot' ? 'نجحت (تلجرام)' : 'تم الحفظ والمشاركة' });
    return { ok: true, localSaved, cloud: tgRes, target: 'telegram' };
  }

  // Google Drive target
  if (!isDriveAutoSupported() || !isDriveConnected()) {
    if (automatic) {
      throw new Error('حساب Google Drive غير مرتبط على هذا الجهاز.');
    }
    recordBackupAttempt('data', { ok: true, message: 'حُفظت محلياً فقط (Drive غير مرتبط)' });
    return { ok: true, localSaved, cloud: { skipped: true }, target: 'local' };
  }
  const driveRes = await uploadBackupToDriveAuto({
    format: 'json',
    automatic: true,
    prebuilt: { payload: localSaved.payload, json: localSaved.json, filename: localSaved.filename },
  });
  recordBackupAttempt('data', { ok: true, message: 'نجحت' });
  return { ok: true, localSaved, cloud: driveRes, target: 'drive' };
}

/**
 * Executes an invoice-images archive backup (local save + upload to Drive or Telegram).
 */
export async function executeImagesBackupNow({
  target = getBackupPrefs().dailyTarget,
  automatic = false,
} = {}) {
  const built = await buildImagesBackupPayload();
  if (!built.payload.meta.totalImages) {
    throw new Error('لا توجد صور مرفقة بالفواتير حالياً للنسخ الاحتياطي.');
  }

  if (target === 'telegram') {
    const tgRes = await sendBackupToTelegramOrShare({
      kind: 'images',
      prebuilt: built,
      automatic,
    });
    recordBackupAttempt('images', {
      ok: true,
      message: tgRes.mode === 'telegram-bot' ? 'نجحت (تلجرام)' : 'تم الحفظ والمشاركة',
    });
    return { ok: true, built, cloud: tgRes, target: 'telegram' };
  }

  if (!isDriveAutoSupported() || !isDriveConnected()) {
    if (automatic) {
      throw new Error('حساب Google Drive غير مرتبط على هذا الجهاز.');
    }
    const localSaved = await createAndSaveImagesBackup();
    recordBackupAttempt('images', { ok: true, message: 'حُفظت محلياً فقط (Drive غير مرتبط)' });
    return { ok: true, built, localSaved, cloud: { skipped: true }, target: 'local' };
  }

  const driveRes = await uploadImagesBackupToDriveAuto({ prebuilt: built });
  recordBackupAttempt('images', { ok: true, message: 'نجحت' });
  return { ok: true, built, cloud: driveRes, target: 'drive' };
}

/**
 * Foreground/resume scheduler check: runs due data/image auto-backups when
 * the app opens or resumes, respecting WiFi-only and charging-only gates.
 */
export async function runDueAutoBackupsIfNeeded({ onToast } = {}) {
  if (autoBackupTickRunning) return;
  const prefs = getBackupPrefs();
  const state = getSchedulerState();
  const nowMs = Date.now();

  const dataDue = isBackupDueNow({
    enabled: prefs.dataAutoEnabled,
    nextAtISO: state.nextDataAt,
    nowMs,
  });
  const imagesDue = isBackupDueNow({
    enabled: prefs.imagesAutoEnabled,
    nextAtISO: state.nextImagesAt,
    nowMs,
  });

  if (!dataDue && !imagesDue) {
    // Initialize next schedule timestamps if enabled but missing.
    if ((prefs.dataAutoEnabled && !state.nextDataAt) || (prefs.imagesAutoEnabled && !state.nextImagesAt)) {
      saveBackupPrefs({}, { recomputeSchedule: true, nowMs });
    }
    return;
  }

  const targetReady =
    prefs.dailyTarget === 'telegram'
      ? isTelegramConfigured()
      : isDriveAutoSupported() && isDriveConnected();
  if (!targetReady) return;

  autoBackupTickRunning = true;
  try {
    const netPower = await getNetworkAndPowerStatus();
    if (dataDue) {
      const gate = evaluateBackupConditions({
        wifiOnly: false,
        chargingOnly: false,
        ...netPower,
      });
      if (gate.allowed) {
        try {
          await executeDataBackupNow({ target: prefs.dailyTarget, automatic: true });
          onToast?.(
            prefs.dailyTarget === 'telegram'
              ? 'تم رفع النسخة الاحتياطية المجدولة إلى تلجرام ✓'
              : 'تم رفع النسخة الاحتياطية المجدولة إلى Google Drive ✓',
            'ok',
            3600
          );
        } catch (err) {
          recordBackupAttempt('data', { ok: false, message: err?.message || 'فشل الرفع المجدول' });
        }
      }
    }
    if (imagesDue) {
      const gate = evaluateBackupConditions({
        wifiOnly: prefs.imagesWifiOnly,
        chargingOnly: prefs.imagesChargingOnly,
        ...netPower,
      });
      if (gate.allowed) {
        try {
          await executeImagesBackupNow({ target: prefs.dailyTarget, automatic: true });
          onToast?.('تم رفع نسخة صور الفواتير المجدولة ✓', 'ok', 3600);
        } catch (err) {
          recordBackupAttempt('images', { ok: false, message: err?.message || 'فشل نسخ الصور' });
        }
      }
    }
  } finally {
    autoBackupTickRunning = false;
  }
}

/**
 * Lists backup files in Google Drive folder and lets user pick one to restore.
 */
export async function openDriveRestoreModal({ kind = 'data', onSelectJson } = {}) {
  if (!isDriveAutoSupported()) {
    showToast('الاستعادة المباشرة من Drive تتطلب تثبيت APK الذي يحتوي مكوّن Google Drive.', 'warn', 4400);
    return;
  }

  openModal({
    title: kind === 'images' ? 'استعادة صور الفواتير من Google Drive' : 'استعادة نسخة من Google Drive',
    bodyHtml: `
      <div class="stack-sm" id="drive-restore-modal-body">
        <div class="lazy-view-loader" style="padding:20px 0;">
          <span class="spinner"></span>
          <span>جاري قراءة النسخ من Google Drive...</span>
        </div>
      </div>
    `,
    footerHtml: `<button type="button" class="btn btn-secondary btn-block" data-modal-close>إغلاق</button>`,
    async onMount(modalRoot) {
      const body = modalRoot.querySelector('#drive-restore-modal-body');
      try {
        if (!isDriveConnected()) {
          await connectGoogleDrive();
        }
        const { files, folderName } = await listDriveBackups({ kind: kind === 'images' ? 'images' : 'data' });
        if (!body?.isConnected) return;
        if (!files.length) {
          body.innerHTML = `
            <div class="alert-item info">
              ${icon('info')}
              <div>
                <div class="alert-title">لا توجد نسخ ${kind === 'images' ? 'صور' : 'بيانات'} في Google Drive</div>
                <div class="alert-desc">لم يُعثر على ملفات في مجلد «${escapeHtml(folderName)}» بعد.</div>
              </div>
            </div>
          `;
          return;
        }
        body.innerHTML = `
          <p class="text-xs text-muted" style="margin:0;">المجلد: <strong>${escapeHtml(folderName)}</strong> — اختر النسخة المطلوبة:</p>
          <div class="bk-drive-list">
            ${files
              .map((f) => {
                const dt = formatScheduleDateTime(f.createdTime) || 'غير محدد';
                const sz = f.size > 0 ? formatBytes(f.size) : '';
                return `
                  <button type="button" class="bk-drive-pick-row" data-drive-file-id="${escapeHtml(f.id)}" data-drive-file-name="${escapeHtml(f.name)}">
                    <div class="bk-file-info">
                      <div class="bk-file-name" dir="auto">${escapeHtml(f.name)}</div>
                      <div class="bk-file-meta">${escapeHtml(dt)}${sz ? ` • ${escapeHtml(sz)}` : ''}</div>
                    </div>
                    <span class="badge badge-brand">استعادة</span>
                  </button>
                `;
              })
              .join('')}
          </div>
        `;
        body.querySelectorAll('[data-drive-file-id]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const fileId = btn.dataset.driveFileId;
            const fileName = btn.dataset.driveFileName || 'نسخة Drive';
            btn.disabled = true;
            btn.querySelector('.badge').textContent = 'جاري التنزيل...';
            try {
              const rawJson = await downloadDriveBackup(fileId);
              closeModal();
              await onSelectJson?.(rawJson, fileName);
            } catch (err) {
              btn.disabled = false;
              btn.querySelector('.badge').textContent = 'استعادة';
              showToast(err?.message || 'تعذر تنزيل النسخة من Google Drive', 'danger', 4600);
            }
          });
        });
      } catch (err) {
        if (!body?.isConnected) return;
        body.innerHTML = `
          <div class="alert-item danger">
            ${icon('alertOctagon')}
            <div>
              <div class="alert-title">تعذر الاتصال بـ Google Drive</div>
              <div class="alert-desc">${escapeHtml(err?.message || 'حاول مرة أخرى')}</div>
            </div>
          </div>
        `;
      }
    },
  });
}

/**
 * Preview & confirm restoring invoice images from a JSON archive without
 * modifying any financial amounts or invoice line items.
 */
export async function confirmAndRestoreImagesJson(rawJsonText, sourceLabel = 'نسخة الصور') {
  const check = await validateAndParseImagesBackup(rawJsonText);
  if (!check.ok) {
    showToast(check.error, 'danger', 4800);
    return;
  }
  const plan = await previewImagesRestorePlan(check);
  if (plan.matchedCount === 0) {
    showToast('لم يُعثر على فواتير مطابقة لصور هذه النسخة في السجل الحالي.', 'warn', 4800);
    return;
  }

  openModal({
    title: 'تأكيد استعادة صور الفواتير',
    bodyHtml: `
      <div class="stack-sm">
        <div class="alert-item info">
          ${icon('image')}
          <div>
            <div class="alert-title">${check.integrityOk ? 'تم التحقق من سلامة ملف الصور (SHA-256) ✓' : 'ملف صور جاهز للاستعادة'}</div>
            <div class="alert-desc">تُستعاد الصور فقط داخل الفواتير المطابقة من <strong>${escapeHtml(sourceLabel)}</strong> دون تعديل أي مبالغ أو أصناف أو ديون.</div>
          </div>
        </div>
        <div class="card-subtle stack-sm text-sm">
          <div class="row-between"><span>الفواتير المطابقة</span><strong class="num">${plan.matchedCount}</strong></div>
          <div class="row-between"><span>إجمالي الصور</span><strong class="num">${plan.totalImagesToRestore}</strong></div>
          ${plan.unmatchedCount ? `<div class="row-between text-muted"><span>فواتير غير موجودة بالسجل</span><strong class="num">${plan.unmatchedCount}</strong></div>` : ''}
        </div>
      </div>
    `,
    footerHtml: `
      <div style="display:flex;gap:8px;width:100%;">
        <button type="button" class="btn btn-primary flex-1" id="btn-confirm-img-restore">${icon('checkCircle')} استعادة الصور</button>
        <button type="button" class="btn btn-secondary" data-modal-close>إلغاء</button>
      </div>
    `,
    onMount(modalRoot) {
      modalRoot.querySelector('#btn-confirm-img-restore')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner"></span> جاري استعادة الصور...';
        try {
          const res = await applyImagesRestore(plan);
          closeModal();
          showToast(`تمت استعادة ${res.totalImagesToRestore} صورة لـ ${res.restoredInvoices} فاتورة بنجاح ✓`, 'ok', 4200);
        } catch (err) {
          btn.disabled = false;
          btn.innerHTML = `${icon('checkCircle')} استعادة الصور`;
          showToast(err?.message || 'تعذرت استعادة الصور', 'danger', 4600);
        }
      });
    },
  });
}

/**
 * Lets the user restore invoice images either from a local file or from Google Drive.
 */
export function openImagesRestoreSourceModal({ onPickLocalFile }) {
  openModal({
    title: 'استعادة نسخة احتياطية للصور',
    bodyHtml: `
      <div class="stack-sm">
        <p class="text-xs text-muted" style="margin:0;">اختر مصدر نسخة صور الفواتير (يُحافظ على كافة المبالغ والأصناف دون تغيير):</p>
        <button type="button" class="btn btn-primary btn-block" id="btn-img-src-drive">
          ${icon('googleDrive')} من Google Drive
        </button>
        <button type="button" class="btn btn-secondary btn-block" id="btn-img-src-local">
          ${icon('folder')} من ملف على الهاتف (.json)
        </button>
      </div>
    `,
    footerHtml: `<button type="button" class="btn btn-secondary btn-block" data-modal-close>إلغاء</button>`,
    onMount(modalRoot) {
      modalRoot.querySelector('#btn-img-src-drive')?.addEventListener('click', () => {
        closeModal();
        openDriveRestoreModal({
          kind: 'images',
          onSelectJson: (json, name) => confirmAndRestoreImagesJson(json, name),
        });
      });
      modalRoot.querySelector('#btn-img-src-local')?.addEventListener('click', () => {
        closeModal();
        onPickLocalFile?.();
      });
    },
  });
}

/**
 * Scans Google Drive folder for files older than 6 months (keeping the newest
 * copy of EVERY type) and asks explicit confirmation before moving to Trash.
 */
export async function openDriveCleanupModal() {
  if (!isDriveAutoSupported()) {
    showToast('إدارة مساحة Google Drive تتطلب تثبيت APK الذي يحتوي مكوّن Google Drive.', 'warn', 4400);
    return;
  }

  openModal({
    title: 'تنظيف النسخ القديمة على Google Drive',
    bodyHtml: `
      <div class="stack-sm" id="drive-cleanup-body">
        <div class="lazy-view-loader" style="padding:20px 0;">
          <span class="spinner"></span>
          <span>جاري فحص ملفات النسخ الأقدم من 6 أشهر...</span>
        </div>
      </div>
    `,
    footerHtml: `<button type="button" class="btn btn-secondary btn-block" data-modal-close id="drive-cleanup-cancel">إغلاق</button>`,
    async onMount(modalRoot) {
      const body = modalRoot.querySelector('#drive-cleanup-body');
      const footer = modalRoot.querySelector('.modal-footer');
      try {
        if (!isDriveConnected()) {
          await connectGoogleDrive();
        }
        const { files } = await listDriveBackups({ kind: 'all' });
        const plan = selectOldDriveBackupsToTrash(files, { olderThanDays: DRIVE_CLEANUP_DAYS });
        if (!body?.isConnected) return;

        if (!plan.toTrash.length) {
          body.innerHTML = `
            <div class="alert-item ok">
              ${icon('checkCircle')}
              <div>
                <div class="alert-title">المساحة مرتّبة ولا توجد نسخ قديمة</div>
                <div class="alert-desc">لا توجد ملفات أقدم من 6 أشهر لنقلها إلى سلة المهملات. إجمالي الملفات الحالية: ${files.length}.</div>
              </div>
            </div>
          `;
          return;
        }

        const keptLabels = plan.keptNewest.map((k) => `${getDriveBackupKindLabel(k.kind)}: ${k.name}`);
        body.innerHTML = `
          <div class="alert-item warn">
            ${icon('alertTriangle')}
            <div>
              <div class="alert-title">سيتم نقل ${plan.toTrash.length} ملفاً إلى سلة المهملات</div>
              <div class="alert-desc">تبقى في سلة مهملات Google Drive لمدة 30 يوماً قبل الحذف النهائي. الحجم المقدّر: <strong>${escapeHtml(formatBytes(plan.totalBytes))}</strong>.</div>
            </div>
          </div>
          <div class="card-subtle stack-sm text-xs">
            <div class="fw-bold">النسخ المحفوظة دائماً (الأحدث من كل نوع):</div>
            ${keptLabels.map((l) => `<div dir="auto">✓ ${escapeHtml(l)}</div>`).join('')}
          </div>
          <div class="bk-drive-list" style="max-height:180px;overflow:auto;">
            ${plan.toTrash
              .map(
                (f) => `
                  <div class="bk-file-item">
                    <div class="bk-file-info">
                      <div class="bk-file-name" dir="auto">${escapeHtml(f.name)}</div>
                      <div class="bk-file-meta">${escapeHtml(getDriveBackupKindLabel(f.kind))} • ${escapeHtml(formatScheduleDateTime(f.createdTime) || '')}${f.sizeBytes ? ` • ${escapeHtml(formatBytes(f.sizeBytes))}` : ''}</div>
                    </div>
                  </div>
                `
              )
              .join('')}
          </div>
        `;
        if (footer) {
          footer.innerHTML = `
            <div style="display:flex;gap:8px;width:100%;">
              <button type="button" class="btn btn-danger flex-1" id="btn-confirm-drive-trash">${icon('trash')} نقل لسلة المهملات (${plan.toTrash.length})</button>
              <button type="button" class="btn btn-secondary" data-modal-close>إلغاء</button>
            </div>
          `;
          footer.querySelector('#btn-confirm-drive-trash')?.addEventListener('click', async (ev) => {
            const btn = ev.currentTarget;
            btn.disabled = true;
            btn.innerHTML = '<span class="spinner"></span> جاري النقل...';
            try {
              const res = await trashDriveFiles(plan.toTrash.map((f) => f.id));
              closeModal();
              if (res.ok) {
                showToast(`تم نقل ${res.trashed.length} نسخة قديمة إلى سلة مهملات Google Drive ✓`, 'ok', 4600);
              } else {
                showToast(
                  `نُقل ${res.trashed.length} ملفاً وتعذّر نقل ${res.failed.length} — حاول لاحقاً.`,
                  'warn',
                  5000
                );
              }
            } catch (err) {
              btn.disabled = false;
              btn.innerHTML = `${icon('trash')} نقل لسلة المهملات`;
              showToast(err?.message || 'تعذر نقل النسخ القديمة', 'danger', 4600);
            }
          });
        }
      } catch (err) {
        if (!body?.isConnected) return;
        body.innerHTML = `
          <div class="alert-item danger">
            ${icon('alertOctagon')}
            <div>
              <div class="alert-title">تعذر فحص ملفات Google Drive</div>
              <div class="alert-desc">${escapeHtml(err?.message || 'حاول مرة أخرى')}</div>
            </div>
          </div>
        `;
      }
    },
  });
}

/**
 * Exit backup reminder modal (when «تكرار تنبيه النسخ عند كل اغلاق» is ON).
 */
export function openExitBackupPromptModal({ onExitNow }) {
  openModal({
    title: 'تنبيه النسخ الاحتياطي قبل الخروج',
    bodyHtml: `
      <div class="stack-sm">
        <p class="text-sm" style="margin:0;">هل تريد حفظ نسخة احتياطية قبل إغلاق التطبيق لحماية بياناتك؟</p>
      </div>
    `,
    footerHtml: `
      <div class="stack-sm" style="width:100%;">
        <button type="button" class="btn btn-primary btn-block" id="btn-exit-backup-now">${icon('cloudUpload')} نسخ احتياطي الآن</button>
        <div style="display:flex;gap:8px;width:100%;">
          <button type="button" class="btn btn-secondary flex-1" id="btn-exit-skip">خروج بدون نسخ</button>
          <button type="button" class="btn btn-soft flex-1" data-modal-close>إلغاء</button>
        </div>
      </div>
    `,
    onMount(modalRoot) {
      modalRoot.querySelector('#btn-exit-backup-now')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner"></span> جاري النسخ الاحتياطي...';
        try {
          await executeDataBackupNow({ includeApiKey: false, automatic: false });
          closeModal();
          showToast('تم حفظ النسخة الاحتياطية بنجاح ✓', 'ok', 2800);
          setTimeout(() => onExitNow?.(), 450);
        } catch (err) {
          btn.disabled = false;
          btn.innerHTML = `${icon('cloudUpload')} نسخ احتياطي الآن`;
          showToast(err?.message || 'تعذر إنشاء النسخة — يمكنك الخروج أو المحاولة مجدداً', 'danger', 4200);
        }
      });
      modalRoot.querySelector('#btn-exit-skip')?.addEventListener('click', () => {
        closeModal();
        onExitNow?.();
      });
    },
  });
}

function showBatteryManualGuideModal() {
  openModal({
    title: 'إزالة قيود البطارية يدوياً',
    bodyHtml: `
      <div class="stack-sm text-sm">
        <p style="margin:0;">لضمان عدم إيقاف النسخ الاحتياطي التلقائي في أندرويد:</p>
        <ol style="margin:0;padding-inline-start:20px;display:flex;flex-direction:column;gap:6px;">
          <li>افتح <strong>الإعدادات</strong> على هاتفك.</li>
          <li>اختر <strong>التطبيقات</strong> ← <strong>مدقق فواتير التعاون</strong>.</li>
          <li>اضغط <strong>البطارية</strong>.</li>
          <li>اختر <strong>غير مقيد (Unrestricted)</strong>.</li>
        </ol>
        <p class="text-xs text-muted" style="margin:4px 0 0;">الزر التلقائي داخل التطبيق يتفعل مباشرة عند تثبيت نسخة APK الموقّعة القادمة.</p>
      </div>
    `,
    footerHtml: `<button type="button" class="btn btn-primary btn-block" data-modal-close>فهمت</button>`,
  });
}

function driveAccountBoxHtml() {
  const supported = isDriveAutoSupported();
  const connected = isDriveConnected();
  const email = getDriveAccountEmail();

  if (!supported) {
    return `
      <div class="bks-status-box info">
        <div class="bks-status-title">${icon('info')} حساب Google: يحتاج APK Google Drive</div>
        <div class="text-xs text-muted">تطبيقك الحالي لا يحتوي مكوّن Google Drive المباشر. يمكنك استخدام المشاركة اليدوية والنسخ المحلي.</div>
      </div>
    `;
  }
  if (connected) {
    return `
      <div class="bks-status-box ok">
        <div class="bks-status-title">${icon('checkCircle')} حساب Google: متصل</div>
        <div class="bks-status-email" dir="ltr" id="bks-account-email">${email ? `(${escapeHtml(email)})` : '(جارٍ التحقق من البريد...)'}</div>
      </div>
      <div class="form-grid-2 mt-1">
        <button type="button" class="btn btn-primary" id="btn-bks-switch-account">${icon('userSwitch')} تغيير الحساب</button>
        <button type="button" class="btn btn-danger" id="btn-bks-logout">${icon('logOut')} تسجيل الخروج</button>
      </div>
      <p class="text-xs text-muted" style="margin:2px 0 0;">تسجيل الخروج يفصل هذا الجهاز فقط؛ لإلغاء الصلاحية بالكامل استخدم إعدادات أمان حساب Google.</p>
    `;
  }
  return `
    <div class="bks-status-box warn">
      <div class="bks-status-title">${icon('alertTriangle')} حساب Google: غير متصل</div>
      <div class="text-xs text-muted">اربط حساب Google مرة واحدة لتفعيل النسخ والاستعادة التلقائية على Drive.</div>
    </div>
    <button type="button" class="btn btn-primary btn-block mt-1" id="btn-bks-connect-account">${icon('googleDrive')} ربط حساب Google Drive</button>
  `;
}

function batteryStatusBoxHtml(status) {
  if (!status || !status.supported) {
    return `
      <div class="bks-status-box info">
        <div class="bks-status-title">${icon('info')} حالة قيود البطارية</div>
        <div class="text-xs text-muted">الفحص التلقائي يتطلب تحديث APK الموقع القادم. حالياً تعمل الجدولة عند فتح التطبيق أو عودته للواجهة.</div>
      </div>
      <button type="button" class="btn bks-accent-btn btn-block mt-1" id="btn-bks-battery-guide">طريقة السماح بالعمل دون قيود</button>
    `;
  }
  if (status.ignoring) {
    return `
      <div class="bks-status-box ok">
        <div class="bks-status-title">${icon('checkCircle')} مسموح بالعمل في الخلفية دون قيود</div>
        <div class="text-xs text-muted">التطبيق مستثنى من قيود توفير البطارية في أندرويد.</div>
      </div>
    `;
  }
  return `
    <div class="bks-status-box danger">
      <div class="bks-status-title">${icon('alertTriangle')} موقوف / مقيد من قبل النظام</div>
      <div class="text-xs">قد يقوم أندرويد بإيقاف النسخ الاحتياطي التلقائي أثناء توفير الطاقة.</div>
    </div>
    <button type="button" class="btn bks-accent-btn btn-block mt-1" id="btn-bks-allow-battery">السماح بالعمل دون قيود</button>
  `;
}

/**
 * Renders the full «إعدادات النسخ الاحتياطي» sub-view matching Screenshots 2–5.
 */
export function renderBackupSettingsView({ onBack }) {
  const prefs = getBackupPrefs();
  const state = getSchedulerState();
  const tgCfg = getTelegramConfig();
  const imgStats = extractInvoiceImages(getInvoicesSync());
  const nextDataText = prefs.dataAutoEnabled
    ? formatScheduleDateTime(state.nextDataAt) || 'سيُحسب عند الحفظ'
    : 'غير مجدول';
  const lastDataText = formatScheduleDateTime(state.lastDataSuccessAt) || 'لا توجد بعد';
  const lastDataAttemptText =
    state.lastDataAttemptOk === null
      ? 'لم تتم بعد'
      : state.lastDataAttemptOk
        ? state.lastDataAttemptMsg || 'نجحت'
        : `فشلت (${state.lastDataAttemptMsg || 'خطأ'})`;

  const nextImgText = prefs.imagesAutoEnabled
    ? formatScheduleDateTime(state.nextImagesAt) || 'سيُحسب عند الحفظ'
    : 'غير مجدول';
  const lastImgText = formatScheduleDateTime(state.lastImagesSuccessAt) || 'لا توجد بعد';

  const html = `
    <div class="stack view-enter bks-page">
      <div class="bks-topbar">
        <button type="button" class="icon-btn bks-back-btn" id="btn-bks-back" aria-label="رجوع">${icon('arrowRight')}</button>
        <h2 class="bks-topbar-title">إعدادات النسخ الاحتياطي</h2>
      </div>

      <!-- 1) Google Drive Account Card -->
      <section class="card stack-sm">
        <h3 class="section-title bks-card-title">${icon('googleDrive')} حساب جوجل درايف</h3>
        <div id="bks-account-container" class="stack-sm">
          ${driveAccountBoxHtml()}
        </div>
      </section>

      <!-- 2) Exit & Daily Backup Card -->
      <section class="card stack-sm">
        <h3 class="section-title bks-card-title">${icon('cloudUpload')} النسخ عند الخروج والنسخ اليومي</h3>

        <div class="bks-field-group">
          <div class="bks-field-label">النسخ السحابي اليومي الى:</div>
          <div class="bks-radio-inline" role="radiogroup" aria-label="وجهة النسخ السحابي اليومي">
            <label class="bks-radio-opt">
              <input type="radio" name="bks-daily-target" value="drive" ${prefs.dailyTarget === 'drive' ? 'checked' : ''} />
              <span>جوجل درايف</span>
            </label>
            <label class="bks-radio-opt">
              <input type="radio" name="bks-daily-target" value="telegram" ${prefs.dailyTarget === 'telegram' ? 'checked' : ''} />
              <span>تلجرام</span>
            </label>
          </div>
        </div>

        <div class="toggle-row bks-toggle-row">
          <div class="toggle-info">
            <div class="toggle-title">النسخ المباشر الى البريد الإلكتروني</div>
          </div>
          <label class="switch">
            <input type="checkbox" id="bks-email-direct" ${prefs.emailDirectEnabled ? 'checked' : ''} />
            <span class="switch-track"></span>
          </label>
        </div>

        <div id="bks-email-wrap" ${prefs.emailDirectEnabled ? '' : 'hidden'} class="bks-sub-panel stack-sm">
          <div class="field">
            <label for="bks-email-recipient">البريد الإلكتروني المستلم</label>
            <input type="email" id="bks-email-recipient" class="input" dir="ltr" placeholder="name@example.com" value="${escapeHtml(prefs.emailRecipient)}" />
          </div>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-bks-test-email">${icon('mail')} إرسال نسخة الآن عبر البريد</button>
          <span class="text-xs text-muted">بدون خادم بريد (SMTP) يفتح التطبيق نافذة المشاركة / البريد لإرسال الملف بضغطة واحدة.</span>
        </div>

        <div class="toggle-row bks-toggle-row">
          <div class="toggle-info">
            <div class="toggle-title">تكرار تنبيه النسخ عند كل اغلاق</div>
          </div>
          <label class="switch">
            <input type="checkbox" id="bks-remind-exit" ${prefs.remindOnExit ? 'checked' : ''} />
            <span class="switch-track"></span>
          </label>
        </div>

        <div class="field mt-1">
          <label for="bks-prefix">بداية اسم النسخة الاحتياطية</label>
          <input type="text" id="bks-prefix" class="input" value="${escapeHtml(prefs.filenamePrefix)}" placeholder="${escapeHtml(DEFAULT_BACKUP_PREFIX)}" />
          <span class="text-xs text-muted">مثال الاسم: <code id="bks-prefix-preview" dir="auto">${escapeHtml(sanitizeBackupPrefix(prefs.filenamePrefix))}_2026-12-29_23-00.json</code></span>
        </div>

        <details class="bks-tg-details" ${prefs.dailyTarget === 'telegram' ? 'open' : ''}>
          <summary class="text-xs fw-bold">إعدادات بوت تلجرام للرفع التلقائي (اختياري)</summary>
          <div class="stack-sm mt-1">
            <div class="field">
              <label for="bks-tg-token">رمز البوت (<bdi>Bot Token</bdi>)</label>
              <input type="password" id="bks-tg-token" class="input" dir="ltr" placeholder="123456:ABC..." value="${escapeHtml(tgCfg.botToken)}" autocomplete="off" />
            </div>
            <div class="field">
              <label for="bks-tg-chat">معرّف المحادثة (<bdi>Chat ID</bdi>)</label>
              <input type="text" id="bks-tg-chat" class="input" dir="ltr" placeholder="123456789" value="${escapeHtml(tgCfg.chatId)}" />
            </div>
            <p class="text-xs text-muted" style="margin:0;">يُحفظ على هذا الجهاز فقط ولا يدخل في أي نسخة احتياطية أبداً. عند تركهما فارغين تُفتح قائمة المشاركة لإرسال الملف لتلجرام يدوياً.</p>
          </div>
        </details>
      </section>

      <!-- 3) Background Work & Battery Optimization Card -->
      <section class="card stack-sm">
        <h3 class="section-title bks-card-title">${icon('zap')} حالة العمل في الخلفية وتوفير البطارية</h3>
        <div id="bks-battery-container" class="stack-sm">
          <div class="bks-status-box info">
            <div class="bks-status-title">جاري فحص حالة البطارية...</div>
          </div>
        </div>
      </section>

      <!-- 4) Data Auto-Backup Card -->
      <section class="card stack-sm">
        <div class="row-between bks-card-head">
          <h3 class="section-title bks-card-title" style="margin:0;">${icon('database')} نسخ احتياطي للبيانات</h3>
          <label class="switch" aria-label="تفعيل النسخ الاحتياطي التلقائي للبيانات">
            <input type="checkbox" id="bks-data-enabled" ${prefs.dataAutoEnabled ? 'checked' : ''} />
            <span class="switch-track"></span>
          </label>
        </div>

        <div class="bks-meta-box" id="bks-data-meta">
          <div class="bks-meta-line"><span>الموعد التالي:</span><strong class="num" id="bks-data-next">${escapeHtml(nextDataText)}</strong></div>
          <div class="bks-meta-line"><span>آخر نسخة ناجحة:</span><strong class="num" id="bks-data-last">${escapeHtml(lastDataText)}</strong></div>
          <div class="bks-meta-line"><span>آخر محاولة:</span><strong id="bks-data-attempt">${escapeHtml(lastDataAttemptText)}</strong></div>
        </div>

        <div class="bks-field-group">
          <div class="bks-field-label">تكرار النسخ الاحتياطي للبيانات</div>
          <div class="bks-radio-list" role="radiogroup" aria-label="تكرار النسخ الاحتياطي للبيانات">
            ${DATA_INTERVAL_OPTIONS.map(
              (o) => `
                <label class="bks-radio-row">
                  <input type="radio" name="bks-data-interval" value="${o.id}" ${prefs.dataInterval === o.id ? 'checked' : ''} />
                  <span>${escapeHtml(o.label)}</span>
                </label>`
            ).join('')}
          </div>
        </div>

        <label class="bks-time-box" for="bks-data-time">
          <div>
            <div class="bks-time-label">وقت النسخ التلقائي المفضل</div>
            <div class="bks-time-val">وقت نسخ قاعدة البيانات: <strong class="num" id="bks-data-time-display">${escapeHtml(prefs.dataTime)}</strong></div>
          </div>
          <span class="bks-time-cta">${icon('clock')} اضغط لاختيار وقت النسخ</span>
          <input type="time" id="bks-data-time" class="bks-time-input" value="${escapeHtml(prefs.dataTime)}" />
        </label>

        <button type="button" class="btn btn-primary btn-block" id="btn-bks-backup-data-now">
          ${icon('cloudUpload')} نسخ البيانات الآن
        </button>
      </section>

      <!-- 5) Images Auto-Backup Card -->
      <section class="card stack-sm">
        <div class="row-between bks-card-head">
          <h3 class="section-title bks-card-title" style="margin:0;">${icon('image')} نسخ احتياطي للصور</h3>
          <label class="switch" aria-label="تفعيل النسخ الاحتياطي التلقائي للصور">
            <input type="checkbox" id="bks-img-enabled" ${prefs.imagesAutoEnabled ? 'checked' : ''} />
            <span class="switch-track"></span>
          </label>
        </div>

        <div class="bks-meta-box" id="bks-img-meta">
          <div class="bks-meta-line"><span>الحالة / الموعد التالي:</span><strong class="num" id="bks-img-next">${escapeHtml(nextImgText)}</strong></div>
          <div class="bks-meta-line"><span>آخر نسخة ناجحة:</span><strong class="num" id="bks-img-last">${escapeHtml(lastImgText)}</strong></div>
          <div class="bks-meta-line"><span>الصور المرفقة حالياً:</span><strong class="num">${imgStats.totalImages} صورة (${imgStats.entries.length} فاتورة)</strong></div>
        </div>

        <div class="bks-field-group">
          <div class="bks-field-label">تكرار النسخ الاحتياطي للصور</div>
          <div class="bks-radio-list" role="radiogroup" aria-label="تكرار النسخ الاحتياطي للصور">
            ${IMAGES_INTERVAL_OPTIONS.map(
              (o) => `
                <label class="bks-radio-row">
                  <input type="radio" name="bks-img-interval" value="${o.id}" ${prefs.imagesInterval === o.id ? 'checked' : ''} />
                  <span>${escapeHtml(o.label)}</span>
                </label>`
            ).join('')}
          </div>
        </div>

        <label class="bks-time-box" for="bks-img-time">
          <div>
            <div class="bks-time-label">وقت النسخ التلقائي المفضل</div>
            <div class="bks-time-val">وقت نسخ مجلد الصور: <strong class="num" id="bks-img-time-display">${escapeHtml(prefs.imagesTime)}</strong></div>
          </div>
          <span class="bks-time-cta">${icon('clock')} اضغط لاختيار وقت النسخ</span>
          <input type="time" id="bks-img-time" class="bks-time-input" value="${escapeHtml(prefs.imagesTime)}" />
        </label>

        <div class="stack-sm">
          <label class="bks-check-row">
            <input type="checkbox" id="bks-img-wifi" ${prefs.imagesWifiOnly ? 'checked' : ''} />
            <span>${icon('wifi')} WiFi فقط</span>
          </label>
          <label class="bks-check-row">
            <input type="checkbox" id="bks-img-charging" ${prefs.imagesChargingOnly ? 'checked' : ''} />
            <span>${icon('battery')} أثناء الشحن فقط</span>
          </label>
        </div>

        <button type="button" class="btn btn-primary btn-block" id="btn-bks-backup-images-now">
          ${icon('image')} نسخ الصور الآن
        </button>
      </section>

      <!-- 6) Google Drive Storage Cleanup Card -->
      <section class="card stack-sm">
        <h3 class="section-title bks-card-title">${icon('hardDrive')} المساحة على Google Drive</h3>
        <p class="text-sm text-secondary" style="margin:0;line-height:1.65;">
          ينقل نسخ القاعدة والصور الأقدم من 6 أشهر إلى سلة المهملات في Google Drive لتوفير المساحة. تبقى أحدث نسخة من كل نوع دائماً، ويُطلب تأكيدك قبل أي نقل.
        </p>
        <button type="button" class="btn btn-danger btn-block" id="btn-bks-cleanup-old">
          ${icon('trash')} حذف النسخ القديمة
        </button>
      </section>

      <!-- Primary Save Settings Button (App Orange Accent) -->
      <button type="button" class="btn bks-accent-btn bks-save-btn btn-block" id="btn-bks-save-all">
        ${icon('checkCircle')} حفظ الإعدادات
      </button>

      <!-- Cloud Backup Tips Box -->
      <section class="bks-info-card">
        <h4 class="bks-info-title">${icon('lightbulb')} إرشادات النسخ الاحتياطي السحابي:</h4>
        <ul class="bks-info-list">
          <li>النسخ الاحتياطي للبيانات يعمل تلقائياً على أي شبكة إنترنت متاحة.</li>
          <li>النسخ الاحتياطي للصور يتيح خيار WiFi فقط لتوفير استهلاك بيانات الموبايل.</li>
          <li>يرجى إزالة قيود البطارية لضمان عدم إيقاف الجدولة التلقائية.</li>
        </ul>
      </section>
    </div>
  `;

  return {
    html,
    bind(root) {
      root.querySelector('#btn-bks-back')?.addEventListener('click', () => onBack?.());

      const readTarget = () =>
        root.querySelector('input[name="bks-daily-target"]:checked')?.value === 'telegram'
          ? 'telegram'
          : 'drive';

      const refreshAccountCard = () => {
        const box = root.querySelector('#bks-account-container');
        if (!box) return;
        box.innerHTML = driveAccountBoxHtml();
        bindAccountButtons();
      };

      const bindAccountButtons = () => {
        root.querySelector('#btn-bks-connect-account')?.addEventListener('click', async (ev) => {
          const btn = ev.currentTarget;
          btn.disabled = true;
          try {
            const res = await connectGoogleDrive();
            refreshAccountCard();
            showToast(
              res.email ? `تم ربط حساب Google (${res.email}) ✓` : 'تم ربط حساب Google Drive بنجاح ✓',
              'ok',
              4200
            );
          } catch (err) {
            showToast(err?.message || 'تعذر ربط حساب Google Drive', 'danger', 4800);
          } finally {
            if (btn.isConnected) btn.disabled = false;
          }
        });

        root.querySelector('#btn-bks-switch-account')?.addEventListener('click', async (ev) => {
          const btn = ev.currentTarget;
          btn.disabled = true;
          try {
            const res = await switchGoogleDriveAccount();
            refreshAccountCard();
            showToast(
              res.email ? `تم التبديل إلى (${res.email}) ✓` : 'تم تحديث ربط حساب Google Drive ✓',
              'ok',
              4200
            );
          } catch (err) {
            refreshAccountCard();
            showToast(err?.message || 'تعذر تغيير حساب Google Drive', 'danger', 4800);
          } finally {
            if (btn.isConnected) btn.disabled = false;
          }
        });

        root.querySelector('#btn-bks-logout')?.addEventListener('click', () => {
          if (!confirm('سيتم تسجيل الخروج من Google Drive على هذا الجهاز وإيقاف الرفع التلقائي. متابعة؟')) return;
          disconnectGoogleDrive();
          refreshAccountCard();
          showToast('تم تسجيل الخروج من Google Drive على هذا الجهاز', 'ok', 3600);
        });
      };
      bindAccountButtons();

      // Refresh account email silently if connected but email not cached yet
      if (isDriveAutoSupported() && isDriveConnected() && !getDriveAccountEmail()) {
        fetchDriveAccountInfo()
          .then(({ email }) => {
            const el = root.querySelector('#bks-account-email');
            if (el) el.textContent = email ? `(${email})` : '(حساب مرتبط)';
          })
          .catch(() => {});
      }

      // Battery optimization status check
      const refreshBattery = async () => {
        const container = root.querySelector('#bks-battery-container');
        if (!container) return;
        const st = await getBatteryOptimizationStatus();
        if (!container.isConnected) return;
        container.innerHTML = batteryStatusBoxHtml(st);
        container.querySelector('#btn-bks-allow-battery')?.addEventListener('click', async () => {
          const res = await requestIgnoreBatteryOptimizations();
          if (res.ignoring) {
            showToast('التطبيق مستثنى بالفعل من قيود البطارية ✓', 'ok');
            refreshBattery();
          } else if (!res.supported) {
            showBatteryManualGuideModal();
          } else if (res.error) {
            showToast(res.error, 'danger', 4200);
          } else {
            showToast('اختر «سماح / غير مقيد» من شاشة أندرويد ثم ارجع للتطبيق', 'ok', 4200);
            setTimeout(refreshBattery, 2500);
          }
        });
        container.querySelector('#btn-bks-battery-guide')?.addEventListener('click', showBatteryManualGuideModal);
      };
      refreshBattery();

      // Dynamic email & Telegram panel visibility
      root.querySelector('#bks-email-direct')?.addEventListener('change', (e) => {
        const wrap = root.querySelector('#bks-email-wrap');
        if (wrap) wrap.hidden = !e.target.checked;
      });
      root.querySelector('#btn-bks-test-email')?.addEventListener('click', async (ev) => {
        const recipient = root.querySelector('#bks-email-recipient')?.value.trim() || '';
        if (recipient && !isValidEmailAddress(recipient)) {
          showToast('صيغة البريد الإلكتروني غير صحيحة.', 'warn');
          return;
        }
        const btn = ev.currentTarget;
        btn.disabled = true;
        try {
          const res = await shareBackupViaEmail({ recipient, includeApiKey: false });
          showToast(
            res.mode === 'downloaded'
              ? `تم تنزيل النسخة (${res.filename}) — أرفقها في بريدك الإلكتروني.`
              : 'اختر تطبيق البريد لإرسال النسخة الاحتياطية.',
            'ok',
            4400
          );
        } catch (err) {
          showToast(err?.message || 'تعذر تجهيز النسخة للبريد الإلكتروني', 'danger', 4400);
        } finally {
          btn.disabled = false;
        }
      });

      // Live filename prefix preview & time display sync
      root.querySelector('#bks-prefix')?.addEventListener('input', (e) => {
        const preview = root.querySelector('#bks-prefix-preview');
        if (preview) preview.textContent = `${sanitizeBackupPrefix(e.target.value)}_2026-12-29_23-00.json`;
      });
      root.querySelector('#bks-data-time')?.addEventListener('input', (e) => {
        const el = root.querySelector('#bks-data-time-display');
        if (el) el.textContent = e.target.value || '23:00';
      });
      root.querySelector('#bks-img-time')?.addEventListener('input', (e) => {
        const el = root.querySelector('#bks-img-time-display');
        if (el) el.textContent = e.target.value || '02:00';
      });

      const refreshStatusBoxes = () => {
        const p = getBackupPrefs();
        const s = getSchedulerState();
        const setText = (sel, txt) => {
          const el = root.querySelector(sel);
          if (el) el.textContent = txt;
        };
        setText(
          '#bks-data-next',
          p.dataAutoEnabled ? formatScheduleDateTime(s.nextDataAt) || 'سيُحسب عند الحفظ' : 'غير مجدول'
        );
        setText('#bks-data-last', formatScheduleDateTime(s.lastDataSuccessAt) || 'لا توجد بعد');
        setText(
          '#bks-data-attempt',
          s.lastDataAttemptOk === null
            ? 'لم تتم بعد'
            : s.lastDataAttemptOk
              ? s.lastDataAttemptMsg || 'نجحت'
              : `فشلت (${s.lastDataAttemptMsg || 'خطأ'})`
        );
        setText(
          '#bks-img-next',
          p.imagesAutoEnabled ? formatScheduleDateTime(s.nextImagesAt) || 'سيُحسب عند الحفظ' : 'غير مجدول'
        );
        setText('#bks-img-last', formatScheduleDateTime(s.lastImagesSuccessAt) || 'لا توجد بعد');
      };

      const persistForm = () => {
        const emailDirectEnabled = Boolean(root.querySelector('#bks-email-direct')?.checked);
        const emailRecipient = root.querySelector('#bks-email-recipient')?.value.trim() || '';
        if (emailDirectEnabled && emailRecipient && !isValidEmailAddress(emailRecipient)) {
          throw new Error('صيغة البريد الإلكتروني غير صحيحة — صحّحها أو أوقف خيار البريد.');
        }
        const savedPrefs = saveBackupPrefs(
          {
            dailyTarget: readTarget(),
            emailDirectEnabled,
            emailRecipient,
            remindOnExit: Boolean(root.querySelector('#bks-remind-exit')?.checked),
            filenamePrefix: root.querySelector('#bks-prefix')?.value || DEFAULT_BACKUP_PREFIX,
            dataAutoEnabled: Boolean(root.querySelector('#bks-data-enabled')?.checked),
            dataInterval:
              root.querySelector('input[name="bks-data-interval"]:checked')?.value || 'daily',
            dataTime: root.querySelector('#bks-data-time')?.value || '23:00',
            imagesAutoEnabled: Boolean(root.querySelector('#bks-img-enabled')?.checked),
            imagesInterval:
              root.querySelector('input[name="bks-img-interval"]:checked')?.value || 'weekly',
            imagesTime: root.querySelector('#bks-img-time')?.value || '02:00',
            imagesWifiOnly: Boolean(root.querySelector('#bks-img-wifi')?.checked),
            imagesChargingOnly: Boolean(root.querySelector('#bks-img-charging')?.checked),
          },
          { recomputeSchedule: true }
        );
        saveTelegramConfig({
          botToken: root.querySelector('#bks-tg-token')?.value || '',
          chatId: root.querySelector('#bks-tg-chat')?.value || '',
        });
        const prefixInput = root.querySelector('#bks-prefix');
        if (prefixInput) prefixInput.value = savedPrefs.filenamePrefix;
        refreshStatusBoxes();
        return savedPrefs;
      };

      root.querySelector('#btn-bks-backup-data-now')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        try {
          const prefsSaved = persistForm();
          const res = await executeDataBackupNow({
            target: prefsSaved.dailyTarget,
            includeApiKey: false,
            automatic: false,
          });
          refreshStatusBoxes();
          if (res.target === 'drive') {
            showToast(`تم حفظ النسخة ورفعها إلى Google Drive (${res.cloud.filename}) ✓`, 'ok', 4600);
          } else if (res.target === 'telegram') {
            showToast(
              res.cloud.mode === 'telegram-bot'
                ? 'تم إرسال النسخة إلى بوت تلجرام بنجاح ✓'
                : 'حُفظت النسخة — اختر تلجرام من قائمة المشاركة.',
              'ok',
              4600
            );
          } else {
            showToast(`تم حفظ النسخة محلياً (${res.localSaved.filename}). اربط Google Drive للرفع التلقائي.`, 'ok', 4600);
          }
        } catch (err) {
          recordBackupAttempt('data', { ok: false, message: err?.message || 'فشل النسخ' });
          refreshStatusBoxes();
          showToast(err?.message || 'تعذر نسخ البيانات الآن', 'danger', 5000);
        } finally {
          btn.disabled = false;
        }
      });

      root.querySelector('#btn-bks-backup-images-now')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        try {
          const prefsSaved = persistForm();
          const res = await executeImagesBackupNow({
            target: prefsSaved.dailyTarget,
            automatic: false,
          });
          refreshStatusBoxes();
          const count = res.built.payload.meta.totalImages;
          if (res.target === 'drive') {
            showToast(`تم رفع ${count} صورة إلى Google Drive (${res.cloud.filename}) ✓`, 'ok', 4600);
          } else if (res.target === 'telegram') {
            showToast(
              res.cloud.mode === 'telegram-bot'
                ? `تم إرسال ${count} صورة إلى تلجرام ✓`
                : 'حُفظت نسخة الصور — اختر تلجرام من المشاركة.',
              'ok',
              4600
            );
          } else {
            showToast(`تم حفظ نسخة الصور محلياً (${count} صورة).`, 'ok', 4600);
          }
        } catch (err) {
          recordBackupAttempt('images', { ok: false, message: err?.message || 'فشل نسخ الصور' });
          refreshStatusBoxes();
          showToast(err?.message || 'تعذر نسخ الصور الآن', 'danger', 5000);
        } finally {
          btn.disabled = false;
        }
      });

      root.querySelector('#btn-bks-cleanup-old')?.addEventListener('click', () => {
        openDriveCleanupModal();
      });

      root.querySelector('#btn-bks-save-all')?.addEventListener('click', () => {
        try {
          persistForm();
          showToast('تم حفظ إعدادات النسخ الاحتياطي بنجاح ✓', 'ok', 3600);
        } catch (err) {
          showToast(err?.message || 'تعذر حفظ الإعدادات', 'danger', 4600);
        }
      });
    },
  };
}
