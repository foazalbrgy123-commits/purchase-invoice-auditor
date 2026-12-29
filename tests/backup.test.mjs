import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BACKUP_APP_ID,
  buildDriveBackupSummary,
  classifySavedBackupFile,
  computeSha256Hex,
  formatLastDriveBackupDisplay,
  getAutoSafetyFilename,
  BACKUP_DIR,
  BACKUP_SAVED_MESSAGE,
  getBackupFilename,
  getExcelReportFilename,
  LEGACY_BACKUP_DIR,
  selectAutoSafetyFilesToPrune,
  validateAndParseBackup,
} from '../src/core/backupService.js';

const invoice = (id, total = 100) => ({
  id,
  invoiceNumber: `INV-${id}`,
  supplierName: 'مورد تجريبي',
  date: '2026-12-01',
  statedTotal: total,
  items: [{ name: 'صنف', qty: 1, unit: 'حبة', unitPrice: total, lineTotal: total }],
});

test('backup folder and filenames are Arabic and filesystem-safe', () => {
  assert.equal(BACKUP_DIR, 'نسخة مدقق المشتريات والكاشير');
  assert.equal(LEGACY_BACKUP_DIR, 'Taawon_Backups');
  assert.equal(
    BACKUP_SAVED_MESSAGE,
    'تم الحفظ بنجاح في: ملفاتي ← المستندات ← نسخة مدقق المشتريات والكاشير'
  );
  const when = new Date(2026, 11, 29, 3, 15, 5);
  assert.equal(
    getBackupFilename(when),
    'نسخة_مدقق_المشتريات_والكاشير_2026-12-29_03-15.json'
  );
  assert.equal(
    getAutoSafetyFilename(when),
    'نسخة_امان_مدقق_المشتريات_والكاشير_2026-12-29_03-15.json'
  );
  assert.equal(
    getExcelReportFilename(when),
    'تقرير_مدقق_المشتريات_والكاشير_2026-12-29.xlsx'
  );
  for (const name of [getBackupFilename(when), getAutoSafetyFilename(when), getExcelReportFilename(when)]) {
    assert.doesNotMatch(name, /[:/\\]/);
    // Round-trips as UTF-8 for Capacitor Filesystem/Share and downloads.
    assert.equal(Buffer.from(name, 'utf8').toString('utf8'), name);
  }
});

test('saved files are classified by kind', () => {
  assert.equal(classifySavedBackupFile('نسخة_مدقق_المشتريات_والكاشير_2026-12-29_03-15.json').kind, 'manual');
  assert.equal(classifySavedBackupFile('نسخة_امان_مدقق_المشتريات_والكاشير_2026-12-29_03-15.json').kind, 'safety');
  assert.equal(classifySavedBackupFile('تقرير_مدقق_المشتريات_والكاشير_2026-12-29.xlsx').kind, 'excel');
  // Legacy English names from older versions still classify correctly.
  assert.equal(classifySavedBackupFile('Taawon_Backup_2026-12-29_03-15-05.json').kind, 'manual');
  assert.equal(classifySavedBackupFile('Taawon_AutoSafety_2026-12-29_03-15-05.json').kind, 'safety');
  assert.equal(classifySavedBackupFile('Taawon_Report_2026-12-29_03-15-05.xlsx').kind, 'excel');
  assert.equal(classifySavedBackupFile('altaawon-backup-2026-01-01.json').kind, 'manual');
});

test('retention selector only prunes safety snapshots beyond the newest kept', () => {
  const files = [
    { name: 'نسخة_مدقق_المشتريات_والكاشير_new.json' },
    { name: 'نسخة_امان_مدقق_المشتريات_والكاشير_7.json' },
    { name: 'نسخة_امان_مدقق_المشتريات_والكاشير_6.json' },
    { name: 'تقرير_مدقق_المشتريات_والكاشير_x.xlsx' },
    { name: 'Taawon_AutoSafety_5.json' },
    { name: 'Taawon_AutoSafety_4.json' },
  ];
  assert.deepEqual(
    selectAutoSafetyFilesToPrune(files, 2).map((f) => f.name),
    ['Taawon_AutoSafety_5.json', 'Taawon_AutoSafety_4.json']
  );
  assert.deepEqual(selectAutoSafetyFilesToPrune(files, 10), []);
});

test('v2 backup validates and a tampered copy is rejected', async () => {
  const data = {
    invoices: [invoice('a')],
    sales: [],
    salePrices: [],
    customItems: [],
    itemPacks: [],
    settings: [{ key: 'theme', value: 'dark' }],
    customersAndDebts: [],
    localStorage: { pia_theme: 'dark' },
  };
  const payload = {
    meta: {
      schemaVersion: 2,
      appName: 'تموينات التعاون',
      appId: BACKUP_APP_ID,
      appVersion: '2.0.0',
      createdAtISO: '2026-12-29T00:00:00.000Z',
      includesApiKey: false,
    },
    data,
    integrity: { algorithm: 'sha256', sha256: await computeSha256Hex(JSON.stringify(data)) },
  };

  const ok = await validateAndParseBackup(JSON.stringify(payload));
  assert.equal(ok.ok, true);
  assert.equal(ok.format, 'v2');
  assert.equal(ok.integrityOk, true);
  assert.equal(ok.meta.counts.purchaseInvoices, 1);

  const tampered = JSON.parse(JSON.stringify(payload));
  tampered.data.invoices[0].statedTotal = 999999;
  const rejected = await validateAndParseBackup(JSON.stringify(tampered));
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /SHA-256/);
});

