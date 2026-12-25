// Direct Web Bluetooth (BLE) ESC/POS Raster Printer Engine for RONGTA RPP300 & compatible printers
export const BLE_PRINTER_SERVICES = [
  '000018f0-0000-1000-8000-00805f9b34fb', // Standard BLE POS/Thermal Printer Service
  '49535343-fe7d-4ae5-8fa9-9fafd205e455', // ISSC Transparent UART (RONGTA / portable printers)
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2', // Common thermal printer GATT service
  '0000ffe0-0000-1000-8000-00805f9b34fb', // HM-10 / transparent BLE serial
  '0000ff00-0000-1000-8000-00805f9b34fb', // Generic thermal printer service
];

const PREFERRED_WRITE_CHARS = [
  '00002af1-0000-1000-8000-00805f9b34fb', // Standard 18f0 write char
  '49535343-8841-43f4-a8d4-ecbe34729bb3', // ISSC write char
  'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f', // e7810a71 write char
  '0000ffe1-0000-1000-8000-00805f9b34fb', // HM-10 write char
  '0000ff02-0000-1000-8000-00805f9b34fb', // Generic ff00 write char
];

export const BLE_CHUNK_SIZE = 100; // bytes per packet (prevents RPP300 buffer overflow / garbage symbols)
export const BLE_CHUNK_DELAY_MS = 30; // ms delay between chunks

const META_KEY = 'pia_ble_printer_meta';

let cachedDevice = null;
let cachedCharacteristic = null;

export class BlePrinterError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'BlePrinterError';
    this.code = code;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function savePrinterMeta(device) {
  try {
    if (!device) return;
    localStorage.setItem(
      META_KEY,
      JSON.stringify({ id: device.id || '', name: device.name || 'طابعة حرارية BLE' })
    );
  } catch {
    // ignore storage errors
  }
}

