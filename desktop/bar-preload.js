// The broadcast bar's only bridge: one button, one message. It gets none of the app's other
// abilities (no host secret, no settings, no links).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('broadcastBar', {
    stop: () => ipcRenderer.send('capture:stop-all')
});
