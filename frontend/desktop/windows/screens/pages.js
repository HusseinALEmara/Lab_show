// The app's own pages, and the rules every window follows: it may only show these pages
// (never navigate elsewhere, where a page could reach the bridge and the secret), and it
// is sized to the display it opens on.
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { screen } = require('electron');
const { APP_ROOT } = require('../../config/data-folder');

// Every page the app shows, by name (frontend/pages/<name>/<file>).
const PAGES = {
    home: path.join(APP_ROOT, 'frontend', 'pages', 'home', 'index.html'),
    room: path.join(APP_ROOT, 'frontend', 'pages', 'room', 'room.html'),
    floating: path.join(APP_ROOT, 'frontend', 'pages', 'floating', 'floating.html'),
    bar: path.join(APP_ROOT, 'frontend', 'pages', 'broadcast-bar', 'bar.html'),
    approval: path.join(APP_ROOT, 'frontend', 'pages', 'approval', 'approval.html')
};
const APP_PAGES = Object.values(PAGES);

function isOwnPageUrl(url) {
    try {
        const parsed = new URL(url);
        return parsed.protocol === 'file:' && APP_PAGES.includes(path.resolve(fileURLToPath(parsed)));
    } catch { return false; }
}

function guardNavigation(win) {
    const deny = (event, url) => {
        if (!isOwnPageUrl(url)) {
            event.preventDefault();
            console.warn('[lab-show] blocked navigation to an external page');
        }
    };
    win.webContents.on('will-navigate', (event, url) => deny(event, url));
    win.webContents.on('will-frame-navigate', (event, details) => deny(event, details.url));
}

// A window never overflows a small laptop screen: at most 94% of its work area.
function fittedWindowSize(preferred, minimum, display = screen.getPrimaryDisplay()) {
    const area = (display && display.workArea) || display.workAreaSize || { width: 1280, height: 800 };
    const maxWidth = Math.max(minimum.width, Math.floor(area.width * 0.94));
    const maxHeight = Math.max(minimum.height, Math.floor(area.height * 0.94));
    return {
        width: Math.min(preferred.width, maxWidth),
        height: Math.min(preferred.height, maxHeight),
        minWidth: Math.min(minimum.width, maxWidth),
        minHeight: Math.min(minimum.height, maxHeight)
    };
}

// The same safe settings for every window that shows app pages.
function appWebPreferences(preloadFile) {
    return {
        preload: preloadFile,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false
    };
}

module.exports = { PAGES, isOwnPageUrl, guardNavigation, fittedWindowSize, appWebPreferences };
