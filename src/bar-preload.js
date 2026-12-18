// Narrow bridge between the address bar UI and the main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('browser', {
  focus: (focused) => ipcRenderer.send('bar:focus', focused),
  drag: (active) => ipcRenderer.send('win:drag', active),
  dismiss: () => ipcRenderer.send('bar:dismiss'),
  go: (input) => ipcRenderer.send('nav:go', input),
  selectTab: (id) => ipcRenderer.send('tab:select', id),
  closeTab: (id) => ipcRenderer.send('tab:close', id),
  findQuery: (text, forward) => ipcRenderer.send('find:query', { text, forward }),
  findNext: (text, forward) => ipcRenderer.send('find:next', { text, forward }),
  findStop: () => ipcRenderer.send('find:stop'),
  toggleBookmark: () => ipcRenderer.send('bookmark:toggle'),
  revealDownload: () => ipcRenderer.send('download:reveal'),
  onFindOpen: (fn) => ipcRenderer.on('find:open', () => fn()),
  onFindResult: (fn) => ipcRenderer.on('find:result', (_e, r) => fn(r)),
  answerPrompt: (answer) => ipcRenderer.send('perm:answer', answer),
  permissionsMenu: () => ipcRenderer.send('perm:menu'),
  cmd: (name) => ipcRenderer.send('nav:cmd', name),
  onState: (fn) => ipcRenderer.on('nav:state', (_e, s) => fn(s)),
  onExpanded: (fn) => ipcRenderer.on('bar:expanded', (_e, s) => fn(s)),
});
