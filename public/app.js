// DOM elements
const fileInput = document.getElementById('fileInput');
const fileName = document.getElementById('fileName');
const uploadBtn = document.getElementById('uploadBtn');
const sheetsUrl = document.getElementById('sheetsUrl');
const sheetsBtn = document.getElementById('sheetsBtn');
const outputFolderDisplay = document.getElementById('outputFolderDisplay');
const folderPicker = document.getElementById('folderPicker');
const browseFolderBtn = document.getElementById('browseFolderBtn');
const progressSection = document.getElementById('progressSection');
const progressFill = document.getElementById('progressFill');
const progressText = document.getElementById('progressText');
const cancelBtn = document.getElementById('cancelBtn');
const resultsSection = document.getElementById('resultsSection');
const resultsContent = document.getElementById('resultsContent');
const newSessionBtn = document.getElementById('newSessionBtn');

let currentProcessId = null;
let progressCheckInterval = null;
let selectedFolderPath = '';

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

// Browse folder button
browseFolderBtn.addEventListener('click', () => {
    folderPicker.click();
});

// Folder picker change handler
folderPicker.addEventListener('change', (e) => {
    if (e.target.files && e.target.files.length > 0) {
        const firstFile = e.target.files[0];
        const pathParts = firstFile.webkitRelativePath.split('/');
        const folderName = pathParts[0];
        outputFolderDisplay.value = folderName;
        selectedFolderPath = folderName;
        console.log('Folder selected:', folderName);
    }
});

// Upload file handler
uploadBtn.addEventListener('click', async () => {
    const file = fileInput.files[0];
    if (!file) return;

    const formData = new FormData();
    formData.append('file', file);

    const folder = outputFolderDisplay.value.trim();
    if (folder) {
        formData.append('outputFolder', folder);
    }

    showProgress();

    try {
        progressText.textContent = 'Uploading file...';

        const response = await fetch('http://localhost:3001/api/upload', {
            method: 'POST',
            body: formData
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || 'Failed to process file');
        }

        currentProcessId = data.processId;
        updateFolderDisplay(data.outputFolder);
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

        const folder = outputFolderDisplay.value.trim();

        const response = await fetch('http://localhost:3001/api/sheets', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                sheetUrl: url,
                outputFolder: folder || undefined
            })
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || 'Failed to process Google Sheets');
        }

        currentProcessId = data.processId;
        updateFolderDisplay(data.outputFolder);
        startProgressTracking();

    } catch (error) {
        showError(error.message);
    }
});

