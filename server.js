const express = require('express');
const puppeteer = require('puppeteer');
const xlsx = require('xlsx');
const multer = require('multer');
const cors = require('cors');
const fs = require('fs').promises;
const path = require('path');
const { google } = require('googleapis');
const fileDialog = require('node-file-dialog');

const app = express();
const PORT = 3001;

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

// Take screenshot at specified width
async function takeScreenshot(browser, url, width, type, outputFolder, processId) {
  const page = await browser.newPage();

  try {
    // Check if process was cancelled
    if (activeProcesses.get(processId)?.cancelled) {
      throw new Error('Process cancelled by user');
    }

    await page.setViewport({
      width: width,
      height: 1080,
      deviceScaleFactor: 2
    });

    // Navigate with multiple wait conditions
    await page.goto(url, {
      waitUntil: ['load', 'domcontentloaded', 'networkidle0'],
      timeout: 45000
    });

    // Wait for initial render
    await page.waitForTimeout(2000);

    // Scroll through the page to trigger lazy loading
    await autoScroll(page);

    // Wait for any lazy-loaded images to start loading
    await page.waitForTimeout(2000);

    // Wait for all images to finish loading
    await page.evaluate(async () => {
      const selectors = Array.from(document.querySelectorAll('img'));
      await Promise.all(selectors.map(img => {
        if (img.complete) return;
        return new Promise((resolve) => {
          img.addEventListener('load', resolve);
          img.addEventListener('error', resolve);
          // Timeout after 10 seconds
          setTimeout(resolve, 10000);
        });
      }));
    });

    // Final wait for any animations or transitions
    await page.waitForTimeout(1500);

    const filename = `${sanitizeFilename(url)}-${type}.png`;
    const filepath = path.join(outputFolder, filename);

    await page.screenshot({
      path: filepath,
      fullPage: true
    });

    console.log(`Screenshot saved: ${filename}`);
    return { success: true, filename, url };
  } catch (error) {
    console.error(`Error capturing ${type} screenshot for ${url}:`, error.message);
    return { success: false, filename: null, url, error: error.message };
  } finally {
    await page.close();
  }
}

// Auto-scroll function to trigger lazy loading
async function autoScroll(page) {
  await page.evaluate(async () => {
    await new Promise((resolve) => {
      let totalHeight = 0;
      const distance = 100;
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
      }, 100);
    });
  });
}

// Process URLs and take screenshots
async function processUrls(urls, outputFolder, processId) {
  const results = [];
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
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
        processInfo.current = i + 1;
        processInfo.total = urls.length;
        processInfo.currentUrl = url;
      }

      // Take desktop screenshot (1440px)
      const desktopResult = await takeScreenshot(browser, url, 1440, 'desktop', outputFolder, processId);

      // Take mobile screenshot (430px)
      const mobileResult = await takeScreenshot(browser, url, 430, 'mobile', outputFolder, processId);

      results.push({
        url,
        desktop: desktopResult,
        mobile: mobileResult
      });
    }
  } finally {
    await browser.close();
    // Clean up process info
    activeProcesses.delete(processId);
  }

  return results;
}

// API endpoint for file upload
app.post('/api/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }

    const { outputFolder } = req.body;
    const finalOutputFolder = outputFolder || '-Screenshots';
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
    processUrls(urls, finalOutputFolder, processId).then(results => {
      // Store results for retrieval
      const processInfo = activeProcesses.get(processId);
      if (processInfo) {
        processInfo.results = results;
        processInfo.completed = true;
      }
    }).catch(error => {
      const processInfo = activeProcesses.get(processId);
      if (processInfo) {
        processInfo.error = error.message;
        processInfo.completed = true;
      }
    });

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
    const { sheetUrl, outputFolder } = req.body;
    const finalOutputFolder = outputFolder || '-Screenshots';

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
    processUrls(urls, finalOutputFolder, processId).then(results => {
      const processInfo = activeProcesses.get(processId);
      if (processInfo) {
        processInfo.results = results;
        processInfo.completed = true;
      }
    }).catch(error => {
      const processInfo = activeProcesses.get(processId);
      if (processInfo) {
        processInfo.error = error.message;
        processInfo.completed = true;
      }
    });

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

// Folder picker endpoint
app.get('/api/pick-folder', async (req, res) => {
  try {
    const config = {
      type: 'directory',
      title: 'Select Output Folder for Screenshots'
    };

    const result = await fileDialog(config);

    if (result && result.length > 0) {
      res.json({ success: true, folder: result[0] });
    } else {
      res.json({ success: false, cancelled: true });
    }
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
