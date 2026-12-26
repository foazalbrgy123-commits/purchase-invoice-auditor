// Direct Web Bluetooth (BLE) ESC/POS Raster Printer Engine — Buffer-Safe Mode
// Persistent GATT connection + single continuous GS v 0 image (no ESC J / no band splitting)
// + writeValueWithResponse/writeValue + 100-byte chunks + 20ms delay + ESC @ 100ms init settle.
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

// Strictly safe limits to prevent thermal printer buffer overflow & garbage symbols
export const BLE_CHUNK_SIZE = 100; // max 100 bytes per packet
export const BLE_CHUNK_DELAY_MS = 20; // fixed 20ms delay between every chunk
export const BLE_INIT_DELAY_MS = 100; // 100ms settle after ESC @ init before image data

const META_KEY = 'pia_ble_printer_meta';

// Persistent open GATT connection state (reused across all receipts until disconnected)
let cachedDevice = null;
let cachedServer = null;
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

export function getPreferredChunkSize() {
  return BLE_CHUNK_SIZE;
}

export function getConnectedPrinterInfo() {
  const connected = Boolean(cachedDevice?.gatt?.connected && cachedServer && cachedCharacteristic);
  const name = cachedDevice?.name || getSavedPrinterMeta()?.name || '';
  return {
    connected,
    hasCachedDevice: Boolean(cachedDevice),
    name,
    chunkSize: BLE_CHUNK_SIZE,
  };
}

export function isWebBluetoothSupported() {
  return typeof navigator !== 'undefined' && Boolean(navigator.bluetooth?.requestDevice);
}

/**
 * Strongly prefers characteristics supporting acknowledged write (`properties.write`)
 * so `writeValueWithResponse` / `writeValue` can guarantee every 100-byte packet arrives.
 */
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

  let preferredWithResponse = null;
  let anyWithResponse = null;
  let preferredFallback = null;
  let anyFallback = null;

  for (const svc of services) {
    let chars = [];
    try {
      chars = await svc.getCharacteristics();
    } catch {
      continue;
    }
    for (const ch of chars) {
      const uuid = String(ch.uuid || '').toLowerCase();
      const canWriteAck = Boolean(ch.properties?.write);
      const canWriteAny = Boolean(canWriteAck || ch.properties?.writeWithoutResponse);
      if (!canWriteAny) continue;

      const isPreferred = PREFERRED_WRITE_CHARS.includes(uuid);
      if (canWriteAck && isPreferred && !preferredWithResponse) preferredWithResponse = ch;
      else if (canWriteAck && !anyWithResponse) anyWithResponse = ch;
      else if (isPreferred && !preferredFallback) preferredFallback = ch;
      else if (!anyFallback) anyFallback = ch;
    }
  }

  return preferredWithResponse || anyWithResponse || preferredFallback || anyFallback;
}

