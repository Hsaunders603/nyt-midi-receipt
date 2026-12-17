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
- *(For iOS + Bluetooth printing)* **Nuviu** (recommended Web BLE browser on iOS) for direct BLE printing from the GitHub Pages **Send to Printer** button, **or** Apple **Shortcuts** app + your printer's companion app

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

   By default, the server listens on port `6434` and renders images at `384`px wide (sized for 51mm / 58mm thermal printers with a 48mm printhead at 203 DPI):

   ```
   NYT Midi crossword server on http://localhost:6434
   Default image width: 384px
   ```

3. *(Optional)* Set a different port or default width (for example, `576`px for an 80mm or 300 DPI printer):

   **macOS / Linux:**
   ```sh
   IMAGE_WIDTH=576 PORT=6434 npm start
   ```

   **Windows PowerShell:**
   ```powershell
   $env:IMAGE_WIDTH="576"; $env:PORT="6434"; npm start
   ```

### Option 2: Run with Docker

1. Build and start the container in the background:

   ```sh
   docker compose up -d --build
   ```

2. Edit [docker-compose.yml](docker-compose.yml) if you want to change `IMAGE_WIDTH` (e.g., `576` for 80mm paper or 300 DPI printers) or the exposed port.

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
| `width` | `?width=576` | Output width in pixels (clamped to `240`–`1200`; overrides `IMAGE_WIDTH`). Also supported on `/grid.png` and `/preview`. |

### Choosing the right `width` for your thermal printer

Rendering at your printer's exact dot width avoids blurry downscaling in the printer app:

- **51mm / 58mm Bluetooth thermal printers (203 DPI, 48mm printhead)**: use `384` (the default)
- **80mm thermal printers (or 300 DPI 51mm/58mm printers)**: use `576` (`?width=576` or `IMAGE_WIDTH=576`)

---

## Configuration (Environment Variables)

| Variable | Default | Description |
| --- | --- | --- |
| `IMAGE_WIDTH` | `384` | Default PNG width in pixels when `?width=` is not specified |
| `PORT` | `6434` | HTTP port the server listens on |

---

## Remote Hosting with GitHub Pages (No Server Required)

The workflow in [.github/workflows/pages.yml](.github/workflows/pages.yml) builds static `384`px PNGs once every morning (`10:10 UTC` — `5:10 AM EST` / `6:10 AM EDT`) and publishes them to the `gh-pages` branch so you can fetch today's puzzle or archived dates from anywhere on your phone.

### 1. Enable GitHub Pages (one-time setup)

1. Push this repo to GitHub (must be a public repo on the free GitHub plan).
2. In your GitHub repo, go to **Actions → Deploy Crossword to GitHub Pages → Run workflow** to publish the initial `gh-pages` branch.
3. Go to **Settings → Pages → Build and deployment**:
   - **Source:** `Deploy from a branch`
   - **Branch:** `gh-pages` / `/ (root)`
4. Your site will be live at `https://hsaunders603.github.io/nyt-midi-receipt/` (replace with your GitHub username/repo if forked).

### 2. GitHub Pages URLs

- `https://hsaunders603.github.io/nyt-midi-receipt/today.png` — Today's full crossword PNG
- `https://hsaunders603.github.io/nyt-midi-receipt/today-answers.png` — Today's crossword with answers
- `https://hsaunders603.github.io/nyt-midi-receipt/today-grid.png` — Today's grid image only
- `https://hsaunders603.github.io/nyt-midi-receipt/12152026.png` — Archive PNG for a specific date (`MMDDYYYY.png`, e.g. `12152026.png` for Dec 15, 2026)
- `https://hsaunders603.github.io/nyt-midi-receipt/12152026-answers.png` — Archive PNG with answers
- `https://hsaunders603.github.io/nyt-midi-receipt/` — Index page with today's puzzle and archive links

> **Note:** GitHub Pages requires the `.png` extension so responses return `Content-Type: image/png` directly to iOS Shortcuts and Safari. To add an older date on demand, run **Actions → Deploy Crossword to GitHub Pages → Run workflow** and enter `date` as `YYYY-MM-DD`.

### 3. Direct BLE "Send to Printer" Button on iOS with Nuviu / Bluefy (C17 / MXW01)

