// MNML, a minimal Arc-style browser: a borderless window holding one Chromium page,
// with an address bar that slides in only when the pointer touches the top edge.
const {
  app, BaseWindow, WebContentsView, ipcMain, Menu, clipboard, dialog, session, nativeTheme, screen,
} = require('electron');
const path = require('path');

const HOME_URL = 'https://www.google.com';
const SEARCH_URL = 'https://www.google.com/search?q=';
const BAR_COLLAPSED = 3; // thin strip that only carries the load-progress line, in px
const BAR_EXPANDED = 52;
const HOT_ZONE = 10; // pointer within this many px of the top edge reveals the bar
const KEEP_ZONE = BAR_EXPANDED + 14; // bar stays open while the pointer is within this
const REVEAL_DWELL = 80; // ms the pointer must rest in the hot zone (ignores fly-bys)
const HIDE_DELAY = 500; // ms the pointer must stay away before the bar hides
const CORNER_RADIUS = 10; // window corner rounding, in px
const isMac = process.platform === 'darwin';

// Some sites (Google sign-in, a few streaming services) reject the default
// "Electron/x.y" user agent, so present as plain Chrome.
app.userAgentFallback = app.userAgentFallback
  .replace(/\sElectron\/\S+/, '')
  .replace(new RegExp(`\\s${app.getName()}/\\S+`), '');

app.setName('MNML'); // after the user-agent cleanup, which strips the package name token

const windows = new Map(); // webContents id (bar or page) -> window state

function toUrl(input) {
  const text = input.trim();
  if (!text) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) || /^(about|data|file|view-source):/i.test(text)) return text;
  if (/^localhost(:\d+)?(\/|$)/i.test(text)) return `http://${text}`;
  if (!/\s/.test(text) && /^[^\s/]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(text)) return `https://${text}`;
  return SEARCH_URL + encodeURIComponent(text);
}

function createWindow(url = HOME_URL) {
  const win = new BaseWindow({
    width: 1280,
    height: 820,
    minWidth: 400,
    minHeight: 300,
    frame: false, // no title bar, no OS chrome
    transparent: true, // lets the rounded corners show the desktop behind them
    backgroundColor: '#00000000',
    show: false,
  });

  const page = new WebContentsView({
    webPreferences: { sandbox: true, contextIsolation: true },
  });
  const bar = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'bar-preload.js'),
      sandbox: true,
      contextIsolation: true,
    },
  });
  bar.setBackgroundColor('#00000000'); // transparent, so it floats over the page
  page.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#ffffff');

  win.contentView.addChildView(page);
  win.contentView.addChildView(bar); // added last = drawn on top

  const state = {
    win, page, bar, expanded: false, fullscreen: false, barFocused: false, suppress: false, hotSince: null, leaveAt: null, drag: null,
  };
  windows.set(page.webContents.id, state);
  windows.set(bar.webContents.id, state);

  const layout = () => {
    const { width, height } = win.getContentBounds();
    // Square corners when the window fills the screen, rounded otherwise.
    const radius = win.isMaximized() || win.isFullScreen() ? 0 : CORNER_RADIUS;
    page.setBorderRadius(radius);
    bar.setBorderRadius(radius);
    page.setBounds({ x: 0, y: 0, width, height });
    const barHeight = state.fullscreen ? 0 : state.expanded ? BAR_EXPANDED : BAR_COLLAPSED;
    bar.setBounds({ x: 0, y: 0, width, height: barHeight });
  };
  state.layout = layout;
  win.on('resize', layout);
  for (const ev of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) win.on(ev, layout);
  layout();

  const sendState = () => {
    if (bar.webContents.isDestroyed()) return;
    const wc = page.webContents;
    bar.webContents.send('nav:state', {
      url: wc.getURL(),
      title: wc.getTitle(),
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      maximized: win.isMaximized(),
      isMac,
    });
  };
  state.sendState = sendState;
  const wc = page.webContents;
  for (const ev of ['did-start-loading', 'did-stop-loading', 'did-navigate', 'did-navigate-in-page', 'page-title-updated']) {
    wc.on(ev, sendState);
  }
  wc.on('page-title-updated', (_e, title) => win.setTitle(title));
  win.on('maximize', sendState);
  win.on('unmaximize', sendState);
  bar.webContents.on('did-finish-load', sendState);

  // HTML5 fullscreen (video players etc.): hide the bar entirely.
  wc.on('enter-html-full-screen', () => { state.fullscreen = true; win.setFullScreen(true); layout(); });
  wc.on('leave-html-full-screen', () => { state.fullscreen = false; win.setFullScreen(false); layout(); });

  // target=_blank and window.open open a new borderless window.
  wc.setWindowOpenHandler(({ url: target }) => {
    createWindow(target);
    return { action: 'deny' };
  });

  wc.on('context-menu', (_e, params) => pageContextMenu(state, params));
  wc.on('before-input-event', (e, input) => handleShortcut(state, e, input));
  bar.webContents.on('before-input-event', (e, input) => handleShortcut(state, e, input));

  state.watcher = setInterval(() => watchPointer(state), 50);

  win.on('closed', () => {
    clearInterval(state.watcher);
    stopDrag(state);
    windows.delete(page.webContents.id);
    windows.delete(bar.webContents.id);
    page.webContents.close();
    bar.webContents.close();
  });

  bar.webContents.loadFile(path.join(__dirname, 'bar.html'));
  if (url) wc.loadURL(url);
  win.show();
  if (!url) setExpanded(state, true, { focus: true });
  return state;
}

