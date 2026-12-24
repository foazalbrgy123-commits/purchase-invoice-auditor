import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Generates a unique build timestamp on every production build,
 * writes dist/version.json, and stamps dist/sw.js with the version
 * so Netlify deploys trigger immediate PWA Service Worker updates.
 */
function instantUpdateStampPlugin() {
  const buildVersion = `${new Date().toISOString().replace(/[:.TZ-]/g, '').slice(0, 14)}`;
  const buildDate = new Date().toISOString();

  return {
    name: 'instant-update-stamp',
    config() {
      return {
        define: {
          __APP_VERSION__: JSON.stringify(buildVersion),
          __APP_BUILD_DATE__: JSON.stringify(buildDate),
        },
      };
    },
    closeBundle() {
      const distDir = path.resolve(process.cwd(), 'dist');
      if (!fs.existsSync(distDir)) return;

      // 1. Write version.json
      const versionPayload = {
        version: buildVersion,
        builtAt: buildDate,
        channel: 'production',
      };
      fs.writeFileSync(
        path.join(distDir, 'version.json'),
        JSON.stringify(versionPayload, null, 2),
        'utf-8'
      );

      // 2. Inject build version into dist/sw.js
      const swPath = path.join(distDir, 'sw.js');
      if (fs.existsSync(swPath)) {
        const swContent = fs.readFileSync(swPath, 'utf-8');
        fs.writeFileSync(
          swPath,
          swContent.replaceAll('__BUILD_VERSION__', buildVersion),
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
