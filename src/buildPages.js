// Builds static PNGs and an archive index for GitHub Pages.
//
// Outputs in --out (default ./dist):
//   today.png              Today's full crossword PNG (384px for 51mm paper)
//   today-answers.png      Today's full crossword PNG with answers
//   today-grid.png         Today's grid PNG only
//   <MMDDYYYY>.png         Archived puzzle PNG (e.g. 12152026.png)
//   <MMDDYYYY>-answers.png Archived puzzle PNG with answers
//   index.html             Mobile-friendly page + archive links
//   archive.json           Metadata index for archived puzzles
//   .nojekyll              Disables Jekyll processing on GitHub Pages

const fs = require('fs');
const path = require('path');
const fetchMidi = require('./fetchMidi');
const parse = require('./parseNYT');
const renderGrid = require('./renderGrid');
const renderCrossword = require('./renderCrossword');
const { sanitize, formatDate } = require('./formatPuzzle');

function parseArgs(argv) {
  const opts = {
    outDir: path.resolve(process.env.OUT_DIR || 'dist'),
    width: renderCrossword.clampWidth(
      parseInt(process.env.IMAGE_WIDTH || String(renderCrossword.DEFAULT_WIDTH), 10)
    ),
    date: process.env.PUZZLE_DATE || undefined,
    backfillDays: Math.max(0, parseInt(process.env.BACKFILL_DAYS || '7', 10) || 0),
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out' && argv[i + 1]) {
      opts.outDir = path.resolve(argv[++i]);
    } else if (arg === '--width' && argv[i + 1]) {
      opts.width = renderCrossword.clampWidth(parseInt(argv[++i], 10));
    } else if (arg === '--date' && argv[i + 1]) {
      opts.date = argv[++i];
    } else if (arg === '--backfill' && argv[i + 1]) {
      opts.backfillDays = Math.max(0, parseInt(argv[++i], 10) || 0);
    }
  }
  return opts;
}

// Convert YYYY-MM-DD -> MMDDYYYY (e.g. 2026-12-15 -> 12152026).
function toArchiveSlug(isoDate) {
  const [year, month, day] = isoDate.split('-');
  return `${month}${day}${year}`;
}

