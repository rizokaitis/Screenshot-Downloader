const express = require('express');
const { chromium } = require('playwright');
const xlsx = require('xlsx');
const multer = require('multer');
const cors = require('cors');
const fs = require('fs').promises;
const path = require('path');
const os = require('os');
const archiver = require('archiver');
const { google } = require('googleapis');

const app = express();
const PORT = process.env.PORT || 3001;

// Temp directory for screenshot output
const TEMP_DIR = path.join(os.tmpdir(), 'screenshot-downloader');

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
  const dirs = ['uploads', TEMP_DIR];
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
    for (let i = 1; i < data.length; i++) {
      const cell = data[i][websiteColIndex];
      if (cell && isValidUrl(cell.toString())) {
        urls.push(cell.toString().trim());
      }
    }
  } else {
    for (let i = 0; i < data.length; i++) {
      for (let j = 0; j < data[i].length; j++) {
        const cell = data[i][j];
        if (cell && isValidUrl(cell.toString())) {
          urls.push(cell.toString().trim());
        }
      }
    }
  }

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
    .substring(0, 100);
}

// Update sub-step progress for the current URL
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

// Detect if the page is a Cloudflare or bot-verification challenge
async function isVerificationPage(page) {
  return await page.evaluate(() => {
    const body = document.body ? document.body.innerText.toLowerCase() : '';
    const title = document.title.toLowerCase();
    // Cloudflare challenge indicators
    if (title.includes('just a moment') || title.includes('attention required')) return true;
    if (body.includes('verify you are human') || body.includes('verify you are not a robot')) return true;
    if (body.includes('performing security verification')) return true;
    if (body.includes('checking your browser')) return true;
    if (body.includes('verification successful')) return true; // Cloudflare post-verify waiting state
    if (body.includes('enable javascript and cookies to continue')) return true;
    if (document.querySelector('#challenge-running, #challenge-form, .cf-turnstile')) return true;
    if (document.querySelector('[id*="captcha"], [class*="captcha"]')) return true;
    // Detect Cloudflare challenge page by its minimal DOM structure
    if (document.querySelector('.main-wrapper .h2 #challenge-error-text')) return true;
    return false;
  });
}

// Wait for Cloudflare auto-verification to pass and page to redirect (up to maxWait ms)
async function waitForVerification(page, maxWait = 20000) {
  const start = Date.now();
  while (Date.now() - start < maxWait) {
    const blocked = await isVerificationPage(page);
    if (!blocked) return true; // verification passed and real page loaded
    await page.waitForTimeout(1000);
  }
  return false; // still blocked after waiting
}