export function getSavedPrinterMeta() {
  try {
    const raw = localStorage.getItem(META_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function getConnectedPrinterInfo() {
  const connected = Boolean(cachedDevice?.gatt?.connected && cachedCharacteristic);
  const name = cachedDevice?.name || getSavedPrinterMeta()?.name || '';
  return {
    connected,
    hasCachedDevice: Boolean(cachedDevice),
    name,
  };
}

export function isWebBluetoothSupported() {
  return typeof navigator !== 'undefined' && Boolean(navigator.bluetooth?.requestDevice);
}

async function resolveWritableCharacteristic(server) {
  const services = [];
  for (const uuid of BLE_PRINTER_SERVICES) {
    try {
      const svc = await server.getPrimaryService(uuid);
      if (svc) services.push(svc);
    } catch {
      // service not present on this device
    }
  }

  // Fallback: enumerate all accessible primary services if none of the known UUIDs matched directly
  if (services.length === 0 && typeof server.getPrimaryServices === 'function') {
    try {
      const all = await server.getPrimaryServices();
      if (Array.isArray(all)) services.push(...all);
    } catch {
      // ignore enumeration errors
    }
  }

  let fallbackChar = null;
  for (const svc of services) {
    let chars = [];
    try {
      chars = await svc.getCharacteristics();
    } catch {
      continue;
    }
    for (const ch of chars) {
      const uuid = String(ch.uuid || '').toLowerCase();
      const canWrite = Boolean(ch.properties?.writeWithoutResponse || ch.properties?.write);
      if (!canWrite) continue;
      if (PREFERRED_WRITE_CHARS.includes(uuid)) {
        return ch;
      }
      if (!fallbackChar) {
        fallbackChar = ch;
      }
    }
  }

  return fallbackChar;
}

function attachDisconnectListener(device) {
  if (!device || device._piaDisconnectBound) return;
  device._piaDisconnectBound = true;
  device.addEventListener('gattserverdisconnected', () => {
    cachedCharacteristic = null;
  });
}

async function connectToDevice(device) {
  if (!device?.gatt) {
    throw new BlePrinterError('no_service', 'الجهاز المحدد لا يدعم الاتصال عبر GATT (BLE).');
  }
  const server = device.gatt.connected ? device.gatt : await device.gatt.connect();
  const characteristic = await resolveWritableCharacteristic(server);
  if (!characteristic) {
    try {
      device.gatt.disconnect();
    } catch {
      // ignore
    }
    throw new BlePrinterError(
      'no_service',
      'تم الاتصال بالجهاز لكن لا يحتوي على خدمة طباعة حرارية BLE متوافقة.'
    );
  }
  cachedDevice = device;
  cachedCharacteristic = characteristic;
  attachDisconnectListener(device);
  savePrinterMeta(device);
  return { device, characteristic };
}

/**
 * Connects to a BLE thermal printer (reusing the cached connection or reconnecting silently if possible).
 * MUST be invoked directly inside a user click gesture when requesting a new device.
 */
export async function connectBluetoothPrinter() {
  if (!isWebBluetoothSupported()) {
    throw new BlePrinterError(
      'unsupported',
      'متصفحك الحالي لا يدعم Web Bluetooth API. افتح التطبيق في Google Chrome على أندرويد عبر رابط HTTPS.'
    );
  }

  // 1. Reuse active connection immediately (1-tap repeat printing)
  if (cachedDevice?.gatt?.connected && cachedCharacteristic) {
    return { device: cachedDevice, characteristic: cachedCharacteristic, reused: true };
  }

  // 2. Try silent reconnect to cached device from this session
  if (cachedDevice) {
    try {
      const res = await connectToDevice(cachedDevice);
      return { ...res, reused: true };
    } catch {
      cachedDevice = null;
      cachedCharacteristic = null;
    }
  }

  // 3. Request BLE device via chooser with all common thermal printer services
  let device;
  try {
    device = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: BLE_PRINTER_SERVICES,
    });
  } catch (err) {
    if (err?.name === 'NotFoundError') {
      throw new BlePrinterError(
        'not_found',
        'لم تظهر الطابعة في نافذة البلوتوث — يبدو أن الطابعة لا تدعم BLE (البلوتوث منخفض الطاقة) أو أنها مغلقة/بعيدة عن الجوال.'
      );
    }
    if (err?.name === 'SecurityError') {
      throw new BlePrinterError(
        'security',
        'تم حظر الوصول إلى البلوتوث. تأكد من تشغيل Bluetooth ومنح صلاحية الأجهزة القريبة لمتصفح Chrome.'
      );
    }
    throw new BlePrinterError(
      'connect_failed',
      err?.message || 'تعذر فتح نافذة البلوتوث أو الاتصال بالطابعة.'
    );
  }

  const res = await connectToDevice(device);
  return { ...res, reused: false };
}

export function disconnectBluetoothPrinter() {
  try {
    if (cachedDevice?.gatt?.connected) {
      cachedDevice.gatt.disconnect();
    }
  } catch {
    // ignore
  }
  cachedCharacteristic = null;
  cachedDevice = null;
}

/**
 * Pure ESC/POS Raster Bit Image encoder (GS v 0).
 * Converts RGBA ImageData to strict 1-bit monochrome (#000000 => bit 1, #FFFFFF => bit 0),
 * splits tall receipts into vertical bands (max 128 rows each for printer RAM safety),
 * wraps with ESC @ init + center align, and ends with ESC d <feedLines> (3 blank lines).
 */
export function encodeImageDataToEscPosRaster(
  imageData,
  { threshold = 185, bandHeight = 128, feedLines = 3 } = {}
) {
  const width = imageData.width;
  const height = imageData.height;
  const data = imageData.data;

  const bytesPerRow = Math.ceil(width / 8);
  const xL = bytesPerRow & 0xff;
  const xH = (bytesPerRow >> 8) & 0xff;
  const safeBand = Math.max(1, Math.min(255, Math.floor(bandHeight)));
  const safeFeed = Math.max(0, Math.min(255, Math.floor(feedLines)));

  const parts = [
    new Uint8Array([0x1b, 0x40]), // ESC @ — Initialize printer
    new Uint8Array([0x1b, 0x61, 0x01]), // ESC a 1 — Center align
  ];

  for (let yStart = 0; yStart < height; yStart += safeBand) {
    const h = Math.min(safeBand, height - yStart);
    const yL = h & 0xff;
    const yH = (h >> 8) & 0xff;

    const band = new Uint8Array(8 + bytesPerRow * h);
    // GS v 0 m xL xH yL yH
    band[0] = 0x1d;
    band[1] = 0x76;
    band[2] = 0x30;
    band[3] = 0x00;
    band[4] = xL;
    band[5] = xH;
    band[6] = yL;
    band[7] = yH;

    let outOffset = 8;
    for (let dy = 0; dy < h; dy++) {
      const y = yStart + dy;
      const rowPixelBase = y * width * 4;
      for (let bx = 0; bx < bytesPerRow; bx++) {
        let byteVal = 0;
        const xBase = bx * 8;
        for (let bit = 0; bit < 8; bit++) {
          const x = xBase + bit;
          if (x >= width) break;
          const p = rowPixelBase + x * 4;
          const alpha = data[p + 3];
          if (alpha < 128) continue; // transparent => white (0)
          const lum = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
          if (lum < threshold) {
            byteVal |= 0x80 >> bit; // MSB = leftmost pixel
          }
        }
        band[outOffset++] = byteVal;
      }
    }
    parts.push(band);
  }

  // Feed 3 blank lines at end (ESC d n)
  if (safeFeed > 0) {
    parts.push(new Uint8Array([0x1b, 0x64, safeFeed]));
  }

  const totalLength = parts.reduce((sum, p) => sum + p.length, 0);
  const result = new Uint8Array(totalLength);
  let pos = 0;
  for (const p of parts) {
    result.set(p, pos);
    pos += p.length;
  }
  return result;
}

export function encodeCanvasToEscPosRaster(canvas, options = {}) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new BlePrinterError('canvas_error', 'تعذر قراءة بيانات صورة الفاتورة.');
  }
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return encodeImageDataToEscPosRaster(imageData, options);
}

