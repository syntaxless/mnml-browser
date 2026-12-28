// MNML, a minimal Arc-style browser: a borderless window holding one Chromium page,
// with an address bar that slides in only when the pointer touches the top edge.
const {
  app, BaseWindow, WebContentsView, ipcMain, Menu, clipboard, dialog, session, nativeTheme, screen, shell,
} = require('electron');
const path = require('path');
const fs = require('fs');

const HOME_URL = 'https://www.google.com';
const SEARCH_URL = 'https://www.google.com/search?q=';
const BAR_COLLAPSED = 3; // thin strip that only carries the load-progress line, in px
const BAR_EXPANDED = 52;
const PROMPT_ROW = 38; // extra height while a permission chip is showing
const PROMPT_TIMEOUT = 15000; // ms before an unanswered chip goes away (counts as dismissed)
const GESTURE_WINDOW = 10000; // ms after a click/keypress in a tab during which it may prompt
const TABS_ROW = 34; // extra height for the tab strip, shown when there is more than one tab
const HOT_ZONE = 16; // pointer within this many px of the top edge reveals the bar
const REVEAL_DWELL = 60; // ms the pointer must rest in the hot zone (ignores fly-bys)
const EDGE_ZONE = 3; // touching the very top edge reveals immediately, no dwell
const HIDE_DELAY = 700; // ms the pointer must stay away before the bar hides
const CORNER_RADIUS = 10; // our own corner rounding on Windows/Linux (macOS uses the native one), in px
const isMac = process.platform === 'darwin';

// Some sites (Google sign-in, a few streaming services) reject the default
// "Electron/x.y" user agent, so present as plain Chrome.
app.userAgentFallback = app.userAgentFallback
  .replace(/\sElectron\/\S+/, '')
  .replace(new RegExp(`\\s${app.getName()}/\\S+`), '');

app.setName('MNML'); // after the user-agent cleanup, which strips the package name token

const windows = new Map(); // webContents id (bar or any tab) -> window state

function toUrl(input) {
  const text = input.trim();
  if (!text) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) || /^(about|data|file|view-source):/i.test(text)) return text;
  if (/^localhost(:\d+)?(\/|$)/i.test(text)) return `http://${text}`;
  if (!/\s/.test(text) && /^[^\s/]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(text)) return `https://${text}`;
  return SEARCH_URL + encodeURIComponent(text);
}

// --- Windows and tabs ----------------------------------------------------------
// One window holds several tabs; each tab is its own WebContentsView stacked in the
// window, with only the active one visible. The bar view floats above all of them.
const allStates = new Set();
let quitting = false;

const sessionFile = () => path.join(app.getPath('userData'), 'session.json');
let saveTimer = null;
function saveSession() {
  if (quitting) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(writeSession, 400);
}
function writeSession() {
  clearTimeout(saveTimer);
  const data = [...allStates].filter((st) => !st.win.isDestroyed()).map((st) => ({
    bounds: st.win.isMaximized() ? st.normalBounds : st.win.getBounds(),
    active: st.tabs.indexOf(st.active),
    tabs: st.tabs.map((t) => t.view.webContents.getURL()).filter((u) => /^(https?|file):/i.test(u)),
  })).filter((w) => w.tabs.length);
  if (!data.length) return;
  try { fs.writeFileSync(sessionFile(), JSON.stringify(data)); } catch { /* best effort */ }
}
function readSession() {
  if (process.env.MNML_NO_RESTORE) return [];
  try {
    const data = JSON.parse(fs.readFileSync(sessionFile(), 'utf8'));
    return Array.isArray(data) ? data.filter((w) => w && Array.isArray(w.tabs) && w.tabs.length) : [];
  } catch { return []; }
}

