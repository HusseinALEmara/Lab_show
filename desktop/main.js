const path = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');
const zlib = require('node:zlib');
const { io: connectToRelay } = require('socket.io-client');
const {
    app,
    BrowserWindow,
    Tray,
    Menu,
    ipcMain,
    session,
    desktopCapturer,
    nativeImage,
    screen,
    webContents
} = require('electron');

const { utilityProcess } = require('electron');
const crypto = require('node:crypto');
const { createNotificationGuard, createFileBackup } = require('./system/notifications');
const { createCertificatePins } = require('./system/certificate-pins');
const { createCaptureConsent } = require('./system/capture-consent');
const { parseEnv } = require('../backend/reach/tunnel');
const { chooseDataRoot, dataPaths, migrateFrom } = require('./config/app-storage');
const fs = require('node:fs');

// The application folder: desktop/ (this file), frontend/, backend/ and shared/ sit side by side.
const APP_ROOT = path.join(__dirname, '..');

// Everything the installed app writes stays inside its own folder ("data" next to the
// program): settings, .env, browser caches, logs, crash reports, temporary files and the
// back end's work folder. Nothing else is installed on the system; uninstalling removes
// it all, and updates keep it (installer/installer.nsh).
// Asking Electron for its default userData folder creates it, so its path is built by
// hand (the folder older versions used, read once to carry settings over).
const DEFAULT_USER_DATA = path.join(app.getPath('appData'), app.getName());
const DATA_ROOT = chooseDataRoot({ isPackaged: app.isPackaged, execPath: process.execPath });
if (DATA_ROOT) {
    const paths = dataPaths(DATA_ROOT);
    for (const dir of Object.values(paths)) fs.mkdirSync(dir, { recursive: true });
    app.setPath('userData', paths.userData);
    app.setPath('sessionData', paths.sessionData);
    app.setPath('temp', paths.temp);
    app.setPath('crashDumps', paths.crashDumps);
    app.setAppLogsPath(paths.logs);
    migrateFrom(DEFAULT_USER_DATA, paths.userData);
}
const WORK_DIR = path.join(app.getPath('userData'), 'work');
fs.mkdirSync(WORK_DIR, { recursive: true });
process.env.TEMP = process.env.TMP = process.env.TMPDIR = app.getPath('temp');

// Optional institution settings (.env): a fixed public domain through a Cloudflare named
// tunnel, its own TURN server, its own STUN servers, a fixed local port. Looked for
// next to the installed program, then in the user's app-data folder, then the source
// folder. Values already in the environment win. See .env.example.
(function loadEnvFile() {
    const candidates = [
        path.join(path.dirname(process.execPath), '.env'),
        path.join(app.getPath('userData'), '.env'),
        path.join(APP_ROOT, '.env')
    ];
    for (const file of candidates) {
        try {
            const values = parseEnv(fs.readFileSync(file, 'utf8'));
            for (const [key, value] of Object.entries(values)) {
                if (key.startsWith('LABSHOW_') && process.env[key] === undefined) process.env[key] = value;
            }
            return;
        } catch (error) { /* not there: try the next place */ }
    }
}());
const { isAllowedControlKey, pressControlKey } = require('../backend/security/keyboard-controls');
const {
    isInstallerShutdownRequest,
    shouldQuitOnWindowClose
} = require('./config/app-lifecycle');

let mainWindow = null;
let tray = null;
let floatingWindow = null;
let hostInfo = { port: 0, ips: [] };
let isQuitting = false;
let outgoingState = { sharing: false, paused: false, controlEnabled: false };
let roomOwnerWindow = null;
const roomWindows = new Set();
// The user's own notification setting is also kept on disk while hidden, so a crash or a
// power cut cannot leave their notifications switched off (recovered at start-up).
const notificationGuard = createNotificationGuard({
    backup: createFileBackup(path.join(app.getPath('userData'), 'notification-backup.json'))
});

