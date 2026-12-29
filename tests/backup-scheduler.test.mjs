import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BACKUP_PREFS_KEY,
  BACKUP_SCHEDULER_STATE_KEY,
  TELEGRAM_CONFIG_KEY,
  DEFAULT_BACKUP_PREFIX,
  buildImagesBackupObject,
  classifyDriveBackupFile,
  computeNextBackupAt,
  evaluateBackupConditions,
  getImagesBackupFilename,
  getTelegramConfig,
  isBackupDueNow,
  isValidEmailAddress,
  normalizeTimeHHMM,
  planImagesRestore,
  recordBackupAttempt,
  sanitizeBackupPrefix,
  saveBackupPrefs,
  saveTelegramConfig,
  selectOldDriveBackupsToTrash,
  validateImagesBackupObject,
} from '../src/core/backupScheduler.js';
import {
  RESTORABLE_LOCAL_STORAGE_KEYS,
  classifySavedBackupFile,
  filterRestorableLocalStorage,
  getBackupFilename,
} from '../src/core/backupService.js';

class FakeStorage {
  constructor() {
    this.map = new Map();
  }
  getItem(k) {
    return this.map.has(k) ? this.map.get(k) : null;
  }
  setItem(k, v) {
    this.map.set(k, String(v));
  }
  removeItem(k) {
    this.map.delete(k);
  }
}

test('sanitizeBackupPrefix strips unsafe chars and preserves Arabic words', () => {
  assert.equal(sanitizeBackupPrefix(''), DEFAULT_BACKUP_PREFIX);
  assert.equal(sanitizeBackupPrefix('   /\\:*?"<>|   '), DEFAULT_BACKUP_PREFIX);
  assert.equal(sanitizeBackupPrefix('نسخة  محلي / 2026:test'), 'نسخة_محلي_2026test');
  const custom = getBackupFilename(new Date(2026, 11, 29, 23, 5), 'نسخة تموينات التعاون');
  assert.equal(custom, 'نسخة_تموينات_التعاون_2026-12-29_23-05.json');
});

test('image backup filenames classify separately from data and excel', () => {
  const imgName = getImagesBackupFilename('نسخة_التعاون', new Date(2026, 11, 29, 2, 0));
  assert.equal(imgName, 'نسخة_التعاون_صور_2026-12-29_02-00.json');
  assert.equal(classifyDriveBackupFile(imgName), 'images');
  assert.equal(classifySavedBackupFile(imgName).kind, 'images');
  assert.equal(classifyDriveBackupFile('نسخة_التعاون_2026-12-29_23-00.json'), 'data');
  assert.equal(classifyDriveBackupFile('تقرير_التعاون_2026-12-29.xlsx'), 'excel');
});

test('computeNextBackupAt handles 6h, 12h, daily, weekly, monthly cleanly', () => {
  assert.equal(computeNextBackupAt({ enabled: false }), '');

  const morning = new Date(2026, 11, 29, 10, 0, 0).getTime();
  assert.equal(
    Date.parse(computeNextBackupAt({ enabled: true, interval: '6h', fromMs: morning })) - morning,
    6 * 3600_000
  );
  assert.equal(
    Date.parse(computeNextBackupAt({ enabled: true, interval: '12h', fromMs: morning })) - morning,
    12 * 3600_000
  );

  // Daily at 23:00 when it's 10:00 -> same day 23:00
  const sameDay = new Date(computeNextBackupAt({ enabled: true, interval: 'daily', preferredTime: '23:00', fromMs: morning }));
  assert.equal(sameDay.getDate(), 29);
  assert.equal(sameDay.getHours(), 23);
  assert.equal(sameDay.getMinutes(), 0);

  // Daily at 08:00 when it's 10:00 -> next day 08:00
  const nextDay = new Date(computeNextBackupAt({ enabled: true, interval: 'daily', preferredTime: '08:00', fromMs: morning }));
  assert.equal(nextDay.getDate(), 30);
  assert.equal(nextDay.getHours(), 8);

  // Weekly after success -> +7 days
  const nextWeek = new Date(
    computeNextBackupAt({ enabled: true, interval: 'weekly', preferredTime: '02:00', fromMs: morning, afterSuccess: true })
  );
  assert.equal(nextWeek.getFullYear(), 2027);
  assert.equal(nextWeek.getMonth(), 0);
  assert.equal(nextWeek.getDate(), 5);
  assert.equal(nextWeek.getHours(), 2);

  // Monthly after success -> Jan 31 clamped to Feb 28
  const jan31 = new Date(2027, 0, 31, 2, 0, 0).getTime();
  const feb = new Date(
    computeNextBackupAt({ enabled: true, interval: 'monthly', preferredTime: '02:00', fromMs: jan31, afterSuccess: true })
  );
  assert.equal(feb.getMonth(), 1);
  assert.equal(feb.getDate(), 28);

  assert.equal(normalizeTimeHHMM('7:5', '23:00'), '23:00');
  assert.equal(normalizeTimeHHMM('7:05', '23:00'), '07:05');
  assert.equal(normalizeTimeHHMM('25:00', '23:00'), '23:00');
});