The GitHub Pages `index.html` includes a **Send to Printer** button (powered by [src/catPrinterWeb.js](src/catPrinterWeb.js)) supporting both the **MXW01 / C17 (`0x22 0x21` + `0xAE03`)** protocol and legacy **`0x51 0x78`** Cat Printers.

Because **iOS Safari** (and iOS Chrome) does not support the Web Bluetooth API (`navigator.bluetooth`), use **Nuviu** (recommended for C17/MXW01) on iPhone/iPad, or Chrome/Edge on Mac, Windows, or Android.

#### One-Time iPhone Setup

1. Install **Nuviu** (Web BLE browser) from the iOS App Store.
2. When you first use Bluetooth in Nuviu, tap **Allow** on the iOS Bluetooth permission prompt (check **iPhone Settings → Privacy & Security → Bluetooth → Nuviu** if needed).
3. Make sure your **C17** is **not** locked by another app:
   - You do **not** need to pair the C17 in **iPhone Settings → Bluetooth**—BLE printers are discovered directly inside Nuviu.
   - If **Fun Print** or **iPrint** was recently open, swipe-close it so it releases the BLE connection to the C17.

#### Printing Today's (or an Archived) Crossword in Nuviu

1. Power on your **C17** mini thermal printer and make sure 51mm/58mm continuous paper is loaded.
2. Open **Nuviu** and navigate to `https://hsaunders603.github.io/nyt-midi-receipt/` (or `?autoprint=1` if Nuviu has already remembered your `MXW01` via `getDevices()`).
3. *(Optional)* Toggle **Include answers** or change **Darkness** (`Light`, `Normal`, `Dark` — `Normal` is the default).
4. Tap **Test Strip** for a fast 2-second test, or tap **Send to Printer** (or **Print** next to any date under **Archive**).
5. In the Bluetooth device picker (with **Filter MXW01** checked), select **`MXW01`** and tap to connect. On subsequent runs, if Nuviu supports `navigator.bluetooth.getDevices()`, it will reconnect to `MXW01` automatically.
6. Keep Nuviu open in the foreground until the progress bar finishes and the status says **Print sent!**.

> **Siri / Apple Shortcuts note:** Apple Shortcuts cannot connect directly to BLE GATT characteristics (`0xAE30` / `0xAE03`) and iOS rejects unsigned `.shortcut` files generated outside Apple's ecosystem. To launch Nuviu by voice or from your Home Screen:
> 1. Open **Shortcuts** → **+** → rename to **`Print the midi`**.
> 2. Add **Open App** and choose **Nuviu** (keep `https://hsaunders603.github.io/nyt-midi-receipt/?autoprint=1` open/bookmarked in Nuviu).
> 3. Turn on your C17, say **"Hey Siri, print the midi"** (or tap the Shortcut icon), and tap **Send to Printer** if Nuviu prompts for the picker.

#### Desktop / Android (Chrome or Edge)

- Open `https://hsaunders603.github.io/nyt-midi-receipt/` in **Chrome** or **Edge** (HTTPS is required for Web Bluetooth) and click **Send to Printer**.

---

## Setup with Siri (iOS Shortcuts)

### Shortcut A: Remote GitHub Pages (Works Anywhere — Recommended)

1. Open the **Shortcuts** app on your iPhone and tap **+** to create a new shortcut.
2. Rename the shortcut to the phrase you want to say to Siri — for example, **`Print the midi`**.
3. Add action **Get Contents of URL**:
   - Set **URL** to `https://hsaunders603.github.io/nyt-midi-receipt/today.png`
   - *(Optional)* Use `today-answers.png` if you want the answer key included.
4. Add action **Share** (the input automatically connects to the image from **Get Contents of URL**).
5. Run it once manually or say **"Hey Siri, print the midi"**, then pick your Bluetooth thermal printer app from the iOS Share Sheet.

> **Tip:** If your printer app doesn't appear in the Share Sheet, replace step 4 with **Save to Photo Album** (to `Recents`) followed by **Open App** (selecting your printer app) so you can immediately pick the latest photo and print.

### Shortcut B: Local / LAN Server