// Dismiss cookie banners, popups, modals, and overlays
async function dismissPopups(page) {
  const buttonSelectors = [
    '[id*="cookie"] button', '[class*="cookie"] button',
    '[id*="consent"] button', '[class*="consent"] button',
    '[id*="gdpr"] button', '[class*="gdpr"] button',
    'button[id*="accept"]', 'button[class*="accept"]',
    'a[id*="accept"]', 'a[class*="accept"]',
    'button[id*="agree"]', 'button[class*="agree"]',
    '[data-testid*="cookie"] button', '[data-testid*="accept"]',
    '#onetrust-accept-btn-handler',
    '.onetrust-close-btn-handler',
    '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll',
    '#CybotCookiebotDialogBodyButtonAccept',
    '.cc-btn.cc-dismiss',
    '.cc-btn.cc-allow',
    '[data-cookiefirst-action="accept"]',
    '#didomi-notice-agree-button',
    '.evidon-banner-acceptbutton',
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
    // GitHub signup modal
    '[data-testid="dialog-close-button"]',
    '.Overlay-closeButton',
    '[aria-label="Close dialog"]',
    // OpenAI cookie consent
    '#cookieConsentTitle',
  ];

  for (const selector of buttonSelectors) {
    try {
      const btn = await page.$(selector);
      if (btn && await btn.isVisible()) {
        await btn.click();
        await page.waitForTimeout(300);
      }
    } catch (_) {}
  }

  // Step 2: Click buttons by their visible text (catches custom-styled cookie banners)
  await page.evaluate(() => {
    const acceptTexts = [
      'accept all', 'accept cookies', 'accept', 'allow all', 'allow cookies',
      'agree', 'i agree', 'ok', 'okay', 'got it', 'i understand',
      'consent', 'dismiss', 'reject all', 'decline all',
      'decline', 'no thanks', 'not now', 'maybe later',
      'manage preferences', 'cookie preferences'
    ];
    const allButtons = document.querySelectorAll('button, a[role="button"], [role="button"]');
    for (const btn of allButtons) {
      const text = (btn.textContent || '').trim().toLowerCase();
      if (text.length < 50 && acceptTexts.some(t => text === t || text.includes(t))) {
        btn.click();
        break;
      }
    }
  });

  await page.waitForTimeout(500);

  // Step 3: CSS to force-hide known overlay patterns + ads
  await page.evaluate(() => {
    const style = document.createElement('style');
    style.textContent = `
      [id*="cookie-banner"], [class*="cookie-banner"],
      [id*="cookie-consent"], [class*="cookie-consent"],
      [id*="cookie-notice"], [class*="cookie-notice"],
      [id*="cookie-popup"], [class*="cookie-popup"],
      [id*="cookieBanner"], [class*="cookieBanner"],
      [id*="gdpr"], [class*="gdpr-banner"],
      [class*="consent-banner"], [id*="consent-banner"],
      [class*="cookie-wall"], [id*="cookie-wall"],
      [class*="privacy-banner"], [id*="privacy-banner"],
      #onetrust-banner-sdk, #onetrust-consent-sdk,
      #CybotCookiebotDialog, .cc-window,
      #didomi-host, .evidon-barrier,
      [data-cookiefirst-widget],
      [class*="modal-overlay"], [class*="modal-backdrop"],
      [class*="popup-overlay"], [class*="overlay-background"],
      [class*="newsletter-popup"], [class*="newsletter-modal"],
      [class*="signup-popup"], [class*="signup-modal"],
      [class*="promo-popup"], [class*="promo-modal"],
      [id*="newsletter-popup"], [id*="signup-modal"],
      [id*="promo-popup"],
      [class*="interstitial"], [id*="interstitial"],

      /* Ads */
      iframe[id*="google_ads"], iframe[id*="aswift"],
      iframe[src*="doubleclick"], iframe[src*="googlesyndication"],
      ins.adsbygoogle,
      [id*="google_ads"], [id*="GoogleActiveViewElement"],
      [class*="ad-banner"], [class*="ad-container"], [class*="ad-wrapper"],
      [class*="ad-slot"], [class*="ad-unit"], [class*="ad-block"],
      [id*="ad-banner"], [id*="ad-container"], [id*="ad-wrapper"],
      [data-ad], [data-ad-slot], [data-google-query-id],
      [aria-label="advertisement"], [aria-label="Advertisement"],
      .ad, .ads, .advert, .advertisement,
      #ad, #ads, #advert,
      [class^="ad-"], [class$="-ad"], [class$="-ads"],
      [id^="ad-"], [id$="-ad"], [id$="-ads"],
      .s-sidebarwidget[data-tracker], .js-zone-container,
      #dfp-tsb, #dfp-msb, #dfp-isb, #hireme,
      .everyonelovesstackoverflow
      {
        display: none !important;
        visibility: hidden !important;
        opacity: 0 !important;
        pointer-events: none !important;
      }
      html, body {
        overflow: auto !important;
        position: static !important;
      }
    `;
    document.head.appendChild(style);
  });

  // Step 4: Nuclear option — remove any fixed/sticky overlays with high z-index
  // These are almost always cookie banners, popups, or promo overlays
  await page.evaluate(() => {
    const all = document.querySelectorAll('*');
    for (const el of all) {
      const style = window.getComputedStyle(el);
      const position = style.position;

      // Only target position:fixed — sticky elements are part of page content
      if (position === 'fixed') {
        const tag = el.tagName.toLowerCase();
        const rect = el.getBoundingClientRect();
        // Preserve site navigation (nav bars, headers, toolbars)
        const isNav = tag === 'nav' || tag === 'header' ||
          el.getAttribute('role') === 'navigation';
        const classes = (el.className || '').toString().toLowerCase();
        const id = (el.id || '').toLowerCase();
        const isSiteNav = (classes.includes('nav') || classes.includes('header') ||
          classes.includes('toolbar') || classes.includes('topbar') || classes.includes('menu') ||
          id.includes('nav') || id.includes('header') ||
          id.includes('toolbar') || id.includes('topbar')) &&
          rect.height < 120;

        if (!isNav && !isSiteNav) {
          el.remove();
        }
      }
    }
  });

  await page.waitForTimeout(300);
}

