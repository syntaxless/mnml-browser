# MNML

A borderless, Arc-style browser prototype. One Chromium page fills the whole window; the address bar is hidden and slides in when the pointer touches the top edge of the window.

## Run it

Needs Node.js 20 or newer.

```sh
cd browser
npm install
npm start
```

Optionally pass a start page: `npm start -- https://example.com`.

To save screenshots of pages as this browser renders them: `npm run screenshot -- https://www.google.com https://example.com` (they land in `screenshots/`).

## Using it

- Rest the pointer at the very top edge of the window to reveal the bar. It hides half a second after the pointer leaves, and never while you're typing in it.
- Drag any empty part of the bar to move the window, double-click it to maximize. The coloured dots close, minimize and maximize.
- Type a URL or a search (Google by default; change `SEARCH_URL` in `src/main.js`).
- Tabs: links that open a new tab, and Cmd+T, open tabs in the same window. The tab strip appears under the bar when there is more than one. Open tabs and window positions are restored on the next launch.

| Shortcut (Cmd on macOS, Ctrl elsewhere) | Action |
| --- | --- |
| Cmd+L | Show and focus the address bar (Esc hides it). Or touch the top edge of the window; the grip at the bar's left moves the window |
| Cmd+T | New tab |
| Cmd+W / Shift+Cmd+W | Close tab / close window |
| Cmd+N | New window |
| Cmd+1 to 8, Cmd+9 | Go to tab N, last tab |
| Ctrl+Tab / Ctrl+Shift+Tab, Shift+Cmd+[ / ] | Next / previous tab |
| Cmd+[ / Cmd+] (or Alt+Left/Right) | Back / forward |
| Cmd+R, Shift+Cmd+R, F5 | Reload, hard reload |
| Cmd+= / Cmd+- / Cmd+0 | Zoom in / out / reset |
| Cmd+F | Find in page (Enter / Shift+Enter for next / previous, Esc closes) |
| Cmd+D | Bookmark or unbookmark the page (star in the bar) |
| F12 or Cmd+Alt+I | DevTools |

Bookmarks are a small JSON file in the user-data folder and show up as suggestions while you type in the address bar. Downloads go straight to your Downloads folder, with a small progress pill in the bar; click it when done to reveal the file.

Right-click a page for link, image, copy/paste and Inspect actions. Camera, microphone, location and notifications ask once per site, through a small chip in the bar rather than a popup. Chrome-style rules: a site is only asked after you click or type in the tab (never on page load or from a background tab), Block is remembered, and ignoring or closing the chip silences that site until you quit. Answers are saved in `permissions.json` in the user-data folder. A lock button appears in the bar for sites with saved choices (also Shift+Cmd+P) to change a choice, ask again, or reset everything. Other sensitive permissions are denied silently. On macOS, location also needs MNML enabled in System Settings > Privacy & Security > Location Services; on Windows and Linux, Chromium's location lookup needs a Google API key in the `GOOGLE_API_KEY` environment variable.

## How it's built

- `src/main.js` creates a frameless `BaseWindow` with one `WebContentsView` per tab plus a transparent bar view stacked on top. The bar view is a 3 px strip while hidden and grows when revealed, so it never pushes the page down. The main process watches the pointer to decide when to reveal and hide it.
- `src/bar.html`, `bar.css`, `bar.js` are the address bar UI; `bar-preload.js` is the small IPC bridge to the main process.
- On macOS the window is a native one with a hidden title bar, so the system draws the corners and shadow. On Windows and Linux the window is frameless and transparent and the views get a 10 px corner radius (`CORNER_RADIUS` in `src/main.js`).
- The page runs sandboxed with no Node access, and the user agent drops the `Electron/` token so sites treat it as regular Chrome.
- Cookies and logins persist between launches in Electron's user-data folder.

## Next steps worth considering

- Package as a real app (`electron-builder` or Electron Forge) with an icon.
- Arc-style vertical tab sidebar that also reveals on hover from the left edge.
- Ad blocking via `@ghostery/adblocker-electron`.
- Note: Widevine DRM (Netflix, Spotify web, etc.) is not in stock Electron; use the castLabs Electron fork if you need it.

## Packaging a macOS .dmg

The build config lives in the `build` section of `package.json` and uses electron-builder. A .dmg has to be built on a Mac.

```sh
npm install
npm run dist:mac
```

This writes `dist/MNML-<version>-universal.dmg`, one image that runs on both Apple silicon and Intel Macs.

- **Icon:** put a 1024×1024 `icon.png` (or `icon.icns`) in `build/`. Without one you get the default Electron icon.
- **Name and ID:** `productName` and `appId` in `package.json`.
- **For your own Mac only:** run `CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist:mac` to skip signing. Gatekeeper will block it the first time; right-click the app and choose Open.
- **To share it with others:** you need an Apple Developer account ($99/year) and a "Developer ID Application" certificate in your keychain. It signs with that certificate automatically, and notarizes when these are set:

  ```sh
  export APPLE_ID="you@example.com"
  export APPLE_APP_SPECIFIC_PASSWORD="xxxx-xxxx-xxxx-xxxx"   # from appleid.apple.com
  export APPLE_TEAM_ID="ABCDE12345"
  ```
