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
    '0000ae30-0000-1000-8000-00805f9b34fb',
    '0000ae31-0000-1000-8000-00805f9b34fb',
    '0000ae3a-0000-1000-8000-00805f9b34fb',
    '0000ff00-0000-1000-8000-00805f9b34fb',
  ];
  const WRITE_CHAR_UUIDS = [
    '0000ae01-0000-1000-8000-00805f9b34fb',
    '0000ae03-0000-1000-8000-00805f9b34fb',
    '0000ff02-0000-1000-8000-00805f9b34fb',
  ];
  const NOTIFY_CHAR_UUIDS = [
    '0000ae02-0000-1000-8000-00805f9b34fb',
    '0000ff01-0000-1000-8000-00805f9b34fb',
  ];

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

  function formatErr(step, err) {
    const detail =
      err && typeof err === 'object'
        ? err.message || err.name || JSON.stringify(err)
        : String(err);
    return new Error(`[${step}] ${detail}`);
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

  async function findService(server, log) {
    for (const uuid of SERVICE_UUIDS) {
      try {
        return await server.getPrimaryService(uuid);
      } catch {
        // try next UUID
      }
    }
    if (typeof server.getPrimaryServices === 'function') {
      try {
        const list = await server.getPrimaryServices();
        const found = list.map((s) => s.uuid).join(', ');
        if (log) log(`Available services: ${found || 'none'}`);
      } catch (e) {
        if (log) log(`getPrimaryServices failed: ${e && e.message ? e.message : e}`);
      }
    }
    throw new Error('Could not find Cat Printer BLE service (0xAE30).');
  }

  function createWriter(char, log) {
    let mode = typeof char.writeValueWithoutResponse === 'function' ? 'noresp' : 'write';
    return async (chunk) => {
      if (mode === 'noresp') {
        try {
          await char.writeValueWithoutResponse(chunk);
          return;
        } catch (err) {
          if (log) log(`writeValueWithoutResponse fallback (${err && err.message ? err.message : err})`);
          mode = typeof char.writeValueWithResponse === 'function' ? 'withresp' : 'write';
        }
      }
      if (mode === 'withresp' && typeof char.writeValueWithResponse === 'function') {
        await char.writeValueWithResponse(chunk);
        return;
      }
      if (typeof char.writeValue === 'function') {
        await char.writeValue(chunk);
        return;
      }
      throw new Error('BLE characteristic is not writable');
    };
  }

  let activeConnection = null;

  async function connect(onStatus, onLog) {
    const log = (msg) => {
      if (onLog) onLog(msg);
    };

    if (typeof navigator === 'undefined' || !navigator.bluetooth) {
      throw new Error(
        'Web Bluetooth is not available in this browser. On iPhone, open this page in Bluefy; on Android/Desktop, use Chrome or Edge.'
      );
    }

    if (activeConnection && activeConnection.device && activeConnection.device.gatt.connected) {
      log(`Reusing connection to ${activeConnection.device.name || 'printer'}`);
      return activeConnection;
    }

    let device;
    try {
      if (onStatus) onStatus('Select your C17 printer...');
      log('requestDevice(acceptAllDevices: true)...');
      device = await navigator.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: SERVICE_UUIDS,
      });
    } catch (err) {
      throw formatErr('requestDevice', err);
    }

    log(`Selected: ${device.name || '(unnamed)'} (${device.id || 'no id'})`);

    let server;
    try {
      if (onStatus) onStatus(`Connecting to ${device.name || 'printer'}...`);
      log('gatt.connect()...');
      server = await device.gatt.connect();
    } catch (err) {
      throw formatErr('gatt.connect', err);
    }

    let service;
    try {
      log('getPrimaryService()...');
      service = await findService(server, log);
      log(`Using service ${service.uuid}`);
    } catch (err) {
      try { device.gatt.disconnect(); } catch {}
      throw formatErr('getPrimaryService', err);
    }

    let writeChar;
    try {
      log('getCharacteristic()...');
      writeChar = await findFirstCharacteristic(service, WRITE_CHAR_UUIDS);
      if (!writeChar) {
        if (typeof service.getCharacteristics === 'function') {
          try {
            const chars = await service.getCharacteristics();
            log(`Available chars: ${chars.map((c) => c.uuid).join(', ')}`);
          } catch {}
        }
        throw new Error('Write characteristic (0xAE01) not found.');
      }
      log(`Using write char ${writeChar.uuid}`);
    } catch (err) {
      try { device.gatt.disconnect(); } catch {}
      throw formatErr('getCharacteristic', err);
    }

    const notifyChar = await findFirstCharacteristic(service, NOTIFY_CHAR_UUIDS);
    if (notifyChar && typeof notifyChar.startNotifications === 'function') {
      try {
        await notifyChar.startNotifications();
        log(`Subscribed to notify char ${notifyChar.uuid}`);
      } catch (err) {
        log(`Notify skipped (${err && err.message ? err.message : err})`);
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

    activeConnection = { device, server, writeChar, write: createWriter(writeChar, log) };
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('catprinter_last_id', device.id || '');
        localStorage.setItem('catprinter_last_name', device.name || '');
      }
    } catch {}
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

  async function sendStream(writeFn, buffer, { chunkSize = 100, delayMs = 18, onProgress } = {}) {
    for (let offset = 0; offset < buffer.length; offset += chunkSize) {
      const end = Math.min(buffer.length, offset + chunkSize);
      try {
        await writeFn(buffer.subarray(offset, end));
      } catch (err) {
        throw formatErr(`write@${offset}`, err);
      }
      if (onProgress) onProgress(end, buffer.length);
      if (delayMs > 0) await sleep(delayMs);
    }
  }

  async function printImageUrl(
    imageUrl,
    { darkness = 'normal', feedRows = 80, chunkSize = 100, delayMs = 18, onStatus, onProgress, onLog } = {}
  ) {
    const conn = await connect(onStatus, onLog);
    if (onStatus) onStatus('Preparing image...');
    const imageData = await loadImageToCanvas(imageUrl);
    const rows = encodeImageData(imageData);
    const energy = ENERGY_PRESETS[darkness] || ENERGY_PRESETS.normal;
    const stream = concatPackets(buildPrintJob(rows, { energy, feedRows }));

    if (onStatus) onStatus(`Printing ${rows.length} lines...`);
    if (onLog) onLog(`Streaming ${stream.length} bytes (${rows.length} lines)...`);
    await sendStream(conn.write, stream, { chunkSize, delayMs, onProgress });
    if (onStatus) onStatus('Print sent!');
    if (onLog) onLog('Done.');
  }

  async function feedPaper(rows = 64, { onStatus, onLog } = {}) {
    const conn = await connect(onStatus, onLog);
    const stream = concatPackets([
      makePacket(CMD.SET_SPEED, [0x19]),
      makePacket(CMD.FEED_PAPER, uint16LE(rows)),
    ]);
    await sendStream(conn.write, stream, { chunkSize: 100, delayMs: 18 });
    if (onStatus) onStatus('Paper fed.');
    if (onLog) onLog('Paper fed.');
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
