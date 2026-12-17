// Shared text sanitization, wrapping, and line-layout helpers for NYT Midi puzzles.

const emojiByChar = require('unicode-emoji-json');

// Emoji clues do turn up (NYT sends those as `formatted`-only), and bitmap
// rendering has no glyphs for them, so spell them out instead of rendering '?'.
// Needs the `v` flag. \p{RGI_Emoji} keeps ZWJ sequences and skin-tone modifiers
// together so we look up whole clusters rather than their pieces, and matches
// longest-first; \p{Extended_Pictographic} then catches unqualified singles
// like a bare U+2764 heart, which RGI omits. Bare digits, '#' and '*' are in
// neither, so ordinary clue text is left alone.
const EMOJI_RE = /[\p{RGI_Emoji}\p{Extended_Pictographic}]/gv;
const SKIN_TONE_RE = /[\u{1F3FB}-\u{1F3FF}]/gu;
const VARIATION_SELECTOR = '\uFE0F';

function nameEmoji(emoji) {
  const toneless = emoji.replace(SKIN_TONE_RE, '');
  // The data is keyed by fully-qualified emoji, so an unadorned char like a
  // bare heart only matches once the variation selector is put back.
  const entry =
    emojiByChar[emoji] ||
    emojiByChar[toneless] ||
    emojiByChar[toneless + VARIATION_SELECTOR];
  return entry ? `[${entry.name} emoji]` : '[emoji]';
}

function sanitize(text) {
  return text
    .replace(EMOJI_RE, nameEmoji)
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    // Fold accents to bare ASCII ("piñata" -> "pinata") so the letter
    // survives as itself rather than becoming '?'.
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\x20-\x7E]/g, '?');
}

// Word-wrap with a hanging indent so wrapped clue lines align under the text.
function wrap(text, width, indent = 0) {
  const clean = text.trim();
  if (!clean) return [''];
  const lines = [];
  let line = '';
  const pushLine = (value) => {
    const prefix = lines.length === 0 ? '' : ' '.repeat(indent);
    lines.push(prefix + value);
  };
  for (const word of clean.split(/\s+/)) {
    const maxLen = Math.max(1, width - (lines.length === 0 ? 0 : indent));
    if (line && line.length + 1 + word.length > maxLen) {
      pushLine(line);
      line = word;
    } else {
      line = line ? line + ' ' + word : word;
    }
    // Hard-break a single token that exceeds the available column width.
    let currentMax = Math.max(1, width - (lines.length === 0 ? 0 : indent));
    while (line.length > currentMax) {
      pushLine(line.slice(0, currentMax));
      line = line.slice(currentMax);
      currentMax = Math.max(1, width - indent);
    }
  }
  if (line) pushLine(line);
  return lines;
}

function formatDate(isoDate) {
  return new Date(`${isoDate}T12:00:00`).toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

function clueLines(puzzle, width) {
  const lines = [];
  for (const dir of ['across', 'down']) {
    lines.push({ bold: true, text: dir.toUpperCase() });
    for (const clue of puzzle.clues[dir]) {
      const head = `${clue.label}. `;
      const indent = Math.min(head.length, Math.floor(width / 3));
      for (const l of wrap(head + sanitize(clue.text), width, indent)) {
        lines.push({ text: l });
      }
    }
    lines.push({ text: '' });
  }
  return lines;
}

function noteLines(puzzle, width) {
  return puzzle.notes.flatMap((note) => wrap(sanitize(note), width, 0));
}

function answerLines(puzzle, width) {
  const lines = [{ bold: true, text: 'ANSWERS' }];
  for (const dir of ['across', 'down']) {
    const suffix = dir === 'across' ? 'A' : 'D';
    for (const clue of puzzle.clues[dir]) {
      const head = `${clue.label}${suffix} `;
      const text = head + sanitize(clue.answer);
      if (width) {
        const indent = Math.min(head.length, Math.floor(width / 3));
        for (const l of wrap(text, width, indent)) {
          lines.push({ text: l });
        }
      } else {
        lines.push({ text });
      }
    }
  }
  return lines;
}

function previewText(puzzle, { answers = false, width = 31 } = {}) {
  const header = [
    'NYT MIDI',
    sanitize(puzzle.title),
    formatDate(puzzle.date),
    puzzle.constructors.length ? `By ${sanitize(puzzle.constructors.join(', '))}` : '',
    ...noteLines(puzzle, width),
    `[${puzzle.width}x${puzzle.height} grid image${puzzle.overlay ? ' + overlay art' : ''}]`,
    '',
  ];
  const body = clueLines(puzzle, width).concat(answers ? answerLines(puzzle, width) : []);
  return header.concat(body.map((l) => l.text)).join('\n');
}

module.exports = {
  sanitize,
  wrap,
  formatDate,
  clueLines,
  noteLines,
  answerLines,
  previewText,
};
