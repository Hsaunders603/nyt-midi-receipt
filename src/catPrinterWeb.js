// Browser Web Bluetooth driver for mini thermal printers:
//   - MXW01 / C17 / V5X ("Fun Print") protocol: 0x22 0x21 commands on 0xAE01 + raw raster on 0xAE03
//   - Legacy Cat Printer (GB01/02/03, GT01) protocol: 0x51 0x78 packets on 0xAE01
// Works in Bluefy (iOS) and Chrome/Edge (Desktop & Android) over HTTPS.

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
  const MIN_MXW_ROWS = 90; // MXW01 minimum job height (4320 bytes)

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
  const DATA_CHAR_UUIDS = ['0000ae03-0000-1000-8000-00805f9b34fb'];
  const NOTIFY_CHAR_UUIDS = [
    '0000ae02-0000-1000-8000-00805f9b34fb',
    '0000ff01-0000-1000-8000-00805f9b34fb',
  ];

  const LEGACY_CMD = {
    FEED_PAPER: 0xa1,
    DRAW_BITMAP: 0xa2,
    SET_QUALITY: 0xa4,
    LATTICE: 0xa6,
    SET_ENERGY: 0xaf,
    SET_SPEED: 0xbd,
    DRAWING_MODE: 0xbe,
  };

  const MXW01_CMD = {
    STATUS: 0xa1,
    SET_INTENSITY: 0xa2,
    START_PRINT: 0xa9,
    PRINT_COMPLETE: 0xaa,
    END_PRINT: 0xad,
  };

  const LATTICE_START = [0xaa, 0x55, 0x17, 0x38, 0x44, 0x5f, 0x5f, 0x5f, 0x44, 0x38, 0x2c];
  const LATTICE_END = [0xaa, 0x55, 0x17, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x17];

  const ENERGY_PRESETS = {
    light: 0x3000,
    normal: 0x5000,
    dark: 0x7000,
  };

  const MXW01_INTENSITY = {
    light: 0x3a,
    normal: 0x5d,
    dark: 0x90,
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

  function makeFramedPacket(header0, header1, cmd, payload) {
    const len = payload.length;
    const pkt = new Uint8Array(8 + len);
    pkt[0] = header0;
    pkt[1] = header1;
    pkt[2] = cmd & 0xff;
    pkt[3] = 0x00;
    pkt[4] = len & 0xff;
    pkt[5] = (len >> 8) & 0xff;
    pkt.set(payload, 6);
    pkt[6 + len] = crc8(payload);
    pkt[7 + len] = 0xff;
    return pkt;
  }

  function makePacket(cmd, payload) {
    return makeFramedPacket(0x51, 0x78, cmd, payload);
  }

  function makeMxwPacket(cmd, payload) {
    return makeFramedPacket(0x22, 0x21, cmd, payload);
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
      makePacket(LEGACY_CMD.SET_QUALITY, [0x33]),
      makePacket(LEGACY_CMD.SET_ENERGY, uint16LE(energy)),
      makePacket(LEGACY_CMD.DRAWING_MODE, [0x00]),
      makePacket(LEGACY_CMD.LATTICE, LATTICE_START),
      makePacket(LEGACY_CMD.SET_SPEED, [speed & 0xff]),
    ];

    for (let i = 0; i < rows.length; i++) {
      packets.push(makePacket(LEGACY_CMD.DRAW_BITMAP, rows[i]));
    }

    if (feedRows > 0) {
      packets.push(makePacket(LEGACY_CMD.SET_SPEED, [0x19]));
      packets.push(makePacket(LEGACY_CMD.FEED_PAPER, uint16LE(feedRows)));
    }
    packets.push(makePacket(LEGACY_CMD.LATTICE, LATTICE_END));
    return packets;
  }

  function buildMxwPrintJob(rows, { intensity = MXW01_INTENSITY.normal, feedRows = 80 } = {}) {
    const contentRows = rows.length + Math.max(0, feedRows);
    const totalRows = Math.max(MIN_MXW_ROWS, contentRows);
    const raster = new Uint8Array(totalRows * BYTES_PER_ROW);
    for (let i = 0; i < rows.length; i++) {
      raster.set(rows[i], i * BYTES_PER_ROW);
    }

    return {
      statusPacket: makeMxwPacket(MXW01_CMD.STATUS, [0x00]),
      intensityPacket: makeMxwPacket(MXW01_CMD.SET_INTENSITY, [intensity & 0xff]),
      startPacket: makeMxwPacket(MXW01_CMD.START_PRINT, [...uint16LE(totalRows), 0x30, 0x00]),
      raster,
      endPacket: makeMxwPacket(MXW01_CMD.END_PRINT, [0x00]),
      totalRows,
    };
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

  function shortUuid(uuid) {
    if (!uuid) return 'none';
    return uuid.length > 8 ? uuid.slice(4, 8) : uuid;
  }

  function toHex(bytes) {
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');
  }

  async function findFirstCharacteristic(service, uuids) {
    for (const uuid of uuids) {
      try {
        return await service.getCharacteristic(uuid);
      } catch {
        // try next UUID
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

  function createWriter(char, log, writeMode = 'auto') {
    let mode =
      writeMode === 'withresp'
        ? 'withresp'
        : typeof char.writeValueWithoutResponse === 'function'
          ? 'noresp'
          : 'write';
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

  function disconnectActive() {
    if (activeConnection && activeConnection.device) {
      try {
        if (activeConnection.device.gatt && activeConnection.device.gatt.connected) {
          activeConnection.device.gatt.disconnect();
        }
      } catch {}
    }
    activeConnection = null;
  }

  async function tryAutoConnect(log, preferredId) {
    if (typeof navigator === 'undefined' || !navigator.bluetooth || typeof navigator.bluetooth.getDevices !== 'function') {
      log('getDevices() not supported by this browser');
      return null;
    }
    try {
      let devices = null;
      const attempts = [
        ['filters', { filters: [{ namePrefix: 'MX' }], optionalServices: SERVICE_UUIDS }],
        ['acceptAll', { acceptAllDevices: true, optionalServices: SERVICE_UUIDS }],
        ['empty', {}],
      ];
      for (const [label, opts] of attempts) {
        try {
          devices = await navigator.bluetooth.getDevices(opts);
          log(`getDevices(${label}) ok: ${devices ? devices.length : 0}`);
          break;
        } catch (err) {
          log(`getDevices(${label}) err: ${err && err.message ? err.message : err}`);
        }
      }
      if (!devices || !devices.length) return null;
      let savedId = preferredId || '';
      if (!savedId) {
        try {
          savedId = (typeof localStorage !== 'undefined' && localStorage.getItem('catprinter_last_id')) || '';
        } catch {}
      }
      const match =
        devices.find((d) => savedId && d.id === savedId) ||
        devices.find((d) => d.name && /^MX/i.test(d.name)) ||
        devices[0];
      if (!match) return null;
      log(`Auto-connecting to: ${match.name || match.id}...`);
      const server = await match.gatt.connect();
      return { device: match, server };
    } catch (err) {
      log(`Auto-connect skipped (${err && err.message ? err.message : err})`);
      return null;
    }
  }

  async function connect(onStatus, onLog, { filterMx = false, writeMode = 'auto', allowPicker = true, deviceId = '' } = {}) {
    const log = (msg) => {
      if (onLog) onLog(msg);
    };

    if (typeof navigator === 'undefined' || !navigator.bluetooth) {
      throw new Error(
        'Web Bluetooth is not available in this browser. On iPhone, open this page in Nuviu or Bluefy; on Android/Desktop, use Chrome or Edge.'
      );
    }

    // Always open a fresh GATT session per job; WebBLE/MXW01 sessions go stale after 0xAA.
    disconnectActive();

    let device = null;
    let server = null;

    const remembered = await tryAutoConnect(log, deviceId);
    if (remembered) {
      device = remembered.device;
      server = remembered.server;
    } else {
      if (!allowPicker) {
        const err = new Error('Tap Send to Printer to select your MXW01 printer.');
        err.needsUserGesture = true;
        throw err;
      }
      try {
        if (onStatus) onStatus('Select your MXW01 / C17 printer...');
        const reqOpts = filterMx
          ? { filters: [{ namePrefix: 'MX' }], optionalServices: SERVICE_UUIDS }
          : { acceptAllDevices: true, optionalServices: SERVICE_UUIDS };
        log(`requestDevice(${filterMx ? 'namePrefix: MX' : 'acceptAllDevices'})...`);
        device = await navigator.bluetooth.requestDevice(reqOpts);
      } catch (err) {
        throw formatErr('requestDevice', err);
      }

      log(`Selected: ${device.name || '(unnamed)'} (${device.id || 'no id'})`);

      try {
        if (onStatus) onStatus(`Connecting to ${device.name || 'printer'}...`);
        log('gatt.connect()...');
        server = await device.gatt.connect();
      } catch (err) {
        throw formatErr('gatt.connect', err);
      }
    }

    let service;
    try {
      log('getPrimaryService()...');
      service = await findService(server, log);
      log(`Using service ${service.uuid}`);
    } catch (err) {
      try {
        device.gatt.disconnect();
      } catch {}
      throw formatErr('getPrimaryService', err);
    }

    let writeChar;
    let dataChar = null;
    try {
      log('getCharacteristics()...');
      if (typeof service.getCharacteristics === 'function') {
        try {
          const allChars = await service.getCharacteristics();
          log(`Service chars: ${allChars.map((c) => shortUuid(c.uuid)).join(', ')}`);
        } catch {}
      }
      writeChar = await findFirstCharacteristic(service, WRITE_CHAR_UUIDS);
      if (!writeChar) {
        throw new Error('Write characteristic (0xAE01) not found.');
      }
      dataChar = await findFirstCharacteristic(service, DATA_CHAR_UUIDS);
      log(`Ctrl char: ${shortUuid(writeChar.uuid)}, Data char: ${dataChar ? shortUuid(dataChar.uuid) : 'none'}`);
      if (dataChar && dataChar.properties) {
        const p = dataChar.properties;
        log(`Data props: write=${!!p.write}, noResp=${!!p.writeWithoutResponse}`);
      }
      if (dataChar && dataChar.maxWriteWithoutResponseSize) {
        log(`MTU write limit: ${dataChar.maxWriteWithoutResponseSize} bytes`);
      }
    } catch (err) {
      try {
        device.gatt.disconnect();
      } catch {}
      throw formatErr('getCharacteristic', err);
    }

    let printCompletePacket = null;
    const notifyWaiters = [];
    const notifyChar = await findFirstCharacteristic(service, NOTIFY_CHAR_UUIDS);
    if (notifyChar && typeof notifyChar.startNotifications === 'function') {
      try {
        notifyChar.addEventListener('characteristicvaluechanged', (ev) => {
          const val = ev.target && ev.target.value ? new Uint8Array(ev.target.value.buffer) : null;
          if (!val) return;
          log(`Notify: ${toHex(val.subarray(0, 16))}`);
          if (val.length >= 3 && val[2] === MXW01_CMD.PRINT_COMPLETE) {
            printCompletePacket = val;
          }
          for (let i = notifyWaiters.length - 1; i >= 0; i--) {
            const waiter = notifyWaiters[i];
            if (waiter.cmd === null || (val.length >= 3 && val[2] === waiter.cmd)) {
              notifyWaiters.splice(i, 1);
              waiter.resolve(val);
            }
          }
        });
        await notifyChar.startNotifications();
        log(`Subscribed to notify ${shortUuid(notifyChar.uuid)}`);
      } catch (err) {
        log(`Notify skipped (${err && err.message ? err.message : err})`);
      }
    }

    const resetPrintComplete = () => {
      printCompletePacket = null;
    };

    const hasPrintComplete = () => printCompletePacket !== null;

    const waitNotify = (timeoutMs, cmd = null) => {
      if (cmd === MXW01_CMD.PRINT_COMPLETE && printCompletePacket) {
        return Promise.resolve(printCompletePacket);
      }
      return new Promise((resolve) => {
        let entry;
        const timer = setTimeout(() => {
          const idx = notifyWaiters.indexOf(entry);
          if (idx !== -1) notifyWaiters.splice(idx, 1);
          resolve(null);
        }, timeoutMs);
        entry = {
          cmd,
          resolve: (val) => {
            clearTimeout(timer);
            resolve(val);
          },
        };
        notifyWaiters.push(entry);
      });
    };

    device.addEventListener(
      'gattserverdisconnected',
      () => {
        if (activeConnection && activeConnection.device === device) {
          activeConnection = null;
        }
      },
      { once: true }
    );

    activeConnection = {
      device,
      server,
      writeChar,
      dataChar,
      writeCtrl: createWriter(writeChar, log, 'auto'),
      writeData: dataChar ? createWriter(dataChar, log, writeMode) : null,
      waitNotify,
      resetPrintComplete,
      hasPrintComplete,
      detectedProtocol: dataChar ? 'mxw01' : 'legacy',
    };
    log(`Detected protocol: ${activeConnection.detectedProtocol}`);

    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('catprinter_last_id', device.id || '');
        localStorage.setItem('catprinter_last_name', device.name || '');
      }
    } catch {}
    return activeConnection;
  }

  async function loadImageToCanvas(imageUrl) {
    let srcUrl = imageUrl;
    let objectUrl = null;
    if (typeof fetch === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const res = await fetch(imageUrl, { cache: 'no-store' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} loading ${res.url || imageUrl}`);
      }
      const blob = await res.blob();
      objectUrl = URL.createObjectURL(blob);
      srcUrl = objectUrl;
    }

    try {
      const img = new Image();
      if (!objectUrl) img.crossOrigin = 'anonymous';
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error(`Failed to decode ${imageUrl}`));
        img.src = srcUrl;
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
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
  }

  async function sendStream(writeFn, buffer, { chunkSize = 48, delayMs = 15, onProgress } = {}) {
    for (let offset = 0; offset < buffer.length; offset += chunkSize) {
      const end = Math.min(buffer.length, offset + chunkSize);
      try {
        // Use .slice() (fresh ArrayBuffer, byteOffset=0) so WebBLE bridges like Bluefy
        // don't read the full underlying buffer instead of the chunk view.
        await writeFn(buffer.slice(offset, end));
      } catch (err) {
        throw formatErr(`write@${offset}`, err);
      }
      if (onProgress) onProgress(end, buffer.length);
      if (delayMs > 0) await sleep(delayMs);
    }
  }

  function isBluefy() {
    if (typeof navigator === 'undefined') return false;
    return /Bluefy/i.test(navigator.userAgent || '');
  }

  async function sendMxwJob(conn, job, { chunkSize: reqChunk, delayMs, onProgress, onLog } = {}) {
    const dataWrite = conn.writeData || conn.writeCtrl;
    const dataChar = conn.dataChar || conn.writeChar;
    const mtuLimit = dataChar && dataChar.maxWriteWithoutResponseSize;
    // Nuviu & Desktop Chrome handle 48-byte row chunks cleanly; Bluefy drops >20B writes.
    const autoChunk = mtuLimit
      ? Math.min(BYTES_PER_ROW, mtuLimit)
      : isBluefy()
        ? 20
        : BYTES_PER_ROW;
    const chunkSize = reqChunk || autoChunk;
    const paceMs = delayMs !== undefined ? delayMs : chunkSize <= 20 ? 5 : 15;

    // Sequence from clementvp/mxw01-thermal-printer:
    // 1. SetIntensity (0xA2) -> 2. RequestStatus (0xA1) -> 3. PrintRequest (0xA9) ->
    // 4. Stream rows to AE03 -> 5. FlushData (0xAD) -> 6. Wait PrintComplete (0xAA).
    conn.resetPrintComplete();
    await conn.writeCtrl(job.intensityPacket);
    await sleep(50);
    await conn.writeCtrl(job.statusPacket);
    await conn.waitNotify(2000, MXW01_CMD.STATUS);
    await conn.writeCtrl(job.startPacket);
    const startAck = await conn.waitNotify(3000, MXW01_CMD.START_PRINT);
    if (!startAck) {
      throw new Error('Printer did not acknowledge print start (0xA9). Power-cycle printer and retry.');
    }
    if (startAck.length > 6 && startAck[6] !== 0) {
      throw new Error(`Print request rejected (code ${startAck[6]})`);
    }

    if (onLog) {
      onLog(`MXW01 streaming ${job.totalRows} rows (${job.raster.length} bytes, chunk=${chunkSize}, delay=${paceMs}ms)...`);
    }
    await sendStream(dataWrite, job.raster, { chunkSize, delayMs: paceMs, onProgress });
    await conn.writeCtrl(job.endPacket);
    await sleep(50);
    if (onLog) onLog('Flushed (0xAD), waiting for printer completion...');
    if (!conn.hasPrintComplete()) {
      const doneAck = await conn.waitNotify(20000, MXW01_CMD.PRINT_COMPLETE);
      if (!doneAck && onLog) {
        onLog('Warning: timed out waiting for 0xAA completion');
      }
    }
  }

  async function printImageUrl(
    imageUrl,
    {
      darkness = 'normal',
      protocol = 'auto',
      filterMx = false,
      writeMode = 'auto',
      allowPicker = true,
      deviceId = '',
      feedRows = 120,
      chunkSize,
      delayMs,
      onStatus,
      onProgress,
      onLog,
    } = {}
  ) {
    const conn = await connect(onStatus, onLog, { filterMx, writeMode, allowPicker, deviceId });
    try {
      const activeProto = protocol === 'auto' ? conn.detectedProtocol : protocol;

      if (onStatus) onStatus('Preparing image...');
      const imageData = await loadImageToCanvas(imageUrl);
      const rows = encodeImageData(imageData);

      if (onStatus) onStatus(`Printing ${rows.length} lines (${activeProto})...`);
      if (activeProto === 'mxw01') {
        const intensity = MXW01_INTENSITY[darkness] || MXW01_INTENSITY.normal;
        const job = buildMxwPrintJob(rows, { intensity, feedRows });
        await sendMxwJob(conn, job, { chunkSize, delayMs, onProgress, onLog });
      } else {
        const energy = ENERGY_PRESETS[darkness] || ENERGY_PRESETS.normal;
        const stream = concatPackets(buildPrintJob(rows, { energy, feedRows }));
        const legacyChunk = chunkSize || 20;
        const legacyDelay = delayMs !== undefined ? delayMs : 10;
        if (onLog) onLog(`Legacy streaming ${stream.length} bytes (${rows.length} lines, chunk=${legacyChunk})...`);
        await sendStream(conn.writeCtrl, stream, { chunkSize: legacyChunk, delayMs: legacyDelay, onProgress });
      }

      if (onStatus) onStatus('Print sent!');
      if (onLog) onLog('Done.');
    } finally {
      disconnectActive();
    }
  }

  function buildTestRows() {
    const rows = [];
    for (let y = 0; y < 80; y++) {
      const row = new Uint8Array(BYTES_PER_ROW);
      if (y < 8 || y >= 72) {
        row.fill(0xff);
      } else {
        row[0] = 0xff;
        row[BYTES_PER_ROW - 1] = 0xff;
        if (y >= 16 && y < 64) {
          const pattern = Math.floor((y - 16) / 8) % 2 === 0 ? 0xf0 : 0x0f;
          for (let x = 8; x < BYTES_PER_ROW - 8; x++) row[x] = pattern;
        }
      }
      rows.push(row);
    }
    return rows;
  }

  async function printTestStrip({
    darkness = 'normal',
    protocol = 'auto',
    filterMx = false,
    writeMode = 'auto',
    chunkSize,
    delayMs,
    onStatus,
    onProgress,
    onLog,
  } = {}) {
    const conn = await connect(onStatus, onLog, { filterMx, writeMode });
    try {
      const activeProto = protocol === 'auto' ? conn.detectedProtocol : protocol;
      const rows = buildTestRows();

      if (onStatus) onStatus(`Printing test strip (${activeProto})...`);
      if (activeProto === 'mxw01') {
        const intensity = MXW01_INTENSITY[darkness] || MXW01_INTENSITY.normal;
        const job = buildMxwPrintJob(rows, { intensity, feedRows: 140 });
        await sendMxwJob(conn, job, { chunkSize, delayMs, onProgress, onLog });
      } else {
        const energy = ENERGY_PRESETS[darkness] || ENERGY_PRESETS.normal;
        const stream = concatPackets(buildPrintJob(rows, { energy, feedRows: 140 }));
        await sendStream(conn.writeCtrl, stream, { chunkSize: chunkSize || 20, delayMs: delayMs || 10, onProgress });
      }

      if (onStatus) onStatus('Test strip sent!');
      if (onLog) onLog('Done.');
    } finally {
      disconnectActive();
    }
  }

  async function feedPaper(rows = 120, { protocol = 'auto', filterMx = false, writeMode = 'auto', chunkSize, onStatus, onLog } = {}) {
    const conn = await connect(onStatus, onLog, { filterMx, writeMode });
    try {
      const activeProto = protocol === 'auto' ? conn.detectedProtocol : protocol;

      if (activeProto === 'mxw01') {
        const job = buildMxwPrintJob([], {
          intensity: MXW01_INTENSITY.normal,
          feedRows: Math.max(MIN_MXW_ROWS, rows),
        });
        await sendMxwJob(conn, job, { chunkSize, onLog });
      } else {
        const stream = concatPackets([
          makePacket(LEGACY_CMD.SET_SPEED, [0x19]),
          makePacket(LEGACY_CMD.FEED_PAPER, uint16LE(rows)),
        ]);
        await sendStream(conn.writeCtrl, stream, { chunkSize: 48, delayMs: 15 });
      }

      if (onStatus) onStatus('Paper fed.');
      if (onLog) onLog('Paper fed.');
    } finally {
      disconnectActive();
    }
  }

  return {
    PRINT_WIDTH,
    BYTES_PER_ROW,
    ENERGY_PRESETS,
    MXW01_INTENSITY,
    crc8,
    makePacket,
    makeMxwPacket,
    encodeImageData,
    buildPrintJob,
    buildMxwPrintJob,
    concatPackets,
    connect,
    printImageUrl,
    printTestStrip,
    feedPaper,
  };
});