// Public STUN servers only tell each device its own internet address so the two can
// connect directly; the picture never passes through them. LABSHOW_STUN_URLS
// (comma-separated) replaces them, e.g. for a private network.
const STUN_URLS = String(process.env.LABSHOW_STUN_URLS ||
    'stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302')
    .split(',').map((url) => url.trim()).filter(Boolean);

// An institution's own TURN server (for example on port 443 over TLS), handed to the
// devices that join this device's global sessions, in addition to this device's relay.
const INSTITUTION_TURN = process.env.LABSHOW_TURN_URLS ? [{
    urls: process.env.LABSHOW_TURN_URLS.split(',').map((url) => url.trim()).filter(Boolean),
    username: process.env.LABSHOW_TURN_USERNAME || '',
    credential: process.env.LABSHOW_TURN_CREDENTIAL || ''
}] : [];

// The program cloudflared, shipped next to the app (the installer puts it in resources/;
// a developer copy lives in installer/bundled/), or given in .env.
function cloudflaredPath() {
    const exe = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
    const candidates = [
        process.env.LABSHOW_CLOUDFLARED,
        process.resourcesPath ? path.join(process.resourcesPath, exe) : null,
        path.join(APP_ROOT, 'installer', 'bundled', exe)
    ].filter(Boolean);
    return candidates.find((file) => { try { return fs.statSync(file).isFile(); } catch { return false; } }) || exe;
}

// ---------- the isolated back end (src/backend.js) ----------
// It runs in its own process with only a message channel to this one. If it stops, it
// is started again with the same secret and port, so the windows reconnect by themselves.
const HOST_SECRET = crypto.randomBytes(32).toString('hex');
let backend = null;
let backendPort = Number(process.env.LABSHOW_PORT) || 0;
let backendRestarts = 0;
let requestId = 0;
const pendingRequests = new Map();

function backendConfig() {
    return {
        secret: HOST_SECRET,
        port: backendPort,
        cloudflared: cloudflaredPath(),
        tunnelOff: process.env.LABSHOW_TUNNEL === 'off',
        tunnelToken: process.env.LABSHOW_TUNNEL_TOKEN || '',
        publicUrl: process.env.LABSHOW_PUBLIC_URL || '',
        extraIceServers: INSTITUTION_TURN,
        workDir: WORK_DIR
    };
}

function startBackend() {
    return new Promise((resolve, reject) => {
        const child = utilityProcess.fork(path.join(APP_ROOT, 'backend', 'backend.js'), [], {
            serviceName: 'Lab show back end',
            cwd: WORK_DIR,
            env: { ...process.env },
            stdio: 'inherit'
        });
        backend = child;
        let ready = false;
        let readyAt = 0;
        child.on('message', (message) => {
            if (!message || typeof message !== 'object') return;
            if (message.type === 'ready') {
                ready = true;
                readyAt = Date.now();
                backendPort = message.info.port;
                resolve(message.info);
            } else if (message.type === 'reply' || (message.type === 'error' && message.id)) {
                const pending = pendingRequests.get(message.id);
                if (pending) {
                    pendingRequests.delete(message.id);
                    pending(message.type === 'reply' ? message.result : null);
                }
            } else if (message.type === 'error' && !ready) {
                reject(new Error(message.message));
            } else if (message.type === 'log') {
                console.log(message.message);
            }
        });
        child.on('exit', (code) => {
            if (backend === child) backend = null;
            for (const [id, pending] of pendingRequests) {
                pendingRequests.delete(id);
                pending(null);
            }
            if (!ready) reject(new Error(`back end exited (${code})`));
            else if (!isQuitting && backendRestarts < 20) {
                // A long healthy run earns fresh restart attempts; a rapid crash
                // loop still stops after 20 tries.
                if (readyAt && Date.now() - readyAt > 60_000) backendRestarts = 0;
                backendRestarts += 1;
                setTimeout(() => startBackend().catch((error) => console.error('back end', error)), 1000);
            }
        });
        child.postMessage({ type: 'start', config: backendConfig() });
    });
}

