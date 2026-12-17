# NYT Midi → Crossword Image

Fetches the daily [NYT Midi crossword](https://www.nytimes.com/crosswords/game/midi)
and returns the full puzzle — header, notes, grid, clues, and optional answer key — as
a single monochrome PNG image sized for thermal receipt printers.

Designed for Bluetooth-only thermal printers that print through a mobile app
(Phomemo, PeriPage, Munbyn, Fun Print, etc.) and Apple Shortcuts / Siri.

---

## Prerequisites

- **Node.js 20+** (uses built-in `fetch` and RegExp `v` flag) **or Docker**
- A device on your local network (or VPN/Tailscale) to run the server
- *(For iOS + Bluetooth printing)* Apple **Shortcuts** app and your thermal printer's companion app

---

## Installation & Setup

### Option 1: Run with Node.js

1. Install dependencies:

   ```sh
   npm install
   ```

2. Start the server:

   ```sh
   npm start
   ```

   By default, the server listens on port `6434` and renders images at `576`px wide:

   ```
   NYT Midi crossword server on http://localhost:6434
   Default image width: 576px
   ```

3. *(Optional)* Set a different port or default width (for example, `384`px for a 58mm printer):

   **macOS / Linux:**
   ```sh
   IMAGE_WIDTH=384 PORT=6434 npm start
   ```

   **Windows PowerShell:**
   ```powershell
   $env:IMAGE_WIDTH="384"; $env:PORT="6434"; npm start
   ```

### Option 2: Run with Docker

1. Build and start the container in the background:

   ```sh
   docker compose up -d --build
   ```

2. Edit [docker-compose.yml](docker-compose.yml) if you want to change `IMAGE_WIDTH` (e.g., `384` for 58mm paper) or the exposed port.

3. Check logs or stop the server:

   ```sh
   docker compose logs -f
   docker compose down
   ```

### Verify it works

Open a browser on the same machine and visit:

- `http://localhost:6434/crossword.png` — today's full crossword PNG
- `http://localhost:6434/crossword.png?date=2026-07-16&answers=1` — specific date with answer key

---

## Usage & Endpoints

| Endpoint | Description |
| --- | --- |
| `GET /crossword.png` | Full crossword PNG (header, notes, grid, clues) for today's puzzle |
| `GET /print` | Alias for `/crossword.png` (keeps existing demo links working) |
| `GET /grid.png` | Rendered crossword grid image only |
| `GET /preview` | Plain-text preview of the puzzle and clues |
| `GET /` | Plain-text list of available endpoints |

### Query Parameters

You can combine any of these on `/crossword.png` or `/print`:

| Parameter | Example | Description |
| --- | --- | --- |
| `date` | `?date=2026-07-16` | Fetch a specific date (`YYYY-MM-DD`). Defaults to today's puzzle. |
| `answers` | `?answers=1` | Append the answer key (`1A`, `1D`, …) at the bottom of the image. |
| `width` | `?width=384` | Output width in pixels (clamped to `240`–`1200`; overrides `IMAGE_WIDTH`). Also supported on `/grid.png`. |

### Choosing the right `width` for your thermal printer

Rendering at your printer's exact dot width avoids blurry downscaling in the printer app:

- **58mm Bluetooth thermal printers** (most pocket printers): use `384` (`?width=384` or `IMAGE_WIDTH=384`)
- **80mm thermal printers**: use `576` (the default)

---

## Configuration (Environment Variables)

| Variable | Default | Description |
| --- | --- | --- |
| `IMAGE_WIDTH` | `576` | Default PNG width in pixels when `?width=` is not specified |
| `PORT` | `6434` | HTTP port the server listens on |

---

## Setup with Siri (iOS Shortcuts)

To trigger this from your iPhone, your phone needs to reach the computer running the server:
- **Same Wi-Fi network:** Find your server's local IP (e.g., `192.168.1.50`) and use `http://192.168.1.50:6434/crossword.png` (don't use `localhost` on your iPhone, as `localhost` refers to the phone itself). Make sure your computer's firewall allows incoming TCP traffic on port `6434`.
- **Away from home:** Put the server behind Tailscale or your preferred private VPN/reverse proxy and use that hostname/IP.