function shiftIsoDate(isoDate, deltaDays) {
  const d = new Date(`${isoDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

async function loadPuzzle(date) {
  const puzzle = parse(await fetchMidi(date));
  let overlay = null;
  if (puzzle.overlayUrl) {
    try {
      overlay = await fetchMidi.fetchAsset(puzzle.overlayUrl);
    } catch (err) {
      console.warn(`overlay fetch failed for ${puzzle.date}: ${err.message}`);
    }
  }
  puzzle.overlay = overlay;
  return puzzle;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function readArchiveMeta(metaPath) {
  if (!fs.existsSync(metaPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  } catch {
    return {};
  }
}

function writePuzzleFiles(outDir, puzzle, width, { isToday = false } = {}) {
  const slug = toArchiveSlug(puzzle.date);
  const crosswordPng = renderCrossword(puzzle, puzzle.overlay, { answers: false, width });
  const answersPng = renderCrossword(puzzle, puzzle.overlay, { answers: true, width });

  fs.writeFileSync(path.join(outDir, `${slug}.png`), crosswordPng);
  fs.writeFileSync(path.join(outDir, `${slug}-answers.png`), answersPng);

  if (isToday) {
    const gridPng = renderGrid(puzzle, puzzle.overlay, { maxWidth: width });
    fs.writeFileSync(path.join(outDir, 'today.png'), crosswordPng);
    fs.writeFileSync(path.join(outDir, 'today-answers.png'), answersPng);
    fs.writeFileSync(path.join(outDir, 'today-grid.png'), gridPng);
  }

  return {
    date: puzzle.date,
    slug,
    title: sanitize(puzzle.title),
    constructors: puzzle.constructors.map(sanitize),
  };
}

function renderIndexHtml(todayMeta, archiveMap) {
  const entries = Object.values(archiveMap).sort((a, b) => b.date.localeCompare(a.date));
  const listItems = entries
    .map((entry) => {
      const label = `${escapeHtml(entry.date)} (${escapeHtml(entry.slug)}) — ${escapeHtml(entry.title)}`;
      return `      <li><a href="./${entry.slug}.png">${label}</a> (<a href="./${entry.slug}-answers.png">answers</a>) <button type="button" class="mini-print" data-src="./${entry.slug}.png" data-ans-src="./${entry.slug}-answers.png">Print</button></li>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>NYT Midi Crossword — ${escapeHtml(todayMeta.title)}</title>
  <script>
    if (!location.pathname.endsWith('/') && !location.pathname.endsWith('.html')) {
      history.replaceState(null, '', location.pathname + '/' + location.search + location.hash);
    }
  </script>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 600px; margin: 2rem auto; padding: 0 1rem; line-height: 1.5; color: #111; }
    .links, .printer-controls { display: flex; gap: 0.65rem; flex-wrap: wrap; align-items: center; margin: 1rem 0; }
    .links a, button { padding: 0.5rem 0.85rem; border: 1px solid #222; border-radius: 6px; text-decoration: none; color: #111; background: #fff; font-weight: 600; font-size: 0.95rem; cursor: pointer; }
    button.primary { background: #111; color: #fff; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    button.mini-print { padding: 0.15rem 0.5rem; font-size: 0.8rem; margin-left: 0.35rem; }
    .printer-box { border: 1px solid #ddd; border-radius: 8px; padding: 0.85rem 1rem; margin: 1rem 0; background: #fafafa; }
    .status { font-size: 0.9rem; color: #333; margin-top: 0.4rem; }
    .warn { font-size: 0.85rem; color: #7a4b00; background: #fff7e6; border: 1px solid #f0d59b; border-radius: 6px; padding: 0.5rem 0.75rem; margin-top: 0.6rem; display: none; }
    progress { width: 100%; height: 8px; margin-top: 0.4rem; display: none; }
    pre#bleLog { font-size: 0.78rem; background: #f1f1f1; padding: 0.5rem; border-radius: 5px; margin: 0.5rem 0 0; white-space: pre-wrap; display: none; max-height: 140px; overflow-y: auto; }
    label { font-size: 0.9rem; display: inline-flex; align-items: center; gap: 0.35rem; }
    select { padding: 0.35rem 0.5rem; border: 1px solid #bbb; border-radius: 5px; font-size: 0.9rem; background: #fff; }
    img { max-width: 100%; height: auto; border: 1px solid #ddd; background: #fff; }
    ul { padding-left: 1.25rem; }
    li { margin-bottom: 0.35rem; }
  </style>
</head>
<body>
  <h1>NYT Midi Crossword</h1>
  <p><strong>${escapeHtml(todayMeta.title)}</strong><br>${escapeHtml(formatDate(todayMeta.date))}${
    todayMeta.constructors.length ? `<br>By ${escapeHtml(todayMeta.constructors.join(', '))}` : ''
  }</p>

  <div class="printer-box">
    <div class="printer-controls">
      <button type="button" id="printBtn" class="primary">Send to Printer</button>
      <button type="button" id="testBtn">Test Strip</button>
      <button type="button" id="feedBtn">Feed Paper</button>
      <label><input type="checkbox" id="answersToggle"> Include answers</label>
      <label><input type="checkbox" id="filterMxToggle" checked> Filter MXW01</label>
      <label>Darkness
        <select id="darknessSelect">
          <option value="light">Light</option>
          <option value="normal" selected>Normal</option>
          <option value="dark">Dark</option>
        </select>
      </label>
      <label>Protocol
        <select id="protocolSelect">
          <option value="auto" selected>Auto</option>
          <option value="mxw01">C17 / MXW01</option>
          <option value="legacy">Legacy Cat</option>
        </select>
      </label>
      <label>Chunk
        <select id="chunkSelect">
          <option value="0" selected>Auto</option>
          <option value="20">20 B</option>
          <option value="48">48 B</option>
        </select>
      </label>
      <label>Write
        <select id="writeSelect">
          <option value="auto" selected>noResp</option>
          <option value="withresp">withResp</option>
        </select>
      </label>
    </div>
    <progress id="printProgress" value="0" max="1"></progress>
    <div id="printStatus" class="status">Ready for C17 / Cat Printer BLE.</div>
    <div id="savedPrinter" class="status" style="display:none;color:#555;"></div>
    <pre id="bleLog"></pre>
    <div id="bleWarn" class="warn">Web Bluetooth is not supported in this browser. To use <strong>Send to Printer</strong> on iPhone, open this page in <strong>Nuviu</strong> (recommended) or <strong>Bluefy</strong> (or use Chrome/Edge on Android/Desktop).</div>
  </div>

  <div class="links">
    <a href="./today.png">today.png</a>
    <a href="./today-answers.png">today-answers.png</a>
    <a href="./today-grid.png">today-grid.png</a>
  </div>
  <p><a href="./today.png"><img id="previewImg" src="./today.png" alt="Today's NYT Midi Crossword"></a></p>
  <h2>Archive</h2>
  <ul>
${listItems}
  </ul>

  <script src="./cat-printer.js"></script>
  <script>
    (function () {
      const printBtn = document.getElementById('printBtn');
      const testBtn = document.getElementById('testBtn');
      const feedBtn = document.getElementById('feedBtn');
      const answersToggle = document.getElementById('answersToggle');
      const filterMxToggle = document.getElementById('filterMxToggle');
      const darknessSelect = document.getElementById('darknessSelect');
      const protocolSelect = document.getElementById('protocolSelect');
      const chunkSelect = document.getElementById('chunkSelect');
      const writeSelect = document.getElementById('writeSelect');
      const statusEl = document.getElementById('printStatus');
      const savedEl = document.getElementById('savedPrinter');
      const logEl = document.getElementById('bleLog');
      const progressEl = document.getElementById('printProgress');
      const warnEl = document.getElementById('bleWarn');
      const previewImg = document.getElementById('previewImg');

      function refreshSavedPrinter() {
        try {
          const id = localStorage.getItem('catprinter_last_id');
          const name = localStorage.getItem('catprinter_last_name');
          if (id || name) {
            savedEl.style.display = 'block';
            savedEl.textContent = 'Last working printer: ' + (name ? name + ' — ' : '') + id;
          }
        } catch {}
      }
      refreshSavedPrinter();

      function appendLog(msg) {
        logEl.style.display = 'block';
        logEl.textContent += (logEl.textContent ? '\\n' : '') + msg;
        logEl.scrollTop = logEl.scrollHeight;
      }

      if (!navigator.bluetooth) {
        warnEl.style.display = 'block';
      }

      answersToggle.addEventListener('change', () => {
        previewImg.src = answersToggle.checked ? './today-answers.png' : './today.png';
      });

      function setBusy(busy) {
        printBtn.disabled = busy;
        testBtn.disabled = busy;
        feedBtn.disabled = busy;
        document.querySelectorAll('.mini-print').forEach((b) => { b.disabled = busy; });
      }

      const params = new URLSearchParams(window.location.search);
      const preferredDeviceId = params.get('deviceId') || params.get('device_id') || '';

      function resolveAsset(relPath) {
        const u = new URL(window.location.href);
        if (!u.pathname.endsWith('/') && !u.pathname.endsWith('.html')) {
          u.pathname += '/';
        }
        return new URL(relPath, u).toString();
      }

      async function runPrint(imageUrl, { allowPicker = true, preserveLog = false } = {}) {
        const targetUrl = resolveAsset(imageUrl);
        setBusy(true);
        if (!preserveLog) logEl.textContent = '';
        progressEl.style.display = 'block';
        progressEl.value = 0;
        try {
          await window.CatPrinter.printImageUrl(targetUrl, {
            darkness: darknessSelect.value,
            protocol: protocolSelect.value,
            filterMx: filterMxToggle.checked,
            allowPicker,
            deviceId: preferredDeviceId,
            chunkSize: parseInt(chunkSelect.value, 10) || undefined,
            writeMode: writeSelect.value,
            onStatus: (msg) => { statusEl.textContent = msg; },
            onLog: appendLog,
            onProgress: (sent, total) => {
              progressEl.max = total;
              progressEl.value = sent;
            },
          });
          refreshSavedPrinter();
        } catch (err) {
          const msg = err && err.message ? err.message : String(err);
          if (err && err.needsUserGesture) {
            statusEl.textContent = msg;
            progressEl.style.display = 'none';
          } else {
            statusEl.textContent = 'Error: ' + msg;
            appendLog('ERROR: ' + msg);
          }
        } finally {
          setBusy(false);
        }
      }

      printBtn.addEventListener('click', () => {
        runPrint(answersToggle.checked ? './today-answers.png' : './today.png');
      });

      testBtn.addEventListener('click', async () => {
        setBusy(true);
        logEl.textContent = '';
        progressEl.style.display = 'block';
        progressEl.value = 0;
        try {
          await window.CatPrinter.printTestStrip({
            darkness: darknessSelect.value,
            protocol: protocolSelect.value,
            filterMx: filterMxToggle.checked,
            chunkSize: parseInt(chunkSelect.value, 10) || undefined,
            writeMode: writeSelect.value,
            onStatus: (msg) => { statusEl.textContent = msg; },
            onLog: appendLog,
            onProgress: (sent, total) => {
              progressEl.max = total;
              progressEl.value = sent;
            },
          });
          refreshSavedPrinter();
        } catch (err) {
          const msg = err && err.message ? err.message : String(err);
          statusEl.textContent = 'Error: ' + msg;
          appendLog('ERROR: ' + msg);
        } finally {
          setBusy(false);
        }
      });

      feedBtn.addEventListener('click', async () => {
        setBusy(true);
        logEl.textContent = '';
        try {
          await window.CatPrinter.feedPaper(120, {
            protocol: protocolSelect.value,
            filterMx: filterMxToggle.checked,
            chunkSize: parseInt(chunkSelect.value, 10) || undefined,
            writeMode: writeSelect.value,
            onStatus: (msg) => { statusEl.textContent = msg; },
            onLog: appendLog,
          });
          refreshSavedPrinter();
        } catch (err) {
          const msg = err && err.message ? err.message : String(err);
          statusEl.textContent = 'Error: ' + msg;
          appendLog('ERROR: ' + msg);
        } finally {
          setBusy(false);
        }
      });

      document.querySelectorAll('.mini-print').forEach((btn) => {
        btn.addEventListener('click', () => {
          const src = answersToggle.checked ? btn.dataset.ansSrc : btn.dataset.src;
          runPrint(src);
        });
      });

      if (params.get('answers') === '1') {
        answersToggle.checked = true;
        previewImg.src = './today-answers.png';
      }
      if ((params.get('autoprint') === '1' || params.get('action') === 'print') && navigator.bluetooth) {
        window.addEventListener('load', () => {
          logEl.textContent = '';
          appendLog('Auto-print URL: ' + window.location.href);
          runPrint(answersToggle.checked ? './today-answers.png' : './today.png', {
            allowPicker: false,
            preserveLog: true,
          });
        });
      }
    })();
  </script>
</body>
</html>
`;
}

async function buildPages(opts) {
  fs.mkdirSync(opts.outDir, { recursive: true });
  fs.writeFileSync(path.join(opts.outDir, '.nojekyll'), '');

  const metaPath = path.join(opts.outDir, 'archive.json');
  const archive = readArchiveMeta(metaPath);

  if (opts.date && !/^\d{4}-\d{2}-\d{2}$/.test(opts.date)) {
    throw new Error('date must be YYYY-MM-DD');
  }

  // Always fetch current "today" puzzle unless a specific single date was requested.
  const primary = await loadPuzzle(opts.date);
  const isToday = !opts.date;
  const primaryMeta = writePuzzleFiles(opts.outDir, primary, opts.width, { isToday });
  archive[primaryMeta.slug] = primaryMeta;
  console.log(`Built ${primaryMeta.slug}.png (${primaryMeta.date}: ${primaryMeta.title})`);

  // Backfill recent missing archive dates so older links like /12152026.png exist immediately.
  for (let offset = 1; offset <= opts.backfillDays; offset++) {
    const iso = shiftIsoDate(primary.date, -offset);
    const slug = toArchiveSlug(iso);
    const pngExists = fs.existsSync(path.join(opts.outDir, `${slug}.png`));
    const ansExists = fs.existsSync(path.join(opts.outDir, `${slug}-answers.png`));
    if (pngExists && ansExists && archive[slug]) continue;

    try {
      const past = await loadPuzzle(iso);
      const pastMeta = writePuzzleFiles(opts.outDir, past, opts.width, { isToday: false });
      archive[pastMeta.slug] = pastMeta;
      console.log(`Backfilled ${pastMeta.slug}.png (${pastMeta.date}: ${pastMeta.title})`);
    } catch (err) {
      console.warn(`Skipping ${iso} (${slug}): ${err.message}`);
    }
  }

  // Re-ensure today.png exists even if invoked with --date for an older puzzle.
  const latestEntry = Object.values(archive).sort((a, b) => b.date.localeCompare(a.date))[0] || primaryMeta;
  if (!fs.existsSync(path.join(opts.outDir, 'today.png'))) {
    const latestPng = path.join(opts.outDir, `${latestEntry.slug}.png`);
    if (fs.existsSync(latestPng)) {
      fs.copyFileSync(latestPng, path.join(opts.outDir, 'today.png'));
    }
  }

  fs.writeFileSync(metaPath, JSON.stringify(archive, null, 2) + '\n');
  fs.copyFileSync(path.join(__dirname, 'catPrinterWeb.js'), path.join(opts.outDir, 'cat-printer.js'));
  fs.writeFileSync(path.join(opts.outDir, 'index.html'), renderIndexHtml(isToday ? primaryMeta : latestEntry, archive));
}

if (require.main === module) {
  buildPages(parseArgs(process.argv.slice(2))).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { buildPages, toArchiveSlug, shiftIsoDate };
