// Direct Web Bluetooth (BLE) ESC/POS Raster Printer Engine — High-Speed Persistent Connection
// Preserves full thermal accuracy: 576px (80mm) / 384px (58mm), strict 1-bit monochrome, ESC J blank-gap compression.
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

// High-speed safe adaptive chunking (240..512 bytes with automatic fallback to 180 bytes)
export const BLE_CHUNK_SIZE = 240;
export const BLE_MAX_CHUNK_SIZE = 512;
export const BLE_FALLBACK_CHUNK_SIZE = 180;
export const BLE_CHUNK_DELAY_MS = 6; // 5..8ms safe inter-packet spacing for writeValueWithoutResponse
export const BLE_BLANK_GAP_THRESHOLD_PX = 16; // Replace internal blank white runs > 16px with ESC J n

const META_KEY = 'pia_ble_printer_meta';

// Persistent open GATT connection state (reused across all receipts until disconnected)
let cachedDevice = null;
let cachedServer = null;
let cachedCharacteristic = null;
const deviceChunkSizeCache = new Map();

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

function getDeviceChunkKey(device, characteristic) {
  return device?.id || device?.name || characteristic?.uuid || 'default';
}

export function getPreferredChunkSize(device = cachedDevice, characteristic = cachedCharacteristic) {
  const key = getDeviceChunkKey(device, characteristic);
  return deviceChunkSizeCache.get(key) || BLE_CHUNK_SIZE;
}

