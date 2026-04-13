const express = require('express');
const { chromium } = require('playwright');
const xlsx = require('xlsx');
const multer = require('multer');
const cors = require('cors');
const fs = require('fs').promises;
const path = require('path');
const os = require('os');
const { google } = require('googleapis');

const app = express();
const PORT = 3001;

// Default output folder is user's Downloads
const DEFAULT_OUTPUT_FOLDER = path.join(os.homedir(), 'Downloads');

// Track active screenshot processes
const activeProcesses = new Map();

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static('public'));

// Configure multer for file uploads
const upload = multer({ dest: 'uploads/' });

// Ensure directories exist
async function ensureDirectories() {
  const dirs = ['uploads', '-Screenshots', 'public'];
  for (const dir of dirs) {
    try {
      await fs.mkdir(dir, { recursive: true });
    } catch (err) {
      console.error(`Error creating directory ${dir}:`, err);
    }
  }
}

// Extract URLs from spreadsheet data
function extractUrls(data) {
  const urls = [];

  // Look for a "Website" column first
  const headers = data[0];
  const websiteColIndex = headers.findIndex(header =>
    header && header.toString().toLowerCase().includes('website')
  );

  if (websiteColIndex !== -1) {
    // Found "Website" column - extract from that column
    for (let i = 1; i < data.length; i++) {
      const cell = data[i][websiteColIndex];
      if (cell && isValidUrl(cell.toString())) {
        urls.push(cell.toString().trim());
      }
    }
  } else {
    // No "Website" column - scan all cells for URLs
    for (let i = 0; i < data.length; i++) {
      for (let j = 0; j < data[i].length; j++) {
        const cell = data[i][j];
        if (cell && isValidUrl(cell.toString())) {
          urls.push(cell.toString().trim());
        }
      }
    }
  }

  // Remove duplicates
  return [...new Set(urls)];
}