// Cancel button handler
cancelBtn.addEventListener('click', async () => {
    if (!currentProcessId) return;

    try {
        const response = await fetch(`http://localhost:3001/api/cancel/${currentProcessId}`, {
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

// New session handler
newSessionBtn.addEventListener('click', () => {
    resetUI();
});

// Update folder display in footer
function updateFolderDisplay(folder) {
    const displayFolder = folder || '-Screenshots';
    const footerDisplay = document.getElementById('outputFolderDisplay');
    if (footerDisplay) {
        footerDisplay.textContent = displayFolder;
    }
}

// Show progress section
function showProgress() {
    document.querySelector('.settings-section').style.display = 'none';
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
            const response = await fetch(`http://localhost:3001/api/process/${currentProcessId}`);

            if (!response.ok) {
                clearInterval(progressCheckInterval);
                return;
            }

            const processInfo = await response.json();

            if (processInfo.total > 0) {
                const progress = (processInfo.current / processInfo.total) * 100;
                progressFill.style.width = `${progress}%`;
                progressText.textContent = `Processing ${processInfo.current} of ${processInfo.total} URLs...`;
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
            ? `<span class="screenshot-badge success">✓ Desktop (1440px)</span>`
            : `<span class="screenshot-badge error">✗ Desktop failed</span>`;

        const mobileStatus = result.mobile && result.mobile.success
            ? `<span class="screenshot-badge success">✓ Mobile (430px)</span>`
            : `<span class="screenshot-badge error">✗ Mobile failed</span>`;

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
    currentProcessId = null;
}

// Show error
function showError(message) {
    progressSection.style.display = 'none';
    resultsSection.style.display = 'block';

    resultsContent.innerHTML = `
    <div class="result-item" style="border-color: var(--color-error);">
      <div class="result-url" style="color: var(--color-error);">❌ Error</div>
      <p style="color: var(--color-text-secondary); margin-top: var(--space-sm);">${message}</p>
    </div>
  `;

    currentProcessId = null;
    clearInterval(progressCheckInterval);
}

// Reset UI
function resetUI() {
    document.querySelector('.settings-section').style.display = 'block';
    document.querySelector('.upload-section').style.display = 'grid';
    progressSection.style.display = 'none';
    resultsSection.style.display = 'none';

    fileInput.value = '';
    fileName.textContent = 'No file chosen';
    uploadBtn.disabled = true;
    sheetsUrl.value = '';

    progressFill.style.width = '0%';
    progressText.textContent = 'Starting...';

    currentProcessId = null;
    clearInterval(progressCheckInterval);
}

// Swayze Says feature - recurring popup
const swayzeSays = document.getElementById('swayzeSays');
const swayzeMessage = document.getElementById('swayzeMessage');
const swayzeClose = document.getElementById('swayzeClose');

const swayzeCompliments = [
    "your hair looks amazing! 💇",
    "that outfit is 🔥",
    "you're absolutely crushing it!",
    "you're doing great, keep going! ✨",
    "you're amazing!",
    "those screenshots are going to look fantastic!",
    "your attention to detail is impressive! 👏",
    "you've got impeccable taste!",
    "you're a rockstar! 🌟",
    "looking good, feeling good!",
    "you're making magic happen! ✨",
    "your energy is contagious!",
    "you're one of a kind!",
    "you light up the room! 💡",
    "you're nailing it today!",
    "your smile is beautiful! 😊",
    "you're an inspiration!",
    "you've got this! 💪",
    "you're a total legend!",
    "keep being awesome!"
];

let swayzeInterval = null;
let swayzeDismissed = false;

function showSwayze() {
    if (swayzeDismissed) {
        console.log('Swayze dismissed by user, stopping');
        return;
    }

    if (!swayzeSays) {
        console.error('swayzeSays element not found!');
        return;
    }

    const randomCompliment = swayzeCompliments[Math.floor(Math.random() * swayzeCompliments.length)];
    swayzeMessage.textContent = randomCompliment;
    console.log('Showing Swayze with:', randomCompliment);

    swayzeSays.classList.add('show');

    // Auto-hide after 5-10 seconds
    const hideDelay = 5000 + Math.random() * 5000;
    setTimeout(() => {
        hideSwayze();
    }, hideDelay);
}

function hideSwayze() {
    if (swayzeSays) {
        swayzeSays.classList.remove('show');
    }
}

function scheduleNextSwayze() {
    if (swayzeDismissed) return;

    // Show again in 30-50 seconds
    const nextDelay = 30000 + Math.random() * 20000;
    console.log('Next Swayze will appear in:', (nextDelay / 1000).toFixed(1), 'seconds');

    setTimeout(() => {
        showSwayze();
        scheduleNextSwayze(); // Schedule the next one
    }, nextDelay);
}

// Close button - dismisses Swayze permanently
if (swayzeClose) {
    swayzeClose.addEventListener('click', () => {
        console.log('Swayze dismissed by user');
        swayzeDismissed = true;
        hideSwayze();
        if (swayzeInterval) {
            clearInterval(swayzeInterval);
        }
    });
}

// Start the Swayze cycle - first popup after 3-8 seconds
const initialDelay = 3000 + Math.random() * 5000;
console.log('First Swayze will appear in:', (initialDelay / 1000).toFixed(1), 'seconds');
setTimeout(() => {
    showSwayze();
    scheduleNextSwayze(); // Start the recurring cycle
}, initialDelay);
