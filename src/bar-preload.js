// Narrow bridge between the address bar UI and the main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('browser', {
  focus: (focused) => ipcRenderer.send('bar:focus', focused),
  drag: (active) => ipcRenderer.send('win:drag', active),
  dismiss: () => ipcRenderer.send('bar:dismiss'),
  go: (input) => ipcRenderer.send('nav:go', input),
  selectTab: (id) => ipcRenderer.send('tab:select', id),
  closeTab: (id) => ipcRenderer.send('tab:close', id),
  cmd: (name) => ipcRenderer.send('nav:cmd', name),
  onState: (fn) => ipcRenderer.on('nav:state', (_e, s) => fn(s)),
  onExpanded: (fn) => ipcRenderer.on('bar:expanded', (_e, s) => fn(s)),
});
