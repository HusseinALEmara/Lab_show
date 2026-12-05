// The side notice of join requests ("ask me first"): a small window above every other
// window at the right edge of the main screen. Screen capture never sees it
// (setContentProtection), so the requests never appear in a broadcast, whoever shares.
// The owner's main window asks to show a request; accept and refuse go back to it.
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, screen } = require('electron');
const { appState, isAppWindow } = require('../../start/app-state');
const { PAGES, guardNavigation } = require('./pages');

const WIDTH = 340;
const ROW_HEIGHT = 74;
const MAX_ROWS = 5;

function appLanguage() {
    return String(app.getLocale() || '').toLowerCase().startsWith('ar') ? 'ar' : 'en';
}

function createApprovalWindow() {
    const requests = new Map(); // requestId -> { requestId, name, kind }
    let win = null;
    let ready = false;

    function ensure() {
        if (win && !win.isDestroyed()) return win;
        ready = false;
        win = new BrowserWindow({
            width: WIDTH, height: ROW_HEIGHT + 16,
            frame: false, transparent: true, resizable: false, movable: true,
            minimizable: false, maximizable: false, fullscreenable: false,
            skipTaskbar: true, alwaysOnTop: true, focusable: true, show: false,
            webPreferences: {
                preload: path.join(__dirname, '..', '..', 'bridges', 'approval-preload.js'),
                contextIsolation: true, nodeIntegration: false, sandbox: true,
                // A hidden window is held back by Chromium; the notice must react at once.
                backgroundThrottling: false
            }
        });
        win.setAlwaysOnTop(true, 'screen-saver');
        win.setContentProtection(true);
        guardNavigation(win);
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        win.on('closed', () => { win = null; ready = false; });
        win.webContents.once('did-finish-load', () => { ready = true; render(); });
        // Shown (transparent, still empty) before its page loads: a hidden transparent window's
        // page took 40-50 s to load on Windows (measured 2026-12-05), so requests came late.
        const area = screen.getPrimaryDisplay().workArea;
        win.setBounds({ x: area.x + area.width - WIDTH - 12, y: area.y + 12, width: WIDTH, height: ROW_HEIGHT + 16 });
        win.showInactive();
        win.loadURL(`${pathToFileURL(PAGES.approval).href}?lang=${appLanguage()}`);
        return win;
    }

    function render() {
        if (!requests.size) {
            if (win && !win.isDestroyed()) win.hide();
            return;
        }
        const current = ensure();
        if (!ready) return;
        const rows = Math.min(requests.size, MAX_ROWS);
        const area = screen.getPrimaryDisplay().workArea;
        const height = rows * ROW_HEIGHT + 16;
        current.setBounds({ x: area.x + area.width - WIDTH - 12, y: area.y + 12, width: WIDTH, height });
        current.webContents.send('approval:list', Array.from(requests.values()).slice(0, MAX_ROWS));
        if (!current.isVisible()) current.showInactive();
    }

    function register() {
        ipcMain.on('approval:show', (event, request) => {
            if (!isAppWindow(event.sender) || !request || typeof request.requestId !== 'string') return;
            requests.set(request.requestId, {
                requestId: request.requestId.slice(0, 32),
                name: String(request.name || '').slice(0, 80),
                kind: request.kind === 'room' ? 'room' : 'session'
            });
            render();
        });
        ipcMain.on('approval:gone', (event, requestId) => {
            if (!isAppWindow(event.sender)) return;
            requests.delete(String(requestId || ''));
            render();
        });
        // Only the notice itself may answer.
        ipcMain.on('approval:decide', (event, { requestId, accept } = {}) => {
            if (!win || event.sender !== win.webContents || !requests.has(String(requestId))) return;
            requests.delete(String(requestId));
            const { mainWindow } = appState;
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('approval:decision', { requestId: String(requestId), accept: accept === true });
            }
            render();
        });
    }

    return { register, isNotice: (contents) => Boolean(win && contents === win.webContents) };
}

module.exports = { createApprovalWindow };
