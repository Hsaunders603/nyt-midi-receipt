// Browser Web Bluetooth driver for Cat Printer / Fun Print / iPrint BLE mini
// thermal printers (e.g. C17, GB01/02/03, GT01, MX06).
// Works in Chrome/Edge (Desktop & Android) and Bluefy (iOS) over HTTPS.

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CatPrinter = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const PRINT_WIDTH = 384;
  const BYTES_PER_ROW = PRINT_WIDTH / 8; // 48 bytes

  const SERVICE_UUIDS = [
    0xae30,
    0xae31,
    '0000ae30-0000-1000-8000-00805f9b34fb',
    '0000ae31-0000-1000-8000-00805f9b34fb',
  ];
  const WRITE_CHAR_UUIDS = [0xae01, '0000ae01-0000-1000-8000-00805f9b34fb'];
  const NOTIFY_CHAR_UUIDS = [0xae02, '0000ae02-0000-1000-8000-00805f9b34fb'];

  const CMD = {
    FEED_PAPER: 0xa1,
    DRAW_BITMAP: 0xa2,
    SET_QUALITY: 0xa4,
    LATTICE: 0xa6,
    SET_ENERGY: 0xaf,
    SET_SPEED: 0xbd,
    DRAWING_MODE: 0xbe,
  };

  const LATTICE_START = [0xaa, 0x55, 0x17, 0x38, 0x44, 0x5f, 0x5f, 0x5f, 0x44, 0x38, 0x2c];
  const LATTICE_END = [0xaa, 0x55, 0x17, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x17];

  const ENERGY_PRESETS = {
    light: 0x3000,
    normal: 0x5000,
    dark: 0x7000,
  };

  // Standard CRC-8 (polynomial 0x07, init 0x00) computed over packet payload bytes.
  function crc8(bytes) {
    let crc = 0x00;
    for (let i = 0; i < bytes.length; i++) {
      crc ^= bytes[i];
      for (let b = 0; b < 8; b++) {
        crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
      }
    }
    return crc;
  }

  function makePacket(cmd, payload) {
    const len = payload.length;
    const pkt = new Uint8Array(8 + len);
    pkt[0] = 0x51;
    pkt[1] = 0x78;
    pkt[2] = cmd & 0xff;
    pkt[3] = 0x00;
    pkt[4] = len & 0xff;
    pkt[5] = (len >> 8) & 0xff;
    pkt.set(payload, 6);
    pkt[6 + len] = crc8(payload);
    pkt[7 + len] = 0xff;
    return pkt;
  }

  function uint16LE(value) {
    return [value & 0xff, (value >> 8) & 0xff];
  }

  // Convert RGBA ImageData (width === 384) into packed 1-bit LSB-first scanlines.
  function encodeImageData(imageData, threshold = 128) {
    const { width, height, data } = imageData;
    if (width !== PRINT_WIDTH) {
      throw new Error(`Expected ${PRINT_WIDTH}px wide image, got ${width}px`);
    }
    const rows = new Array(height);
    for (let y = 0; y < height; y++) {
      const row = new Uint8Array(BYTES_PER_ROW);
      const rowOffset = y * width * 4;
      for (let x = 0; x < width; x++) {
        const idx = rowOffset + x * 4;
        const a = data[idx + 3] / 255;
        // Composite over white before thresholding.
        const r = data[idx] * a + 255 * (1 - a);
        const g = data[idx + 1] * a + 255 * (1 - a);
        const b = data[idx + 2] * a + 255 * (1 - a);
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        if (lum < threshold) {
          row[x >> 3] |= 1 << (x & 7);
        }
      }
      rows[y] = row;
    }
    return rows;
  }

  function buildPrintJob(rows, { energy = ENERGY_PRESETS.normal, feedRows = 80, speed = 0x19 } = {}) {
    const packets = [
      makePacket(CMD.SET_QUALITY, [0x33]),
      makePacket(CMD.SET_ENERGY, uint16LE(energy)),
      makePacket(CMD.DRAWING_MODE, [0x00]),
      makePacket(CMD.LATTICE, LATTICE_START),
      makePacket(CMD.SET_SPEED, [speed & 0xff]),
    ];

    for (let i = 0; i < rows.length; i++) {
      packets.push(makePacket(CMD.DRAW_BITMAP, rows[i]));
    }

    if (feedRows > 0) {
      packets.push(makePacket(CMD.SET_SPEED, [0x19]));
      packets.push(makePacket(CMD.FEED_PAPER, uint16LE(feedRows)));
    }
    packets.push(makePacket(CMD.LATTICE, LATTICE_END));
    return packets;
  }

  function concatPackets(packets) {
    let total = 0;
    for (let i = 0; i < packets.length; i++) total += packets[i].length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (let i = 0; i < packets.length; i++) {
      out.set(packets[i], offset);
      offset += packets[i].length;
    }
    return out;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function findFirstCharacteristic(service, uuids) {
    for (const uuid of uuids) {
      try {
        return await service.getCharacteristic(uuid);
      } catch {
        // try next UUID format
      }
    }
    return null;
  }

  async function findService(server) {
    for (const uuid of SERVICE_UUIDS) {
      try {
        return await server.getPrimaryService(uuid);
      } catch {
        // try next UUID
      }
    }
    throw new Error('Could not find Cat Printer BLE service (0xAE30). Check printer compatibility.');
  }

  async function writeChunk(char, chunk) {
    if (typeof char.writeValueWithoutResponse === 'function') {
      await char.writeValueWithoutResponse(chunk);
    } else if (typeof char.writeValue === 'function') {
      await char.writeValue(chunk);
    } else {
      throw new Error('BLE characteristic is not writable');
    }
  }

  let activeConnection = null;

  async function connect(onStatus) {
    if (typeof navigator === 'undefined' || !navigator.bluetooth) {
      throw new Error(
        'Web Bluetooth is not available in this browser. On iPhone, open this page in Bluefy; on Android/Desktop, use Chrome or Edge.'
      );
    }

    if (activeConnection && activeConnection.device && activeConnection.device.gatt.connected) {
      return activeConnection;
    }

    if (onStatus) onStatus('Select your C17 printer...');
    const device = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: SERVICE_UUIDS,
    });

    if (onStatus) onStatus(`Connecting to ${device.name || 'printer'}...`);
    const server = await device.gatt.connect();
    const service = await findService(server);
    const writeChar = await findFirstCharacteristic(service, WRITE_CHAR_UUIDS);
    if (!writeChar) {
      throw new Error('Printer write characteristic (0xAE01) not found.');
    }

    const notifyChar = await findFirstCharacteristic(service, NOTIFY_CHAR_UUIDS);
    if (notifyChar && typeof notifyChar.startNotifications === 'function') {
      try {
        await notifyChar.startNotifications();
      } catch {
        // optional
      }
    }

    device.addEventListener(
      'gattserverdisconnected',
      () => {
        if (activeConnection && activeConnection.device === device) {
          activeConnection = null;
        }
      },
      { once: true }
    );

    activeConnection = { device, server, writeChar };
    return activeConnection;
  }

  async function loadImageToCanvas(imageUrl) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error(`Failed to load ${imageUrl}`));
      img.src = imageUrl;
    });

    const targetHeight = Math.max(1, Math.round(img.naturalHeight * (PRINT_WIDTH / img.naturalWidth)));
    const canvas = document.createElement('canvas');
    canvas.width = PRINT_WIDTH;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, PRINT_WIDTH, targetHeight);
    ctx.drawImage(img, 0, 0, PRINT_WIDTH, targetHeight);
    return ctx.getImageData(0, 0, PRINT_WIDTH, targetHeight);
  }

  async function sendStream(writeChar, buffer, { chunkSize = 100, delayMs = 18, onProgress } = {}) {
    for (let offset = 0; offset < buffer.length; offset += chunkSize) {
      const end = Math.min(buffer.length, offset + chunkSize);
      await writeChunk(writeChar, buffer.subarray(offset, end));
      if (onProgress) onProgress(end, buffer.length);
      if (delayMs > 0) await sleep(delayMs);
    }
  }

  async function printImageUrl(
    imageUrl,
    { darkness = 'normal', feedRows = 80, chunkSize = 100, delayMs = 18, onStatus, onProgress } = {}
  ) {
    const conn = await connect(onStatus);
    if (onStatus) onStatus('Preparing image...');
    const imageData = await loadImageToCanvas(imageUrl);
    const rows = encodeImageData(imageData);
    const energy = ENERGY_PRESETS[darkness] || ENERGY_PRESETS.normal;
    const stream = concatPackets(buildPrintJob(rows, { energy, feedRows }));

    if (onStatus) onStatus(`Printing ${rows.length} lines...`);
    await sendStream(conn.writeChar, stream, { chunkSize, delayMs, onProgress });
    if (onStatus) onStatus('Print sent!');
  }

  async function feedPaper(rows = 64, { onStatus } = {}) {
    const conn = await connect(onStatus);
    const stream = concatPackets([
      makePacket(CMD.SET_SPEED, [0x19]),
      makePacket(CMD.FEED_PAPER, uint16LE(rows)),
    ]);
    await sendStream(conn.writeChar, stream, { chunkSize: 100, delayMs: 18 });
    if (onStatus) onStatus('Paper fed.');
  }

  return {
    PRINT_WIDTH,
    BYTES_PER_ROW,
    ENERGY_PRESETS,
    crc8,
    makePacket,
    encodeImageData,
    buildPrintJob,
    concatPackets,
    connect,
    printImageUrl,
    feedPaper,
  };
});