### Shortcut A: Share directly to your Bluetooth printer app (Recommended)

1. Open the **Shortcuts** app on your iPhone and tap **+** to create a new shortcut.
2. Rename the shortcut to the phrase you want to say to Siri — for example, **`Print the midi`**.
3. Add action **Get Contents of URL**:
   - Set **URL** to `http://<your-server-ip>:6434/crossword.png`
   - *(If using a 58mm printer)* Set **URL** to `http://<your-server-ip>:6434/crossword.png?width=384`
   - *(Optional)* Add `&answers=1` if you want answers included.
4. Add action **Share** (the input automatically connects to the image from **Get Contents of URL**).
5. Run it once manually or say **"Hey Siri, print the midi"**, then pick your Bluetooth thermal printer app from the iOS Share Sheet.

> **Tip:** If your printer app doesn't appear in the Share Sheet, replace step 4 with **Save to Photo Album** (to `Recents`) followed by **Open App** (selecting your printer app) so you can immediately pick the latest photo and print.

### Shortcut B: Open in Safari (like a direct link)

If you just want a link that displays the crossword image on screen:

1. Create a shortcut named **`Show the midi`** (or any Siri phrase).
2. Add action **Open URLs** with `http://<your-server-ip>:6434/crossword.png` (or `/print`).
3. Say **"Hey Siri, show the midi"** to open the image in Safari, where you can view, save, or share it.

---

## Troubleshooting

- **Siri says it can't connect / timed out:**
  - Verify your iPhone is on the same Wi-Fi network as the server.
  - Use your computer's LAN IP (not `localhost` or `127.0.0.1`).
  - Allow port `6434` through your computer's firewall (e.g., Windows Defender Firewall inbound rule for TCP `6434`).
  - Test `http://<your-server-ip>:6434/` in iPhone Safari first; you should see the plain-text endpoint list.
- **Text looks slightly soft when printed:**
  - Set `width` to match your printer's native dot width (`?width=384` for 58mm printers, `576` for 80mm).
- **`Error: date must be YYYY-MM-DD` or `width must be a positive integer`:**
  - Check your query string formatting (`?date=2026-07-16&width=384`).

---

## Project Layout & How It Works

```
src/
  app.js              HTTP server and request validation
  fetchMidi.js        Fetches puzzle JSON and overlay art from NYT's v6 API
  parseNYT.js         Parses puzzle cells, clues, notes, and overlay URL
  formatPuzzle.js     Sanitizes emoji/accented text and wraps clue lines
  font5x9.js          Monochrome 5x9 ASCII bitmap font
  renderGrid.js       Renders the crossword grid + overlays as a PNG
  renderCrossword.js  Composes header, notes, grid, clues, and answers into one PNG
reference/
  sampleMidi.json     Captured API payload for offline testing
```

- [src/fetchMidi.js](src/fetchMidi.js) — grabs `midi.json` from NYT's v6 puzzle API using `x-games-auth-bypass: true` (no login or cookies required).
- [src/parseNYT.js](src/parseNYT.js) — flattens the puzzle JSON into grid cells, clues, and notes.
- [src/renderGrid.js](src/renderGrid.js) — renders the grid (shaded squares, circles, labels, and themed overlay art) via `pngjs`.
- [src/renderCrossword.js](src/renderCrossword.js) — renders the complete crossword image using [src/font5x9.js](src/font5x9.js) and [src/formatPuzzle.js](src/formatPuzzle.js).
- [src/app.js](src/app.js) — serves the PNGs and text preview over HTTP.

Shoutout to @anyu and their `nyt-mini-bot` (https://github.com/anyu/nyt-mini-bot).