// Helper: navigate to URL with networkidle fallback
async function navigateTo(page, url) {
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
}

// Helper: prepare page for screenshot (dismiss popups, scroll, wait for images)
async function preparePage(page, processId, label, baseProgress) {
  updateStep(processId, `${label}: Dismissing popups...`, baseProgress);
  await dismissPopups(page);

  updateStep(processId, `${label}: Scrolling for lazy content...`, baseProgress + 4);
  await autoScroll(page);

  updateStep(processId, `${label}: Loading images...`, baseProgress + 10);
  await waitForImages(page);

  updateStep(processId, `${label}: Finalizing...`, baseProgress + 18);
  await page.waitForTimeout(500);
}

// Capture both desktop + mobile screenshots for a URL
async function captureUrl(context, url, outputFolder, processId, colorScheme) {
  let desktopResult = { success: false, filename: null, url, error: null };
  let mobileResult = { success: false, filename: null, url, error: null };

  // We keep the desktop page alive so we can fall back to resizing it for mobile
  const desktopPage = await context.newPage();
  try {
    if (activeProcesses.get(processId)?.cancelled) {
      throw new Error('Process cancelled by user');
    }

    await desktopPage.emulateMedia({ colorScheme: colorScheme || 'light' });

    // --- DESKTOP SCREENSHOT ---
    updateStep(processId, 'Desktop (1440px): Setting up viewport...', 0);
    await desktopPage.setViewportSize({ width: 1440, height: 1080 });

    updateStep(processId, 'Desktop (1440px): Loading page...', 5);
    await navigateTo(desktopPage, url);

    updateStep(processId, 'Desktop (1440px): Waiting for render...', 12);
    await desktopPage.waitForTimeout(1000);

    // Check for Cloudflare / bot verification
    if (await isVerificationPage(desktopPage)) {
      updateStep(processId, 'Desktop (1440px): Waiting for verification...', 14);
      const passed = await waitForVerification(desktopPage, 15000);
      if (!passed) {
        throw new Error('Site blocked by Cloudflare verification — cannot capture screenshot');
      }
      // Wait for real page to fully load after Cloudflare redirect
      await desktopPage.waitForTimeout(3000);
    }

    await preparePage(desktopPage, processId, 'Desktop (1440px)', 16);

    updateStep(processId, 'Desktop (1440px): Capturing screenshot...', 40);
    const desktopFilename = `${sanitizeFilename(url)}-desktop.png`;
    await desktopPage.screenshot({ path: path.join(outputFolder, desktopFilename), fullPage: true });
    updateStep(processId, 'Desktop (1440px): Done!', 48);
    console.log(`Screenshot saved: ${desktopFilename}`);
    desktopResult = { success: true, filename: desktopFilename, url };

    // --- MOBILE SCREENSHOT ---
    if (activeProcesses.get(processId)?.cancelled) {
      return { url, desktop: desktopResult, mobile: mobileResult };
    }

    // Strategy: try a fresh page at mobile width first (proper mobile layout).
    // If Cloudflare blocks it, fall back to resizing the desktop page.
    let mobileViaFreshPage = false;

    const mobilePage = await context.newPage();
    try {
      await mobilePage.emulateMedia({ colorScheme: colorScheme || 'light' });

      updateStep(processId, 'Mobile (430px): Setting up viewport...', 50);
      await mobilePage.setViewportSize({ width: 430, height: 932 });

      updateStep(processId, 'Mobile (430px): Loading page...', 55);
      await navigateTo(mobilePage, url);

      updateStep(processId, 'Mobile (430px): Waiting for render...', 62);
      await mobilePage.waitForTimeout(1000);

      // Check for verification
      if (await isVerificationPage(mobilePage)) {
        updateStep(processId, 'Mobile (430px): Waiting for verification...', 64);
        const passed = await waitForVerification(mobilePage, 15000);
        if (!passed) {
          // Fresh page is blocked — we'll fall back to resize approach
          console.log(`Mobile fresh page blocked for ${url}, falling back to viewport resize`);
          throw new Error('FALLBACK_TO_RESIZE');
        }
        await mobilePage.waitForTimeout(2000);
      }

      await preparePage(mobilePage, processId, 'Mobile (430px)', 66);

      updateStep(processId, 'Mobile (430px): Capturing screenshot...', 90);
      const mobileFilename = `${sanitizeFilename(url)}-mobile.png`;
      await mobilePage.screenshot({ path: path.join(outputFolder, mobileFilename), fullPage: true });
      updateStep(processId, 'Mobile (430px): Done!', 100);
      console.log(`Screenshot saved: ${mobileFilename}`);
      mobileResult = { success: true, filename: mobileFilename, url };
      mobileViaFreshPage = true;

    } catch (mobileError) {
      if (mobileError.message !== 'FALLBACK_TO_RESIZE') {
        console.error(`Error capturing mobile (fresh page) for ${url}:`, mobileError.message);
        // Still try the resize fallback
      }
    } finally {
      await mobilePage.close();
    }

    // Fallback: resize the desktop page to mobile width (no new page load = no verification)
    if (!mobileViaFreshPage) {
      try {
        updateStep(processId, 'Mobile (430px): Resizing desktop page...', 70);
        await desktopPage.setViewportSize({ width: 430, height: 932 });

        updateStep(processId, 'Mobile (430px): Waiting for reflow...', 75);
        await desktopPage.waitForTimeout(1500);

        // Re-dismiss popups and scroll for any new mobile-specific content
        await dismissPopups(desktopPage);

        updateStep(processId, 'Mobile (430px): Checking for mobile content...', 80);
        await autoScroll(desktopPage);
        await waitForImages(desktopPage);

        updateStep(processId, 'Mobile (430px): Capturing screenshot...', 90);
        const mobileFilename = `${sanitizeFilename(url)}-mobile.png`;
        await desktopPage.screenshot({ path: path.join(outputFolder, mobileFilename), fullPage: true });
        updateStep(processId, 'Mobile (430px): Done!', 100);
        console.log(`Screenshot saved (via resize fallback): ${mobileFilename}`);
        mobileResult = { success: true, filename: mobileFilename, url };

      } catch (fallbackError) {
        console.error(`Error capturing mobile (resize fallback) for ${url}:`, fallbackError.message);
        mobileResult.error = fallbackError.message;
      }
    }

  } catch (error) {
    console.error(`Error capturing screenshots for ${url}:`, error.message);
    if (!desktopResult.success) desktopResult.error = error.message;
    if (!mobileResult.success) mobileResult.error = error.message;
  } finally {
    await desktopPage.close();
  }

  return { url, desktop: desktopResult, mobile: mobileResult };
}