test('isBackupDueNow and evaluateBackupConditions gate WiFi/charging/offline correctly', () => {
  const now = Date.parse('2026-12-29T12:00:00.000Z');
  assert.equal(isBackupDueNow({ enabled: false, nextAtISO: '2026-12-29T10:00:00.000Z', nowMs: now }), false);
  assert.equal(isBackupDueNow({ enabled: true, nextAtISO: '2026-12-29T10:00:00.000Z', nowMs: now }), true);
  assert.equal(isBackupDueNow({ enabled: true, nextAtISO: '2026-12-29T14:00:00.000Z', nowMs: now }), false);

  assert.equal(evaluateBackupConditions({ isOnline: false }).allowed, false);
  assert.equal(evaluateBackupConditions({ wifiOnly: true, isOnline: true, isWifi: false }).allowed, false);
  assert.equal(evaluateBackupConditions({ wifiOnly: true, isOnline: true, isWifi: true }).allowed, true);
  assert.equal(evaluateBackupConditions({ wifiOnly: true, isOnline: true, isWifi: null }).allowed, true);
  assert.equal(evaluateBackupConditions({ chargingOnly: true, isOnline: true, isCharging: false }).allowed, false);
  assert.equal(evaluateBackupConditions({ chargingOnly: true, isOnline: true, isCharging: true }).allowed, true);
});

test('6-month Drive cleanup ALWAYS keeps newest file of EVERY kind even when older than 180 days', () => {
  const nowMs = Date.parse('2026-12-29T12:00:00.000Z');
  const daysAgo = (d) => new Date(nowMs - d * 24 * 3600_000).toISOString();

  const files = [
    // Two data backups older than 180 days -> keep newest (d1), trash older (d2)
    { id: 'd1', name: 'نسخة_مدقق_new.json', size: 1000, createdTime: daysAgo(200) },
    { id: 'd2', name: 'نسخة_مدقق_old.json', size: 2000, createdTime: daysAgo(250) },
    // One recent data backup -> keep d0, now d1 AND d2 are both >180d and not newest!
    { id: 'd0', name: 'نسخة_مدقق_latest.json', size: 1500, createdTime: daysAgo(5) },
    // Single very old image backup -> MUST BE KEPT (newest of its kind)
    { id: 'i1', name: 'نسخة_مدقق_صور_only.json', size: 5000, createdTime: daysAgo(300) },
    // Old excel report + newer excel report
    { id: 'e1', name: 'تقرير_new.xlsx', size: 500, createdTime: daysAgo(10) },
    { id: 'e2', name: 'تقرير_old.xlsx', size: 800, createdTime: daysAgo(190) },
    // Already trashed -> ignored
    { id: 't1', name: 'نسخة_trashed.json', size: 999, createdTime: daysAgo(400), trashed: true },
  ];

  const plan = selectOldDriveBackupsToTrash(files, { olderThanDays: 180, nowMs });
  assert.deepEqual(
    plan.toTrash.map((f) => f.id).sort(),
    ['d1', 'd2', 'e2']
  );
  assert.deepEqual(
    plan.keptNewest.map((f) => f.id).sort(),
    ['d0', 'e1', 'i1']
  );
  assert.equal(plan.totalBytes, 3800);
});

