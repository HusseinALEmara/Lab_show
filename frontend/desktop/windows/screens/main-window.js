// The main window (the three pages of frontend/pages/home), kept out of the captured
// picture. It may open one kind of child window only: the floating player.
const path = require('node:path');
const { BrowserWindow, screen } = require('electron');
const { appState, sendToRenderer } = require('../../start/app-state');
const { shouldQuitOnWindowClose } = require('../../config/app-lifecycle');
const { isOwnPageUrl, guardNavigation, fittedWindowSize, appWebPreferences } = require('./pages');

// The floating player: small, frameless, always on top, in the lower corner.
function floatingWindowOptions() {
    const { width, height } = screen.getPrimaryDisplay().workAreaSize;
    const fw = Math.min(480, Math.max(260, Math.round(width * 0.3)));
    const fh = Math.min(300, Math.max(160, Math.round(height * 0.26)));
    return {
        width: fw, height: fh, x: width - fw - 20, y: height - fh - 20,
        minWidth: 260, minHeight: 160,
        frame: false, alwaysOnTop: true, skipTaskbar: true, resizable: true, backgroundColor: '#000000',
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
        frameName === 'FloatingPlayer' && isOwnPageUrl(url)
            ? { action: 'allow', overrideBrowserWindowOptions: floatingWindowOptions() }
            : { action: 'deny' }
    ));
    win.webContents.on('did-create-window', (child, details) => {
        if (details.frameName !== 'FloatingPlayer') return;
        appState.floatingWindow = child;
        child.setContentProtection(true);
        child.setAlwaysOnTop(true, 'screen-saver');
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
