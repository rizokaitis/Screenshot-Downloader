// DOM elements
const fileInput = document.getElementById('fileInput');
const fileName = document.getElementById('fileName');
const uploadBtn = document.getElementById('uploadBtn');
const sheetsUrl = document.getElementById('sheetsUrl');
const sheetsBtn = document.getElementById('sheetsBtn');
const progressSection = document.getElementById('progressSection');
const progressFill = document.getElementById('progressFill');
const progressText = document.getElementById('progressText');
const cancelBtn = document.getElementById('cancelBtn');
const resultsSection = document.getElementById('resultsSection');
const resultsContent = document.getElementById('resultsContent');
const resultsActions = document.getElementById('resultsActions');

const singleUrl = document.getElementById('singleUrl');
const singleUrlBtn = document.getElementById('singleUrlBtn');

let currentProcessId = null;
let progressCheckInterval = null;

// Use relative URLs so it works on any host
const API_BASE = '';

// Detect user's color scheme preference
function getColorScheme() {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

// File input handling
fileInput.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (file) {
        fileName.textContent = file.name;
        uploadBtn.disabled = false;
    } else {
        fileName.textContent = 'No file chosen';
        uploadBtn.disabled = true;
    }
});

// Upload file handler
uploadBtn.addEventListener('click', async () => {
    const file = fileInput.files[0];
    if (!file) return;

    const formData = new FormData();
    formData.append('file', file);
    formData.append('colorScheme', getColorScheme());

    showProgress();

    try {
        progressText.textContent = 'Uploading file...';

        const response = await fetch(`${API_BASE}/api/upload`, {
            method: 'POST',
            body: formData
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || 'Failed to process file');
        }

        currentProcessId = data.processId;
        startProgressTracking();

    } catch (error) {
        showError(error.message);
    }
});

// Single URL handler
singleUrlBtn.addEventListener('click', async () => {
    const url = singleUrl.value.trim();
    if (!url) {
        alert('Please enter a URL');
        return;
    }

    showProgress();

    try {
        progressText.textContent = 'Capturing screenshots...';

        const response = await fetch(`${API_BASE}/api/single-url`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                url: url,
                colorScheme: getColorScheme()
            })
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || 'Failed to capture screenshots');
        }

        currentProcessId = data.processId;
        startProgressTracking();

    } catch (error) {
        showError(error.message);
    }
});

// Google Sheets handler
sheetsBtn.addEventListener('click', async () => {
    const url = sheetsUrl.value.trim();
    if (!url) {
        alert('Please enter a Google Sheets URL');
        return;
    }

    showProgress();

    try {
        progressText.textContent = 'Fetching data from Google Sheets...';

        const response = await fetch(`${API_BASE}/api/sheets`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                sheetUrl: url,
                colorScheme: getColorScheme()
            })
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || 'Failed to process Google Sheets');
        }

        currentProcessId = data.processId;
        startProgressTracking();

    } catch (error) {
        showError(error.message);
    }
});

// Cancel button handler
cancelBtn.addEventListener('click', async () => {
    if (!currentProcessId) return;

    try {
        const response = await fetch(`${API_BASE}/api/cancel/${currentProcessId}`, {
            method: 'POST'
        });

        if (response.ok) {
            progressText.textContent = 'Cancelling...';
            cancelBtn.disabled = true;
        }
    } catch (error) {
        console.error('Error cancelling process:', error);
    }
});

// Show progress section
function showProgress() {
    document.querySelector('.single-url-section').style.display = 'none';
    document.querySelector('.section-divider').style.display = 'none';
    document.querySelector('.upload-section').style.display = 'none';
    progressSection.style.display = 'block';
    resultsSection.style.display = 'none';
    progressFill.style.width = '0%';
    cancelBtn.disabled = false;
}

// Start tracking process progress
function startProgressTracking() {
    progressCheckInterval = setInterval(async () => {
        if (!currentProcessId) {
            clearInterval(progressCheckInterval);
            return;
        }

        try {
            const response = await fetch(`${API_BASE}/api/process/${currentProcessId}`);

            if (!response.ok) {
                clearInterval(progressCheckInterval);
                return;
            }

            const processInfo = await response.json();

            if (processInfo.total > 0) {
                let progress;
                if (processInfo.subProgress !== undefined) {
                    const perUrl = 100 / processInfo.total;
                    progress = (processInfo.current * perUrl) + (processInfo.subProgress / 100 * perUrl);
                } else {
                    progress = (processInfo.current / processInfo.total) * 100;
                }
                progressFill.style.width = `${Math.min(progress, 100)}%`;

                let statusText = processInfo.status || `Processing ${processInfo.current} of ${processInfo.total} URLs...`;
                if (processInfo.currentUrl) {
                    const safeUrl = processInfo.currentUrl.replace(/</g, '&lt;').replace(/>/g, '&gt;');
                    statusText = `${statusText}<br><span style="font-size: 0.8125rem; opacity: 0.6;">${safeUrl}</span>`;
                }
                progressText.innerHTML = statusText;
            }

            if (processInfo.completed) {
                clearInterval(progressCheckInterval);

                if (processInfo.error) {
                    showError(processInfo.error);
                } else if (processInfo.results) {
                    showResults(processInfo.results, processInfo.total);
                } else if (processInfo.cancelled) {
                    showError('Process was cancelled');
                }
            }

        } catch (error) {
            console.error('Error checking process status:', error);
        }
    }, 1000);
}