// Check if a string is a valid URL
function isValidUrl(string) {
  try {
    const url = new URL(string);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch (_) {
    return false;
  }
}

// Sanitize URL for filename
function sanitizeFilename(url) {
  return url
    .replace(/^https?:\/\//, '')
    .replace(/[^a-z0-9]/gi, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .substring(0, 100); // Limit length
}

// Update sub-step progress for the current URL
// basePercent is the start % for this screenshot type (0 for desktop, 50 for mobile)
function updateStep(processId, status, subProgress) {
  const processInfo = activeProcesses.get(processId);
  if (processInfo) {
    processInfo.status = status;
    processInfo.subProgress = subProgress;
  }
}

// Wait for all images on the page to finish loading (5s max per image)
async function waitForImages(page) {
  await page.evaluate(async () => {
    const imgs = Array.from(document.querySelectorAll('img'));
    await Promise.all(imgs.map(img => {
      if (img.complete) return;
      return new Promise((resolve) => {
        img.addEventListener('load', resolve);
        img.addEventListener('error', resolve);
        setTimeout(resolve, 5000);
      });
    }));
  });
}

// Dismiss cookie banners, popups, modals, and overlays
async function dismissPopups(page) {
  // Step 1: Try clicking common "Accept" / "Close" buttons
  const buttonSelectors = [
    // Cookie consent buttons
    '[id*="cookie"] button', '[class*="cookie"] button',
    '[id*="consent"] button', '[class*="consent"] button',
    '[id*="gdpr"] button', '[class*="gdpr"] button',
    'button[id*="accept"]', 'button[class*="accept"]',
    'a[id*="accept"]', 'a[class*="accept"]',
    'button[id*="agree"]', 'button[class*="agree"]',
    '[data-testid*="cookie"] button', '[data-testid*="accept"]',
    // Common cookie consent frameworks
    '#onetrust-accept-btn-handler',
    '.onetrust-close-btn-handler',
    '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll',
    '#CybotCookiebotDialogBodyButtonAccept',
    '.cc-btn.cc-dismiss',
    '.cc-btn.cc-allow',
    '[data-cookiefirst-action="accept"]',
    '#didomi-notice-agree-button',
    '.evidon-banner-acceptbutton',
    // Generic close/dismiss buttons on modals
    '[class*="modal"] [class*="close"]',
    '[class*="modal"] button[aria-label="Close"]',
    '[class*="popup"] [class*="close"]',
    '[class*="popup"] button[aria-label="Close"]',
    '[class*="overlay"] [class*="close"]',
    '[class*="banner"] [class*="close"]',
    '[class*="banner"] [class*="dismiss"]',
    'button[aria-label="Close"]',
    'button[aria-label="Dismiss"]',
    '[class*="newsletter"] [class*="close"]',
    '[class*="signup"] [class*="close"]',
    '[class*="promo"] [class*="close"]',
  ];

  for (const selector of buttonSelectors) {
    try {
      const btn = await page.$(selector);
      if (btn && await btn.isVisible()) {
        await btn.click();
        await page.waitForTimeout(300);
      }
    } catch (_) {
      // Ignore — button may not exist or be clickable
    }
  }

  // Step 2: Force-hide any remaining overlays, modals, sticky banners via CSS
  await page.evaluate(() => {
    const style = document.createElement('style');
    style.textContent = `
      /* Cookie consent overlays */
      [id*="cookie-banner"], [class*="cookie-banner"],
      [id*="cookie-consent"], [class*="cookie-consent"],
      [id*="cookie-notice"], [class*="cookie-notice"],
      [id*="cookie-popup"], [class*="cookie-popup"],
      [id*="cookieBanner"], [class*="cookieBanner"],
      [id*="gdpr"], [class*="gdpr-banner"],
      #onetrust-banner-sdk, #onetrust-consent-sdk,
      #CybotCookiebotDialog, .cc-window,
      #didomi-host, .evidon-barrier,
      [data-cookiefirst-widget],

      /* Generic modals and popups */
      [class*="modal-overlay"], [class*="modal-backdrop"],
      [class*="popup-overlay"], [class*="overlay-background"],

      /* Newsletter / signup / promo popups */
      [class*="newsletter-popup"], [class*="newsletter-modal"],
      [class*="signup-popup"], [class*="signup-modal"],
      [class*="promo-popup"], [class*="promo-modal"],
      [id*="newsletter-popup"], [id*="signup-modal"],
      [id*="promo-popup"],

      /* Interstitials */
      [class*="interstitial"], [id*="interstitial"]
      {
        display: none !important;
        visibility: hidden !important;
        opacity: 0 !important;
        pointer-events: none !important;
      }

      /* Re-enable scrolling in case an overlay locked it */
      html, body {
        overflow: auto !important;
        position: static !important;
      }
    `;
    document.head.appendChild(style);
  });

  // Brief wait for DOM to update after dismissals
  await page.waitForTimeout(500);
}

// Load page once and capture both desktop + mobile screenshots by resizing
async function captureUrl(context, url, outputFolder, processId, colorScheme) {
  const page = await context.newPage();
  let desktopResult = { success: false, filename: null, url, error: null };
  let mobileResult = { success: false, filename: null, url, error: null };

  try {
    // Check if process was cancelled
    if (activeProcesses.get(processId)?.cancelled) {
      throw new Error('Process cancelled by user');
    }

    // Force consistent color scheme
    await page.emulateMedia({ colorScheme: colorScheme || 'light' });

    // --- LOAD PAGE AT DESKTOP WIDTH (only once) ---
    updateStep(processId, 'Desktop (1440px): Setting up viewport...', 0);
    await page.setViewportSize({ width: 1440, height: 1080 });

    updateStep(processId, 'Desktop (1440px): Loading page...', 5);

    // Try networkidle first; fall back to domcontentloaded for ad-heavy sites
    try {
      await page.goto(url, { waitUntil: 'networkidle', timeout: 15000 });
    } catch (e) {
      if (e.message.includes('Timeout')) {
        console.log(`networkidle timed out for ${url}, falling back to domcontentloaded`);
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.waitForTimeout(3000);
      } else {
        throw e;
      }
    }

    updateStep(processId, 'Desktop (1440px): Waiting for render...', 15);
    await page.waitForTimeout(1000);

    // Dismiss cookie banners, popups, modals, and overlays
    updateStep(processId, 'Desktop (1440px): Dismissing popups...', 18);
    await dismissPopups(page);

    updateStep(processId, 'Desktop (1440px): Scrolling for lazy content...', 22);
    await autoScroll(page);

    updateStep(processId, 'Desktop (1440px): Loading images...', 30);

    // Wait for all images to finish loading (no fixed wait — just wait on actual images)
    await waitForImages(page);

    updateStep(processId, 'Desktop (1440px): Finalizing...', 40);
    await page.waitForTimeout(500);

    updateStep(processId, 'Desktop (1440px): Capturing screenshot...', 45);
    const desktopFilename = `${sanitizeFilename(url)}-desktop.png`;
    await page.screenshot({ path: path.join(outputFolder, desktopFilename), fullPage: true });
    updateStep(processId, 'Desktop (1440px): Done!', 50);
    console.log(`Screenshot saved: ${desktopFilename}`);
    desktopResult = { success: true, filename: desktopFilename, url };

    // --- RESIZE TO MOBILE AND CAPTURE (same page, no reload) ---
    if (activeProcesses.get(processId)?.cancelled) {
      throw new Error('Process cancelled by user');
    }

    updateStep(processId, 'Mobile (430px): Resizing viewport...', 55);
    await page.setViewportSize({ width: 430, height: 1080 });

    // Brief wait for CSS reflow — content is already loaded, just needs layout shift
    updateStep(processId, 'Mobile (430px): Waiting for reflow...', 65);
    await page.waitForTimeout(1000);

    // Quick scroll in case mobile layout reveals new lazy images
    updateStep(processId, 'Mobile (430px): Checking for mobile content...', 75);
    await autoScroll(page);
    await waitForImages(page);

    updateStep(processId, 'Mobile (430px): Capturing screenshot...', 90);
    const mobileFilename = `${sanitizeFilename(url)}-mobile.png`;
    await page.screenshot({ path: path.join(outputFolder, mobileFilename), fullPage: true });
    updateStep(processId, 'Mobile (430px): Done!', 100);
    console.log(`Screenshot saved: ${mobileFilename}`);
    mobileResult = { success: true, filename: mobileFilename, url };

  } catch (error) {
    console.error(`Error capturing screenshots for ${url}:`, error.message);
    if (!desktopResult.success) desktopResult.error = error.message;
    if (!mobileResult.success) mobileResult.error = error.message;
  } finally {
    await page.close();
  }

  return { url, desktop: desktopResult, mobile: mobileResult };
}

// Auto-scroll function to trigger lazy loading (fast: 500px steps, 50ms interval)
async function autoScroll(page) {
  await page.evaluate(async () => {
    await new Promise((resolve) => {
      let totalHeight = 0;
      const distance = 500;
      const timer = setInterval(() => {
        const scrollHeight = document.body.scrollHeight;
        window.scrollBy(0, distance);
        totalHeight += distance;

        if (totalHeight >= scrollHeight) {
          clearInterval(timer);
          // Scroll back to top
          window.scrollTo(0, 0);
          resolve();
        }
      }, 50);
    });
  });
}

// Process URLs and take screenshots
async function processUrls(urls, outputFolder, processId, colorScheme) {
  const results = [];
  // Use the real installed Chrome — normal fingerprint, no bot flags
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: [
      '--disable-blink-features=AutomationControlled',
      '--disable-features=IsolateOrigins,site-per-process'
    ]
  });
  // Create a context with 3x device scale for high-quality captures
  const context = await browser.newContext({
    deviceScaleFactor: 3,
    locale: 'en-US',
    timezoneId: 'America/New_York',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
  });

  try {
    // Ensure output folder exists
    await fs.mkdir(outputFolder, { recursive: true });

    for (let i = 0; i < urls.length; i++) {
      // Check if cancelled
      const processInfo = activeProcesses.get(processId);
      if (processInfo?.cancelled) {
        console.log('Process cancelled by user');
        break;
      }

      const url = urls[i];
      console.log(`Processing ${i + 1}/${urls.length}: ${url}`);

      // Update progress
      if (processInfo) {
        processInfo.current = i;
        processInfo.total = urls.length;
        processInfo.currentUrl = url;
        processInfo.status = `Capturing screenshots...`;
      }

      // Load page once, capture both desktop and mobile
      const result = await captureUrl(context, url, outputFolder, processId, colorScheme);

      if (processInfo) {
        processInfo.current = i + 1;
      }

      results.push(result);
    }
  } finally {
    await context.close();
    await browser.close();
  }

  return results;
}

// Mark process complete and schedule cleanup
function completeProcess(processId, results, error) {
  const processInfo = activeProcesses.get(processId);
  if (processInfo) {
    if (error) {
      processInfo.error = error;
    } else {
      processInfo.results = results;
    }
    processInfo.completed = true;
    // Clean up after 30s so client has time to read results
    setTimeout(() => activeProcesses.delete(processId), 30000);
  }
}

// API endpoint for single URL
app.post('/api/single-url', async (req, res) => {
  try {
    const { url, outputFolder, colorScheme } = req.body;
    const finalOutputFolder = outputFolder || DEFAULT_OUTPUT_FOLDER;

    if (!url) {
      return res.status(400).json({ error: 'No URL provided' });
    }

    if (!isValidUrl(url)) {
      return res.status(400).json({ error: 'Invalid URL. Please enter a valid http or https URL.' });
    }

    // Create process ID
    const processId = Date.now().toString();
    activeProcesses.set(processId, {
      current: 0,
      total: 1,
      currentUrl: '',
      cancelled: false
    });

    // Start processing in background
    processUrls([url], finalOutputFolder, processId, colorScheme)
      .then(results => completeProcess(processId, results))
      .catch(error => completeProcess(processId, null, error.message));

    // Return process ID for tracking
    res.json({
      success: true,
      processId: processId,
      urlsToProcess: 1,
      outputFolder: finalOutputFolder
    });

  } catch (error) {
    console.error('Error processing single URL:', error);
    res.status(500).json({ error: error.message });
  }
});

// API endpoint for file upload
app.post('/api/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }

    const { outputFolder, colorScheme } = req.body;
    const finalOutputFolder = outputFolder || DEFAULT_OUTPUT_FOLDER;
    const filePath = req.file.path;

    // Read the file
    const workbook = xlsx.readFile(filePath);
    const sheetName = workbook.SheetNames[0];
    const worksheet = workbook.Sheets[sheetName];
    const data = xlsx.utils.sheet_to_json(worksheet, { header: 1 });

    // Extract URLs
    const urls = extractUrls(data);

    if (urls.length === 0) {
      // Clean up uploaded file
      await fs.unlink(filePath);
      return res.status(400).json({ error: 'No URLs found in the file' });
    }

    // Create process ID
    const processId = Date.now().toString();
    activeProcesses.set(processId, {
      current: 0,
      total: urls.length,
      currentUrl: '',
      cancelled: false
    });

    // Start processing in background
    processUrls(urls, finalOutputFolder, processId, colorScheme)
      .then(results => completeProcess(processId, results))
      .catch(error => completeProcess(processId, null, error.message));

    // Clean up uploaded file
    await fs.unlink(filePath);

    // Return process ID for tracking
    res.json({
      success: true,
      processId: processId,
      urlsToProcess: urls.length,
      outputFolder: finalOutputFolder
    });

  } catch (error) {
    console.error('Error processing upload:', error);
    res.status(500).json({ error: error.message });
  }
});

