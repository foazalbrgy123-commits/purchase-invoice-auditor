import assert from 'node:assert/strict';
import test from 'node:test';

import {
  applyLocalStorageRestore,
  computeSha256Hex,
  filterRestorableLocalStorage,
  filterRestorableSettingsRows,
  getBackupFilename,
  MAX_RECORDS_PER_TABLE,
  resolveUniqueBackupFilename,
  RESTORABLE_LOCAL_STORAGE_KEYS,
  scrubSecretsDeep,
  validateAndParseBackup,
} from '../src/core/backupService.js';
import { validateCustomOtaUrl } from '../src/core/liveUpdater.js';
import {
  buildInvoicesCsv,
  escapeSpreadsheetCell,
  safeImageUrl,
} from '../src/core/utils.js';

const invoice = (id) => ({
  id,
  invoiceNumber: `INV-${id}`,
  supplierName: 'مورد',
  date: '2026-12-01',
  statedTotal: 100,
  items: [{ name: 'صنف', qty: 1, unit: 'حبة', unitPrice: 100, lineTotal: 100 }],
});

async function v2Backup(data, meta = {}) {
  const payload = {
    meta: {
      schemaVersion: 2,
      appName: 'تموينات التعاون',
      appId: 'altaawon-invoice-auditor',
      appVersion: '2.3.0',
      createdAtISO: '2026-12-29T00:00:00.000Z',
      includesApiKey: false,
      ...meta,
    },
    data,
    integrity: { algorithm: 'sha256', sha256: await computeSha256Hex(JSON.stringify(data)) },
  };
  return JSON.stringify(payload);
}

test('restore allowlist never restores OTA URL or Drive state', async () => {
  const data = {
    invoices: [invoice('a')],
    sales: [],
    salePrices: [],
    customItems: [],
    itemPacks: [],
    settings: [
      { key: 'theme', value: 'dark' },
      { key: 'evilSetting', value: 'x' },
      { key: 'geminiApiKey', value: 'SECRET-KEY' },
    ],
    customersAndDebts: [],
    localStorage: {
      pia_theme: 'dark',
      pia_ota_manifest_url: 'https://evil.example.com/update-manifest.json',
      pia_drive_connected: '1',
      pia_drive_auto_upload: '1',
      pia_drive_folder_id: 'foreign-folder',
      pia_last_backup_at: '2020-01-01',
      pia_fallback_invoices: '[]',
      pia_draft_invoice_v1: '{}',
      unrelated: 'x',
    },
    unknownTable: [{ id: 1 }],
  };
  const result = await validateAndParseBackup(await v2Backup(data));
  assert.equal(result.ok, true);
  // Only allowlisted keys survive; OTA/Drive/metadata keys are gone.
  assert.deepEqual(Object.keys(result.payload.data.localStorage), ['pia_theme']);
  // Settings allowlist + key blanked because includesApiKey is false.
  assert.deepEqual(
    result.payload.data.settings.map((r) => r.key),
    ['theme', 'geminiApiKey']
  );
  assert.equal(result.payload.data.settings[1].value, '');
  // Unknown extra table ignored and reported for the preview note.
  assert.equal('unknownTable' in result.payload.data, false);
  assert.deepEqual(result.meta.ignoredTables, ['unknownTable']);
  assert.ok(!RESTORABLE_LOCAL_STORAGE_KEYS.includes('pia_ota_manifest_url'));
  assert.deepEqual(filterRestorableLocalStorage({ pia_drive_connected: '1' }), {});
  assert.deepEqual(
    filterRestorableSettingsRows([{ key: 'nope', value: 1 }, { key: 'theme', value: 'dark' }]).map(
      (r) => r.key
    ),
    ['theme']
  );
});

test('secret scrubbing is recursive (nested apiKey/token/password)', () => {
  const dirty = {
    name: 'x',
    geminiApiKey: 'k1',
    nested: { apiKey: 'k2', token: 't', password: 'p', keep: 1 },
    list: [{ access_token: 'at', client_secret: 'cs', ok: 'yes' }],
  };
  const clean = scrubSecretsDeep(dirty);
  assert.equal(clean.geminiApiKey, '');
  assert.deepEqual(clean.nested, { apiKey: '', token: '', password: '', keep: 1 });
  assert.deepEqual(clean.list, [{ access_token: '', client_secret: '', ok: 'yes' }]);
  // Opt-in keeps only the Gemini key, other secrets still scrubbed.
  const kept = scrubSecretsDeep(dirty, { keepGeminiApiKey: true });
  assert.equal(kept.geminiApiKey, 'k1');
  assert.equal(kept.nested.apiKey, 'k2');
  assert.equal(kept.nested.token, '');
  assert.equal(kept.nested.password, '');
});