test('legacy v1 backup is converted to the v2 shape', async () => {
  const legacy = {
    app: BACKUP_APP_ID,
    schemaVersion: 1,
    exportedAt: '2025-06-01T10:00:00.000Z',
    counts: { invoices: 1 },
    indexedDB: {
      invoices: [invoice('old-1', 250)],
      settings: [{ key: 'storeName', value: 'محل قديم' }],
      sales: [],
      salePrices: [],
      customItems: [],
      itemPacks: [],
    },
    localStorage: { pia_theme: 'light', unrelated_key: 'must-not-restore' },
  };

  const result = await validateAndParseBackup(JSON.stringify(legacy));
  assert.equal(result.ok, true);
  assert.equal(result.format, 'v1');
  assert.equal(result.legacy, true);
  assert.equal(result.integrityOk, false);
  assert.equal(result.meta.schemaVersion, 2);
  assert.equal(result.meta.sourceSchemaVersion, 1);
  assert.equal(result.meta.createdAtISO, '2025-06-01T10:00:00.000Z');
  assert.equal(result.meta.counts.purchaseInvoices, 1);
  assert.equal(result.meta.totals.totalPurchases, 250);
  // Foreign localStorage keys are stripped during conversion.
  assert.deepEqual(Object.keys(result.payload.data.localStorage), ['pia_theme']);
  // The converted payload carries a fresh hash safeRestoreBackup can verify.
  assert.equal(
    result.payload.integrity.sha256,
    await computeSha256Hex(JSON.stringify(result.payload.data))
  );
});

test('legacy raw invoice array and legacy object are accepted', async () => {
  const fromArray = await validateAndParseBackup(JSON.stringify([invoice('x')]));
  assert.equal(fromArray.ok, true);
  assert.equal(fromArray.format, 'legacy-array');
  assert.equal(fromArray.meta.counts.purchaseInvoices, 1);

  const fromObject = await validateAndParseBackup(
    JSON.stringify({
      invoices: [invoice('y')],
      settings: { theme: 'dark' },
    })
  );
  assert.equal(fromObject.ok, true);
  assert.equal(fromObject.format, 'legacy-object');
  assert.deepEqual(fromObject.payload.data.settings, [{ key: 'theme', value: 'dark' }]);
});

test('invalid, foreign, future and empty backups are rejected', async () => {
  assert.equal((await validateAndParseBackup('not json')).ok, false);
  assert.equal((await validateAndParseBackup('{"hello":"world"}')).ok, false);
  assert.equal((await validateAndParseBackup('[]')).ok, false);
  assert.equal(
    (await validateAndParseBackup(JSON.stringify({ app: 'other-app', indexedDB: { invoices: [invoice('z')] } }))).ok,
    false
  );

  const future = {
    meta: { schemaVersion: 99, appId: BACKUP_APP_ID },
    data: { invoices: [invoice('f')] },
    integrity: { sha256: '0'.repeat(64) },
  };
  const futureResult = await validateAndParseBackup(JSON.stringify(future));
  assert.equal(futureResult.ok, false);
  assert.match(futureResult.error, /أحدث/);
});

test('rows without identity and duplicates are normalized before preview counts', async () => {
  const legacy = {
    app: BACKUP_APP_ID,
    schemaVersion: 1,
    indexedDB: {
      invoices: [invoice('dup', 100), { invoiceNumber: 'no-id' }, invoice('dup', 300)],
      settings: [{ value: 'no-key' }, { key: 'theme', value: 'dark' }],
      sales: [],
      salePrices: [],
      customItems: [],
      itemPacks: [],
    },
    localStorage: {},
  };
  const result = await validateAndParseBackup(JSON.stringify(legacy));
  assert.equal(result.ok, true);
  assert.equal(result.meta.counts.purchaseInvoices, 1);
  assert.equal(result.meta.totals.totalPurchases, 300);
  assert.equal(result.payload.data.settings.length, 1);
});

test('Google Drive backup summary and last-upload display', () => {
  const { title, text } = buildDriveBackupSummary({
    filename: 'نسخة_مدقق_المشتريات_والكاشير_2026-12-29_10-00.json',
    meta: { counts: { purchaseInvoices: 3, sales: 5, debts: 2 } },
  });
  assert.match(title, /تموينات التعاون/);
  assert.match(text, /نسخة_مدقق_المشتريات_والكاشير_2026-12-29_10-00\.json/);
  assert.match(text, /Save to Drive/);

  assert.equal(formatLastDriveBackupDisplay(''), 'لم يتم الرفع بعد');
  assert.equal(formatLastDriveBackupDisplay('not-a-date'), 'لم يتم الرفع بعد');
  assert.match(
    formatLastDriveBackupDisplay(new Date(2026, 11, 29, 10, 5).toISOString()),
    /^2026-12-29 10:05$/
  );
});
