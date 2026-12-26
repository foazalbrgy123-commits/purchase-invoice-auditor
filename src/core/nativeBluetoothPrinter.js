// Smart JS Bridge for Native Android Classic Bluetooth SPP (RFCOMM) Printer Plugin
// Automatically active ONLY inside Capacitor Android APK; returns false in Chrome/Web (uses Web Bluetooth).
import { Capacitor, registerPlugin } from '@capacitor/core';

export const CLASSIC_SPP_UUID = '00001101-0000-1000-8000-00805F9B34FB';
export const CLASSIC_SPP_CHUNK_SIZE = 2048;

const DEFAULT_PRINTER_KEY = 'pia_classic_spp_printer';

const ClassicBluetoothSpp = registerPlugin('ClassicBluetoothSpp');

/**
 * True ONLY when running inside the installed Capacitor Android APK.
 * Returns false in Chrome / mobile browsers so Web Bluetooth continues seamlessly.
 */
export function isClassicSppAvailable() {
  try {
    return (
      typeof Capacitor !== 'undefined' &&
      Boolean(Capacitor.isNativePlatform?.()) &&
      Capacitor.getPlatform?.() === 'android'
    );
  } catch {
    return false;
  }
}

export function uint8ToBase64(bytes) {
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    binary += String.fromCharCode.apply(null, slice);
  }
  return btoa(binary);
}

export function getSavedClassicPrinterLocal() {
  try {
    const raw = localStorage.getItem(DEFAULT_PRINTER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed?.address ? parsed : null;
  } catch {
    return null;
  }
}

function setSavedClassicPrinterLocal(printer) {
  try {
    if (printer?.address) {
      localStorage.setItem(
        DEFAULT_PRINTER_KEY,
        JSON.stringify({ name: printer.name || printer.address, address: printer.address })
      );
    } else {
      localStorage.removeItem(DEFAULT_PRINTER_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export async function ensureClassicPermissions() {
  if (!isClassicSppAvailable()) return { granted: false, bluetoothGranted: false };
  return ClassicBluetoothSpp.ensurePermissions();
}

export async function listPairedClassicPrinters() {
  if (!isClassicSppAvailable()) {
    throw new Error('ميزة البلوتوث الكلاسيكي (SPP) تعمل داخل تطبيق الأندرويد (APK) فقط.');
  }
  return ClassicBluetoothSpp.getPairedDevices();
}

export async function getSavedClassicPrinter() {
  const local = getSavedClassicPrinterLocal();
  if (!isClassicSppAvailable()) return local;
  try {
    const res = await ClassicBluetoothSpp.getSavedPrinter();
    if (res?.address) {
      const merged = {
        name: res.name || res.address,
        address: res.address,
        connected: Boolean(res.connected),
      };
      setSavedClassicPrinterLocal(merged);
      return merged;
    }
  } catch {
    // fall back to localStorage copy
  }
  return local;
}

export async function saveDefaultClassicPrinter({ name, address }) {
  const cleanAddr = String(address || '').trim();
  const cleanName = String(name || cleanAddr).trim();
  if (!cleanAddr) throw new Error('عنوان MAC غير صالح.');
  setSavedClassicPrinterLocal({ name: cleanName, address: cleanAddr });
  if (isClassicSppAvailable()) {
    await ClassicBluetoothSpp.saveDefaultPrinter({ name: cleanName, address: cleanAddr });
  }
  return { name: cleanName, address: cleanAddr };
}

export async function clearDefaultClassicPrinter() {
  setSavedClassicPrinterLocal(null);
  if (isClassicSppAvailable()) {
    await ClassicBluetoothSpp.clearDefaultPrinter();
  }
}

export async function disconnectClassicPrinter() {
  if (isClassicSppAvailable()) {
    await ClassicBluetoothSpp.disconnect();
  }
}

/**
 * Streams ESC/POS bytes (576px, 1-bit monochrome) via Android Foreground Service
 * over Classic Bluetooth SPP (RFCOMM) OutputStream in 2048-byte chunks with zero delay.
 */
export async function printEscPosViaClassicSpp({ bytes, address, name, onProgress } = {}) {
  if (!isClassicSppAvailable()) {
    throw new Error('Classic Bluetooth SPP غير متاح في المتصفح.');
  }
  if (!bytes || bytes.length === 0) {
    throw new Error('بيانات الطباعة فارغة.');
  }

  let targetAddress = String(address || '').trim();
  let targetName = String(name || '').trim();
  if (!targetAddress) {
    const saved = await getSavedClassicPrinter();
    targetAddress = saved?.address || '';
    targetName = targetName || saved?.name || targetAddress;
  }
  if (!targetAddress) {
    throw new Error('NO_DEFAULT_PRINTER');
  }

  const dataBase64 = uint8ToBase64(bytes);
  let listenerHandle = null;

  try {
    if (typeof onProgress === 'function' && typeof ClassicBluetoothSpp.addListener === 'function') {
      listenerHandle = await ClassicBluetoothSpp.addListener('printProgress', (ev) => {
        onProgress({
          sent: Number(ev?.sent) || 0,
          total: Number(ev?.total) || bytes.length,
          percent: Number(ev?.percent) || 0,
          chunkSize: Number(ev?.chunkSize) || CLASSIC_SPP_CHUNK_SIZE,
        });
      });
    }

    return await ClassicBluetoothSpp.printEscPos({
      dataBase64,
      address: targetAddress,
      name: targetName || targetAddress,
    });
  } finally {
    if (listenerHandle?.remove) {
      try {
        await listenerHandle.remove();
      } catch {
        // ignore listener cleanup errors
      }
    }
  }
}