function attachDisconnectListener(device) {
  if (!device || device._piaDisconnectBound) return;
  device._piaDisconnectBound = true;
  device.addEventListener('gattserverdisconnected', () => {
    cachedServer = null;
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
  cachedServer = server;
  cachedCharacteristic = characteristic;
  attachDisconnectListener(device);
  savePrinterMeta(device);
  return { device, server, characteristic };
}

/**
 * Ensures the persistent BLE GATT connection is alive and ready.
 * Reuses open GATT server & characteristic directly; reconnects automatically only if disconnected.
 */
export async function ensureBluetoothConnectionReady() {
  if (cachedDevice?.gatt?.connected && cachedServer && cachedCharacteristic) {
    return {
      device: cachedDevice,
      server: cachedServer,
      characteristic: cachedCharacteristic,
      reused: true,
    };
  }
  if (cachedDevice) {
    const res = await connectToDevice(cachedDevice);
    return { ...res, reused: true, reconnected: true };
  }
  throw new BlePrinterError('disconnected', 'تم فصل الطابعة — اضغط «طباعة حرارية» لإعادة الاتصال.');
}

/**
 * Connects to a BLE thermal printer (reusing the persistent GATT connection whenever possible).
 * MUST be invoked directly inside a user click gesture when requesting a new device.
 */
export async function connectBluetoothPrinter() {
  if (!isWebBluetoothSupported()) {
    throw new BlePrinterError(
      'unsupported',
      'متصفحك الحالي لا يدعم Web Bluetooth API. افتح التطبيق في Google Chrome على أندرويد عبر رابط HTTPS.'
    );
  }

  // 1. Reuse persistent active GATT connection immediately
  if (cachedDevice?.gatt?.connected && cachedServer && cachedCharacteristic) {
    return {
      device: cachedDevice,
      server: cachedServer,
      characteristic: cachedCharacteristic,
      reused: true,
    };
  }

  // 2. Auto-reconnect silently to cached device if connection dropped
  if (cachedDevice) {
    try {
      const res = await connectToDevice(cachedDevice);
      return { ...res, reused: true, reconnected: true };
    } catch {
      cachedDevice = null;
      cachedServer = null;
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
  cachedServer = null;
  cachedDevice = null;
}

/**
 * Checks whether a single pixel row in RGBA ImageData contains zero dark pixels.
 */
function isRowAllWhite(data, width, y, threshold) {
  const rowBase = y * width * 4;
  for (let x = 0; x < width; x++) {
    const p = rowBase + x * 4;
    if (data[p + 3] < 128) continue; // transparent => white
    const lum = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    if (lum < threshold) return false;
  }
  return true;
}

/**
 * Trims ONLY excessive empty white rows at the top and bottom of a canvas
 * before converting to ESC/POS (internal rows are never split or modified).
 */
export function trimCanvasVerticalWhitespace(canvas, { threshold = 190 } = {}) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || canvas.height === 0 || canvas.width === 0) {
    return { canvas, trimmedTop: 0, trimmedBottom: 0 };
  }
  const { width, height } = canvas;
  const imgData = ctx.getImageData(0, 0, width, height);
  const data = imgData.data;

  let firstDarkRow = -1;
  let lastDarkRow = -1;
  for (let y = 0; y < height; y++) {
    if (!isRowAllWhite(data, width, y, threshold)) {
      if (firstDarkRow === -1) firstDarkRow = y;
      lastDarkRow = y;
    }
  }

  if (firstDarkRow === -1) {
    return { canvas, trimmedTop: 0, trimmedBottom: 0 };
  }

  const trimmedTop = firstDarkRow;
  const trimmedBottom = height - 1 - lastDarkRow;
  if (trimmedTop === 0 && trimmedBottom === 0) {
    return { canvas, trimmedTop: 0, trimmedBottom: 0 };
  }

  const croppedHeight = lastDarkRow - firstDarkRow + 1;
  const outCanvas = document.createElement('canvas');
  outCanvas.width = width;
  outCanvas.height = croppedHeight;
  const outCtx = outCanvas.getContext('2d');
  outCtx.fillStyle = '#ffffff';
  outCtx.fillRect(0, 0, width, croppedHeight);
  outCtx.drawImage(canvas, 0, firstDarkRow, width, croppedHeight, 0, 0, width, croppedHeight);

  return { canvas: outCanvas, trimmedTop, trimmedBottom };
}

/**
 * Pure ESC/POS single continuous GS v 0 Raster Bit Image encoder (NO band splitting, NO ESC J).
 * - widthBytes = Math.ceil(width / 8) (e.g. Math.ceil(576 / 8) = 72 bytes)
 * - Exact Little Endian dimensions: xL, xH, yL, yH
 * - Strict 1-bit monochrome (#000000 => bit 1, #FFFFFF => bit 0)
 * - Trims ONLY empty top/bottom white margins
 * - Wraps with ESC @ (init), ESC a 1 (center), single GS v 0 image, ESC d 3 (feed)
 */
export function encodeImageDataToEscPosRasterWithStats(
  imageData,
  { threshold = 190, feedLines = 3, trimWhitespace = true } = {}
) {
  const width = imageData.width;
  const height = imageData.height;
  const data = imageData.data;

  const widthBytes = Math.ceil(width / 8); // 576 / 8 = 72 bytes
  const safeFeed = Math.max(0, Math.min(255, Math.floor(feedLines)));

  let firstDarkRow = 0;
  let lastDarkRow = height - 1;

  if (trimWhitespace && height > 0) {
    firstDarkRow = -1;
    lastDarkRow = -1;
    for (let y = 0; y < height; y++) {
      if (!isRowAllWhite(data, width, y, threshold)) {
        if (firstDarkRow === -1) firstDarkRow = y;
        lastDarkRow = y;
      }
    }
  }

  let trimmedTop = 0;
  let trimmedBottom = 0;
  let encodedHeight = 0;
  let rasterBlock = null;

  if (height === 0 || firstDarkRow === -1) {
    trimmedTop = height;
  } else {
    trimmedTop = firstDarkRow;
    trimmedBottom = height - 1 - lastDarkRow;
    encodedHeight = lastDarkRow - firstDarkRow + 1;

    // Single continuous GS v 0 m xL xH yL yH block (Little Endian widthBytes & height)
    const xL = widthBytes & 0xff;
    const xH = (widthBytes >> 8) & 0xff;
    const yL = encodedHeight & 0xff;
    const yH = (encodedHeight >> 8) & 0xff;

    rasterBlock = new Uint8Array(8 + widthBytes * encodedHeight);
    rasterBlock[0] = 0x1d; // GS
    rasterBlock[1] = 0x76; // v
    rasterBlock[2] = 0x30; // 0
    rasterBlock[3] = 0x00; // m = 0 (normal density)
    rasterBlock[4] = xL;
    rasterBlock[5] = xH;
    rasterBlock[6] = yL;
    rasterBlock[7] = yH;

    let outOffset = 8;
    for (let dy = 0; dy < encodedHeight; dy++) {
      const y = firstDarkRow + dy;
      const rowPixelBase = y * width * 4;
      for (let bx = 0; bx < widthBytes; bx++) {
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
        rasterBlock[outOffset++] = byteVal;
      }
    }
  }

  const initCmd = new Uint8Array([0x1b, 0x40]); // ESC @ — Initialize printer
  const centerCmd = new Uint8Array([0x1b, 0x61, 0x01]); // ESC a 1 — Center align
  const feedCmd = safeFeed > 0 ? new Uint8Array([0x1b, 0x64, safeFeed]) : new Uint8Array(0); // ESC d n

  const totalLength =
    initCmd.length + centerCmd.length + (rasterBlock ? rasterBlock.length : 0) + feedCmd.length;
  const bytes = new Uint8Array(totalLength);
  let pos = 0;
  bytes.set(initCmd, pos);
  pos += initCmd.length;
  bytes.set(centerCmd, pos);
  pos += centerCmd.length;
  if (rasterBlock) {
    bytes.set(rasterBlock, pos);
    pos += rasterBlock.length;
  }
  if (feedCmd.length > 0) {
    bytes.set(feedCmd, pos);
  }

  return {
    bytes,
    widthBytes,
    trimmedTop,
    trimmedBottom,
    originalHeight: height,
    encodedHeight,
  };
}

export function encodeImageDataToEscPosRaster(imageData, options = {}) {
  return encodeImageDataToEscPosRasterWithStats(imageData, options).bytes;
}

export function encodeCanvasToEscPosRasterWithStats(canvas, options = {}) {
  const { canvas: trimmedCanvas, trimmedTop, trimmedBottom } = options.trimWhitespace === false
    ? { canvas, trimmedTop: 0, trimmedBottom: 0 }
    : trimCanvasVerticalWhitespace(canvas, { threshold: options.threshold ?? 190 });

  const ctx = trimmedCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new BlePrinterError('canvas_error', 'تعذر قراءة بيانات صورة الفاتورة.');
  }
  const imageData = ctx.getImageData(0, 0, trimmedCanvas.width, trimmedCanvas.height);
  const res = encodeImageDataToEscPosRasterWithStats(imageData, {
    ...options,
    trimWhitespace: false, // already trimmed cleanly on canvas above
  });
  return {
    ...res,
    trimmedTop,
    trimmedBottom,
    originalHeight: canvas.height,
  };
}

export function encodeCanvasToEscPosRaster(canvas, options = {}) {
  return encodeCanvasToEscPosRasterWithStats(canvas, options).bytes;
}

/**
 * Guaranteed acknowledged BLE write: strictly uses writeValueWithResponse / writeValue
 * (NEVER writeValueWithoutResponse) so zero bytes are lost in the printer buffer.
 */
async function writeChunkAcknowledged(characteristic, chunk) {
  if (typeof characteristic.writeValueWithResponse === 'function') {
    return characteristic.writeValueWithResponse(chunk);
  }
  if (typeof characteristic.writeValue === 'function') {
    return characteristic.writeValue(chunk);
  }
  throw new BlePrinterError(
    'write_unsupported',
    'الطابعة لا تدعم الإرسال المؤكّد (writeValueWithResponse / writeValue).'
  );
}

/**
 * Sends ESC/POS bytes to a BLE GATT characteristic safely:
 * - Always sends ESC @ ([0x1B, 0x40]) first and waits 100ms to clear the printer buffer
 * - Strictly uses writeValueWithResponse / writeValue (never writeValueWithoutResponse)
 * - Fixed chunk size max 100 bytes with fixed 20ms delay between every chunk
 */
export async function sendEscPosBytes(
  characteristic,
  bytes,
  {
    chunkSize = BLE_CHUNK_SIZE,
    delayMs = BLE_CHUNK_DELAY_MS,
    initDelayMs = BLE_INIT_DELAY_MS,
    onProgress = null,
  } = {}
) {
  const safeChunkSize = Math.max(1, Math.min(BLE_CHUNK_SIZE, Math.floor(chunkSize || BLE_CHUNK_SIZE)));
  const safeDelayMs = Math.max(BLE_CHUNK_DELAY_MS, Math.floor(delayMs ?? BLE_CHUNK_DELAY_MS));
  const safeInitDelay = Math.max(0, Math.floor(initDelayMs ?? BLE_INIT_DELAY_MS));

  // 1. Send ESC @ init command first, then pause 100ms to clear printer RAM/buffer
  const escInit = new Uint8Array([0x1b, 0x40]);
  await writeChunkAcknowledged(characteristic, escInit);
  if (safeInitDelay > 0) {
    await sleep(safeInitDelay);
  }

  // Avoid sending duplicate leading ESC @ if already present at start of encoded bytes
  const startOffset =
    bytes.length >= 2 && bytes[0] === 0x1b && bytes[1] === 0x40 ? 2 : 0;
  const payload = startOffset > 0 ? bytes.subarray(startOffset) : bytes;
  const total = payload.length;

  let offset = 0;
  while (offset < total) {
    const end = Math.min(offset + safeChunkSize, total);
    const chunk = payload.slice(offset, end);

    try {
      await writeChunkAcknowledged(characteristic, chunk);
    } catch (err) {
      // Single gentle retry on transient GATT busy/network error
      await sleep(80);
      try {
        await writeChunkAcknowledged(characteristic, chunk);
      } catch (retryErr) {
        throw new BlePrinterError(
          'write_failed',
          `انقطع الإرسال للطابعة عند ${Math.round((offset / total) * 100)}%: ${retryErr?.message || err?.message || 'خطأ BLE'}`
        );
      }
    }

    offset += chunk.length;
    if (typeof onProgress === 'function') {
      onProgress({
        sent: offset,
        total,
        percent: total > 0 ? Math.round((offset / total) * 100) : 100,
        chunkSize: safeChunkSize,
      });
    }

    if (offset < total && safeDelayMs > 0) {
      await sleep(safeDelayMs);
    }
  }

  return { chunkSizeUsed: safeChunkSize, useNoResponse: false, bytesSent: total };
}