function createWindow(urls = [HOME_URL], { bounds, active = 0 } = {}) {
  const win = new BaseWindow({
    width: 1280,
    height: 820,
    ...(bounds || {}),
    minWidth: 400,
    minHeight: 300,
    show: false,
    ...(isMac
      ? {
        // Native window: macOS draws its own corner radius and shadow. The title bar is
        // hidden (content runs edge to edge) and the stock traffic lights are removed below.
        titleBarStyle: 'hidden',
        backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#ffffff',
      }
      : {
        frame: false, // no title bar, no OS chrome
        transparent: true, // lets our own rounded corners show the desktop behind them
        backgroundColor: '#00000000',
      }),
  });
  if (isMac) win.setWindowButtonVisibility(false);

  const bar = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'bar-preload.js'),
      sandbox: true,
      contextIsolation: true,
    },
  });
  bar.setBackgroundColor('#00000000'); // transparent, so it floats over the page
  win.contentView.addChildView(bar);

  const state = {
    win, bar, tabs: [], active: null, normalBounds: win.getBounds(),
    expanded: false, fullscreen: false, barFocused: false, suppress: false, hotSince: null, leaveAt: null, drag: null, prompts: [],
  };
  Object.defineProperty(state, 'page', { get: () => state.active.view });
  allStates.add(state);
  windows.set(bar.webContents.id, state);

  const barHeight = () => {
    if (state.fullscreen) return 0;
    if (!state.expanded) return BAR_COLLAPSED;
    return BAR_EXPANDED + (state.tabs.length > 1 ? TABS_ROW : 0) + (state.prompts.length ? PROMPT_ROW : 0);
  };
  state.keepZone = () => barHeight() + 24;
  state.layout = () => {
    const { width, height } = win.getContentBounds();
    // Square corners when the window fills the screen, rounded otherwise.
    const radius = isMac || win.isMaximized() || win.isFullScreen() ? 0 : CORNER_RADIUS;
    for (const t of state.tabs) {
      t.view.setBorderRadius(radius);
      t.view.setBounds({ x: 0, y: 0, width, height });
    }
    bar.setBorderRadius(radius);
    bar.setBounds({ x: 0, y: 0, width, height: barHeight() });
  };
  win.on('resize', state.layout);
  for (const ev of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) win.on(ev, state.layout);
  for (const ev of ['resize', 'move']) {
    win.on(ev, () => { if (!win.isMaximized() && !win.isFullScreen()) state.normalBounds = win.getBounds(); saveSession(); });
  }

  state.sendState = () => {
    if (bar.webContents.isDestroyed() || !state.active) return;
    const wc = state.active.view.webContents;
    bar.webContents.send('nav:state', {
      url: wc.getURL(),
      title: wc.getTitle(),
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      maximized: win.isMaximized(),
      isMac,
      bookmarked: bookmarks.some((b) => b.url === wc.getURL()),
      bookmarks: bookmarks.slice(0, 200),
      download: state.download || null,
      prompt: state.prompts[0] ? { origin: state.prompts[0].origin, what: state.prompts[0].what } : null,
      hasPerms: hasDecisions(originOf(wc.getURL())),
      tabs: state.tabs.map((t) => ({
        id: t.id,
        title: t.view.webContents.getTitle() || hostOf(t.view.webContents.getURL()) || 'New Tab',
        active: t === state.active,
        loading: t.view.webContents.isLoading(),
      })),
    });
  };
  win.on('maximize', state.sendState);
  win.on('unmaximize', state.sendState);
  bar.webContents.on('did-finish-load', state.sendState);
  bar.webContents.on('before-input-event', (e, input) => handleShortcut(state, e, input));

  win.on('close', () => {
    // Closing one of several windows forgets it; the last one is kept so it comes back next launch.
    if (!quitting && allStates.size > 1) { allStates.delete(state); writeSession(); }
  });
  win.on('closed', () => {
    clearInterval(state.watcher);
    stopDrag(state);
    for (const pr of state.prompts.splice(0)) { clearTimeout(pr.timer); pr.resolve('dismiss'); }
    allStates.delete(state);
    for (const t of state.tabs) { windows.delete(t.view.webContents.id); t.view.webContents.close(); }
    windows.delete(bar.webContents.id);
    bar.webContents.close();
  });

  state.watcher = setInterval(() => watchPointer(state), 50);
  bar.webContents.loadFile(path.join(__dirname, 'bar.html'));

  const list = urls.length ? urls : [null];
  list.forEach((u, i) => createTab(state, u, { activate: i === Math.min(active, list.length - 1) }));
  win.show();
  return state;
}