function setExpanded(state, expanded, { focus = false } = {}) {
  state.expanded = expanded;
  state.hotSince = null;
  state.leaveAt = null;
  state.barFocused = expanded && focus;
  state.layout();
  state.bar.webContents.send('bar:expanded', { expanded, focus });
  if (focus) state.bar.webContents.focus();
  else if (!expanded) state.page.webContents.focus();
}

// The bar is revealed and hidden from here, by watching the pointer position, rather
// than from mouse events inside the bar view. That makes it independent of tiny
// hover targets and enter/leave glitches: a generous hot zone, a short dwell to
// reveal, a grace period before hiding, and it never hides while the field is focused.
function watchPointer(state) {
  const { win } = state;
  if (win.isDestroyed() || state.fullscreen || state.drag) return;
  const now = Date.now();
  const p = screen.getCursorScreenPoint();
  const b = win.getBounds();
  const inX = p.x >= b.x && p.x < b.x + b.width;
  const dy = p.y - b.y;
  const inHot = inX && dy >= 0 && dy < HOT_ZONE && win.isFocused();
  const inKeep = inX && dy >= 0 && dy < KEEP_ZONE;

  if (!state.expanded) {
    if (!inKeep) state.suppress = false; // re-arm once the pointer has left after a navigation
    if (inHot && !state.suppress) {
      state.hotSince = state.hotSince || now;
      if (now - state.hotSince >= REVEAL_DWELL) setExpanded(state, true);
    } else {
      state.hotSince = null;
    }
  } else if (state.barFocused || inKeep) {
    state.leaveAt = null;
  } else {
    state.leaveAt = state.leaveAt || now;
    if (now - state.leaveAt >= HIDE_DELAY) setExpanded(state, false);
  }
}

// Moving the frameless window: the bar reports pointer-down on its empty areas and
// we follow the cursor from here, which behaves the same on macOS, Windows and Linux.
function startDrag(state) {
  if (state.drag || state.win.isMaximized() || state.win.isFullScreen()) return;
  const start = screen.getCursorScreenPoint();
  const bounds = state.win.getBounds();
  const timer = setInterval(() => {
    if (state.win.isDestroyed()) return stopDrag(state);
    const p = screen.getCursorScreenPoint();
    state.win.setBounds({ ...bounds, x: bounds.x + p.x - start.x, y: bounds.y + p.y - start.y });
  }, 8);
  state.drag = { timer };
}
function stopDrag(state) {
  if (!state.drag) return;
  clearInterval(state.drag.timer);
  state.drag = null;
}

function handleShortcut(state, e, input) {
  if (input.type !== 'keyDown') return;
  const mod = isMac ? input.meta : input.control;
  const key = input.key.toLowerCase();
  const wc = state.page.webContents;
  const nav = wc.navigationHistory;
  let handled = true;
  if (mod && key === 'l') setExpanded(state, true, { focus: true });
  else if (mod && key === 'n') createWindow(null);
  else if (mod && key === 't') createWindow(null);
  else if (mod && key === 'w') state.win.close();
  else if (mod && input.shift && key === 'r') wc.reloadIgnoringCache();
  else if (mod && key === 'r') wc.reload();
  else if (key === 'f5') wc.reload();
  else if ((mod && key === '[') || (input.alt && key === 'arrowleft')) nav.canGoBack() && nav.goBack();
  else if ((mod && key === ']') || (input.alt && key === 'arrowright')) nav.canGoForward() && nav.goForward();
  else if (mod && (key === '=' || key === '+')) wc.setZoomLevel(wc.getZoomLevel() + 0.5);
  else if (mod && key === '-') wc.setZoomLevel(wc.getZoomLevel() - 0.5);
  else if (mod && key === '0') wc.setZoomLevel(0);
  else if (key === 'f12' || (mod && input.alt && key === 'i')) wc.toggleDevTools();
  else if (mod && key === 'q') app.quit();
  else handled = false;
  if (handled) e.preventDefault();
}