function backendRequest(type, payload, timeoutMs = 5000) {
    if (!backend) return Promise.resolve(null);
    const id = ++requestId;
    return new Promise((resolve) => {
        const timer = setTimeout(() => {
            pendingRequests.delete(id);
            resolve(null);
        }, timeoutMs);
        pendingRequests.set(id, (result) => {
            clearTimeout(timer);
            resolve(result);
        });
        backend.postMessage({ type, id, ...payload });
    });
}

function stopBackend() {
    const child = backend;
    if (!child) return Promise.resolve();
    backend = null;
    return new Promise((resolve) => {
        const timer = setTimeout(() => {
            try { child.kill(); } catch { /* gone */ }
            resolve();
        }, 3000);
        child.once('exit', () => {
            clearTimeout(timer);
            resolve();
        });
        child.postMessage({ type: 'stop' });
    });
}

app.setAppUserModelId('com.labshow.desktop');
// Remote voices in a public broadcast must play without a click first.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// Every page the app shows, by name (frontend/pages/<name>/<file>).
const PAGES = {
    home: path.join(APP_ROOT, 'frontend', 'pages', 'home', 'index.html'),
    room: path.join(APP_ROOT, 'frontend', 'pages', 'room', 'room.html'),
    floating: path.join(APP_ROOT, 'frontend', 'pages', 'floating', 'floating.html'),
    bar: path.join(APP_ROOT, 'frontend', 'pages', 'broadcast-bar', 'bar.html')
};
const APP_PAGES = Object.values(PAGES);

// A renderer must never be able to load the preload (and the host secret) on an
// attacker-controlled page. Only the app's own local pages are allowed to navigate.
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
    win.webContents.on('will-navigate', (_event, url) => deny(_event, url));
    win.webContents.on('will-frame-navigate', (event, details) => deny(event, details.url));
}

function isAppWindow(webContents) {
    if (mainWindow && !mainWindow.isDestroyed() && webContents === mainWindow.webContents) return true;
    for (const win of roomWindows) {
        if (!win.isDestroyed() && webContents === win.webContents) return true;
    }
    return false;
}

function createAppIcon() {
    // The same designed icon is used for the window, tray and installer. Keep the
    // generated fallback for development builds where the asset is not present.
    try {
        const file = path.join(APP_ROOT, 'frontend', 'assets', 'app-icon.png');
        if (fs.existsSync(file)) return nativeImage.createFromPath(file).resize({ width: 32, height: 32 });
    } catch (error) { /* fall through to the built-in icon */ }
    const width = 32;
    const height = 32;
    const raw = Buffer.alloc(height * (1 + width * 4));
    for (let y = 0; y < height; y++) {
        const rowStart = y * (1 + width * 4);
        raw[rowStart] = 0;
        for (let x = 0; x < width; x++) {
            const idx = rowStart + 1 + x * 4;
            const isBorder = x < 3 || x >= width - 3 || y < 3 || y >= height - 3;
            const isCenter = x >= 11 && x <= 20 && y >= 11 && y <= 20;
            if (isCenter) {
                raw[idx] = 52; raw[idx + 1] = 211; raw[idx + 2] = 153; raw[idx + 3] = 255;
            } else if (isBorder) {
                raw[idx] = 14; raw[idx + 1] = 165; raw[idx + 2] = 233; raw[idx + 3] = 255;
            } else {
                raw[idx] = 15; raw[idx + 1] = 23; raw[idx + 2] = 42; raw[idx + 3] = 255;
            }
        }
    }

    let crcTable = null;
    function crc32(buf) {
        if (!crcTable) {
            crcTable = new Uint32Array(256);
            for (let n = 0; n < 256; n++) {
                let c = n;
                for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
                crcTable[n] = c >>> 0;
            }
        }
        let crc = 0xffffffff;
        for (const byte of buf) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
        return (crc ^ 0xffffffff) >>> 0;
    }

    function chunk(type, data) {
        const length = Buffer.alloc(4);
        length.writeUInt32BE(data.length, 0);
        const typeBuffer = Buffer.from(type, 'ascii');
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
        return Buffer.concat([length, typeBuffer, data, crc]);
    }

    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;

    return nativeImage.createFromBuffer(Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', ihdr),
        chunk('IDAT', zlib.deflateSync(raw)),
        chunk('IEND', Buffer.alloc(0))
    ]));
}