// Auto-scroll function to trigger lazy loading (capped at ~15,000px to prevent infinite scroll)
async function autoScroll(page) {
  await page.evaluate(async () => {
    await new Promise((resolve) => {
      let totalHeight = 0;
      const distance = 500;
      const maxScroll = 15000; // cap to prevent infinite-scroll pages from growing forever
      const timer = setInterval(() => {
        const scrollHeight = document.body.scrollHeight;
        window.scrollBy(0, distance);
        totalHeight += distance;

        if (totalHeight >= scrollHeight || totalHeight >= maxScroll) {
          clearInterval(timer);
          window.scrollTo(0, 0);
          resolve();
        }
      }, 50);
    });
  });
}

// Detect if real Chrome is installed (for local use — much better at avoiding bot detection)
function detectChrome() {
  const { execSync } = require('child_process');
  try {
    // macOS
    execSync('ls "/Applications/Google Chrome.app"', { stdio: 'ignore' });
    return true;
  } catch (_) {}
  try {
    // Linux
    execSync('which google-chrome || which google-chrome-stable', { stdio: 'ignore' });
    return true;
  } catch (_) {}
  return false;
}

const USE_INSTALLED_CHROME = detectChrome();
console.log(`Using ${USE_INSTALLED_CHROME ? 'installed Chrome' : 'Playwright Chromium'} for captures`);

