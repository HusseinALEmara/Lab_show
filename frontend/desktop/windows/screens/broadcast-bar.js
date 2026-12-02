// The "your screen is being broadcast" bar: a small always-on-top window, kept out of the
// captured picture, centred at the top of the main screen. It shows while any window
// captures, cannot take the focus from the user's work, and its button stops every capture.
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, screen } = require('electron');
const { appState } = require('../../start/app-state');
const { PAGES, guardNavigation } = require('./pages');

function appLanguage() {
    return String(app.getLocale() || '').toLowerCase().startsWith('ar') ? 'ar' : 'en';
}

function createBroadcastBar({ captureConsent, onChange }) {
    let bar = null;

    function show() {
        if (bar && !bar.isDestroyed()) {
            if (!bar.isVisible()) bar.showInactive();
            return;
        }
        const area = screen.getPrimaryDisplay().workArea;
        const width = 340;
        const height = 48;
        bar = new BrowserWindow({
            width, height,
            x: Math.round(area.x + (area.width - width) / 2),
            y: area.y + 8,
            frame: false, transparent: true, resizable: false, movable: true,
            minimizable: false, maximizable: false, fullscreenable: false,
            skipTaskbar: true, alwaysOnTop: true, focusable: false, show: false,
            webPreferences: {
                preload: path.join(__dirname, '..', '..', 'bridges', 'bar-preload.js'),
                contextIsolation: true, nodeIntegration: false, sandbox: true
            }
        });
        bar.setAlwaysOnTop(true, 'screen-saver');
        bar.setContentProtection(true);
        guardNavigation(bar);
        bar.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        bar.on('closed', () => { bar = null; });
        bar.once('ready-to-show', () => bar && bar.showInactive());
        bar.loadURL(`${pathToFileURL(PAGES.bar).href}?lang=${appLanguage()}`);
    }

    // Shown while something is captured, gone otherwise.
    function update() {
        if (captureConsent.anyActive && !appState.isQuitting) show();
        else if (bar && !bar.isDestroyed()) bar.destroy();
        onChange();
    }

    return { update, isBar: (contents) => Boolean(bar && contents === bar.webContents) };
}

module.exports = { createBroadcastBar };
