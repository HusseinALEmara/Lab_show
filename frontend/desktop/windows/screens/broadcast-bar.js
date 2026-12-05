// The floating toolbar: microphone, pause and stop, and next to it the join requests ("ask me
// first") with accept, refuse and a hide button. One small always-on-top window that screen
// capture never sees (setContentProtection), so nothing of it appears in any broadcast.
// It shows while this device captures its screen or someone waits to join. Dragged, it
// snaps to the nearest screen edge: upright on the left or right, lying on the top or
// bottom; the requests and the "stop the broadcast?" question open beside it, on the
// screen's side. The window is only as large as what it shows, so it never blocks clicks
// elsewhere. All state lives here; the page only draws it and reports clicks.
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, screen, webContents } = require('electron');
const { appState, isAppWindow } = require('../../start/app-state');
const { PAGES, guardNavigation } = require('./pages');

const THICKNESS = 60;        // the toolbar's short side
const LENGTH = 176;          // the toolbar's long side (three buttons)
const PANEL_WIDTH = 290;     // requests and the stop question
const NOTICE_HEIGHT = 66;
const CONFIRM_HEIGHT = 96;
const MAX_NOTICES = 4;
const GAP = 8;
const MARGIN = 10;

function appLanguage() {
    return String(app.getLocale() || '').toLowerCase().startsWith('ar') ? 'ar' : 'en';
}