const hostOf = (u) => { try { return new URL(u).host.replace(/^www\./, ''); } catch { return ''; } };
let tabSeq = 0;

function createTab(state, url, { activate = true } = {}) {
  const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true } });
  view.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#ffffff');
  const tab = { id: ++tabSeq, view };
  const wc = view.webContents;
  const { win, bar } = state;

  state.tabs.push(tab);
  windows.set(wc.id, state);
  win.contentView.addChildView(view);
  win.contentView.addChildView(bar); // re-adding moves the bar back on top
  view.setVisible(false);

  const refresh = () => { if (tab === state.active) state.sendState(); };
  for (const ev of ['did-start-loading', 'did-stop-loading', 'did-navigate', 'did-navigate-in-page']) {
    wc.on(ev, () => { refresh(); if (ev.startsWith('did-navigate')) saveSession(); });
  }
  wc.on('page-title-updated', (_e, title) => { state.sendState(); if (tab === state.active) state.win.setTitle(title); });

  // HTML5 fullscreen (video players etc.): hide the bar entirely.
  wc.on('enter-html-full-screen', () => { state.fullscreen = true; win.setFullScreen(true); state.layout(); });
  wc.on('leave-html-full-screen', () => { state.fullscreen = false; win.setFullScreen(false); state.layout(); });

  // target=_blank and window.open open a new tab in this window.
  wc.setWindowOpenHandler(({ url: target }) => {
    createTab(state, target);
    return { action: 'deny' };
  });
  wc.on('found-in-page', (_e, r) => {
    if (tab === state.active) bar.webContents.send('find:result', { active: r.activeMatchOrdinal, total: r.matches });
  });
  wc.on('input-event', (_e, ev) => {
    if (['mouseDown', 'keyDown', 'rawKeyDown', 'touchStart'].includes(ev.type)) tab.lastInput = Date.now();
  });
  wc.on('context-menu', (_e, params) => pageContextMenu(state, tab, params));
  wc.on('before-input-event', (e, input) => handleShortcut(state, e, input));

  state.layout();
  if (url) wc.loadURL(url);
  if (activate) activateTab(state, tab, { focusBar: !url });
  else state.sendState();
  saveSession();
  return tab;
}

function activateTab(state, tab, { focusBar = false } = {}) {
  if (!tab) return;
  state.active = tab;
  for (const t of state.tabs) t.view.setVisible(t === tab);
  state.win.setTitle(tab.view.webContents.getTitle());
  state.layout();
  state.sendState();
  if (focusBar) setExpanded(state, true, { focus: true });
  else tab.view.webContents.focus();
  saveSession();
}

function closeTab(state, tab) {
  const i = state.tabs.indexOf(tab);
  if (i < 0) return;
  if (state.tabs.length === 1) { state.win.close(); return; }
  state.tabs.splice(i, 1);
  windows.delete(tab.view.webContents.id);
  state.win.contentView.removeChildView(tab.view);
  tab.view.webContents.close();
  if (state.active === tab) activateTab(state, state.tabs[Math.min(i, state.tabs.length - 1)]);
  else { state.layout(); state.sendState(); }
  saveSession();
}

