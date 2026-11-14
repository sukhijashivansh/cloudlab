// Bridge for the startup screen only. The console itself talks to its own local server.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cloudlab', {
  onState: (cb) => ipcRenderer.on('state', (_e, s) => cb(s)),
  consent: (allow) => ipcRenderer.send('consent', allow),
  retry: () => ipcRenderer.send('retry'),
  activate: (key) => ipcRenderer.invoke('activate', key),
  buy: () => ipcRenderer.send('buy'),
  open: (url) => ipcRenderer.send('open', url),
  platform: process.platform,
});
