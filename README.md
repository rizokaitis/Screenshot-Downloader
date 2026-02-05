# Screenshot Downloader

A web application that captures desktop (1440px) and mobile (430px) screenshots of websites from URLs provided in spreadsheets.

## Features

- 📊 **CSV/Excel Support** - Upload `.csv`, `.xlsx`, or `.xls` files
- 📑 **Google Sheets Integration** - Paste a Google Sheets link to process URLs
- 🖥️ **Desktop Screenshots** - Captures at 1440px width
- 📱 **Mobile Screenshots** - Captures at 430px width
- 💾 **Organized Storage** - Saves to `-Screenshots` folder with descriptive names
- 🎨 **Modern UI** - Beautiful, intuitive interface with real-time progress

## Installation

1. **Install Dependencies**
   ```bash
   npm install
   ```

2. **Start the Server**
   ```bash
   npm start
   ```

3. **Open in Browser**
   ```
   http://localhost:3000
   ```

## Usage

### Method 1: Upload CSV/Excel File

1. Click "Choose File" and select your spreadsheet
2. The app will look for a column named "Website" or scan for URLs
3. Click "Process File" to start capturing screenshots
4. Screenshots will be saved to the `-Screenshots` folder

### Method 2: Google Sheets URL

1. Paste your Google Sheets URL into the input field
2. Click "Process Sheet"
3. Screenshots will be captured and saved

> **Note**: Google Sheets integration requires API credentials (see below)

## Setting Up Google Sheets API (Optional)

If you want to use Google Sheets integration:

1. Go to [Google Cloud Console](https://console.cloud.google.com/)
2. Create a new project or select an existing one
3. Enable the **Google Sheets API**
4. Create credentials:
   - For **OAuth 2.0**: Create OAuth 2.0 Client ID
   - For **Service Account**: Create a service account key
5. Download the credentials JSON file
6. Save it as `credentials.json` in the project root directory

> If you don't have credentials, the app will still work with CSV/Excel uploads!

## File Naming Convention

Screenshots are saved with the following pattern:
```
{sanitized-url}-desktop.png  (1440px width)
{sanitized-url}-mobile.png   (430px width)
```

Example:
```
example-com-desktop.png
example-com-mobile.png
```

## Project Structure

```
screenshot-downloader/
├── server.js              # Express server & Puppeteer logic
├── package.json           # Dependencies
├── public/
│   ├── index.html        # Frontend HTML
│   ├── style.css         # Styles
│   └── app.js            # Frontend JavaScript
├── -Screenshots/         # Output folder (created automatically)
├── uploads/              # Temporary upload folder
└── README.md
```

## Technologies Used

- **Backend**: Node.js, Express
- **Screenshot Engine**: Puppeteer
- **File Processing**: xlsx library
- **Google Sheets**: googleapis
- **Frontend**: Vanilla HTML/CSS/JavaScript

## Troubleshooting

**Issue**: Screenshots are blank or failing
- Some websites may block headless browsers. The app handles this gracefully and reports failures.

**Issue**: Google Sheets not working
- Ensure `credentials.json` is in the root directory
- Check that the Google Sheets API is enabled in your Google Cloud project
- Verify the spreadsheet is accessible (shared properly if using service account)

**Issue**: Puppeteer installation fails
- Try running: `npm install puppeteer --unsafe-perm=true`

## License

ISC