async function quitApplication() {
    if (isQuitting) return;
    isQuitting = true;
    if (floatingWindow && !floatingWindow.isDestroyed()) floatingWindow.destroy();
    floatingWindow = null;
    for (const win of Array.from(roomWindows)) if (!win.isDestroyed()) win.destroy();
    await notificationGuard.restore();
    await stopBackend();
    app.quit();
}

function sendToRenderer(channel, payload) {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function rebuildTrayMenu(icon) {
    if (!tray) return;
    const { sharing, paused, controlEnabled } = outgoingState;
    tray.setContextMenu(Menu.buildFromTemplate([
        {
            label: paused ? 'استئناف البث' : 'إيقاف البث مؤقتاً',
            enabled: sharing,
            click: () => sendToRenderer('tray:toggle-pause')
        },
        {
            label: controlEnabled ? 'إيقاف تحكم الأستاذ بالمفاتيح' : 'السماح للأستاذ بالمفاتيح',
            enabled: sharing && !paused,
            click: () => sendToRenderer('tray:toggle-control')
        },
        {
            label: 'إيقاف البث',
            enabled: sharing,
            click: () => sendToRenderer('tray:stop-broadcast')
        },
        { type: 'separator' },
        {
            label: 'فتح التطبيق',
            click: () => {
                if (!mainWindow || mainWindow.isDestroyed()) return;
                if (mainWindow.isMinimized()) mainWindow.restore();
                mainWindow.show();
                mainWindow.focus();
            }
        },
        {
            label: 'تصغير التطبيق',
            enabled: Boolean(mainWindow && mainWindow.isVisible()),
            click: () => mainWindow && mainWindow.minimize()
        },
        { type: 'separator' },
        { label: 'إغلاق التطبيق', click: quitApplication }
    ]));

    tray.setToolTip(paused
        ? 'Lab show - البث متوقف مؤقتاً'
        : sharing
            ? 'Lab show - يبث الشاشة حالياً'
            : 'Lab show - التطبيق يعمل');
    tray.setImage(icon);
}

// Window sizes follow the display the window will actually appear on. Keeping a
// hard-coded 1280x800 made buttons and cards overflow on smaller laptops.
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

function createWindowAndTray() {
    const icon = createAppIcon();
    mainWindow = new BrowserWindow({
        ...fittedWindowSize({ width: 1280, height: 800 }, { width: 640, height: 520 }),
        title: 'Lab show',
        icon,
        autoHideMenuBar: true,
        show: false,
        backgroundColor: '#0f172a',
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            backgroundThrottling: false
        }
    });
    mainWindow.setContentProtection(true);
    guardNavigation(mainWindow);

    mainWindow.webContents.setWindowOpenHandler(({ frameName, url }) => {
        if (frameName === 'FloatingPlayer' && isOwnPageUrl(url)) {
            const { width, height } = screen.getPrimaryDisplay().workAreaSize;
            const fw = Math.min(480, Math.max(260, Math.round(width * 0.3)));
            const fh = Math.min(300, Math.max(160, Math.round(height * 0.26)));
            return {
                action: 'allow',
                overrideBrowserWindowOptions: {
                    width: fw,
                    height: fh,
                    x: width - fw - 20,
                    y: height - fh - 20,
                    minWidth: 260,
                    minHeight: 160,
                    frame: false,
                    alwaysOnTop: true,
                    skipTaskbar: true,
                    resizable: true,
                    backgroundColor: '#000000',
                    webPreferences: {
                        contextIsolation: true,
                        nodeIntegration: false,
                        sandbox: true
                    }
                }
            };
        }
        return { action: 'deny' };
    });

    mainWindow.webContents.on('did-create-window', (child, details) => {
        if (details.frameName !== 'FloatingPlayer') return;
        floatingWindow = child;
        child.setContentProtection(true);
        child.setAlwaysOnTop(true, 'screen-saver');
        child.on('closed', () => {
            floatingWindow = null;
            if (!isQuitting) sendToRenderer('floating:closed');
        });
    });

    mainWindow.on('close', (event) => {
        if (shouldQuitOnWindowClose(isQuitting)) {
            event.preventDefault();
            quitApplication();
        }
    });

    mainWindow.once('ready-to-show', () => mainWindow.show());

    tray = new Tray(icon);
    rebuildTrayMenu(icon);

    tray.on('click', () => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
    });
    tray.on('right-click', () => tray.popUpContextMenu());
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
    app.quit();
} else if (isInstallerShutdownRequest(process.argv)) {
    isQuitting = true;
    app.quit();
} else {
    app.on('second-instance', (_event, commandLine) => {
        if (isInstallerShutdownRequest(commandLine)) {
            isQuitting = true;
            app.quit();
            return;
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
            if (!mainWindow.isVisible()) mainWindow.show();
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.focus();
        }
    });
}

