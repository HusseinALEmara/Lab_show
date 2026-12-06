// What a page may ask of its window and of this device: full screen, show the window, tell
// what it is sharing (for the tray menu and the notification guard), and press one of the
// few allowed keys when the person sharing allowed key control.
const { ipcMain } = require('electron');
const { appState, isAppWindow } = require('../start/app-state');
const { isAllowedControlKey, pressControlKey } = require('../../../backend/security/key-control/keyboard-controls');

function registerWindow({ refreshTray, updateNotificationGuard }) {
    ipcMain.on('window:fullscreen', (event, flag) => {
        const { mainWindow } = appState;
        if (!isAppWindow(event.sender) || !mainWindow || mainWindow.isDestroyed()) return;
        mainWindow.setFullScreen(Boolean(flag));
        mainWindow.setMenuBarVisibility(!flag);
    });

    // The page adapts to the size the person chooses; nothing is forced when screens change.
    ipcMain.on('window:size-mode', () => {});

    ipcMain.on('window:show', (event) => {
        const { mainWindow } = appState;
        if (!isAppWindow(event.sender) || !mainWindow || mainWindow.isDestroyed()) return;
        // A minimized window is brought back too (show() alone leaves it in the taskbar).
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
    });

    ipcMain.on('outgoing:state', (event, state) => {
        if (!isAppWindow(event.sender) || !state || typeof state !== 'object') return;
        const outgoing = appState.outgoingState;
        outgoing.sharing = Boolean(state.sharing);
        outgoing.paused = Boolean(state.paused);
        if (!outgoing.sharing || outgoing.paused) outgoing.controlEnabled = false;
        refreshTray();
        updateNotificationGuard();
    });

    ipcMain.on('outgoing:control', (event, enabled) => {
        if (!isAppWindow(event.sender)) return;
        const outgoing = appState.outgoingState;
        outgoing.controlEnabled = Boolean(enabled) && outgoing.sharing && !outgoing.paused;
        refreshTray();
    });

    ipcMain.handle('control:key', async (event, key) => {
        const { mainWindow, outgoingState } = appState;
        if (!mainWindow || event.sender !== mainWindow.webContents) return { ok: false, message: 'التحكم متاح من نافذة التطبيق فقط.' };
        if (!outgoingState.controlEnabled || !outgoingState.sharing || outgoingState.paused) {
            return { ok: false, message: 'التحكم غير مفعّل على هذا الجهاز.' };
        }
        if (!isAllowedControlKey(key)) return { ok: false, message: 'هذا المفتاح غير مسموح.' };
        await pressControlKey(key);
        return { ok: true };
    });
}

module.exports = { registerWindow };