// Show results section
function showResults(results, urlsProcessed) {
    progressSection.style.display = 'none';
    resultsSection.style.display = 'block';

    let successCount = 0;
    let failureCount = 0;

    results.forEach(result => {
        if (result.desktop && result.desktop.success) successCount++;
        if (result.mobile && result.mobile.success) successCount++;
        if (result.desktop && !result.desktop.success) failureCount++;
        if (result.mobile && !result.mobile.success) failureCount++;
    });

    const summaryHTML = `
    <div class="summary-stats">
      <div class="stat-card">
        <div class="stat-value">${urlsProcessed}</div>
        <div class="stat-label">URLs Processed</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${successCount}</div>
        <div class="stat-label">Screenshots Captured</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${failureCount}</div>
        <div class="stat-label">Failed</div>
      </div>
    </div>
  `;

    let resultsHTML = '';
    results.forEach(result => {
        const desktopStatus = result.desktop && result.desktop.success
            ? `<span class="screenshot-badge success">&#x2713; Desktop (1440px)</span>`
            : `<span class="screenshot-badge error">&#x2717; Desktop failed</span>`;

        const mobileStatus = result.mobile && result.mobile.success
            ? `<span class="screenshot-badge success">&#x2713; Mobile (430px)</span>`
            : `<span class="screenshot-badge error">&#x2717; Mobile failed</span>`;

        resultsHTML += `
      <div class="result-item">
        <div class="result-url">${result.url}</div>
        <div class="result-screenshots">
          ${desktopStatus}
          ${mobileStatus}
        </div>
      </div>
    `;
    });

    resultsContent.innerHTML = summaryHTML + resultsHTML;

    // Show download + new session buttons
    if (successCount > 0) {
        resultsActions.innerHTML = `
      <a href="${API_BASE}/api/download/${currentProcessId}" class="btn btn-primary btn-download" download>
        <span class="btn-text">Download Screenshots</span>
        <span class="btn-icon">&#x2B07;</span>
      </a>
      <button id="newSessionBtn" class="btn btn-secondary">
        <span class="btn-text">Capture More</span>
        <span class="btn-icon">&#x21BB;</span>
      </button>
    `;
    } else {
        resultsActions.innerHTML = `
      <button id="newSessionBtn" class="btn btn-secondary">
        <span class="btn-text">Try Again</span>
        <span class="btn-icon">&#x21BB;</span>
      </button>
    `;
    }

    // Bind new session button
    document.getElementById('newSessionBtn').addEventListener('click', resetUI);

    currentProcessId = null;
}

// Show error
function showError(message) {
    progressSection.style.display = 'none';
    resultsSection.style.display = 'block';

    resultsContent.innerHTML = `
    <div class="result-item" style="border-color: var(--color-error);">
      <div class="result-url" style="color: var(--color-error);">Error</div>
      <p style="color: var(--color-text-secondary); margin-top: var(--space-sm);">${message}</p>
    </div>
  `;

    resultsActions.innerHTML = `
    <button id="newSessionBtn" class="btn btn-secondary">
      <span class="btn-text">Try Again</span>
      <span class="btn-icon">&#x21BB;</span>
    </button>
  `;

    document.getElementById('newSessionBtn').addEventListener('click', resetUI);

    currentProcessId = null;
    clearInterval(progressCheckInterval);
}

// Reset UI
function resetUI() {
    document.querySelector('.single-url-section').style.display = 'block';
    document.querySelector('.section-divider').style.display = 'flex';
    document.querySelector('.upload-section').style.display = 'grid';
    progressSection.style.display = 'none';
    resultsSection.style.display = 'none';

    fileInput.value = '';
    fileName.textContent = 'No file chosen';
    uploadBtn.disabled = true;
    sheetsUrl.value = '';
    singleUrl.value = '';

    progressFill.style.width = '0%';
    progressText.textContent = 'Starting...';

    currentProcessId = null;
    clearInterval(progressCheckInterval);
}

// Swayze Says feature
const swayzeSays = document.getElementById('swayzeSays');
const swayzeMessage = document.getElementById('swayzeMessage');
const swayzeClose = document.getElementById('swayzeClose');

const swayzeCompliments = [
    "your hair looks amazing!",
    "that outfit is fire!",
    "you're absolutely crushing it!",
    "you're doing great, keep going!",
    "you're amazing!",
    "those screenshots are going to look fantastic!",
    "your attention to detail is impressive!",
    "you've got impeccable taste!",
    "you're a rockstar!",
    "looking good, feeling good!",
    "you're making magic happen!",
    "your energy is contagious!",
    "you're one of a kind!",
    "you light up the room!",
    "you're nailing it today!",
    "your smile is beautiful!",
    "you're an inspiration!",
    "you've got this!",
    "you're a total legend!",
    "keep being awesome!"
];

let swayzeDismissed = false;

function showSwayze() {
    if (swayzeDismissed || !swayzeSays) return;

    const randomCompliment = swayzeCompliments[Math.floor(Math.random() * swayzeCompliments.length)];
    swayzeMessage.textContent = randomCompliment;
    swayzeSays.classList.add('show');

    const hideDelay = 5000 + Math.random() * 5000;
    setTimeout(() => hideSwayze(), hideDelay);
}

function hideSwayze() {
    if (swayzeSays) swayzeSays.classList.remove('show');
}

function scheduleNextSwayze() {
    if (swayzeDismissed) return;
    const nextDelay = 30000 + Math.random() * 20000;
    setTimeout(() => {
        showSwayze();
        scheduleNextSwayze();
    }, nextDelay);
}

if (swayzeClose) {
    swayzeClose.addEventListener('click', () => {
        swayzeDismissed = true;
        hideSwayze();
    });
}

const initialDelay = 3000 + Math.random() * 5000;
setTimeout(() => {
    showSwayze();
    scheduleNextSwayze();
}, initialDelay);
