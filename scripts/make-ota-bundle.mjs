// Builds self-hosted OTA bundle (bundle.zip) + update-manifest.json from dist/
// Usage:
//   node scripts/make-ota-bundle.mjs --out ota-dist   (GitHub Releases — keeps APK clean)
//   node scripts/make-ota-bundle.mjs --out dist       (Netlify deploy — serves /bundle.zip & /update-manifest.json)
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_GH_BUNDLE_URL =
  'https://github.com/foazalbrgy123-commits/purchase-invoice-auditor/releases/download/live-latest/bundle.zip';

function parseArgs(argv) {
  let outDir = 'ota-dist';
  let bundleUrl = process.env.OTA_BUNDLE_URL || '';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) {
      outDir = argv[i + 1];
      i++;
    } else if (argv[i] === '--url' && argv[i + 1]) {
      bundleUrl = argv[i + 1];
      i++;
    }
  }
  return { outDir, bundleUrl };
}

function createZipFromDist(distDir, zipPath) {
  if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);

  try {
    execFileSync(
      'zip',
      ['-r', '-q', zipPath, '.', '-x', 'bundle.zip', '-x', 'update-manifest.json'],
      { cwd: distDir, stdio: 'inherit' }
    );
    return;
  } catch {
    // Fallback to Python zipfile if zip binary is unavailable
  }

  const pyScript = [
    'import os, sys, zipfile',
    'dist_dir, zip_path = sys.argv[1], sys.argv[2]',
    'skip = {"bundle.zip", "update-manifest.json"}',
    'with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:',
    '    for root, _, files in os.walk(dist_dir):',
    '        for f in files:',
    '            if root == dist_dir and f in skip: continue',
    '            full = os.path.join(root, f)',
    '            arc = os.path.relpath(full, dist_dir)',
    '            zf.write(full, arc)',
  ].join('\n');
  execFileSync('python3', ['-c', pyScript, distDir, zipPath], { stdio: 'inherit' });
}

const { outDir, bundleUrl } = parseArgs(process.argv.slice(2));
const cwd = process.cwd();
const distDir = path.resolve(cwd, 'dist');
const targetDir = path.resolve(cwd, outDir);

if (!fs.existsSync(path.join(distDir, 'index.html'))) {
  console.error('Error: dist/index.html not found. Run "npm run build" first.');
  process.exit(1);
}

fs.mkdirSync(targetDir, { recursive: true });

const versionPath = path.join(distDir, 'version.json');
let versionInfo = {
  version: new Date().toISOString().replace(/[:.TZ-]/g, '').slice(0, 14),
  builtAt: new Date().toISOString(),
};
if (fs.existsSync(versionPath)) {
  try {
    versionInfo = { ...versionInfo, ...JSON.parse(fs.readFileSync(versionPath, 'utf-8')) };
  } catch {
    // keep fallback timestamp version
  }
}

const zipPath = path.join(targetDir, 'bundle.zip');
createZipFromDist(distDir, zipPath);

const zipBuffer = fs.readFileSync(zipPath);
const sha256 = crypto.createHash('sha256').update(zipBuffer).digest('hex');

const netlifyBaseUrl = process.env.URL ? `${process.env.URL.replace(/\/+$/, '')}/bundle.zip` : '';
const resolvedUrl = bundleUrl || netlifyBaseUrl || DEFAULT_GH_BUNDLE_URL;

const manifest = {
  version: String(versionInfo.version),
  builtAt: String(versionInfo.builtAt),
  url: resolvedUrl,
  sha256,
  sizeBytes: zipBuffer.length,
  notes: process.env.OTA_NOTES || 'تحديث تلقائي مباشر للتطبيق (OTA)',
};

const manifestPath = path.join(targetDir, 'update-manifest.json');
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');

console.log(
  `OTA bundle created: ${path.relative(cwd, zipPath)} (${(zipBuffer.length / 1024).toFixed(1)} KB)`
);
console.log(`OTA manifest written: ${path.relative(cwd, manifestPath)} -> version ${manifest.version}`);
console.log(`OTA download URL: ${manifest.url}`);
