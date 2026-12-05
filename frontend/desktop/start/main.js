// The desktop app's start: it puts the parts together in order. Paths are from desktop/.
//   config/data-folder.js       where everything is written, and .env (loaded first)
//   backend-process/            this device's own server, in its own isolated process
//   windows/screens/            the main window, the broadcast bar, the room window
//   windows/tray/               the tray icon and its menu
//   ipc/                        what the pages may ask of the app (one file per subject)
//   system/                     notifications, certificate pins, capture consent
//   bridges/                    the preload scripts each page receives
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, session } = require('electron');

const { removeEmptyDefaultFolder } = require('../config/data-folder');
const { STUN_URLS, INSTITUTION_TURN } = require('../config/network-settings');
const { isInstallerShutdownRequest } = require('../config/app-lifecycle');
const { appState } = require('./app-state');
const { createBackendProcess, HOST_SECRET } = require('../backend-process/backend-process');
const { createNotificationGuard, createFileBackup } = require('../system/notifications');
const { createCertificatePins } = require('../system/certificate-pins');
const { createCaptureConsent } = require('../system/capture-consent');
const { installPagePermissions } = require('../system/page-permissions');
const { PAGES } = require('../windows/screens/pages');
const { createAppIcon } = require('../windows/tray/app-icon');
const { createMainWindow } = require('../windows/screens/main-window');
const { createTray, rebuildTrayMenu } = require('../windows/tray/tray');
const { createBroadcastBar } = require('../windows/screens/broadcast-bar');
const { registerRoomWindow } = require('../windows/screens/room-window');
const { createSettings } = require('../ipc/settings-ipc');
const { registerCapture, installDisplayMediaHandler } = require('../ipc/capture-ipc');
const { registerDisplay } = require('../ipc/display-ipc');
const { registerHost } = require('../ipc/host-ipc');
const { registerWindow } = require('../ipc/window-ipc');
const { createKeys } = require('../ipc/keys-ipc');

// The person's own notification setting is also kept on disk while hidden, so a crash or a
// power cut cannot leave their notifications switched off (recovered at start-up).
const notificationGuard = createNotificationGuard({
    backup: createFileBackup(path.join(app.getPath('userData'), 'notification-backup.json'))
});
const certificatePins = createCertificatePins();
const captureConsent = createCaptureConsent();
// This device's broadcast keys: their private halves go to the back end only.
let keys = null;
const backendProcess = createBackendProcess({ isQuitting: () => appState.isQuitting, getKeys: () => keys.backendKeys() });
keys = createKeys({ backendProcess });
const settings = createSettings({ notificationGuard, captureConsent });
const broadcastBar = createBroadcastBar({ captureConsent, onChange: () => settings.updateNotificationGuard() });

async function quitApplication() {
    if (appState.isQuitting) return;
    appState.isQuitting = true;
    if (appState.floatingWindow && !appState.floatingWindow.isDestroyed()) appState.floatingWindow.destroy();
    appState.floatingWindow = null;
    for (const win of Array.from(appState.roomWindows)) if (!win.isDestroyed()) win.destroy();
    await notificationGuard.restore();
    await backendProcess.stop();
    app.quit();
}

const refreshTray = () => { if (appState.tray) rebuildTrayMenu(createAppIcon(), quitApplication); };

registerCapture({ captureConsent, broadcastBar });
registerDisplay();
registerHost({ certificatePins, backendProcess });
registerWindow({ refreshTray, updateNotificationGuard: settings.updateNotificationGuard });
registerRoomWindow({ captureConsent, broadcastBar, updateNotificationGuard: settings.updateNotificationGuard });
settings.register();
keys.register();
// The floating toolbar (microphone, pause, stop) and the join requests beside it.
broadcastBar.register();

app.setAppUserModelId('com.labshow.desktop');
// Remote voices in a broadcast must play without a click first.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// One copy of the app at a time; the installer may ask the running copy to quit.
if (!app.requestSingleInstanceLock()) {
    app.quit();
} else if (isInstallerShutdownRequest(process.argv)) {
    appState.isQuitting = true;
    app.quit();
} else {
    app.on('second-instance', (_event, commandLine) => {
        if (isInstallerShutdownRequest(commandLine)) {
            appState.isQuitting = true;
            app.quit();
            return;
        }
        const { mainWindow } = appState;
        if (mainWindow && !mainWindow.isDestroyed()) {
            if (!mainWindow.isVisible()) mainWindow.show();
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.focus();
        }
    });
}

app.on('before-quit', () => {
    appState.isQuitting = true;
    // A normal quit never leaves notifications disabled (a forced kill is repaired at start).
    notificationGuard.restore().catch(() => {});
    if (appState.tray) {
        appState.tray.destroy();
        appState.tray = null;
    }
});

app.on('window-all-closed', () => app.quit());

app.whenReady().then(async () => {
    removeEmptyDefaultFolder();
    settings.load();
    notificationGuard.recover().catch(() => {});
    certificatePins.install(session.defaultSession);
    installDisplayMediaHandler(session.defaultSession, captureConsent);
    installPagePermissions(session.defaultSession);

    keys.ensureDefault('مفتاحي');
    const info = await backendProcess.start();
    appState.hostInfo = { ...info, hostSecret: HOST_SECRET, iceServers: [{ urls: STUN_URLS }, ...INSTITUTION_TURN] };
    const icon = createAppIcon();
    const mainWindow = createMainWindow({ icon, quitApplication });
    createTray(icon, quitApplication);
    // The floating toolbar is loaded now, hidden, so it appears at once when needed.
    broadcastBar.prepare();
    // pathToFileURL encodes spaces in paths such as "C:\Users\Alwand Center\...".
    await mainWindow.loadURL(pathToFileURL(PAGES.home).href);
}).catch((error) => {
    console.error('فشل تشغيل التطبيق:', error);
    app.quit();
});
