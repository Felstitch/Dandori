// Minimal bridge for the desktop app: lets the page match the native title-bar buttons to its theme.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('dandoriApp', {
  setTitleBarColors: (color, symbolColor) => ipcRenderer.send('dandori:titlebar', String(color), String(symbolColor)),
});
