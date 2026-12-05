// The app's settings (settings.json in its data folder) and the one that matters while
// sharing: hiding Windows pop-up notifications while this device's screen is broadcast,
// when the person asked for it, restored afterwards (and after any crash).
const path = require('node:path');
const fs = require('node:fs');
const { app, ipcMain } = require('electron');
const { appState, isAppWindow } = require('../start/app-state');
const institution = require('../config/institution-settings');

const DEFAULTS = { blockNotifications: false };

function createSettings({ notificationGuard, captureConsent }) {
    let settings = { ...DEFAULTS };
    const file = () => path.join(app.getPath('userData'), 'settings.json');

    function load() {
        try {
            const saved = JSON.parse(fs.readFileSync(file(), 'utf8'));
            settings = { ...DEFAULTS, blockNotifications: Boolean(saved.blockNotifications) };
        } catch (error) {
            settings = { ...DEFAULTS };
        }
    }

    function save() {
        try {
            fs.mkdirSync(path.dirname(file()), { recursive: true });
            fs.writeFileSync(file(), JSON.stringify(settings, null, 2));
        } catch (error) {
            console.error('settings', error);
        }
    }

    function updateNotificationGuard() {
        const { roomOwnerWindow, outgoingState } = appState;
        const broadcasting = captureConsent.anyActive || outgoingState.sharing ||
            Boolean(roomOwnerWindow && !roomOwnerWindow.isDestroyed());
        if (settings.blockNotifications && broadcasting) notificationGuard.suppress();
        else notificationGuard.restore();
    }

    const view = () => ({ ...settings, notificationsSupported: process.platform === 'win32' });

    function register() {
        ipcMain.handle('settings:get', (event) => (isAppWindow(event.sender) ? view() : null));
        ipcMain.handle('settings:set', (event, changes = {}) => {
            if (!isAppWindow(event.sender)) return null;
            if (typeof changes.blockNotifications === 'boolean') settings.blockNotifications = changes.blockNotifications;
            save();
            updateNotificationGuard();
            return view();
        });

        // The institution's fixed address (its own domain and Cloudflare tunnel token). It is
        // saved in the data folder and used from the next start; the token is never sent back.
        const institutionFile = () => path.join(app.getPath('userData'), '.env');
        ipcMain.handle('institution:get', (event) => (isAppWindow(event.sender) ? institution.view(institutionFile()) : null));
        ipcMain.handle('institution:set', (event, input = {}) => {
            if (!isAppWindow(event.sender) || !input || typeof input !== 'object') return { ok: false, error: 'bad-request' };
            return institution.save(institutionFile(), {
                publicUrl: String(input.publicUrl || '').slice(0, 300),
                tunnelToken: String(input.tunnelToken || '').slice(0, 4096)
            });
        });
        // Settings read at start take effect after a restart, asked for by the person.
        ipcMain.handle('app:restart', (event) => {
            if (!isAppWindow(event.sender)) return false;
            app.relaunch();
            app.exit(0);
            return true;
        });
    }

    return { load, register, updateNotificationGuard };
}

module.exports = { createSettings };
