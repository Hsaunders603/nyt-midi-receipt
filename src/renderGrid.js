// Renders a parsed puzzle grid to a monochrome PNG buffer sized for a
// thermal receipt printer (e.g., 51mm/58mm ≈ 384 dots, 80mm ≈ 576 dots at 203 dpi).

const { PNG } = require('pngjs');

// 5x7 bitmap font for cell labels.
const DIGITS = {
  0: ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  3: ['11111', '00010', '00100', '00110', '00001', '10001', '01110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  5: ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  6: ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  9: ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
};

const MAX_WIDTH = 384; // dots, default for 51mm/58mm thermal paper (48mm printable)
const MIN_CELL = 8; // prevents zero-size cells and divide-by-zero in overlay mapping
const LINE = 2; // grid line thickness in px
const FONT_SCALE = 2; // 5x7 font -> 10x14 px labels

// Overlay art shares NYT's SVG coordinate space: a 3-unit frame, then one
// 55-unit box per cell. Overlays range from black walls and semi-transparent
// arrows to full-color artwork (e.g. light parchment maps or tan bags).
// Measuring effective darkness on white — alpha * (1 - luminance) — lets dark
// ink render solid black while lighter tinted shapes become a dot screen, and
// transparent/very faint textures stay white so cells remain writable.
// Shaded squares have to survive a 1-bit printer, so they become a dot screen
// rather than grey. The screen is aligned to the image instead of the cell, so
// a run of shaded squares reads as one continuous field.
const SHADE_PITCH = 2; // one dot per 2x2 px, ~25% coverage

const SVG_FRAME = 3;
const SVG_CELL = 55;
const OVERLAY_INK = 0.30; // effective darkness that counts as solid black ink
const OVERLAY_SHADE = 0.17; // lighter tinted overlay art -> dot screen

/**
 * @param {ReturnType<require('./parseNYT')>} puzzle
 * @param {Buffer} [overlay] PNG overlay art, as fetched from puzzle.overlayUrl
 * @param {{ maxWidth?: number }} [options]
 * @returns {Buffer} PNG buffer
 */
function renderGrid(puzzle, overlay, { maxWidth = MAX_WIDTH } = {}) {
  const { width: cols, height: rows, cells } = puzzle;
  if (!cols || !rows) {
    throw new Error('puzzle dimensions must be positive');
  }

  const targetW = Number.isFinite(maxWidth) ? maxWidth : MAX_WIDTH;
  const cell = Math.max(MIN_CELL, Math.floor((targetW - LINE) / cols));
  const labelScale = cell >= 32 ? FONT_SCALE : 1;
  const labelOffset = cell >= 42 ? 4 : 2;
  const imgW = cols * cell + LINE;
  const imgH = rows * cell + LINE;

  const png = new PNG({ width: imgW, height: imgH });
  png.data.fill(255); // white

  const setBlack = (x, y) => {
    if (x < 0 || y < 0 || x >= imgW || y >= imgH) return;
    const i = (y * imgW + x) * 4;
    png.data[i] = png.data[i + 1] = png.data[i + 2] = 0;
    png.data[i + 3] = 255;
  };

  const fillRect = (x, y, w, h) => {
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) setBlack(x + dx, y + dy);
    }
  };

  const fillWhite = (x, y, w, h) => {
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        if (x + dx >= imgW || y + dy >= imgH) continue;
        const i = ((y + dy) * imgW + (x + dx)) * 4;
        png.data[i] = png.data[i + 1] = png.data[i + 2] = 255;
      }
    }
  };

  const drawLabel = (text, x, y) => {
    // White backing so labels stay readable on top of circles.
    const pad = cell >= 42 ? labelScale : 1;
    const w = text.length * 6 * labelScale - labelScale;
    fillWhite(x - pad, y - pad, w + pad * 2, 7 * labelScale + pad * 2);
    let cursor = x;
    for (const ch of text) {
      const glyph = DIGITS[ch];
      if (!glyph) continue;
      for (let gy = 0; gy < 7; gy++) {
        for (let gx = 0; gx < 5; gx++) {
          if (glyph[gy][gx] === '1') {
            fillRect(cursor + gx * labelScale, y + gy * labelScale, labelScale, labelScale);
          }
        }
      }
      cursor += 6 * labelScale; // glyph width + 1px gap, scaled
    }
  };

  const drawShade = (x, y, size) => {
    for (let dy = 0; dy < size; dy++) {
      for (let dx = 0; dx < size; dx++) {
        if ((x + dx) % SHADE_PITCH === 0 && (y + dy) % SHADE_PITCH === 0) {
          setBlack(x + dx, y + dy);
        }
      }
    }
  };

  const drawCircle = (x, y, size) => {
    const c = (size - 1) / 2;
    const r = size / 2 - 1.5;
    for (let dy = 0; dy < size; dy++) {
      for (let dx = 0; dx < size; dx++) {
        const dist = Math.sqrt((dx - c) ** 2 + (dy - c) ** 2);
        if (dist <= r && dist >= r - LINE) setBlack(x + dx, y + dy);
      }
    }
  };

  // Grid lines
  for (let c = 0; c <= cols; c++) fillRect(c * cell, 0, LINE, imgH);
  for (let r = 0; r <= rows; r++) fillRect(0, r * cell, imgW, LINE);

  // Cells (background fills & circles first; labels go last so they stay crisp over overlay art)
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const data = cells[r * cols + c];
      const x = c * cell + LINE;
      const y = r * cell + LINE;
      if (data.blocked) {
        fillRect(x, y, cell - LINE, cell - LINE);
        continue;
      }
      if (data.shaded) drawShade(x, y, cell - LINE);
      if (data.circled) drawCircle(x, y, cell - LINE);
    }
  }

  if (overlay) drawOverlay(overlay, { cols, rows, cell, imgW, imgH, setBlack });

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const data = cells[r * cols + c];
      if (data.blocked || !data.label) continue;
      const x = c * cell + LINE;
      const y = r * cell + LINE;
      drawLabel(data.label, x + labelOffset, y + labelOffset);
    }
  }

  return PNG.sync.write(png);
}

