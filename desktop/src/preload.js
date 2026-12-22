const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('app', {
  onState: (listener) => ipcRenderer.on('state', (_, state) => listener(state)),
  onStats: (listener) => ipcRenderer.on('stats', (_, stats) => listener(stats)),
  do: (action, value) => ipcRenderer.invoke('do', action, value),
});