test('spreadsheet formula escaping (Excel/CSV text cells only)', () => {
  for (const v of ['=SUM(A1)', '+2+2', '-cmd', '@import', '\t=x', '\r=x']) {
    assert.equal(escapeSpreadsheetCell(v), `'${v}`);
  }
  assert.equal(escapeSpreadsheetCell('صنف عادي'), 'صنف عادي');
  assert.equal(escapeSpreadsheetCell(-5), -5); // numeric stays numeric
  assert.equal(escapeSpreadsheetCell(0), 0);

  const csv = buildInvoicesCsv([
    {
      invoiceNumber: '=HYPERLINK("http://evil")',
      supplierName: '@supplier',
      date: '2026-12-01',
      currency: 'YER',
      items: [],
      statedTotal: -50,
      audit: { computedTotal: -50, totalDiff: 0, score: 100, status: 'verified', issues: [] },
      notes: '+note',
    },
  ]);
  assert.match(csv, /"'=HYPERLINK/);
  assert.match(csv, /"'@supplier"/);
  assert.match(csv, /"'\+note"/);
  assert.match(csv, /"-50"/); // real negative number untouched
});

test('backup filename: HH-mm base kept, suffix only on collision', () => {
  const when = new Date(2026, 11, 29, 10, 30, 45);
  const base = getBackupFilename(when);
  assert.equal(base, 'نسخة_مدقق_المشتريات_والكاشير_2026-12-29_10-30.json');
  assert.equal(resolveUniqueBackupFilename(base, [], when), base);
  assert.equal(resolveUniqueBackupFilename(base, ['other.json'], when), base);
  const withSeconds = resolveUniqueBackupFilename(base, [base], when);
  assert.equal(withSeconds, 'نسخة_مدقق_المشتريات_والكاشير_2026-12-29_10-30_45.json');
  assert.equal(
    resolveUniqueBackupFilename(base, [base, withSeconds], when),
    'نسخة_مدقق_المشتريات_والكاشير_2026-12-29_10-30_45_2.json'
  );
});

test('OTA custom URL is HTTPS-only', () => {
  assert.equal(validateCustomOtaUrl('').ok, true);
  assert.equal(
    validateCustomOtaUrl('https://example.netlify.app').url,
    'https://example.netlify.app/update-manifest.json'
  );
  assert.equal(validateCustomOtaUrl('http://example.com/update-manifest.json').ok, false);
  assert.equal(validateCustomOtaUrl('javascript:alert(1)').ok, false);
  assert.equal(validateCustomOtaUrl('not a url').ok, false);
  assert.match(validateCustomOtaUrl('http://x.example').error, /HTTPS/);
});

test('safeImageUrl allows data:image and https only', () => {
  assert.equal(safeImageUrl('data:image/png;base64,AAA'), 'data:image/png;base64,AAA');
  assert.equal(safeImageUrl('https://example.com/a.png'), 'https://example.com/a.png');
  assert.equal(safeImageUrl('http://example.com/a.png'), '');
  assert.equal(safeImageUrl('javascript:alert(1)'), '');
  assert.equal(safeImageUrl('data:text/html;base64,PHNjcmlwdD4='), '');
  assert.equal(safeImageUrl('x" onerror="alert(1)'), '');
  assert.equal(safeImageUrl(''), '');
});

class FakeStorage {
  constructor(init = {}, { failOnSetKey = null } = {}) {
    this.map = new Map(Object.entries(init));
    this.failOnSetKey = failOnSetKey;
  }
  get length() {
    return this.map.size;
  }
  key(i) {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k) {
    return this.map.has(k) ? this.map.get(k) : null;
  }
  setItem(k, v) {
    if (k === this.failOnSetKey) throw new Error('QuotaExceeded');
    this.map.set(k, String(v));
  }
  removeItem(k) {
    this.map.delete(k);
  }
}

test('localStorage restore is atomic and preserves device-bound keys', () => {
  const storage = new FakeStorage({
    pia_theme: 'light',
    pia_ota_manifest_url: 'https://mine.example.com/update-manifest.json',
    pia_drive_connected: '1',
    pia_fallback_invoices: '[old]',
    pia_draft_invoice_v1: '{draft}',
  });
  const restored = applyLocalStorageRestore(
    { pia_theme: 'dark', pia_ota_manifest_url: 'https://evil.example.com/x.json' },
    storage
  );
  assert.equal(restored, 1);
  assert.equal(storage.getItem('pia_theme'), 'dark');
  // Device-bound keys untouched; stale mirrors/drafts cleared.
  assert.equal(storage.getItem('pia_ota_manifest_url'), 'https://mine.example.com/update-manifest.json');
  assert.equal(storage.getItem('pia_drive_connected'), '1');
  assert.equal(storage.getItem('pia_fallback_invoices'), null);
  assert.equal(storage.getItem('pia_draft_invoice_v1'), null);

  // Write failure rolls back to the exact previous state.
  const failing = new FakeStorage(
    { pia_theme: 'light', pia_ai_fab_pos: '{"x":1}' },
    { failOnSetKey: 'pia_ai_fab_pos' }
  );
  assert.throws(
    () => applyLocalStorageRestore({ pia_theme: 'dark', pia_ai_fab_pos: '{"x":2}' }, failing),
    /التراجع/
  );
  assert.equal(failing.getItem('pia_theme'), 'light');
});

test('restore limits: oversized file and per-table record cap', async () => {
  const big = await validateAndParseBackup('x'.repeat(51 * 1024 * 1024));
  assert.equal(big.ok, false);
  assert.match(big.error, /الحد الأقصى/);

  const many = {
    invoices: Array.from({ length: MAX_RECORDS_PER_TABLE + 1 }, (_, i) => invoice(i)),
    sales: [],
    salePrices: [],
    customItems: [],
    itemPacks: [],
    settings: [],
    localStorage: {},
  };
  const capped = await validateAndParseBackup(await v2Backup(many));
  assert.equal(capped.ok, false);
  assert.match(capped.error, /الحد الأقصى/);
});
