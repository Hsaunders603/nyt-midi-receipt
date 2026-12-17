// NYT Midi -> crossword image server.
//
//   GET /crossword.png             today's full crossword (grid + clues) as a PNG
//   GET /print                     alias for /crossword.png
//   GET /crossword.png?date=YYYY-MM-DD   specific day's puzzle
//   GET /crossword.png?answers=1   include the answer key
//   GET /crossword.png?width=384   custom image width in px (default 384)
//   GET /preview                   text preview of the puzzle
//   GET /grid.png                  rendered grid image only

const http = require('http');
const fetchMidi = require('./fetchMidi');
const parse = require('./parseNYT');
const renderGrid = require('./renderGrid');
const renderCrossword = require('./renderCrossword');
const { previewText } = require('./formatPuzzle');

const PORT = process.env.PORT || 6434;

function parseEnvWidth(raw) {
  if (!raw) return renderCrossword.DEFAULT_WIDTH;
  if (!/^\d+$/.test(raw) || parseInt(raw, 10) < 1) {
    console.warn(`Invalid IMAGE_WIDTH "${raw}", using default ${renderCrossword.DEFAULT_WIDTH}`);
    return renderCrossword.DEFAULT_WIDTH;
  }
  return renderCrossword.clampWidth(parseInt(raw, 10));
}

const IMAGE_WIDTH = parseEnvWidth(process.env.IMAGE_WIDTH);

function parseImageWidth(query) {
  const raw = query.get('width');
  if (raw === null || raw === '') return IMAGE_WIDTH;
  const parsed = /^\d+$/.test(raw) ? parseInt(raw, 10) : 0;
  if (parsed < 1) {
    const err = new Error('width must be a positive integer');
    err.status = 400;
    throw err;
  }
  return renderCrossword.clampWidth(parsed);
}

async function getPuzzle(query) {
  const date = query.get('date') || undefined;
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const err = new Error('date must be YYYY-MM-DD');
    err.status = 400;
    throw err;
  }
  const puzzle = parse(await fetchMidi(date));
  puzzle.overlay = await getOverlay(puzzle);
  return puzzle;
}

// Themed grid art (maze walls, arrows). Decoration is never worth failing a
// render over, so a fetch that goes wrong just means an undecorated grid.
async function getOverlay(puzzle) {
  if (!puzzle.overlayUrl) return null;
  try {
    return await fetchMidi.fetchAsset(puzzle.overlayUrl);
  } catch (err) {
    console.error(`overlay fetch failed: ${err.message}`);
    return null;
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const answers = url.searchParams.get('answers') === '1';

  try {
    switch (url.pathname) {
      case '/': {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end(
          'NYT Midi crossword image server\n\n' +
            "GET /crossword.png               today's full crossword PNG\n" +
            'GET /print                       alias for /crossword.png\n' +
            'GET /crossword.png?date=YYYY-MM-DD\n' +
            'GET /crossword.png?answers=1     include answer key\n' +
            `GET /crossword.png?width=384     override width in px (default ${IMAGE_WIDTH})\n` +
            'GET /preview                     text preview\n' +
            'GET /grid.png                    rendered grid image only\n'
        );
        return;
      }
      case '/print':
      case '/crossword.png': {
        const width = parseImageWidth(url.searchParams);
        const puzzle = await getPuzzle(url.searchParams);
        const png = renderCrossword(puzzle, puzzle.overlay, { answers, width });
        res.writeHead(200, {
          'content-type': 'image/png',
          'content-disposition': `inline; filename="nyt-midi-${puzzle.date}.png"`,
        });
        res.end(png);
        return;
      }
      case '/preview': {
        const cols = renderCrossword.columnsForWidth(parseImageWidth(url.searchParams));
        const puzzle = await getPuzzle(url.searchParams);
        const body = previewText(puzzle, { answers, width: cols }) + '\n';
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end(body);
        return;
      }
      case '/grid.png': {
        const width = parseImageWidth(url.searchParams);
        const puzzle = await getPuzzle(url.searchParams);
        const png = renderGrid(puzzle, puzzle.overlay, { maxWidth: width });
        res.writeHead(200, {
          'content-type': 'image/png',
          'content-disposition': `inline; filename="nyt-midi-grid-${puzzle.date}.png"`,
        });
        res.end(png);
        return;
      }
      default: {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('Not found\n');
      }
    }
  } catch (err) {
    console.error(err);
    // Never let a bad request take the server down with it: if the response is
    // already committed, all we can do is hang up.
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(err.status || 502, { 'content-type': 'text/plain' });
    res.end(`Error: ${err.message}\n`);
  }
});

server.listen(PORT, () => {
  console.log(`NYT Midi crossword server on http://localhost:${PORT}`);
  console.log(`Default image width: ${IMAGE_WIDTH}px`);
});
