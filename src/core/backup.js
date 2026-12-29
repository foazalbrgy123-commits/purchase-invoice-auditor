// Deprecated compatibility shim — the single backup engine is backupService.js.
//
// This module used to be a parallel v1 backup implementation with its own
// constants, filenames and restore path, which drifted from the v2 engine
// the UI actually uses. It now only re-exports the v2 engine and maps the
// old function names onto it, so any lingering import keeps working against
// the one maintained implementation. New code should import backupService.js.
import {
  buildBackupPayload,
  createAndSaveBackup,
  safeRestoreBackup,
  setLastBackupAt,
  validateAndParseBackup,
} from './backupService.js';
import { copyToClipboard } from './utils.js';

export * from './backupService.js';

/** @deprecated Use buildBackupPayload() from backupService.js. */
export async function buildFullBackupPayload(options) {
  const { payload } = await buildBackupPayload(options);
  return payload;
}

/** @deprecated Use buildBackupPayload() from backupService.js. */
export async function buildFullBackupJson(options) {
  const { payload, json, bytes, filename } = await buildBackupPayload(options);
  return { payload, json, bytes, filename };
}

/** @deprecated Use createAndSaveBackup() from backupService.js. */
export async function exportBackupToFile(options) {
  const saved = await createAndSaveBackup(options);
  return { payload: saved.payload, bytes: saved.bytes, filename: saved.filename };
}

/** @deprecated Build via buildBackupPayload() and copy in the caller. */
export async function copyBackupToClipboard(options) {
  const { payload, json, bytes } = await buildBackupPayload(options);
  const copied = await copyToClipboard(json);
  if (copied) setLastBackupAt(payload.meta.createdAtISO);
  return { ok: copied, payload, bytes, jsonLength: json.length };
}

/**
 * @deprecated Use validateAndParseBackup() from backupService.js.
 * Note: validation is asynchronous now (SHA-256 + legacy conversion).
 */
export const parseAndValidateBackup = validateAndParseBackup;

/** @deprecated Use safeRestoreBackup() from backupService.js. */
export async function restoreFullBackup(validatedResult, options) {
  return safeRestoreBackup(validatedResult, options);
}
