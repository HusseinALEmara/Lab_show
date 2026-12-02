// What the desktop app holds while it runs: its windows, whether it is quitting, what this
// device is sharing, and its own server's address. Every desktop file reads and changes this
// one object, plus two helpers that every message handler needs.
const appState = {
    mainWindow: null,
    tray: null,
    floatingWindow: null, // the small always-on-top player
    roomOwnerWindow: null, // a separate public-broadcast window (older path, see windows/room-window.js)
    roomWindows: new Set(),
    isQuitting: false,
    outgoingState: { sharing: false, paused: false, controlEnabled: false },
    hostInfo: { port: 0, ips: [] } // this device's own server, with its secret and ICE servers
};

// Messages are accepted only from the app's own windows, never from another page.
function isAppWindow(contents) {
    const { mainWindow, roomWindows } = appState;
    if (mainWindow && !mainWindow.isDestroyed() && contents === mainWindow.webContents) return true;
    for (const win of roomWindows) {
        if (!win.isDestroyed() && contents === win.webContents) return true;
    }
    return false;
}

function sendToRenderer(channel, payload) {
    const { mainWindow } = appState;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

module.exports = { appState, isAppWindow, sendToRenderer };