app.on('before-quit', () => {
    isQuitting = true;
    // Force-kills by the installer cannot run this; startup repair is still needed
    // for that case, but a normal quit must never leave notifications disabled.
    notificationGuard.restore().catch(() => {});
    if (tray) {
        tray.destroy();
        tray = null;
    }
});

app.on('window-all-closed', () => app.quit());

app.whenReady().then(async () => {
    // Chromium may still create the default folder at start; remove it when empty
    // (rmdir refuses non-empty folders, so nothing is ever deleted).
    if (DATA_ROOT) {
        try { fs.rmdirSync(DEFAULT_USER_DATA); } catch { /* absent or not empty */ }
    }
    loadSettings();
    notificationGuard.recover().catch(() => {});
    certificatePins.install(session.defaultSession);
    // Screen capture needs an explicit, native confirmation. The main process never
    // auto-grants a display to a renderer just because it asked for one.
    // Screen capture starts at once, with no pop-up to wait on: the user's own click in this
    // window (create a link, join, open the public broadcast) armed it. Anything else is
    // refused, and while any window captures, the "your screen is being broadcast" bar shows.
    session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
        try {
            const contents = request.frame ? webContents.fromFrame(request.frame) : null;
            if (!contents || !isAppWindow(contents) || !captureConsent.consume(contents.id)) {
                console.warn('[lab-show] screen capture refused: no click armed it');
                return callback({});
            }
            const sources = await desktopCapturer.getSources({ types: ['screen'] });
            callback(sources && sources.length ? { video: sources[0] } : {});
        } catch (error) {
            console.error('screen capture', error);
            callback({});
        }
    });

    const info = await startBackend();
    hostInfo = { ...info, hostSecret: HOST_SECRET, iceServers: [{ urls: STUN_URLS }, ...INSTITUTION_TURN] };
    createWindowAndTray();
    // pathToFileURL encodes spaces in paths such as "C:\Users\Alwand Center\...".
    const entryUrl = pathToFileURL(PAGES.home).href;
    await mainWindow.loadURL(entryUrl);
}).catch((error) => {
    console.error('فشل تشغيل التطبيق:', error);
    app.quit();
});

// ---------- screen capture: armed by a click, shown by a bar ----------
const captureConsent = createCaptureConsent();
let broadcastBar = null;

function appLanguage() {
    return String(app.getLocale() || '').toLowerCase().startsWith('ar') ? 'ar' : 'en';
}

