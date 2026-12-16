// MNML, a minimal Arc-style browser: a borderless window holding one Chromium page,
// with an address bar that slides in only when the pointer touches the top edge.
const {
  app, BaseWindow, WebContentsView, ipcMain, Menu, clipboard, dialog, session, nativeTheme,
} = require('electron');
const path = require('path');

const HOME_URL = 'https://www.google.com';
const SEARCH_URL = 'https://www.google.com/search?q=';
const BAR_COLLAPSED = 6; // invisible hover strip at the top edge, in px
const BAR_EXPANDED = 52;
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

  const state = { win, page, bar, expanded: false, fullscreen: false };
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

  win.on('closed', () => {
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
  state.layout();
  state.bar.webContents.send('bar:expanded', { expanded, focus });
  if (focus) state.bar.webContents.focus();
  else if (!expanded) state.page.webContents.focus();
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

ipcMain.on('bar:hover', (event, expanded) => {
  const state = stateFor(event);
  if (state && state.expanded !== expanded) setExpanded(state, expanded);
});
ipcMain.on('bar:dismiss', (event) => {
  const state = stateFor(event);
  if (state) setExpanded(state, false);
});
ipcMain.on('nav:go', (event, input) => {
  const state = stateFor(event);
  const url = state && toUrl(input);
  if (!url) return;
  state.page.webContents.loadURL(url);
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

// Electron grants every permission by default; ask for the sensitive ones instead.
const ASK = new Set(['media', 'geolocation', 'notifications', 'midi', 'midiSysex', 'hid', 'serial', 'usb', 'display-capture']);
function setupPermissions() {
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (!ASK.has(permission)) return callback(true);
    const state = windows.get(wc.id);
    const origin = (() => { try { return new URL(details.requestingUrl).origin; } catch { return 'This site'; } })();
    const what = permission === 'media' ? `use your ${(details.mediaTypes || ['camera/microphone']).join(' and ')}` : `use ${permission}`;
    dialog.showMessageBox(state ? state.win : undefined, {
      type: 'question',
      buttons: ['Allow', 'Block'],
      defaultId: 1,
      cancelId: 1,
      message: `${origin} wants to ${what}.`,
    }).then(({ response }) => callback(response === 0));
  });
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
