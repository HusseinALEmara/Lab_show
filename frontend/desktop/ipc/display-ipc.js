// Putting the window that shows a broadcast onto the presentation display (a projector or
// second screen), and back. The work area keeps the Windows taskbar visible and the normal
// frame keeps the close button; no system settings page is opened.
const { ipcMain, BrowserWindow, screen } = require('electron');
const { isAppWindow } = require('../start/app-state');

function registerDisplay() {
    const saved = new Map(); // window id -> { bounds, maximized } before presenting

    ipcMain.handle('display:present', (event) => {
        if (!isAppWindow(event.sender)) return { ok: false, error: 'host-only' };
        const win = BrowserWindow.fromWebContents(event.sender);
        if (!win || win.isDestroyed()) return { ok: false, error: 'no-window' };
        if (!saved.has(win.id)) {
            saved.set(win.id, { bounds: win.getBounds(), maximized: win.isMaximized() });
            win.once('closed', () => saved.delete(win.id));
        }
        if (win.isFullScreen()) win.setFullScreen(false);
        if (win.isMaximized()) win.unmaximize();
        const primary = screen.getPrimaryDisplay();
        const external = screen.getAllDisplays().find((display) => display.id !== primary.id);
        win.setBounds((external || primary).workArea);
        win.show();
        win.focus();
        return { ok: true, external: Boolean(external), presenting: true };
    });

    ipcMain.handle('display:restore', (event) => {
        if (!isAppWindow(event.sender)) return { ok: false, error: 'host-only' };
        const win = BrowserWindow.fromWebContents(event.sender);
        if (!win || win.isDestroyed()) return { ok: false, error: 'no-window' };
        const before = saved.get(win.id);
        saved.delete(win.id);
        if (before) {
            win.setBounds(before.bounds);
            if (before.maximized) win.maximize();
        } else {
            win.setBounds(screen.getPrimaryDisplay().workArea);
        }
        win.focus();
        return { ok: true, presenting: false };
    });
}

module.exports = { registerDisplay };
