// The floating toolbar's only bridge: its state, and its few buttons. It gets none of the
// app's other abilities (no host secret, no keys, no settings, no links).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('broadcastBar', {
    onState: (callback) => ipcRenderer.on('bar:state', (_event, state) => callback(state || {})),
    mic: () => ipcRenderer.send('bar:mic'),
    pause: () => ipcRenderer.send('bar:pause'),
    askStop: (open) => ipcRenderer.send('bar:confirm', open === true),
    stop: () => ipcRenderer.send('capture:stop-all'),
    decide: (requestId, accept) => ipcRenderer.send('bar:decide', { requestId, accept: accept === true }),
    hide: (requestId) => ipcRenderer.send('bar:hide-request', requestId),
    // Dragging: the pointer's place on the screen; the main process moves the window.
    drag: (phase, x, y) => ipcRenderer.send('bar:drag', { phase: String(phase), x: Number(x), y: Number(y) })
});
