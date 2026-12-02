// The icon next to the Windows clock and its menu: pause, key control and stop for a shared
// screen, open or minimise the app, and quit. Its tooltip says what the app is doing.
const { Tray, Menu } = require('electron');
const { appState, sendToRenderer } = require('../../start/app-state');

function showMainWindow() {
    const { mainWindow } = appState;
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
}

function rebuildTrayMenu(icon, quitApplication) {
    const { tray, mainWindow } = appState;
    if (!tray) return;
    const { sharing, paused, controlEnabled } = appState.outgoingState;
    tray.setContextMenu(Menu.buildFromTemplate([
        { label: paused ? 'استئناف البث' : 'إيقاف البث مؤقتاً', enabled: sharing, click: () => sendToRenderer('tray:toggle-pause') },
        {
            label: controlEnabled ? 'إيقاف تحكم الأستاذ بالمفاتيح' : 'السماح للأستاذ بالمفاتيح',
            enabled: sharing && !paused,
            click: () => sendToRenderer('tray:toggle-control')
        },
        { label: 'إيقاف البث', enabled: sharing, click: () => sendToRenderer('tray:stop-broadcast') },
        { type: 'separator' },
        { label: 'فتح التطبيق', click: showMainWindow },
        {
            label: 'تصغير التطبيق',
            enabled: Boolean(mainWindow && mainWindow.isVisible()),
            click: () => mainWindow && mainWindow.minimize()
        },
        { type: 'separator' },
        { label: 'إغلاق التطبيق', click: quitApplication }
    ]));
    tray.setToolTip(paused ? 'Lab show - البث متوقف مؤقتاً' : sharing ? 'Lab show - يبث الشاشة حالياً' : 'Lab show - التطبيق يعمل');
    tray.setImage(icon);
}

function createTray(icon, quitApplication) {
    appState.tray = new Tray(icon);
    rebuildTrayMenu(icon, quitApplication);
    appState.tray.on('click', showMainWindow);
    appState.tray.on('right-click', () => appState.tray.popUpContextMenu());
}

module.exports = { createTray, rebuildTrayMenu };
