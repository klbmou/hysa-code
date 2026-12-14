const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hysaDesktop', {
  pickFolder: () => ipcRenderer.invoke('dialog:open-directory'),
  platform: process.platform,
});