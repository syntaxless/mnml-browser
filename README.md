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

- Move the pointer to the very top edge of the window to reveal the bar. It hides again when the pointer leaves, unless you're typing in it.
- Drag the bar to move the window, double-click it to maximize. The coloured dots close, minimize and maximize.
- Type a URL or a search (Google by default; change `SEARCH_URL` in `src/main.js`).
- Links that open a new tab open a new borderless window instead.

| Shortcut (Cmd on macOS, Ctrl elsewhere) | Action |
| --- | --- |
| Cmd+L | Show and focus the address bar (Esc hides it) |
| Cmd+N / Cmd+T | New window |
| Cmd+W | Close window |
| Cmd+[ / Cmd+] (or Alt+Left/Right) | Back / forward |
| Cmd+R, Shift+Cmd+R, F5 | Reload, hard reload |
| Cmd+= / Cmd+- / Cmd+0 | Zoom in / out / reset |
| F12 or Cmd+Alt+I | DevTools |

Right-click a page for link, image, copy/paste and Inspect actions. Camera, microphone, location and notification requests ask before they're allowed.

## How it's built

- `src/main.js` creates a frameless `BaseWindow` with two `WebContentsView`s: the page, and a transparent bar view stacked on top. The bar view is a 6 px strip while hidden and grows to 52 px when hovered, so it never pushes the page down.
- `src/bar.html`, `bar.css`, `bar.js` are the address bar UI; `bar-preload.js` is the small IPC bridge to the main process.
- The window is transparent and both views get a 10 px corner radius (`CORNER_RADIUS` in `src/main.js`). Corners go square when maximized or fullscreen.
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