export function getConnectedPrinterInfo() {
  const connected = Boolean(cachedDevice?.gatt?.connected && cachedServer && cachedCharacteristic);
  const name = cachedDevice?.name || getSavedPrinterMeta()?.name || '';
  return {
    connected,
    hasCachedDevice: Boolean(cachedDevice),
    name,
    chunkSize: getPreferredChunkSize(),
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

  // 1. Reuse persistent active GATT connection immediately (zero pairing / reconnect overhead)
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
 * Encodes a vertical raster slice [yStart .. yEnd] into GS v 0 band commands (max 128 rows per band).
 */
function encodeRasterRange(parts, data, width, yStart, yEnd, bytesPerRow, threshold, safeBand) {
  const xL = bytesPerRow & 0xff;
  const xH = (bytesPerRow >> 8) & 0xff;

  for (let y = yStart; y <= yEnd; y += safeBand) {
    const h = Math.min(safeBand, yEnd - y + 1);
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
      const curY = y + dy;
      const rowPixelBase = curY * width * 4;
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
}

/**
 * Emits ESC J n dot-feed commands for tall internal blank gaps (supports > 255 dots cleanly).
 */
function pushEscJFeed(parts, dotCount) {
  let remaining = Math.max(0, Math.round(dotCount));
  while (remaining > 0) {
    const step = Math.min(255, remaining);
    parts.push(new Uint8Array([0x1b, 0x4a, step])); // ESC J n
    remaining -= step;
  }
}

/**
 * Pure ESC/POS Raster Bit Image encoder with lossless whitespace optimization:
 * - Strict 1-bit monochrome (#000000 => bit 1, #FFFFFF => bit 0)
 * - Trims empty white rows at the top and bottom of the receipt image
 * - Replaces internal white gaps taller than 16px with compact ESC J n paper-feed commands
 * - Preserves exact 576px (80mm) / 384px (58mm) width and vertical layout spacing
 */
export function encodeImageDataToEscPosRasterWithStats(
  imageData,
  {
    threshold = 190,
    bandHeight = 128,
    feedLines = 3,
    blankGapThreshold = BLE_BLANK_GAP_THRESHOLD_PX,
    trimWhitespace = true,
  } = {}
) {
  const width = imageData.width;
  const height = imageData.height;
  const data = imageData.data;

  const bytesPerRow = Math.ceil(width / 8);
  const safeBand = Math.max(1, Math.min(255, Math.floor(bandHeight)));
  const safeFeed = Math.max(0, Math.min(255, Math.floor(feedLines)));
  const safeGap = Math.max(2, Math.floor(blankGapThreshold));

  const parts = [
    new Uint8Array([0x1b, 0x40]), // ESC @ — Initialize printer
    new Uint8Array([0x1b, 0x61, 0x01]), // ESC a 1 — Center align
  ];

  // Classify rows as white/non-white once
  let firstDarkRow = 0;
  let lastDarkRow = height - 1;
  let rowIsWhite = null;

  if (trimWhitespace && height > 0) {
    rowIsWhite = new Uint8Array(height);
    firstDarkRow = -1;
    lastDarkRow = -1;
    for (let y = 0; y < height; y++) {
      const white = isRowAllWhite(data, width, y, threshold);
      rowIsWhite[y] = white ? 1 : 0;
      if (!white) {
        if (firstDarkRow === -1) firstDarkRow = y;
        lastDarkRow = y;
      }
    }
  }

  let trimmedTop = 0;
  let trimmedBottom = 0;
  let compressedGaps = 0;
  let compressedRows = 0;
  let encodedHeight = 0;

  if (height === 0 || firstDarkRow === -1) {
    trimmedTop = height;
  } else {
    trimmedTop = firstDarkRow;
    trimmedBottom = height - 1 - lastDarkRow;

    if (!trimWhitespace) {
      encodeRasterRange(parts, data, width, 0, height - 1, bytesPerRow, threshold, safeBand);
      encodedHeight = height;
    } else {
      let segmentStart = firstDarkRow;
      let y = firstDarkRow;

      while (y <= lastDarkRow) {
        if (rowIsWhite[y] === 1) {
          let whiteEnd = y;
          while (whiteEnd + 1 <= lastDarkRow && rowIsWhite[whiteEnd + 1] === 1) {
            whiteEnd++;
          }
          const runLen = whiteEnd - y + 1;
          if (runLen > safeGap) {
            // Flush preceding content rows up to (y - 1)
            if (y - 1 >= segmentStart) {
              encodeRasterRange(
                parts,
                data,
                width,
                segmentStart,
                y - 1,
                bytesPerRow,
                threshold,
                safeBand
              );
              encodedHeight += y - segmentStart;
            }
            // Replace long internal blank gap with ESC J n
            pushEscJFeed(parts, runLen);
            compressedGaps += 1;
            compressedRows += runLen;
            segmentStart = whiteEnd + 1;
          }
          y = whiteEnd + 1;
        } else {
          y++;
        }
      }

      // Flush final content segment
      if (lastDarkRow >= segmentStart) {
        encodeRasterRange(
          parts,
          data,
          width,
          segmentStart,
          lastDarkRow,
          bytesPerRow,
          threshold,
          safeBand
        );
        encodedHeight += lastDarkRow - segmentStart + 1;
      }
    }
  }

  // Feed blank lines at end (ESC d n)
  if (safeFeed > 0) {
    parts.push(new Uint8Array([0x1b, 0x64, safeFeed]));
  }

  const totalLength = parts.reduce((sum, p) => sum + p.length, 0);
  const bytes = new Uint8Array(totalLength);
  let pos = 0;
  for (const p of parts) {
    bytes.set(p, pos);
    pos += p.length;
  }

  return {
    bytes,
    trimmedTop,
    trimmedBottom,
    compressedGaps,
    compressedRows,
    originalHeight: height,
    encodedHeight,
  };
}

export function encodeImageDataToEscPosRaster(imageData, options = {}) {
  return encodeImageDataToEscPosRasterWithStats(imageData, options).bytes;
}

export function encodeCanvasToEscPosRasterWithStats(canvas, options = {}) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new BlePrinterError('canvas_error', 'تعذر قراءة بيانات صورة الفاتورة.');
  }
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return encodeImageDataToEscPosRasterWithStats(imageData, options);
}

export function encodeCanvasToEscPosRaster(canvas, options = {}) {
  return encodeCanvasToEscPosRasterWithStats(canvas, options).bytes;
}

function buildChunkFallbackLadder(requestedSize) {
  const clamped = Math.max(BLE_FALLBACK_CHUNK_SIZE, Math.min(BLE_MAX_CHUNK_SIZE, Math.floor(requestedSize || BLE_CHUNK_SIZE)));
  const ladder = [clamped];
  if (clamped > 240) ladder.push(240);
  if (clamped > BLE_FALLBACK_CHUNK_SIZE) ladder.push(BLE_FALLBACK_CHUNK_SIZE);
  return ladder;
}

function isPacketSizeError(err) {
  const msg = String(err?.message || err?.name || '').toLowerCase();
  return (
    msg.includes('invalid') ||
    msg.includes('length') ||
    msg.includes('size') ||
    msg.includes('mtu') ||
    msg.includes('not supported') ||
    msg.includes('gatt operation failed') ||
    msg.includes('value')
  );
}

/**
 * Sends ESC/POS bytes to a BLE GATT characteristic using high-speed adaptive chunking:
 * - Starts at safe max (240..512 bytes, remembering winning size per device)
 * - Automatically falls back to 180 bytes if the printer rejects the larger packet
 * - Prefers writeValueWithoutResponse when supported with 6ms delay between chunks
 */
export async function sendEscPosBytes(
  characteristic,
  bytes,
  {
    chunkSize = getPreferredChunkSize(cachedDevice, characteristic),
    delayMs = BLE_CHUNK_DELAY_MS,
    onProgress = null,
    deviceKey = getDeviceChunkKey(cachedDevice, characteristic),
  } = {}
) {
  const total = bytes.length;
  const useNoResponse = Boolean(
    characteristic.properties?.writeWithoutResponse &&
      typeof characteristic.writeValueWithoutResponse === 'function'
  );

  const writeChunk = (chunk) =>
    useNoResponse
      ? characteristic.writeValueWithoutResponse(chunk)
      : characteristic.writeValue(chunk);

  const ladder = buildChunkFallbackLadder(chunkSize);
  let ladderIdx = 0;
  let activeChunkSize = ladder[ladderIdx];
  let offset = 0;

  while (offset < total) {
    const end = Math.min(offset + activeChunkSize, total);
    const chunk = bytes.slice(offset, end);

    try {
      await writeChunk(chunk);
    } catch (err) {
      // Automatically step down chunk size (e.g. 512 -> 240 -> 180) if printer rejects packet size
      if (ladderIdx + 1 < ladder.length && isPacketSizeError(err)) {
        ladderIdx += 1;
        activeChunkSize = ladder[ladderIdx];
        deviceChunkSizeCache.set(deviceKey, activeChunkSize);
        await sleep(25);
        continue;
      }

      // Single retry on transient GATT busy/network error (with fallback to 180B if available)
      await sleep(50);
      try {
        if (ladderIdx + 1 < ladder.length) {
          ladderIdx += 1;
          activeChunkSize = ladder[ladderIdx];
          deviceChunkSizeCache.set(deviceKey, activeChunkSize);
          continue;
        }
        await writeChunk(chunk);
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
        chunkSize: activeChunkSize,
      });
    }

    if (offset < total && delayMs > 0) {
      await sleep(delayMs);
    }
  }

  deviceChunkSizeCache.set(deviceKey, activeChunkSize);
  return { chunkSizeUsed: activeChunkSize, useNoResponse, bytesSent: total };
}
