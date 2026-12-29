// Smart JS Bridge for Native Android Classic Bluetooth SPP (RFCOMM) Printer Plugin
// Automatically active ONLY inside Capacitor Android APK; returns false in Chrome/Web (uses Web Bluetooth).
import { Capacitor, registerPlugin } from '@capacitor/core';

export const CLASSIC_SPP_UUID = '00001101-0000-1000-8000-00805F9B34FB';
export const CLASSIC_SPP_CHUNK_SIZE = 2048;

const DEFAULT_PRINTER_KEY = 'pia_classic_spp_printer';

const ClassicBluetoothSpp = registerPlugin('ClassicBluetoothSpp');

export const CLASSIC_PRINT_TIMEOUT_MS = 90000;

// مصدر حقيقة واحد لحالة الطابعة الكلاسيكية داخل الجلسة (المرحلة 4):
// كل قراءة/حفظ/مسح/فصل يمرّ من هنا، وlocalStorage مرآة دائمة فقط،
// والبلجن الأصلي هو المرجع عند توفره.
let classicPrinterState = { printer: null, connected: false, loaded: false };

function setClassicPrinterState(printer, connected = classicPrinterState.connected) {
  classicPrinterState = {
    printer: printer?.address
      ? { name: printer.name || printer.address, address: printer.address }
      : null,
    connected: Boolean(printer?.address && connected),
    loaded: true,
  };
  return classicPrinterState.printer;
}

export function getClassicPrinterState() {
  return {
    printer: classicPrinterState.printer ? { ...classicPrinterState.printer } : null,
    connected: classicPrinterState.connected,
  };
}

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
  if (classicPrinterState.loaded) {
    return classicPrinterState.printer ? { ...classicPrinterState.printer } : null;
  }
  try {
    const raw = localStorage.getItem(DEFAULT_PRINTER_KEY);
    if (!raw) {
      setClassicPrinterState(null, false);
      return null;
    }
    const parsed = JSON.parse(raw);
    const printer = parsed?.address ? parsed : null;
    setClassicPrinterState(printer, false);
    return printer ? { ...printer } : null;
  } catch {
    return null;
  }
}

function setSavedClassicPrinterLocal(printer) {
  const saved = setClassicPrinterState(printer, printer ? classicPrinterState.connected : false);
  try {
    if (saved) {
      localStorage.setItem(DEFAULT_PRINTER_KEY, JSON.stringify(saved));
    } else {
      localStorage.removeItem(DEFAULT_PRINTER_KEY);
    }
  } catch {
    // ignore storage errors
  }
  return saved;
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
      setClassicPrinterState(merged, merged.connected);
      return merged;
    }
    // البلجن الأصلي مرجع: لا طابعة عنده = لا طابعة، حتى لو بقيت نسخة محلية قديمة.
    setSavedClassicPrinterLocal(null);
    return null;
  } catch {
    // تعذّر سؤال البلجن: النسخة المحلية احتياط فقط
    return local;
  }
}

export async function saveDefaultClassicPrinter({ name, address }) {
  const cleanAddr = String(address || '').trim();
  const cleanName = String(name || cleanAddr).trim();
  if (!cleanAddr) throw new Error('عنوان MAC غير صالح.');
  // الأصلي أولاً: لا ندّعي الحفظ محلياً إن فشل الحفظ الفعلي.
  if (isClassicSppAvailable()) {
    await ClassicBluetoothSpp.saveDefaultPrinter({ name: cleanName, address: cleanAddr });
  }
  setSavedClassicPrinterLocal({ name: cleanName, address: cleanAddr });
  return { name: cleanName, address: cleanAddr };
}

export async function clearDefaultClassicPrinter() {
  if (isClassicSppAvailable()) {
    await ClassicBluetoothSpp.clearDefaultPrinter();
  }
  setSavedClassicPrinterLocal(null);
}

export async function disconnectClassicPrinter() {
  try {
    if (isClassicSppAvailable()) {
      await ClassicBluetoothSpp.disconnect();
    }
  } finally {
    setClassicPrinterState(classicPrinterState.printer, false);
  }
}

/**
 * Streams ESC/POS bytes (576px, 1-bit monochrome) via Android Foreground Service
 * over Classic Bluetooth SPP (RFCOMM) OutputStream in 2048-byte chunks with zero delay.
 */
export async function printEscPosViaClassicSpp({ bytes, address, name, onProgress, signal = null, timeoutMs = CLASSIC_PRINT_TIMEOUT_MS } = {}) {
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

    if (signal?.aborted) throw new Error('أُلغيت الطباعة.');
    const printPromise = ClassicBluetoothSpp.printEscPos({
      dataBase64,
      address: targetAddress,
      name: targetName || targetAddress,
    });
    const result = await Promise.race([
      printPromise,
      new Promise((_, reject) => {
        const timer = setTimeout(() => {
          disconnectClassicPrinter().catch(() => {});
          reject(
            new Error(
              'انتهت مهلة الطباعة عبر البلوتوث الكلاسيكي — تحقق من الطابعة والفاتورة المطبوعة جزئياً قبل إعادة المحاولة.'
            )
          );
        }, Math.max(1000, timeoutMs));
        printPromise.then(
          () => clearTimeout(timer),
          () => clearTimeout(timer)
        );
        signal?.addEventListener?.(
          'abort',
          () => {
            clearTimeout(timer);
            disconnectClassicPrinter().catch(() => {});
            reject(new Error('أُلغيت الطباعة.'));
          },
          { once: true }
        );
      }),
    ]);
    setClassicPrinterState(
      { name: targetName || targetAddress, address: targetAddress },
      true
    );
    return result;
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