function drawOverlay(overlay, { cols, rows, cell, imgW, imgH, setBlack }) {
  // Anything but a PNG (afterSolve art is often a GIF) we simply skip.
  if (overlay.length < 8 || overlay.slice(1, 4).toString() !== 'PNG') return;

  let art;
  try {
    art = PNG.sync.read(overlay);
  } catch {
    return; // decoration is never worth failing a print over
  }

  // Map destination pixels onto the art. Gridline centres sit at LINE/2, which
  // is where the SVG frame ends and cell zero begins. Each axis gets its own
  // scale so a non-square themed grid still lines up.
  const axis = (extent, count) => {
    const scale = extent / (SVG_FRAME * 2 + count * SVG_CELL);
    return (d) => (SVG_FRAME + ((d - LINE / 2) * SVG_CELL) / cell) * scale;
  };
  const toSourceX = axis(art.width, cols);
  const toSourceY = axis(art.height, rows);

  for (let y = 0; y < imgH; y++) {
    const sy0 = Math.floor(toSourceY(y - 0.5));
    const sy1 = Math.max(Math.ceil(toSourceY(y + 0.5)), sy0 + 1);
    for (let x = 0; x < imgW; x++) {
      const sx0 = Math.floor(toSourceX(x - 0.5));
      const sx1 = Math.max(Math.ceil(toSourceX(x + 0.5)), sx0 + 1);

      let inkSum = 0;
      let samples = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        if (sy < 0 || sy >= art.height) continue;
        for (let sx = sx0; sx < sx1; sx++) {
          if (sx < 0 || sx >= art.width) continue;
          const idx = (sy * art.width + sx) * 4;
          const lum = (0.299 * art.data[idx] + 0.587 * art.data[idx + 1] + 0.114 * art.data[idx + 2]) / 255;
          inkSum += (art.data[idx + 3] / 255) * (1 - lum);
          samples++;
        }
      }
      if (!samples) continue;
      const ink = inkSum / samples;
      if (ink >= OVERLAY_INK) {
        setBlack(x, y);
      } else if (ink >= OVERLAY_SHADE && x % SHADE_PITCH === 0 && y % SHADE_PITCH === 0) {
        setBlack(x, y);
      }
    }
  }
}

module.exports = renderGrid;