// A small always-on-top bar, kept out of the captured picture, centred at the top of the
// primary screen. It cannot be focused away from the user's work and cannot be missed.
function showBroadcastBar() {
    if (broadcastBar && !broadcastBar.isDestroyed()) {
        if (!broadcastBar.isVisible()) broadcastBar.showInactive();
        return;
    }
    const area = screen.getPrimaryDisplay().workArea;
    const width = 340;
    const height = 48;
    broadcastBar = new BrowserWindow({
        width, height,
        x: Math.round(area.x + (area.width - width) / 2),
        y: area.y + 8,
        frame: false, transparent: true, resizable: false, movable: true,
        minimizable: false, maximizable: false, fullscreenable: false,
        skipTaskbar: true, alwaysOnTop: true, focusable: false, show: false,
        webPreferences: {
            preload: path.join(__dirname, 'bar-preload.js'),
            contextIsolation: true, nodeIntegration: false, sandbox: true
        }
    });
    broadcastBar.setAlwaysOnTop(true, 'screen-saver');
    broadcastBar.setContentProtection(true);
    guardNavigation(broadcastBar);
    broadcastBar.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    broadcastBar.on('closed', () => { broadcastBar = null; });
    broadcastBar.once('ready-to-show', () => broadcastBar && broadcastBar.showInactive());
    broadcastBar.loadURL(`${pathToFileURL(PAGES.bar).href}?lang=${appLanguage()}`);
}

function updateBroadcastBar() {
    if (captureConsent.anyActive && !isQuitting) showBroadcastBar();
    else if (broadcastBar && !broadcastBar.isDestroyed()) broadcastBar.destroy();
    updateNotificationGuard();
}

ipcMain.handle('capture:arm', (event) => {
    if (!isAppWindow(event.sender)) return { ok: false };
    captureConsent.arm(event.sender.id);
    if (!event.sender.__labshowCaptureWatch) {
        event.sender.__labshowCaptureWatch = true;
        const id = event.sender.id;
        event.sender.once('destroyed', () => {
            captureConsent.forget(id);
            updateBroadcastBar();
        });
    }
    return { ok: true };
});

ipcMain.on('capture:active', (event, active) => {
    if (!isAppWindow(event.sender)) return;
    captureConsent.setActive(event.sender.id, Boolean(active));
    updateBroadcastBar();
});

// The bar's stop button: every capturing window stops its tracks and ends its broadcast;
// the public-broadcast window is closed (which ends that broadcast on the server).
ipcMain.on('capture:stop-all', (event) => {
    if (!broadcastBar || event.sender !== broadcastBar.webContents) return;
    for (const id of captureConsent.activeIds()) {
        const contents = webContents.fromId(id);
        if (contents && !contents.isDestroyed()) contents.send('capture:stop');
    }
    if (roomOwnerWindow && !roomOwnerWindow.isDestroyed()) roomOwnerWindow.close();
});

// ---------- certificate pinning for the direct global path ----------
// See desktop/system/certificate-pins.js: the link's fingerprint is the only trust.
const certificatePins = createCertificatePins();

ipcMain.handle('cert:pin', (event, { host, fingerprint } = {}) => {
    if (!isAppWindow(event.sender)) return { ok: false };
    return { ok: certificatePins.pin(host, fingerprint) };
});

// hostInfo carries the host secret: only the main window and the room window that
// actually owns the broadcast need it. Viewer windows get just the connection data.
ipcMain.handle('host-info', (event) => {
    if (!isAppWindow(event.sender)) return null;
    const ownerContents = roomOwnerWindow && !roomOwnerWindow.isDestroyed()
        ? roomOwnerWindow.webContents : null;
    if (event.sender === mainWindow.webContents || event.sender === ownerContents) return hostInfo;
    return hostInfo ? { port: hostInfo.port, iceServers: hostInfo.iceServers } : null;
});

// A device sends its screen to one place at a time: either privately to one receiver
// (main window) or publicly to many viewers (the owner's room window).
ipcMain.handle('outgoing:can-start', (event) => {
    if (!isAppWindow(event.sender)) return { ok: false, error: 'host-only' };
    return roomOwnerWindow && !roomOwnerWindow.isDestroyed()
        ? { ok: false, error: 'room-active' }
        : { ok: true };
});

function sendRoomOwnerState() {
    sendToRenderer('room:owner-state', { active: Boolean(roomOwnerWindow && !roomOwnerWindow.isDestroyed()) });
}

