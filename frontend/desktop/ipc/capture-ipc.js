// Screen capture with no pop-up: the person's own click in an app window (create a link,
// join, open a broadcast) arms one capture for that window; the request is then granted
// with the whole screen, and any request not armed so is refused. While a window captures,
// the "your screen is being broadcast" bar shows; its button stops every capture.
const { ipcMain, desktopCapturer, webContents } = require('electron');
const { appState, isAppWindow } = require('../start/app-state');

function registerCapture({ captureConsent, broadcastBar }) {
    ipcMain.handle('capture:arm', (event) => {
        if (!isAppWindow(event.sender)) return { ok: false };
        captureConsent.arm(event.sender.id);
        if (!event.sender.__labshowCaptureWatch) {
            event.sender.__labshowCaptureWatch = true;
            const id = event.sender.id;
            event.sender.once('destroyed', () => {
                captureConsent.forget(id);
                broadcastBar.update();
            });
        }
        return { ok: true };
    });

    ipcMain.on('capture:active', (event, active) => {
        if (!isAppWindow(event.sender)) return;
        captureConsent.setActive(event.sender.id, Boolean(active));
        broadcastBar.update();
    });

    // The bar's stop button: every capturing window stops its tracks and ends its broadcast.
    ipcMain.on('capture:stop-all', (event) => {
        if (!broadcastBar.isBar(event.sender)) return;
        for (const id of captureConsent.activeIds()) {
            const contents = webContents.fromId(id);
            if (contents && !contents.isDestroyed()) contents.send('capture:stop');
        }
        const { roomOwnerWindow } = appState;
        if (roomOwnerWindow && !roomOwnerWindow.isDestroyed()) roomOwnerWindow.close();
    });
}

function installDisplayMediaHandler(session, captureConsent) {
    session.setDisplayMediaRequestHandler(async (request, callback) => {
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
}

module.exports = { registerCapture, installDisplayMediaHandler };