function createBroadcastBar({ captureConsent, onChange }) {
    let bar = null;
    let loaded = false;
    // Where it sits: the screen edge and the point along that edge (0..1).
    let side = 'right';
    let along = 0.5;
    let paused = false;
    let confirming = false;
    let mic = { available: false, on: false };
    // The toolbar speaks the language chosen in the app (told with the microphone's state).
    let lang = appLanguage();
    const requests = new Map(); // requestId -> { requestId, name, kind }
    const hidden = new Set();   // requests the owner hid (they still wait, then end by themselves)

    const visibleRequests = () => Array.from(requests.values()).filter((r) => !hidden.has(r.requestId)).slice(0, MAX_NOTICES);
    const wanted = () => !appState.isQuitting && (captureConsent.anyActive || visibleRequests().length > 0);

    // The window's size and place for the current edge and content.
    function layout() {
        const area = screen.getPrimaryDisplay().workArea;
        const notices = visibleRequests().length;
        const panelHeight = (confirming ? CONFIRM_HEIGHT + GAP : 0) + notices * (NOTICE_HEIGHT + GAP);
        const panel = panelHeight > 0;
        const upright = side === 'left' || side === 'right';
        const width = upright ? THICKNESS + (panel ? GAP + PANEL_WIDTH : 0) : Math.max(LENGTH, panel ? PANEL_WIDTH : 0);
        const height = upright ? Math.max(LENGTH, panelHeight) : THICKNESS + (panel ? GAP + panelHeight : 0);
        const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
        let x;
        let y;
        if (upright) {
            x = side === 'right' ? area.x + area.width - width - MARGIN : area.x + MARGIN;
            y = clamp(Math.round(area.y + along * area.height - height / 2), area.y + MARGIN, area.y + area.height - height - MARGIN);
        } else {
            y = side === 'bottom' ? area.y + area.height - height - MARGIN : area.y + MARGIN;
            x = clamp(Math.round(area.x + along * area.width - width / 2), area.x + MARGIN, area.x + area.width - width - MARGIN);
        }
        return { x, y, width, height };
    }

    function send() {
        if (!bar || bar.isDestroyed() || !loaded) return;
        bar.setBounds(layout());
        bar.webContents.send('bar:state', {
            side, paused, confirming, mic, lang, capturing: captureConsent.anyActive, requests: visibleRequests()
        });
    }

    // After a drag: snap to the nearest edge, keeping the place along it.
    function snap() {
        if (!bar || bar.isDestroyed()) return;
        const area = screen.getPrimaryDisplay().workArea;
        const b = bar.getBounds();
        const cx = b.x + b.width / 2;
        const cy = b.y + b.height / 2;
        const distances = { left: cx - area.x, right: area.x + area.width - cx, top: cy - area.y, bottom: area.y + area.height - cy };
        side = Object.entries(distances).sort((a, b2) => a[1] - b2[1])[0][0];
        along = side === 'left' || side === 'right' ? (cy - area.y) / area.height : (cx - area.x) / area.width;
        along = Math.max(0, Math.min(1, along));
        send();
    }

    // The page reports the pointer while the strip is dragged; the window follows it.
    let drag = null;
    function onDrag({ phase, x, y }) {
        if (!bar || bar.isDestroyed() || !Number.isFinite(x) || !Number.isFinite(y)) return;
        if (phase === 'start') {
            const b = bar.getBounds();
            drag = { x, y, bx: b.x, by: b.y };
        } else if (phase === 'move' && drag) {
            bar.setPosition(Math.round(drag.bx + x - drag.x), Math.round(drag.by + y - drag.y));
        } else if (phase === 'end' && drag) {
            drag = null;
            snap();
        }
    }

    function create() {
        loaded = false;
        bar = new BrowserWindow({
            ...layout(),
            frame: false, transparent: true, resizable: false, movable: true,
            minimizable: false, maximizable: false, fullscreenable: false,
            // Focusable, so clicks reach it on every Windows setup; shown without taking focus.
            skipTaskbar: true, alwaysOnTop: true, focusable: true, show: false,
            webPreferences: {
                preload: path.join(__dirname, '..', '..', 'bridges', 'bar-preload.js'),
                contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false
            }
        });
        bar.setAlwaysOnTop(true, 'screen-saver');
        bar.setContentProtection(true);
        guardNavigation(bar);
        bar.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        bar.on('closed', () => { bar = null; loaded = false; });
        bar.on('moved', snap);
        bar.webContents.once('did-finish-load', () => {
            loaded = true;
            if (wanted()) show();
        });
        bar.loadURL(`${pathToFileURL(PAGES.bar).href}?lang=${appLanguage()}`);
    }

    function show() {
        send();
        if (bar && !bar.isDestroyed() && !bar.isVisible()) bar.showInactive();
    }

    // Made once when the app starts and kept hidden: a new window of this kind took 25-60 s
    // to load on Windows, so a request shown in a fresh one came late.
    function prepare() {
        if (!bar || bar.isDestroyed()) create();
    }

    // Shown while something is captured or someone waits to join; hidden otherwise.
    function update() {
        if (!captureConsent.anyActive) {
            paused = false;
            confirming = false;
        }
        if (wanted()) {
            if (!bar || bar.isDestroyed()) create();
            else if (loaded) show();
        } else if (bar && !bar.isDestroyed()) {
            bar.hide();
        }
        onChange();
    }

    function toMainWindow(channel, payload) {
        const { mainWindow } = appState;
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
    }

    function register() {
        const fromBar = (event) => Boolean(bar && event.sender === bar.webContents);
        // The main window tells the microphone's state and the join requests.
        ipcMain.on('toolbar:mic-state', (event, state = {}) => {
            if (!isAppWindow(event.sender)) return;
            mic = { available: Boolean(state.available), on: Boolean(state.on) };
            if (state.lang === 'ar' || state.lang === 'en') lang = state.lang;
            send();
        });
        ipcMain.on('approval:show', (event, request) => {
            if (!isAppWindow(event.sender) || !request || typeof request.requestId !== 'string') return;
            requests.set(request.requestId, {
                requestId: request.requestId.slice(0, 32),
                name: String(request.name || '').slice(0, 80),
                kind: request.kind === 'room' ? 'room' : 'session'
            });
            update();
        });
        ipcMain.on('approval:gone', (event, requestId) => {
            if (!isAppWindow(event.sender)) return;
            requests.delete(String(requestId || ''));
            hidden.delete(String(requestId || ''));
            update();
        });
        // The toolbar's buttons.
        ipcMain.on('bar:mic', (event) => { if (fromBar(event)) toMainWindow('toolbar:action', 'mic'); });
        ipcMain.on('bar:pause', (event) => {
            if (!fromBar(event) || !captureConsent.anyActive) return;
            paused = !paused;
            for (const id of captureConsent.activeIds()) {
                const contents = webContents.fromId(id);
                if (contents && !contents.isDestroyed()) contents.send('capture:pause', paused);
            }
            send();
        });
        ipcMain.on('bar:confirm', (event, open) => {
            if (!fromBar(event)) return;
            confirming = Boolean(open) && captureConsent.anyActive;
            send();
        });
        ipcMain.on('bar:decide', (event, { requestId, accept } = {}) => {
            if (!fromBar(event) || !requests.has(String(requestId))) return;
            requests.delete(String(requestId));
            toMainWindow('approval:decision', { requestId: String(requestId), accept: accept === true });
            update();
        });
        ipcMain.on('bar:drag', (event, message) => {
            if (fromBar(event) && message && typeof message === 'object') onDrag(message);
        });
        ipcMain.on('bar:hide-request', (event, requestId) => {
            if (!fromBar(event)) return;
            hidden.add(String(requestId || ''));
            update();
        });
    }

    return { prepare, update, register, isBar: (contents) => Boolean(bar && contents === bar.webContents) };
}

module.exports = { createBroadcastBar };
