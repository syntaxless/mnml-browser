// Usage: npm run screenshot -- <url> [url...]
// Opens each URL in the browser and saves screenshots/<host>.png.
const { app, BaseWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const urls = process.argv.filter((a) => /^https?:\/\//.test(a));
process.argv = process.argv.filter((a) => !urls.includes(a)); // main.js opens its home page
process.env.MNML_NO_RESTORE = '1'; // don't reopen the previous session's tabs
require('../src/main.js');

const outDir = path.join(__dirname, '..', 'screenshots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  await sleep(500);
  const [page] = BaseWindow.getAllWindows()[0].contentView.children;
  fs.mkdirSync(outDir, { recursive: true });
  for (const url of urls) {
    await page.webContents.loadURL(url).catch((e) => console.error(url, e.message));
    await sleep(3000); // let late images and fonts settle
    const file = path.join(outDir, `${new URL(url).hostname.replace(/^www\./, '')}.png`);
    fs.writeFileSync(file, (await page.webContents.capturePage()).toPNG());
    console.log('saved', file);
  }
  app.quit();
});
