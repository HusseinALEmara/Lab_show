// A separate public-broadcast window (frontend/pages/room). The main screen now runs its
// broadcasts inside its own page and no longer opens this window; the path is kept, with
// the same rules (own pages only, no capture without the click that opened it).
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { ipcMain, BrowserWindow } = require('electron');
const { appState, sendToRenderer } = require('../../start/app-state');
const { createAppIcon } = require('../tray/app-icon');
const { PAGES, guardNavigation, fittedWindowSize, appWebPreferences } = require('./pages');

const ROOM_QUERY_KEYS = [
    'role', 'lang', 'host', 'port', 'web', 'code', 'token', 'mode', 'name', 'title', 'duration',
    'fromSession', 'publicMaxViewers'
];

function sendRoomOwnerState() {
    const { roomOwnerWindow } = appState;
    sendToRenderer('room:owner-state', { active: Boolean(roomOwnerWindow && !roomOwnerWindow.isDestroyed()) });
}

function registerRoomWindow({ captureConsent, broadcastBar, updateNotificationGuard }) {
    ipcMain.handle('room:open', (event, params = {}) => {
        const { mainWindow } = appState;
        if (!mainWindow || event.sender !== mainWindow.webContents) return { ok: false, error: 'host-only' };
        const role = params.role === 'owner' ? 'owner' : 'viewer';
        if (role === 'owner') {
            const current = appState.roomOwnerWindow;
            if (current && !current.isDestroyed()) {
                current.focus();
                return { ok: true, existing: true };
            }
            if (appState.outgoingState.sharing) return { ok: false, error: 'sending-active' };
        }
        const win = new BrowserWindow({
            ...fittedWindowSize({ width: 1200, height: 780 }, { width: 640, height: 480 }),
            title: 'Lab show',
            icon: createAppIcon(),
            autoHideMenuBar: true,
            backgroundColor: '#050707',
            webPreferences: appWebPreferences(path.join(__dirname, '..', '..', 'bridges', 'preload.js'))
        });
        // Kept out of the shared screen (no picture-in-picture loop).
        win.setContentProtection(true);
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        guardNavigation(win);
        appState.roomWindows.add(win);
        if (role === 'owner') {
            appState.roomOwnerWindow = win;
            // Opening the public broadcast was the person's click: it arms this window's capture.
            captureConsent.arm(win.webContents.id);
            const id = win.webContents.id;
            win.webContents.once('destroyed', () => {
                captureConsent.forget(id);
                broadcastBar.update();
            });
        }
        win.on('closed', () => {
            appState.roomWindows.delete(win);
            if (appState.roomOwnerWindow === win) {
                appState.roomOwnerWindow = null;
                updateNotificationGuard();
                sendRoomOwnerState();
            }
        });
        const query = {};
        for (const key of ROOM_QUERY_KEYS) {
            if (params[key] !== undefined && params[key] !== null) query[key] = String(params[key]);
        }
        query.role = role;
        win.loadURL(`${pathToFileURL(PAGES.room).href}?${new URLSearchParams(query)}`);
        sendRoomOwnerState();
        updateNotificationGuard();
        return { ok: true };
    });
}

module.exports = { registerRoomWindow };
