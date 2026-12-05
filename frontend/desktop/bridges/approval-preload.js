// The join-request notice's only bridge: the list it shows, and accept or refuse. It gets
// none of the app's other abilities (no host secret, no keys, no settings).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('joinNotice', {
    onList: (callback) => ipcRenderer.on('approval:list', (_event, list) => callback(Array.isArray(list) ? list : [])),
    decide: (requestId, accept) => ipcRenderer.send('approval:decide', { requestId, accept: accept === true })
});
