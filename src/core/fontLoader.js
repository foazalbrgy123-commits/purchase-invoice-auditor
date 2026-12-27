// Lazy Arabic Google Font Loader — loads ONLY the active font at startup (font-display: swap)
// and defers all remaining fonts until opening «تصميم المستندات والمعاينة».
import { getDocFontMeta, getThermalSettings } from './thermalSettings.js';

const FONT_STYLESHEET_URLS = Object.freeze({
  Cairo: 'https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap',
  'IBM Plex Sans Arabic':
    'https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&display=swap',
  'Readex Pro': 'https://fonts.googleapis.com/css2?family=Readex+Pro:wght@400;600;700&display=swap',
  'Noto Sans Arabic':
    'https://fonts.googleapis.com/css2?family=Noto+Sans+Arabic:wght@400;600;700;800&display=swap',
  Tajawal: 'https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700;800&display=swap',
  Almarai: 'https://fonts.googleapis.com/css2?family=Almarai:wght@400;700;800&display=swap',
  'Noto Naskh Arabic':
    'https://fonts.googleapis.com/css2?family=Noto+Naskh+Arabic:wght@400;600;700&display=swap',
  Amiri: 'https://fonts.googleapis.com/css2?family=Amiri:wght@400;700&display=swap',
});

const loadedFamilies = new Set();
const loadingPromises = new Map();

function markExistingFontLinks() {
  if (typeof document === 'undefined') return;
  document.querySelectorAll('link[rel="stylesheet"][href*="fonts.googleapis.com"]').forEach((lnk) => {
    const href = lnk.getAttribute('href') || '';
    for (const fam of Object.keys(FONT_STYLESHEET_URLS)) {
      const encoded = fam.replace(/ /g, '+');
      if (href.includes(`family=${encoded}`)) {
        loadedFamilies.add(fam);
      }
    }
  });
}

/**
 * Loads a single Google Font family asynchronously with font-display: swap (cached per session).
 */
export function ensureFontFamilyLoaded(familyName) {
  if (typeof document === 'undefined') return Promise.resolve(false);
  markExistingFontLinks();

  const url = FONT_STYLESHEET_URLS[familyName];
  if (!url) return Promise.resolve(false);
  if (loadedFamilies.has(familyName)) return Promise.resolve(true);
  if (loadingPromises.has(familyName)) return loadingPromises.get(familyName);

  const p = new Promise((resolve) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = url;
    link.dataset.lazyFont = familyName;

    const finish = (ok) => {
      if (ok) loadedFamilies.add(familyName);
      loadingPromises.delete(familyName);
      resolve(ok);
    };

    const timer = setTimeout(() => finish(false), 3500);
    link.onload = () => {
      clearTimeout(timer);
      finish(true);
    };
    link.onerror = () => {
      clearTimeout(timer);
      finish(false);
    };
    document.head.appendChild(link);
  });

  loadingPromises.set(familyName, p);
  return p;
}

/**
 * Loads ONLY the currently selected document fonts (bodyFont + headerFont) when needed for print/PDF.
 */
export async function ensureSelectedDocFontsLoaded(prefsOverride = null) {
  const prefs = prefsOverride || getThermalSettings();
  const bodyMeta = getDocFontMeta(prefs.bodyFont);
  const headerMeta = getDocFontMeta(prefs.headerFont);
  const families = new Set([bodyMeta.familyName, headerMeta.familyName].filter(Boolean));
  await Promise.all(Array.from(families).map((f) => ensureFontFamilyLoaded(f)));
}

/**
 * Loads all 9 Arabic document font families — ONLY called when opening «تصميم المستندات والمعاينة».
 */
export function ensureAllDocFontsLoaded() {
  return Promise.all(Object.keys(FONT_STYLESHEET_URLS).map((f) => ensureFontFamilyLoaded(f)));
}

export function getLoadedFontFamilies() {
  markExistingFontLinks();
  return Array.from(loadedFamilies);
}
