import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Stamps dist/version.json with semantic version from package.json (e.g. 1.1.0)
 * and stamps dist/sw.js with a unique version+timestamp cache key so both
 * Capacitor OTA Live Updates and Netlify PWA Service Worker updates trigger cleanly.
 */
function instantUpdateStampPlugin() {
  let pkgVersion = '1.1.0';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf-8'));
    if (pkg?.version) pkgVersion = String(pkg.version);
  } catch {
    // keep default version
  }
  const buildStamp = `${new Date().toISOString().replace(/[:.TZ-]/g, '').slice(0, 14)}`;
  const cacheVersion = `${pkgVersion}-${buildStamp}`;
  const buildDate = new Date().toISOString();

  return {
    name: 'instant-update-stamp',
    config() {
      return {
        define: {
          __APP_VERSION__: JSON.stringify(pkgVersion),
          __APP_BUILD_DATE__: JSON.stringify(buildDate),
        },
      };
    },
    closeBundle() {
      const distDir = path.resolve(process.cwd(), 'dist');
      if (!fs.existsSync(distDir)) return;

      // 1. Write version.json using package.json version
      const versionPayload = {
        version: pkgVersion,
        buildStamp,
        builtAt: buildDate,
        channel: 'production',
      };
      fs.writeFileSync(
        path.join(distDir, 'version.json'),
        JSON.stringify(versionPayload, null, 2),
        'utf-8'
      );

      // 2. Inject unique cache version into dist/sw.js
      const swPath = path.join(distDir, 'sw.js');
      if (fs.existsSync(swPath)) {
        const swContent = fs.readFileSync(swPath, 'utf-8');
        fs.writeFileSync(
          swPath,
          swContent.replaceAll('__BUILD_VERSION__', cacheVersion),
          'utf-8'
        );
      }

      // 3. Collect hashed assets for precache manifest injection
      const assetsDir = path.join(distDir, 'assets');
      const precacheAssets = [];
      if (fs.existsSync(assetsDir)) {
        for (const file of fs.readdirSync(assetsDir)) {
          if (/\.(js|css|woff2|svg|png)$/i.test(file)) {
            precacheAssets.push(`/assets/${file}`);
          }
        }
      }
      if (fs.existsSync(swPath)) {
        const swContent = fs.readFileSync(swPath, 'utf-8');
        fs.writeFileSync(
          swPath,
          swContent.replace('/*__PRECACHE_ASSETS__*/[]', JSON.stringify(precacheAssets)),
          'utf-8'
        );
      }
    },
  };
}

export default defineConfig({
  plugins: [instantUpdateStampPlugin()],
  build: {
    target: 'es2020',
    outDir: 'dist',
    sourcemap: false,
    cssCodeSplit: true,
    assetsInlineLimit: 4096,
  },
  server: {
    port: 5173,
    host: '0.0.0.0',
  },
});
