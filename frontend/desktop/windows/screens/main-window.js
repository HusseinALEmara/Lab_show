// The main window (the three pages of frontend/pages/home), kept out of the captured
// picture. It may open one kind of child window only: the floating player.
const path = require('node:path');
const { BrowserWindow, screen } = require('electron');
const { appState, sendToRenderer } = require('../../start/app-state');
const { shouldQuitOnWindowClose } = require('../../config/app-lifecycle');
const { guardNavigation, fittedWindowSize, appWebPreferences } = require('./pages');

// The floating broadcast: small (16:9), frameless and transparent around its soft
// corners, always on top, in the lower corner. Its page is drawn by the main window.
function floatingWindowOptions() {
    const { width, height } = screen.getPrimaryDisplay().workAreaSize;
    const fw = Math.min(480, Math.max(300, Math.round(width * 0.28)));
    const fh = Math.round(fw * 9 / 16);
    return {
        width: fw, height: fh, x: width - fw - 20, y: height - fh - 20,
        frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
        alwaysOnTop: true, skipTaskbar: true, resizable: false, maximizable: false, fullscreenable: false,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
    };
}

function createMainWindow({ icon, quitApplication }) {
    const win = new BrowserWindow({
        ...fittedWindowSize({ width: 1280, height: 800 }, { width: 640, height: 520 }),
        title: 'Lab show',
        icon,
        autoHideMenuBar: true,
        show: false,
        backgroundColor: '#0f172a',
        webPreferences: appWebPreferences(path.join(__dirname, '..', '..', 'bridges', 'preload.js'))
    });
    appState.mainWindow = win;
    win.setContentProtection(true);
    guardNavigation(win);

    win.webContents.setWindowOpenHandler(({ frameName, url }) => (
        frameName === 'FloatingPlayer' && url === 'about:blank'
            ? { action: 'allow', overrideBrowserWindowOptions: floatingWindowOptions() }
            : { action: 'deny' }
    ));
    win.webContents.on('did-create-window', (child, details) => {
        if (details.frameName !== 'FloatingPlayer') return;
        appState.floatingWindow = child;
        // Kept out of every screen capture, like the app itself.
        child.setContentProtection(true);
        child.setAlwaysOnTop(true, 'screen-saver');
        guardNavigation(child);
        child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        child.on('closed', () => {
            appState.floatingWindow = null;
            if (!appState.isQuitting) sendToRenderer('floating:closed');
        });
    });

    // Closing the window quits the app (after restoring notifications and stopping the server).
    win.on('close', (event) => {
        if (shouldQuitOnWindowClose(appState.isQuitting)) {
            event.preventDefault();
            quitApplication();
        }
    });
    win.once('ready-to-show', () => win.show());
    return win;
}

module.exports = { createMainWindow };