/**
 * Sends ESC/POS bytes to a BLE GATT characteristic in strictly small chunks
 * (default 100 bytes with 30ms delay between each chunk) to prevent buffer overflow & garbage output.
 */
export async function sendEscPosBytes(
  characteristic,
  bytes,
  { chunkSize = BLE_CHUNK_SIZE, delayMs = BLE_CHUNK_DELAY_MS, onProgress = null } = {}
) {
  const total = bytes.length;
  const useNoResponse = Boolean(
    characteristic.properties?.writeWithoutResponse &&
      typeof characteristic.writeValueWithoutResponse === 'function'
  );

  let sent = 0;
  for (let offset = 0; offset < total; offset += chunkSize) {
    const chunk = bytes.slice(offset, Math.min(offset + chunkSize, total));
    try {
      if (useNoResponse) {
        await characteristic.writeValueWithoutResponse(chunk);
      } else {
        await characteristic.writeValue(chunk);
      }
    } catch (err) {
      // Single gentle retry on transient GATT busy/network errors
      await sleep(80);
      try {
        if (useNoResponse) {
          await characteristic.writeValueWithoutResponse(chunk);
        } else {
          await characteristic.writeValue(chunk);
        }
      } catch (retryErr) {
        throw new BlePrinterError(
          'write_failed',
          `انقطع الإرسال للطابعة عند ${Math.round((sent / total) * 100)}%: ${retryErr?.message || err?.message || 'خطأ BLE'}`
        );
      }
    }

    sent += chunk.length;
    if (typeof onProgress === 'function') {
      onProgress({
        sent,
        total,
        percent: total > 0 ? Math.round((sent / total) * 100) : 100,
      });
    }

    if (offset + chunkSize < total && delayMs > 0) {
      await sleep(delayMs);
    }
  }
}