function cycleTab(state, delta) {
  const n = state.tabs.length;
  activateTab(state, state.tabs[(state.tabs.indexOf(state.active) + delta + n) % n]);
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
  const inKeep = inX && dy >= 0 && dy < state.keepZone();

  if (!state.expanded) {
    if (!inKeep) state.suppress = false; // re-arm once the pointer has left after a navigation
    if (inHot && !state.suppress) {
      state.hotSince = state.hotSince || now;
      if (dy < EDGE_ZONE || now - state.hotSince >= REVEAL_DWELL) setExpanded(state, true);
    } else {
      state.hotSince = null;
    }
  } else if (state.barFocused || inKeep || state.prompts.length) {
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
  const wc = state.active.view.webContents;
  const nav = wc.navigationHistory;
  let handled = true;
  if (mod && key === 'l') setExpanded(state, true, { focus: true });
  else if (mod && key === 'f') { setExpanded(state, true, { focus: true }); state.bar.webContents.send('find:open'); }
  else if (mod && key === 'd') toggleBookmark(state);
  else if (mod && input.shift && key === 'p') permissionsMenu(state);
  else if (mod && key === 'n') createWindow([]);
  else if (mod && key === 't') createTab(state, null);
  else if (mod && key === 'w') closeTab(state, state.active);
  else if (mod && input.shift && key === 'w') state.win.close();
  else if (input.control && key === 'tab') cycleTab(state, input.shift ? -1 : 1);
  else if (mod && input.shift && (key === '[' || key === '{')) cycleTab(state, -1);
  else if (mod && input.shift && (key === ']' || key === '}')) cycleTab(state, 1);
  else if (mod && !input.shift && !input.alt && /^[1-9]$/.test(key)) {
    activateTab(state, key === '9' ? state.tabs[state.tabs.length - 1] : state.tabs[Number(key) - 1]);
  }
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

function pageContextMenu(state, tab, params) {
  const wc = tab.view.webContents;
  const items = [];
  if (params.linkURL) {
    items.push(
      { label: 'Open Link in New Tab', click: () => createTab(state, params.linkURL, { activate: false }) },
      { label: 'Copy Link', click: () => clipboard.writeText(params.linkURL) },
      { type: 'separator' },
    );
  }
  if (params.hasImageContents && params.srcURL) {
    items.push(
      { label: 'Open Image in New Tab', click: () => createTab(state, params.srcURL) },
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

// --- Bookmarks -----------------------------------------------------------------
// A plain JSON list in the user-data folder: [{ url, title }].
const bookmarksFile = () => path.join(app.getPath('userData'), 'bookmarks.json');
let bookmarks = [];
function loadBookmarks() {
  try { bookmarks = JSON.parse(fs.readFileSync(bookmarksFile(), 'utf8')).filter((b) => b && b.url); } catch { bookmarks = []; }
}
function toggleBookmark(state) {
  const wc = state.active.view.webContents;
  const url = wc.getURL();
  if (!/^(https?|file):/i.test(url)) return;
  const i = bookmarks.findIndex((b) => b.url === url);
  if (i >= 0) bookmarks.splice(i, 1);
  else bookmarks.push({ url, title: wc.getTitle() || hostOf(url) });
  try { fs.writeFileSync(bookmarksFile(), JSON.stringify(bookmarks)); } catch { /* best effort */ }
  for (const st of allStates) st.sendState();
}

// --- Downloads -----------------------------------------------------------------
// Files go straight to the Downloads folder (no save dialog). The bar shows one small
// progress pill for the latest download; clicking it once finished reveals the file.
function uniquePath(dir, name) {
  const { name: base, ext } = path.parse(name);
  let candidate = path.join(dir, name);
  for (let n = 1; fs.existsSync(candidate); n += 1) candidate = path.join(dir, `${base} (${n})${ext}`);
  return candidate;
}
function setupDownloads() {
  session.defaultSession.on('will-download', (_event, item, wc) => {
    const savePath = uniquePath(app.getPath('downloads'), item.getFilename());
    item.setSavePath(savePath);
    const state = windows.get(wc.id);
    const push = (done, ok) => {
      if (!state) return;
      state.download = {
        name: path.basename(savePath), path: savePath, done, ok,
        percent: item.getTotalBytes() ? Math.round((item.getReceivedBytes() / item.getTotalBytes()) * 100) : -1,
      };
      state.sendState();
      if (done && !state.expanded) { setExpanded(state, true); state.leaveAt = Date.now(); } // flash it briefly
    };
    push(false, false);
    item.on('updated', () => push(false, false));
    item.once('done', (_e, result) => push(true, result === 'completed'));
  });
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
ipcMain.on('tab:select', (event, id) => {
  const state = stateFor(event);
  const tab = state && state.tabs.find((t) => t.id === id);
  if (tab) activateTab(state, tab);
});
ipcMain.on('tab:close', (event, id) => {
  const state = stateFor(event);
  const tab = state && state.tabs.find((t) => t.id === id);
  if (tab) closeTab(state, tab);
});
ipcMain.on('find:query', (event, { text, forward }) => {
  const state = stateFor(event);
  if (!state) return;
  const wc = state.page.webContents;
  if (text) wc.findInPage(text, { forward, findNext: false }); else wc.stopFindInPage('clearSelection');
});
ipcMain.on('find:next', (event, { text, forward }) => {
  const state = stateFor(event);
  if (state && text) state.page.webContents.findInPage(text, { forward, findNext: true });
});
ipcMain.on('find:stop', (event) => {
  const state = stateFor(event);
  if (state) state.page.webContents.stopFindInPage('clearSelection');
});
ipcMain.on('bookmark:toggle', (event) => {
  const state = stateFor(event);
  if (state) toggleBookmark(state);
});
ipcMain.on('download:reveal', (event) => {
  const state = stateFor(event);
  if (state && state.download && state.download.done && state.download.ok) shell.showItemInFolder(state.download.path);
});
ipcMain.on('perm:answer', (event, answer) => {
  const state = stateFor(event);
  if (state && ['allow', 'block', 'dismiss'].includes(answer)) answerPrompt(state, answer);
});
ipcMain.on('perm:menu', (event) => {
  const state = stateFor(event);
  if (state) permissionsMenu(state);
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
    case 'newtab': createTab(state, null); break;
    case 'minimize': win.minimize(); break;
    case 'maximize': win.isMaximized() ? win.unmaximize() : win.maximize(); break;
  }
});

// Permissions. Electron grants everything by default, which is how sites end up with
// notifications and device access without asking. Policy here:
//  - quietly granted: things that are needed for normal pages and carry no privacy cost
//  - asked once per site with a small in-bar chip, then remembered (userData/permissions.json):
//    camera, microphone, location and notifications
//  - quietly denied: clipboard reads, device access and the rest
const ALLOW = new Set([
  'fullscreen', 'pointerLock', 'clipboard-sanitized-write', 'speaker-selection',
]);
const LABELS = {
  geolocation: 'location', notifications: 'notifications', video: 'camera', audio: 'microphone',
};
const permFile = () => path.join(app.getPath('userData'), 'permissions.json');
let decisions = {}; // "origin|kind" -> boolean
const pending = new Map(); // "origin|kind" -> Promise<boolean>, so one dialog serves simultaneous requests

const originOf = (url) => { try { return new URL(url).origin; } catch { return null; } };
function loadDecisions() {
  try { decisions = JSON.parse(fs.readFileSync(permFile(), 'utf8')) || {}; } catch { decisions = {}; }
}
function remember(key, allowed) {
  decisions[key] = allowed;
  try { fs.writeFileSync(permFile(), JSON.stringify(decisions)); } catch { /* best effort */ }
}

const dismissed = new Set(); // "origin|kind" the user ignored or closed this session: not asked again
const hasDecisions = (origin) => !!origin && Object.keys(decisions).some((k) => k.startsWith(`${origin}|`));

// Shows a small chip in the bar (no modal dialog) and resolves 'allow' | 'block' | 'dismiss'.
function showChip(state, origin, what) {
  return new Promise((resolve) => {
    const prompt = { origin, what, resolve };
    prompt.timer = setTimeout(() => answerPrompt(state, 'dismiss'), PROMPT_TIMEOUT);
    state.prompts.push(prompt);
    state.layout();
    state.sendState();
    if (!state.expanded) setExpanded(state, true);
  });
}
function answerPrompt(state, answer) {
  const prompt = state.prompts.shift();
  if (!prompt) return;
  clearTimeout(prompt.timer);
  state.layout();
  state.sendState();
  prompt.resolve(answer);
}

// Chrome-like behaviour: a site is asked at most once. Requests are only surfaced when
// they follow a real click or keypress in the active tab; anything else (page-load
// prompts, background tabs) is denied quietly without recording a decision, so the site
// can still ask properly later. Block is remembered; ignoring the chip silences the site
// for the rest of the session.
async function askPermission(wc, origin, kinds) {
  const undecided = kinds.filter((k) => !(`${origin}|${k}` in decisions));
  if (undecided.length) {
    const state = windows.get(wc.id);
    const tab = state && state.tabs.find((t) => t.view.webContents === wc);
    if (!tab || tab !== state.active) return false;
    if (undecided.some((k) => dismissed.has(`${origin}|${k}`))) return false;
    if (!tab.lastInput || Date.now() - tab.lastInput > GESTURE_WINDOW) return false;
    const key = `${origin}|${undecided.join('+')}`;
    if (!pending.has(key)) {
      const what = undecided.map((k) => LABELS[k]).join(' and ');
      pending.set(key, showChip(state, origin, what).then((answer) => {
        for (const k of undecided) {
          if (answer === 'dismiss') dismissed.add(`${origin}|${k}`);
          else remember(`${origin}|${k}`, answer === 'allow');
        }
        pending.delete(key);
      }));
    }
    await pending.get(key);
  }
  return kinds.every((k) => decisions[`${origin}|${k}`] === true);
}

// Review / reset: a native menu for the current site's saved choices, plus reset-all.
function permissionsMenu(state) {
  const origin = originOf(state.active.view.webContents.getURL());
  const items = [];
  const set = (key, value) => {
    if (value === null) { delete decisions[key]; dismissed.delete(key); } else decisions[key] = value;
    try { fs.writeFileSync(permFile(), JSON.stringify(decisions)); } catch { /* best effort */ }
    state.sendState();
  };
  if (origin) {
    for (const kind of Object.keys(LABELS)) {
      const key = `${origin}|${kind}`;
      if (!(key in decisions)) continue;
      items.push({
        label: `${LABELS[kind][0].toUpperCase()}${LABELS[kind].slice(1)}: ${decisions[key] ? 'Allowed' : 'Blocked'}`,
        submenu: [
          { label: 'Allow', type: 'radio', checked: decisions[key] === true, click: () => set(key, true) },
          { label: 'Block', type: 'radio', checked: decisions[key] === false, click: () => set(key, false) },
          { label: 'Ask again', click: () => set(key, null) },
        ],
      });
    }
  }
  if (!items.length) items.push({ label: origin ? `No saved permissions for ${origin}` : 'No saved permissions', enabled: false });
  items.push({ type: 'separator' }, {
    label: 'Reset all site permissions',
    click: () => { decisions = {}; dismissed.clear(); set('', null); },
  });
  Menu.buildFromTemplate(items).popup({ window: state.win });
}

function setupPermissions() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (ALLOW.has(permission)) return callback(true);
    let kinds = [];
    if (permission === 'geolocation' || permission === 'notifications') kinds = [permission];
    else if (permission === 'media') kinds = (details.mediaTypes || []).filter((k) => k === 'audio' || k === 'video');
    const origin = originOf(details.requestingUrl);
    if (!kinds.length || !origin || !windows.has(wc.id)) return callback(false);
    return askPermission(wc, origin, kinds).then(callback);
  });
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) => {
    if (ALLOW.has(permission)) return true;
    if (permission === 'geolocation' || permission === 'notifications') return decisions[`${requestingOrigin}|${permission}`] === true;
    if (permission === 'media') {
      const kind = details && details.mediaType;
      return (kind === 'audio' || kind === 'video') && decisions[`${requestingOrigin}|${kind}`] === true;
    }
    return false;
  });
  // Screen sharing is not supported; fail cleanly instead of showing a broken picker.
  ses.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  ses.setDevicePermissionHandler(() => false);
}

app.whenReady().then(() => {
  loadDecisions();
  setupPermissions();
  setupDownloads();
  loadBookmarks();
  if (isMac) {
    // Keep standard Edit roles so copy/paste shortcuts work in the bar on macOS.
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]));
  } else {
    Menu.setApplicationMenu(null);
  }
  const restored = readSession();
  const arg = process.argv.find((a) => /^(https?|file):\/\//.test(a));
  restored.forEach((w) => createWindow(w.tabs, { bounds: w.bounds, active: w.active }));
  if (arg) createWindow([arg]);
  else if (!restored.length) createWindow([HOME_URL]);
  app.on('activate', () => { if (allStates.size === 0) createWindow([HOME_URL]); });
});

app.on('before-quit', () => { writeSession(); quitting = true; });
app.on('window-all-closed', () => { if (!isMac) app.quit(); });