// Process URLs and take screenshots
async function processUrls(urls, outputFolder, processId, colorScheme) {
  const results = [];
  const launchOptions = {
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-blink-features=AutomationControlled',
      '--disable-features=IsolateOrigins,site-per-process'
    ]
  };
  // Use installed Chrome when available — much less likely to trigger bot detection
  if (USE_INSTALLED_CHROME) {
    launchOptions.channel = 'chrome';
  }
  const browser = await chromium.launch(launchOptions);
  const context = await browser.newContext({
    deviceScaleFactor: 3,
    locale: 'en-US',
    timezoneId: 'America/New_York',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
  });

  try {
    await fs.mkdir(outputFolder, { recursive: true });

    for (let i = 0; i < urls.length; i++) {
      const processInfo = activeProcesses.get(processId);
      if (processInfo?.cancelled) {
        console.log('Process cancelled by user');
        break;
      }

      const url = urls[i];
      console.log(`Processing ${i + 1}/${urls.length}: ${url}`);

      if (processInfo) {
        processInfo.current = i;
        processInfo.total = urls.length;
        processInfo.currentUrl = url;
        processInfo.status = `Capturing screenshots...`;
      }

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
    // Clean up temp files and process info after 10 minutes
    setTimeout(async () => {
      const info = activeProcesses.get(processId);
      if (info && info.outputFolder) {
        try {
          await fs.rm(info.outputFolder, { recursive: true, force: true });
          console.log(`Cleaned up temp folder: ${info.outputFolder}`);
        } catch (_) {}
      }
      activeProcesses.delete(processId);
    }, 10 * 60 * 1000);
  }
}

// Start a capture process (shared logic for all input methods)
function startProcess(urls, processId, colorScheme) {
  const outputFolder = path.join(TEMP_DIR, processId);
  const processInfo = activeProcesses.get(processId);
  if (processInfo) {
    processInfo.outputFolder = outputFolder;
  }

  processUrls(urls, outputFolder, processId, colorScheme)
    .then(results => completeProcess(processId, results))
    .catch(error => completeProcess(processId, null, error.message));
}