const ROOM_QUERY_KEYS = [
    'role', 'lang', 'host', 'port', 'web', 'code', 'token', 'mode', 'name', 'title', 'duration',
    'fromSession', 'publicMaxViewers'
];

ipcMain.handle('room:open', (event, params = {}) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return { ok: false, error: 'host-only' };
    const role = params.role === 'owner' ? 'owner' : 'viewer';
    if (role === 'owner') {
        if (roomOwnerWindow && !roomOwnerWindow.isDestroyed()) {
            roomOwnerWindow.focus();
            return { ok: true, existing: true };
        }
        if (outgoingState.sharing) return { ok: false, error: 'sending-active' };
    }
    const win = new BrowserWindow({
        ...fittedWindowSize({ width: 1200, height: 780 }, { width: 640, height: 480 }),
        title: 'Lab show',
        icon: createAppIcon(),
        autoHideMenuBar: true,
        backgroundColor: '#050707',
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            backgroundThrottling: false
        }
    });
    // Keep the room window itself out of the shared screen (no picture-in-picture loop).
    win.setContentProtection(true);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    guardNavigation(win);
    roomWindows.add(win);
    if (role === 'owner') {
        roomOwnerWindow = win;
        // Opening the public broadcast was the user's click: it arms that window's capture.
        captureConsent.arm(win.webContents.id);
        const id = win.webContents.id;
        win.webContents.once('destroyed', () => {
            captureConsent.forget(id);
            updateBroadcastBar();
        });
    }
    win.on('closed', () => {
        roomWindows.delete(win);
        if (roomOwnerWindow === win) {
            roomOwnerWindow = null;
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

// Put the window that is showing the broadcast onto the presentation display.
// Work area (not the full display rectangle) keeps the Windows taskbar visible, and
// the normal frame keeps the close button available. No OS settings page is opened.
const presentationStates = new Map();

ipcMain.handle('display:present', (event) => {
    if (!isAppWindow(event.sender)) return { ok: false, error: 'host-only' };
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return { ok: false, error: 'no-window' };

    if (!presentationStates.has(win.id)) {
        presentationStates.set(win.id, {
            bounds: win.getBounds(),
            maximized: win.isMaximized()
        });
        win.once('closed', () => presentationStates.delete(win.id));
    }
    if (win.isFullScreen()) win.setFullScreen(false);
    if (win.isMaximized()) win.unmaximize();

    const primary = screen.getPrimaryDisplay();
    const external = screen.getAllDisplays().find((display) => display.id !== primary.id);
    const target = external || primary;
    win.setBounds(target.workArea);
    win.show();
    win.focus();
    return { ok: true, external: Boolean(external), presenting: true };
});

ipcMain.handle('display:restore', (event) => {
    if (!isAppWindow(event.sender)) return { ok: false, error: 'host-only' };
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return { ok: false, error: 'no-window' };

    const saved = presentationStates.get(win.id);
    presentationStates.delete(win.id);
    if (saved) {
        win.setBounds(saved.bounds);
        if (saved.maximized) win.maximize();
    } else {
        win.setBounds(screen.getPrimaryDisplay().workArea);
    }
    win.focus();
    return { ok: true, presenting: false };
});

// ---------- settings (kept in the user's app-data folder) ----------

const SETTINGS_DEFAULTS = { blockNotifications: false };
let settings = { ...SETTINGS_DEFAULTS };

function settingsFile() {
    return path.join(app.getPath('userData'), 'settings.json');
}

function loadSettings() {
    try {
        const saved = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
        settings = { ...SETTINGS_DEFAULTS, blockNotifications: Boolean(saved.blockNotifications) };
    } catch (error) {
        settings = { ...SETTINGS_DEFAULTS };
    }
}

function saveSettings() {
    try {
        fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
        fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
    } catch (error) {
        console.error('settings', error);
    }
}

// Pop-up notifications are hidden while this device shares its screen (privately or
// in a public broadcast), when the user asked for it, and restored afterwards.
function updateNotificationGuard() {
    const broadcasting = captureConsent.anyActive || outgoingState.sharing ||
        Boolean(roomOwnerWindow && !roomOwnerWindow.isDestroyed());
    if (settings.blockNotifications && broadcasting) notificationGuard.suppress();
    else notificationGuard.restore();
}

ipcMain.handle('settings:get', (event) => {
    if (!isAppWindow(event.sender)) return null;
    return { ...settings, notificationsSupported: process.platform === 'win32' };
});

ipcMain.handle('settings:set', (event, changes = {}) => {
    if (!isAppWindow(event.sender)) return null;
    if (typeof changes.blockNotifications === 'boolean') settings.blockNotifications = changes.blockNotifications;
    saveSettings();
    updateNotificationGuard();
    return { ...settings, notificationsSupported: process.platform === 'win32' };
});
ipcMain.handle('find-host', (event, code) => {
    if (!isAppWindow(event.sender)) return null;
    return backendRequest('find-host', { code: String(code || '') });
});

ipcMain.handle('find-global-host', async (event, { code, username } = {}) => {
    if (!isAppWindow(event.sender)) return { ok: false };
    // The relay address is configured by the app, never by a renderer-supplied link.
    const url = String(process.env.LABSHOW_RELAY_URL || 'http://127.0.0.1:4477');
    let parsed;
    try { parsed = new URL(url); } catch { return { ok: false, message: 'خادم المطابقة غير مُعدّ.' }; }
    if (!['http:', 'https:'].includes(parsed.protocol)) return { ok: false };
    const client = connectToRelay(url, {
        transports: ['websocket'], forceNew: true, reconnection: false, timeout: 5000
    });
    try {
        await new Promise((resolve, reject) => {
            client.once('connect', resolve);
            client.once('connect_error', reject);
        });
        const result = await new Promise((resolve) => {
            client.timeout(5000).emit('relay:find', {
                code: String(code || '').trim(),
                username: String(username || '').trim()
            }, (error, reply) => resolve(
                error ? { ok: false, message: 'خادم المطابقة لم يستجب.' } : reply
            ));
        });
        return result;
    } catch (error) {
        return { ok: false, message: 'تعذر الاتصال بخادم المطابقة العالمية.' };
    } finally {
        client.disconnect();
    }
});

ipcMain.on('window:fullscreen', (event, flag) => {
    if (!isAppWindow(event.sender) || !mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.setFullScreen(Boolean(flag));
    mainWindow.setMenuBarVisibility(!flag);
});

// الواجهة تتكيف مع حجم النافذة الذي يختاره المستخدم؛ لا نفرض أحجاماً عند تبديل الشاشات.
ipcMain.on('window:size-mode', () => {});

ipcMain.on('window:show', (event) => {
    if (!isAppWindow(event.sender) || !mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.show();
    mainWindow.focus();
});

ipcMain.on('outgoing:state', (event, state) => {
    if (!isAppWindow(event.sender)) return;
    if (!state || typeof state !== 'object') return;
    outgoingState.sharing = Boolean(state.sharing);
    outgoingState.paused = Boolean(state.paused);
    if (!outgoingState.sharing || outgoingState.paused) outgoingState.controlEnabled = false;
    if (tray) rebuildTrayMenu(createAppIcon());
    updateNotificationGuard();
});

ipcMain.on('outgoing:control', (event, enabled) => {
    if (!isAppWindow(event.sender)) return;
    outgoingState.controlEnabled = Boolean(enabled) && outgoingState.sharing && !outgoingState.paused;
    if (tray) rebuildTrayMenu(createAppIcon());
});

ipcMain.handle('control:key', async (event, key) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
        return { ok: false, message: 'التحكم متاح من نافذة التطبيق فقط.' };
    }
    if (!outgoingState.controlEnabled || !outgoingState.sharing || outgoingState.paused) {
        return { ok: false, message: 'التحكم غير مفعّل على هذا الجهاز.' };
    }
    if (!isAllowedControlKey(key)) return { ok: false, message: 'هذا المفتاح غير مسموح.' };
    await pressControlKey(key);
    return { ok: true };
});