If you are running `npm start` or Docker on your own machine instead of GitHub Pages:
- **Same Wi-Fi network:** Find your server's local IP (e.g., `192.168.1.50`) and use `http://192.168.1.50:6434/crossword.png` (allow TCP port `6434` in your firewall).
- **Away from home:** Put the local server behind Tailscale or your preferred private VPN/reverse proxy.
- Use **Get Contents of URL** → **Share** (or **Open URLs** to view in Safari).

---

## Troubleshooting

- **Nuviu / Bluefy shows `Web Bluetooth is not supported` or won't find the C17:**
  - Confirm you opened `https://hsaunders603.github.io/nyt-midi-receipt/` inside **Nuviu** or **Bluefy** (not Safari or Chrome on iOS).
  - Verify **iPhone Settings → Privacy & Security → Bluetooth → Nuviu** (or **Bluefy**) is enabled.
  - Power-cycle the C17 and force-close **Fun Print** / **iPrint** so another app isn't holding the BLE connection.
  - Make sure you did not manually hold/pair the printer in another device's Bluetooth menu.
- **BLE print stops midway, times out on `0xAA`, or prints blank paper:**
  - Use **Nuviu** instead of Bluefy on iOS (Bluefy can drop `AE03` writes on `MXW01` printers).
  - Keep Nuviu in the foreground while the progress bar is advancing, and keep the phone near the printer.
  - Try **Chunk: `20 B`** or **Write: `withResp`** on the page if your BLE connection drops packets.
- **Print is too light or too dark over BLE:**
  - Switch the **Darkness** dropdown on the page between `Light`, `Normal`, and `Dark` (or adjust `ENERGY_PRESETS` in [src/catPrinterWeb.js](src/catPrinterWeb.js)).
- **Siri says it can't connect / timed out (Local server):**
  - Verify your iPhone is on the same Wi-Fi network as the server.
  - Use your computer's LAN IP (not `localhost` or `127.0.0.1`).
  - Allow port `6434` through your computer's firewall (e.g., Windows Defender Firewall inbound rule for TCP `6434`).
  - Test `http://<your-server-ip>:6434/` in iPhone Safari first; you should see the plain-text endpoint list.
- **Text looks slightly soft when printed:**
  - Set `width` to match your printer's native dot width (`384` is the default for 51mm/58mm 203 DPI printers; use `?width=576` for 80mm or 300 DPI printers).
- **`Error: date must be YYYY-MM-DD` or `width must be a positive integer`:**
  - Check your query string formatting (`?date=2026-07-16&width=384`).

---

## Project Layout & How It Works

```
src/
  app.js              HTTP server and request validation
  buildPages.js       Static PNG + archive generator for GitHub Pages
  catPrinterWeb.js    Browser Web Bluetooth driver for C17 / Cat Printer BLE
  fetchMidi.js        Fetches puzzle JSON and overlay art from NYT's v6 API
  parseNYT.js         Parses puzzle cells, clues, notes, and overlay URL
  formatPuzzle.js     Sanitizes emoji/accented text and wraps clue lines
  font5x9.js          Monochrome 5x9 ASCII bitmap font
  renderGrid.js       Renders the crossword grid + overlays as a PNG
  renderCrossword.js  Composes header, notes, grid, clues, and answers into one PNG
.github/workflows/
  pages.yml           Daily GitHub Actions build & deploy to gh-pages
reference/
  sampleMidi.json     Captured API payload for offline testing
```

- [src/fetchMidi.js](src/fetchMidi.js) — grabs `midi.json` from NYT's v6 puzzle API using `x-games-auth-bypass: true` (no login or cookies required).
- [src/parseNYT.js](src/parseNYT.js) — flattens the puzzle JSON into grid cells, clues, and notes.
- [src/renderGrid.js](src/renderGrid.js) — renders the grid (shaded squares, circles, labels, and themed overlay art) via `pngjs`.
- [src/renderCrossword.js](src/renderCrossword.js) — renders the complete crossword image using [src/font5x9.js](src/font5x9.js) and [src/formatPuzzle.js](src/formatPuzzle.js).
- [src/app.js](src/app.js) — serves the PNGs and text preview over HTTP.

Shoutout to @anyu and their `nyt-mini-bot` (https://github.com/anyu/nyt-mini-bot).
