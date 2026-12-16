// Narrow bridge between the address bar UI and the main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('browser', {
  hover: (expanded) => ipcRenderer.send('bar:hover', expanded),
  dismiss: () => ipcRenderer.send('bar:dismiss'),
  go: (input) => ipcRenderer.send('nav:go', input),
  cmd: (name) => ipcRenderer.send('nav:cmd', name),
  onState: (fn) => ipcRenderer.on('nav:state', (_e, s) => fn(s)),
  onExpanded: (fn) => ipcRenderer.on('bar:expanded', (_e, s) => fn(s)),
});