// API endpoint for Google Sheets URL
app.post('/api/sheets', async (req, res) => {
  try {
    const { sheetUrl, outputFolder, colorScheme } = req.body;
    const finalOutputFolder = outputFolder || DEFAULT_OUTPUT_FOLDER;

    if (!sheetUrl) {
      return res.status(400).json({ error: 'No sheet URL provided' });
    }

    // Extract spreadsheet ID from URL
    const match = sheetUrl.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    if (!match) {
      return res.status(400).json({ error: 'Invalid Google Sheets URL' });
    }

    const spreadsheetId = match[1];

    // Check if credentials file exists
    try {
      await fs.access('credentials.json');
    } catch {
      return res.status(400).json({
        error: 'Google Sheets credentials not configured. Please add credentials.json file or use CSV/Excel upload instead.'
      });
    }

    // Load credentials
    const credentials = JSON.parse(await fs.readFile('credentials.json', 'utf8'));
    const auth = new google.auth.GoogleAuth({
      credentials,
      scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly']
    });

    const sheets = google.sheets({ version: 'v4', auth });

    // Get spreadsheet data
    const response = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: 'A1:ZZ' // Get all data
    });

    const data = response.data.values;

    if (!data || data.length === 0) {
      return res.status(400).json({ error: 'No data found in spreadsheet' });
    }

    // Extract URLs
    const urls = extractUrls(data);

    if (urls.length === 0) {
      return res.status(400).json({ error: 'No URLs found in the spreadsheet' });
    }

    // Create process ID
    const processId = Date.now().toString();
    activeProcesses.set(processId, {
      current: 0,
      total: urls.length,
      currentUrl: '',
      cancelled: false
    });

    // Start processing in background
    processUrls(urls, finalOutputFolder, processId, colorScheme)
      .then(results => completeProcess(processId, results))
      .catch(error => completeProcess(processId, null, error.message));

    // Return process ID for tracking
    res.json({
      success: true,
      processId: processId,
      urlsToProcess: urls.length,
      outputFolder: finalOutputFolder
    });

  } catch (error) {
    console.error('Error processing Google Sheets:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get process status
app.get('/api/process/:id', (req, res) => {
  const processId = req.params.id;
  const processInfo = activeProcesses.get(processId);

  if (!processInfo) {
    return res.status(404).json({ error: 'Process not found' });
  }

  res.json(processInfo);
});

// Cancel process
app.post('/api/cancel/:id', (req, res) => {
  const processId = req.params.id;
  const processInfo = activeProcesses.get(processId);

  if (!processInfo) {
    return res.status(404).json({ error: 'Process not found' });
  }

  processInfo.cancelled = true;

  res.json({ success: true, message: 'Process cancelled' });
});

// Get default output folder
app.get('/api/default-folder', (req, res) => {
  res.json({ folder: DEFAULT_OUTPUT_FOLDER });
});

// Folder picker endpoint — uses macOS native dialog via AppleScript
app.get('/api/pick-folder', async (req, res) => {
  try {
    const { execFile } = require('child_process');
    const script = 'choose folder with prompt "Select Output Folder for Screenshots"';

    execFile('osascript', ['-e', script], (error, stdout) => {
      if (error) {
        // User cancelled or error
        return res.json({ success: false, cancelled: true });
      }

      // osascript returns an alias like "alias Macintosh HD:Users:name:Downloads:"
      // Convert colon-separated HFS path to POSIX path
      const hfsPath = stdout.trim().replace(/^alias /, '');
      const posixParts = hfsPath.split(':').slice(1); // drop volume name
      const posixPath = '/' + posixParts.filter(Boolean).join('/');

      res.json({ success: true, folder: posixPath });
    });
  } catch (error) {
    console.error('Error opening folder picker:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get list of screenshots
app.get('/api/screenshots', async (req, res) => {
  try {
    const files = await fs.readdir('-Screenshots');
    res.json({ files });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Serve screenshots
app.use('/screenshots', express.static('-Screenshots'));

// Start server
ensureDirectories().then(() => {
  app.listen(PORT, () => {
    console.log(`Screenshot Downloader running at http://localhost:${PORT}`);
  });
});