// API endpoint for single URL
app.post('/api/single-url', async (req, res) => {
  try {
    const { url, colorScheme } = req.body;

    if (!url) {
      return res.status(400).json({ error: 'No URL provided' });
    }

    if (!isValidUrl(url)) {
      return res.status(400).json({ error: 'Invalid URL. Please enter a valid http or https URL.' });
    }

    const processId = Date.now().toString();
    activeProcesses.set(processId, {
      current: 0,
      total: 1,
      currentUrl: '',
      cancelled: false
    });

    startProcess([url], processId, colorScheme);

    res.json({
      success: true,
      processId: processId,
      urlsToProcess: 1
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

    const { colorScheme } = req.body;
    const filePath = req.file.path;

    const workbook = xlsx.readFile(filePath);
    const sheetName = workbook.SheetNames[0];
    const worksheet = workbook.Sheets[sheetName];
    const data = xlsx.utils.sheet_to_json(worksheet, { header: 1 });

    const urls = extractUrls(data);

    if (urls.length === 0) {
      await fs.unlink(filePath);
      return res.status(400).json({ error: 'No URLs found in the file' });
    }

    const processId = Date.now().toString();
    activeProcesses.set(processId, {
      current: 0,
      total: urls.length,
      currentUrl: '',
      cancelled: false
    });

    startProcess(urls, processId, colorScheme);

    await fs.unlink(filePath);

    res.json({
      success: true,
      processId: processId,
      urlsToProcess: urls.length
    });

  } catch (error) {
    console.error('Error processing upload:', error);
    res.status(500).json({ error: error.message });
  }
});

// API endpoint for Google Sheets URL
app.post('/api/sheets', async (req, res) => {
  try {
    const { sheetUrl, colorScheme } = req.body;

    if (!sheetUrl) {
      return res.status(400).json({ error: 'No sheet URL provided' });
    }

    const match = sheetUrl.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    if (!match) {
      return res.status(400).json({ error: 'Invalid Google Sheets URL' });
    }

    const spreadsheetId = match[1];

    // Try environment variable first (cloud), fall back to file (local)
    let credentials;
    if (process.env.GOOGLE_CREDENTIALS) {
      try {
        credentials = JSON.parse(process.env.GOOGLE_CREDENTIALS);
      } catch (e) {
        return res.status(400).json({
          error: 'GOOGLE_CREDENTIALS env var is set but not valid JSON.'
        });
      }
    } else {
      const credentialsPath = path.join(__dirname, 'credentials.json');
      try {
        await fs.access(credentialsPath);
      } catch {
        return res.status(400).json({
          error: 'Google Sheets credentials not configured. Please use CSV/Excel upload instead.'
        });
      }
      credentials = JSON.parse(await fs.readFile(credentialsPath, 'utf8'));
    }
    const auth = new google.auth.GoogleAuth({
      credentials,
      scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly']
    });

    const sheets = google.sheets({ version: 'v4', auth });

    const response = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: 'A1:ZZ'
    });

    const data = response.data.values;

    if (!data || data.length === 0) {
      return res.status(400).json({ error: 'No data found in spreadsheet' });
    }

    const urls = extractUrls(data);

    if (urls.length === 0) {
      return res.status(400).json({ error: 'No URLs found in the spreadsheet' });
    }

    const processId = Date.now().toString();
    activeProcesses.set(processId, {
      current: 0,
      total: urls.length,
      currentUrl: '',
      cancelled: false
    });

    startProcess(urls, processId, colorScheme);

    res.json({
      success: true,
      processId: processId,
      urlsToProcess: urls.length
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

// Download screenshots as zip
app.get('/api/download/:id', async (req, res) => {
  const processId = req.params.id;
  const processInfo = activeProcesses.get(processId);

  if (!processInfo || !processInfo.completed || !processInfo.results) {
    return res.status(404).json({ error: 'Screenshots not ready or process not found' });
  }

  const outputFolder = processInfo.outputFolder;

  try {
    // Collect all successful screenshot filenames
    const files = [];
    for (const result of processInfo.results) {
      if (result.desktop && result.desktop.success) {
        files.push(result.desktop.filename);
      }
      if (result.mobile && result.mobile.success) {
        files.push(result.mobile.filename);
      }
    }

    if (files.length === 0) {
      return res.status(404).json({ error: 'No screenshots to download' });
    }

    // Generate a zip filename
    let zipName = 'screenshots.zip';
    if (processInfo.results.length === 1) {
      const siteName = sanitizeFilename(processInfo.results[0].url);
      zipName = `${siteName}-screenshots.zip`;
    }

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${zipName}"`);

    const archive = archiver('zip', { zlib: { level: 5 } });
    archive.pipe(res);

    for (const file of files) {
      const filepath = path.join(outputFolder, file);
      archive.file(filepath, { name: file });
    }

    await archive.finalize();

  } catch (error) {
    console.error('Error creating zip:', error);
    res.status(500).json({ error: 'Failed to create download' });
  }
});

// Start server
ensureDirectories().then(() => {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Screenshot Downloader running at http://localhost:${PORT}`);
  });
});