function pageContextMenu(state, params) {
  const wc = state.page.webContents;
  const items = [];
  if (params.linkURL) {
    items.push(
      { label: 'Open Link in New Window', click: () => createWindow(params.linkURL) },
      { label: 'Copy Link', click: () => clipboard.writeText(params.linkURL) },
      { type: 'separator' },
    );
  }
  if (params.hasImageContents && params.srcURL) {
    items.push(
      { label: 'Open Image in New Window', click: () => createWindow(params.srcURL) },
      { label: 'Copy Image', click: () => wc.copyImageAt(params.x, params.y) },
      { type: 'separator' },
    );
  }
  if (params.isEditable) {
    items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }, { type: 'separator' });
  } else if (params.selectionText) {
    items.push({ role: 'copy' }, { type: 'separator' });
  }
  items.push(
    { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
    { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
    { label: 'Reload', click: () => wc.reload() },
    { type: 'separator' },
    { label: 'Inspect', click: () => wc.inspectElement(params.x, params.y) },
  );
  Menu.buildFromTemplate(items).popup({ window: state.win });
}

// --- IPC from the address bar ------------------------------------------------
const stateFor = (event) => windows.get(event.sender.id);

ipcMain.on('bar:focus', (event, focused) => {
  const state = stateFor(event);
  if (state) state.barFocused = !!focused;
});
ipcMain.on('bar:dismiss', (event) => {
  const state = stateFor(event);
  if (!state) return;
  state.suppress = true;
  setExpanded(state, false);
});
ipcMain.on('win:drag', (event, active) => {
  const state = stateFor(event);
  if (!state) return;
  if (active) startDrag(state); else stopDrag(state);
});
ipcMain.on('nav:go', (event, input) => {
  const state = stateFor(event);
  const url = state && toUrl(input);
  if (!url) return;
  state.page.webContents.loadURL(url);
  state.suppress = true;
  setExpanded(state, false);
});
ipcMain.on('nav:cmd', (event, cmd) => {
  const state = stateFor(event);
  if (!state) return;
  const wc = state.page.webContents;
  const { win } = state;
  switch (cmd) {
    case 'back': wc.navigationHistory.canGoBack() && wc.navigationHistory.goBack(); break;
    case 'forward': wc.navigationHistory.canGoForward() && wc.navigationHistory.goForward(); break;
    case 'reload': wc.isLoading() ? wc.stop() : wc.reload(); break;
    case 'close': win.close(); break;
    case 'minimize': win.minimize(); break;
    case 'maximize': win.isMaximized() ? win.unmaximize() : win.maximize(); break;
  }
});

// Permissions. Electron grants everything by default, which is how sites end up with
// geolocation, notifications and device access without asking. Policy here:
//  - quietly granted: things that are needed for normal pages and carry no privacy cost
//  - quietly denied: location, notifications, clipboard reads, device access and the rest
//  - asked once per site per session: camera / microphone only (video calls need them)
const ALLOW = new Set([
  'fullscreen', 'pointerLock', 'clipboard-sanitized-write', 'speaker-selection',
]);
const ASK = new Set(['media']);
const mediaDecisions = new Map(); // "origin|kind" -> boolean, remembered until quit
const pending = new Map(); // "origin|kind" -> Promise<boolean>, so one dialog serves simultaneous requests

const originOf = (url) => { try { return new URL(url).origin; } catch { return null; } };

function askMedia(wc, origin, kinds) {
  const key = `${origin}|${kinds.join('+')}`;
  if (mediaDecisions.has(key)) return Promise.resolve(mediaDecisions.get(key));
  if (pending.has(key)) return pending.get(key);
  const state = windows.get(wc.id);
  const what = kinds.map((k) => (k === 'video' ? 'camera' : 'microphone')).join(' and ');
  const promise = dialog.showMessageBox(state ? state.win : undefined, {
    type: 'question',
    buttons: ['Allow', 'Block'],
    defaultId: 1,
    cancelId: 1,
    message: `${origin} wants to use your ${what}.`,
    detail: 'Your choice is remembered until you quit MNML.',
  }).then(({ response }) => {
    const allowed = response === 0;
    mediaDecisions.set(key, allowed);
    pending.delete(key);
    return allowed;
  });
  pending.set(key, promise);
  return promise;
}

function setupPermissions() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (ALLOW.has(permission)) return callback(true);
    if (!ASK.has(permission)) return callback(false); // e.g. geolocation: no prompt, no access
    const origin = originOf(details.requestingUrl);
    const kinds = (details.mediaTypes || []).filter((k) => k === 'audio' || k === 'video');
    if (!origin || !kinds.length || !windows.has(wc.id)) return callback(false);
    return askMedia(wc, origin, kinds).then(callback);
  });
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) => {
    if (ALLOW.has(permission)) return true;
    if (permission === 'media') {
      const kind = details && details.mediaType;
      if (kind === 'audio' || kind === 'video') return mediaDecisions.get(`${requestingOrigin}|${kind}`) === true;
      return false;
    }
    return false;
  });
  // Screen sharing is not supported; fail cleanly instead of showing a broken picker.
  ses.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  ses.setDevicePermissionHandler(() => false);
}

app.whenReady().then(() => {
  setupPermissions();
  if (isMac) {
    // Keep standard Edit roles so copy/paste shortcuts work in the bar on macOS.
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]));
  } else {
    Menu.setApplicationMenu(null);
  }
  createWindow(process.argv.find((a) => /^(https?|file):\/\//.test(a)) || HOME_URL);
  app.on('activate', () => { if (windows.size === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (!isMac) app.quit(); });
