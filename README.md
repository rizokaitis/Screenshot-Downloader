# Screenshot Downloader

A local web app that captures high-quality, full-page desktop (1440px) and mobile (430px) screenshots of any website. Built with Node.js and Playwright.

![Node.js](https://img.shields.io/badge/Node.js-18%2B-green) ![Playwright](https://img.shields.io/badge/Playwright-Chromium-blue) ![License](https://img.shields.io/badge/License-ISC-yellow)

## Features

- **Three input methods** -- Single URL, CSV/Excel upload, or Google Sheets link
- **Desktop + Mobile** -- Captures both 1440px and 430px screenshots per URL
- **3x resolution** -- High-quality captures at 3x device scale factor
- **Anti-bot detection** -- Uses your installed Chrome via Playwright with stealth settings to bypass CAPTCHAs and verification walls
- **Smart page loading** -- Falls back gracefully on ad-heavy sites that never reach network idle
- **Lazy-load handling** -- Auto-scrolls pages to trigger lazy-loaded content before capture
- **Popup dismissal** -- Automatically closes cookie banners, newsletter popups, promo modals, and GDPR overlays
- **Color scheme matching** -- Detects your system light/dark preference and applies it to screenshots
- **Real-time progress** -- Granular sub-step progress bar with status updates
- **Cancellable** -- Cancel any in-progress capture
- **Custom output folder** -- Choose where screenshots are saved (defaults to Downloads)

## Quick Start

### Prerequisites

- [Node.js](https://nodejs.org/) 18 or later
- Google Chrome installed on your machine

### Install & Run

```bash
# Clone the repo
git clone https://github.com/rizokaitis/Screenshot-Downloader.git
cd Screenshot-Downloader

# Install dependencies
npm install

# Install the Playwright Chromium browser
npx playwright install chromium

# Start the app
npm start
```

Open **http://localhost:3001** in your browser.

## Usage

### Single URL

1. (Optional) Click **Browse** to choose an output folder, or leave it as your Downloads folder
2. Paste a URL into the input field
3. Click **Capture**
4. Desktop and mobile screenshots are saved to your chosen folder

### CSV / Excel Upload

1. Prepare a spreadsheet with URLs (the app looks for a column named "Website", or scans all cells for URLs)
2. Click **Upload Spreadsheet** and select your `.csv`, `.xlsx`, or `.xls` file
3. The app processes each URL and saves paired desktop + mobile screenshots

### Google Sheets

1. Paste your Google Sheets URL
2. Click **Process Sheet**
3. Screenshots are captured and saved

> **Note:** Google Sheets requires API credentials. See [Google Sheets Setup](#google-sheets-setup-optional) below.

## How It Works

1. **Launches your real Chrome** via Playwright (`channel: 'chrome'`) -- sites see a normal browser fingerprint, not a bot
2. **Loads the page** at desktop width (1440px), waiting for network idle (with a fallback for ad-heavy sites)
3. **Dismisses popups** -- clicks common "Accept Cookies" buttons and injects CSS to hide remaining overlays
4. **Scrolls the full page** to trigger lazy-loaded images and content
5. **Waits for all images** to finish loading
6. **Captures the desktop screenshot** at full page height
7. **Resizes to mobile** (430px) on the same page -- no second page load, so verification tokens and cookies persist
8. **Captures the mobile screenshot**

## File Naming

Screenshots are saved as:
```
{sanitized-url}-desktop.png
{sanitized-url}-mobile.png
```

Example:
```
www-example-com-desktop.png
www-example-com-mobile.png
```

## Google Sheets Setup (Optional)

If you want to pull URLs directly from Google Sheets:

1. Go to [Google Cloud Console](https://console.cloud.google.com/)
2. Create a new project (or select an existing one)
3. Enable the **Google Sheets API**
4. Create a **Service Account** and download the credentials JSON
5. Save it as `credentials.json` in the project root
6. Share your Google Sheet with the service account email

The app works without this -- CSV/Excel upload and single URL capture don't need any credentials.

## Project Structure

```
Screenshot-Downloader/
├── server.js              # Express server, Playwright screenshot logic, API endpoints
├── package.json           # Dependencies and scripts
├── public/
│   ├── index.html         # Frontend HTML
│   ├── style.css          # Dark-themed UI (Inter font, glassmorphism)
│   └── app.js             # Frontend JavaScript (progress polling, input handling)
├── sample.csv             # Example CSV with URLs
├── uploads/               # Temporary upload folder (auto-created)
└── README.md
```

## Tech Stack

| Layer | Technology |
|-------|-----------|
| **Server** | Node.js, Express |
| **Screenshot Engine** | Playwright (Chromium via installed Chrome) |
| **File Processing** | xlsx |
| **Google Sheets** | googleapis |
| **Frontend** | Vanilla HTML, CSS, JavaScript |
| **Folder Picker** | macOS native dialog (AppleScript) |

## API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/single-url` | Capture screenshots of a single URL |
| `POST` | `/api/upload` | Upload a CSV/Excel file of URLs |
| `POST` | `/api/sheets` | Process a Google Sheets URL |
| `GET` | `/api/process/:id` | Poll process status and progress |
| `POST` | `/api/cancel/:id` | Cancel an in-progress capture |
| `GET` | `/api/default-folder` | Get the default output folder path |
| `GET` | `/api/pick-folder` | Open native folder picker dialog |

## Troubleshooting

**Screenshots show a verification/CAPTCHA page**
- The app uses your installed Chrome with stealth settings, which handles most sites. Some sites with aggressive bot detection (e.g., Cloudflare Enterprise) may still block headless browsers.

**Timeout errors on certain sites**
- Ad-heavy sites may never reach network idle. The app automatically falls back to `domcontentloaded` and adds extra render time. If a site still times out, it may be blocking automated access entirely.

**Google Sheets not working**
- Ensure `credentials.json` is in the project root
- Verify the Google Sheets API is enabled in your Cloud project
- Make sure the spreadsheet is shared with the service account email

**Playwright install fails**
- Make sure you have Chrome installed on your machine
- Try: `npx playwright install chromium --with-deps`

## License

ISC