test('image backup extract, validate, and non-destructive restore preserve invoice financial fields', () => {
  const invoices = [
    {
      id: 'inv-1',
      invoiceNumber: '101',
      supplierName: 'مورد أ',
      date: '2026-12-01',
      statedTotal: 5000,
      imageUrl: 'data:image/jpeg;base64,MAIN1',
      extraImages: ['data:image/jpeg;base64,EXTRA1', 'javascript:alert(1)'],
    },
    {
      id: 'inv-2',
      invoiceNumber: '102',
      supplierName: 'مورد ب',
      date: '2026-12-02',
      statedTotal: 3000,
      imageUrl: '',
      extraImages: [],
    },
  ];
  const archive = buildImagesBackupObject({ invoices });
  assert.equal(archive.meta.invoicesWithImages, 1);
  assert.equal(archive.meta.totalImages, 2); // unsafe javascript: stripped

  const check = validateImagesBackupObject(archive);
  assert.equal(check.ok, true);

  // Restore onto invoices where imageUrl was lost, keeping statedTotal intact
  const localAfterLoss = [{ ...invoices[0], statedTotal: 5500, imageUrl: '', extraImages: [] }];
  const plan = planImagesRestore(localAfterLoss, check.images);
  assert.equal(plan.matchedCount, 1);
  assert.equal(plan.totalImagesToRestore, 2);
  assert.equal(plan.updates[0].imageUrl, 'data:image/jpeg;base64,MAIN1');
  assert.deepEqual(plan.updates[0].extraImages, ['data:image/jpeg;base64,EXTRA1']);
  assert.equal(plan.updates[0].statedTotal, 5500);
});

test('new Drive/scheduler/Telegram localStorage keys are strictly excluded from backup restore allowlist', () => {
  for (const key of [
    BACKUP_PREFS_KEY,
    BACKUP_SCHEDULER_STATE_KEY,
    TELEGRAM_CONFIG_KEY,
    'pia_drive_account_email',
    'pia_drive_account_name',
  ]) {
    assert.ok(!RESTORABLE_LOCAL_STORAGE_KEYS.includes(key));
  }
  assert.deepEqual(
    filterRestorableLocalStorage({
      [BACKUP_PREFS_KEY]: '{}',
      [TELEGRAM_CONFIG_KEY]: '{"botToken":"secret"}',
      pia_drive_account_email: 'x@example.com',
      pia_theme: 'dark',
    }),
    { pia_theme: 'dark' }
  );
});

test('prefs persistence and recordBackupAttempt advance next run and record failure backoff', () => {
  const storage = new FakeStorage();
  const t0 = Date.parse('2026-12-29T10:00:00.000Z');
  saveBackupPrefs({ dataAutoEnabled: true, dataInterval: '6h', dailyTarget: 'drive' }, { storage, nowMs: t0 });
  const failedState = recordBackupAttempt('data', { ok: false, message: 'لا يوجد إنترنت', nowMs: t0, storage });
  assert.equal(failedState.lastDataAttemptOk, false);
  assert.equal(Date.parse(failedState.nextDataAt), t0 + 3600_000);

  const okState = recordBackupAttempt('data', { ok: true, message: 'نجحت', nowMs: t0 + 3600_000, storage });
  assert.equal(okState.lastDataAttemptOk, true);
  assert.equal(okState.lastDataSuccessAt, new Date(t0 + 3600_000).toISOString());
  assert.equal(Date.parse(okState.nextDataAt), t0 + 7 * 3600_000);

  saveTelegramConfig({ botToken: '123:abc', chatId: '999' }, storage);
  assert.deepEqual(getTelegramConfig(storage), { botToken: '123:abc', chatId: '999' });
  assert.equal(isValidEmailAddress('test@example.com'), true);
  assert.equal(isValidEmailAddress('bad-email'), false);
});
