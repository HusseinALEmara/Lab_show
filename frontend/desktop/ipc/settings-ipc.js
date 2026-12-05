// The app's settings (settings.json in its data folder) and the one that matters while
// sharing: hiding Windows pop-up notifications while this device's screen is broadcast,
// when the person asked for it, restored afterwards (and after any crash).
const path = require('node:path');
const fs = require('node:fs');
const { app, ipcMain } = require('electron');
const { appState, isAppWindow } = require('../start/app-state');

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

    }

    return { load, register, updateNotificationGuard };
}

module.exports = { createSettings };
