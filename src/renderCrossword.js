// Renders the full NYT Midi crossword (header, notes, grid, clues, and optional
// answer key) into a single monochrome PNG sized for thermal receipt printers.

const { PNG } = require('pngjs');
const { FONT_W, FONT_H, GLYPHS } = require('./font5x9');
const renderGrid = require('./renderGrid');
const {
  sanitize,
  wrap,
  formatDate,
  clueLines,
  noteLines,
  answerLines,
} = require('./formatPuzzle');

const DEFAULT_WIDTH = 384; // 48mm printable width on 51mm/58mm thermal paper at 203 dpi
const MIN_WIDTH = 240;
const MAX_WIDTH = 1200;
const PAD_Y = 16;
const BODY_SCALE = 2;
const BANNER_SCALE = 4;

function clampWidth(width) {
  const n = Number.isFinite(width) ? Math.round(width) : DEFAULT_WIDTH;
  return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, n));
}

function horizontalPad(imgW) {
  // Narrow rolls (51mm/58mm) already have unprinted paper margins around the
  // 48mm printhead, so keep image margins compact to maximize grid & clue width.
  return imgW <= 420 ? 6 : 12;
}

function textMetrics(scale) {
  const advance = (FONT_W + 1) * scale;
  const lineHeight = FONT_H * scale + Math.max(4, scale * 3);
  return { advance, lineHeight };
}

function columnsForWidth(width) {
  const imgW = clampWidth(width);
  const contentW = imgW - horizontalPad(imgW) * 2;
  const body = textMetrics(BODY_SCALE);
  return Math.max(16, Math.floor(contentW / body.advance));
}

function measureTextWidth(text, scale, bold = false) {
  if (!text.length) return 0;
  const { advance } = textMetrics(scale);
  const extraBold = bold ? Math.max(1, Math.floor(scale / 2)) : 0;
  return text.length * advance - scale + extraBold;
}

/**
 * @param {ReturnType<require('./parseNYT')>} puzzle
 * @param {Buffer|null} [overlay]
 * @param {{ answers?: boolean, width?: number }} [options]
 * @returns {Buffer} PNG buffer
 */
function renderCrossword(puzzle, overlay, { answers = false, width = DEFAULT_WIDTH } = {}) {
  const imgW = clampWidth(width);
  const padX = horizontalPad(imgW);
  const contentW = imgW - padX * 2;
  const body = textMetrics(BODY_SCALE);
  const cols = columnsForWidth(imgW);
  const bannerScale = measureTextWidth('NYT MIDI', BANNER_SCALE, true) <= contentW ? BANNER_SCALE : 3;

  const gridPng = PNG.sync.read(renderGrid(puzzle, overlay, { maxWidth: contentW }));

  // Build layout items first so we know exact canvas height before allocating the PNG.
  const items = [];
  let y = PAD_Y;

  const addText = (text, { scale = BODY_SCALE, bold = false, align = 'left' } = {}) => {
    const m = textMetrics(scale);
    items.push({ kind: 'text', text, x: padX, y, scale, bold, align });
    y += m.lineHeight;
  };

  // Header
  addText('NYT MIDI', { scale: bannerScale, bold: true, align: 'center' });
  y += 2;
  for (const line of wrap(sanitize(puzzle.title), cols)) {
    addText(line, { bold: true, align: 'center' });
  }
  for (const line of wrap(formatDate(puzzle.date), cols)) {
    addText(line, { align: 'center' });
  }
  if (puzzle.constructors.length) {
    for (const line of wrap(`By ${sanitize(puzzle.constructors.join(', '))}`, cols)) {
      addText(line, { align: 'center' });
    }
  }
  y += 12;

  // Notes (e.g. themed puzzle instructions)
  const notes = noteLines(puzzle, cols);
  if (notes.length) {
    for (const line of notes) addText(line);
    y += 12;
  }

  // Grid
  items.push({
    kind: 'image',
    png: gridPng,
    x: Math.floor((imgW - gridPng.width) / 2),
    y,
  });
  y += gridPng.height + 16;

  // Clues + optional answer key
  const lines = clueLines(puzzle, cols).concat(answers ? answerLines(puzzle, cols) : []);
  for (const line of lines) {
    if (!line.text) {
      y += Math.floor(body.lineHeight * 0.5);
      continue;
    }
    addText(line.text, { bold: !!line.bold });
  }

  const imgH = y + PAD_Y;
  const png = new PNG({ width: imgW, height: imgH });
  png.data.fill(255); // white

  const setBlack = (px, py) => {
    if (px < 0 || py < 0 || px >= imgW || py >= imgH) return;
    const i = (py * imgW + px) * 4;
    png.data[i] = png.data[i + 1] = png.data[i + 2] = 0;
    png.data[i + 3] = 255;
  };

  const drawChar = (ch, x0, y0, scale, bold) => {
    const glyph = GLYPHS[ch] || GLYPHS['?'];
    const extraBold = bold ? Math.max(1, Math.floor(scale / 2)) : 0;
    for (let gy = 0; gy < FONT_H; gy++) {
      const row = glyph[gy];
      for (let gx = 0; gx < FONT_W; gx++) {
        if (row[gx] !== '1') continue;
        const bx = x0 + gx * scale;
        const by = y0 + gy * scale;
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale + extraBold; dx++) {
            setBlack(bx + dx, by + dy);
          }
        }
      }
    }
  };

  for (const item of items) {
    if (item.kind === 'image') {
      const src = item.png;
      for (let sy = 0; sy < src.height; sy++) {
        for (let sx = 0; sx < src.width; sx++) {
          const si = (sy * src.width + sx) * 4;
          if (src.data[si] < 128) setBlack(item.x + sx, item.y + sy);
        }
      }
      continue;
    }

    const { advance } = textMetrics(item.scale);
    let cursor = item.x;
    if (item.align === 'center') {
      const w = measureTextWidth(item.text, item.scale, item.bold);
      cursor = Math.max(padX, Math.floor((imgW - w) / 2));
    }
    for (const ch of item.text) {
      drawChar(ch, cursor, item.y, item.scale, item.bold);
      cursor += advance;
    }
  }

  return PNG.sync.write(png);
}

module.exports = renderCrossword;
module.exports.DEFAULT_WIDTH = DEFAULT_WIDTH;
module.exports.clampWidth = clampWidth;
module.exports.columnsForWidth = columnsForWidth;
