// What the main window may ask about this device's own server: its address and secret (the
// main window and a broadcasting window only), trusting one certificate from a link, whether
// it may start sharing, and finding a code on the LAN or through the optional match-maker.
const { ipcMain } = require('electron');
const { io: connectToRelay } = require('socket.io-client');
const { appState, isAppWindow } = require('../start/app-state');

function registerHost({ certificatePins, backendProcess }) {
    // The link's fingerprint is the only trust for a device's direct address (certificate-pins.js).
    ipcMain.handle('cert:pin', (event, { host, fingerprint } = {}) => {
        if (!isAppWindow(event.sender)) return { ok: false };
        return { ok: certificatePins.pin(host, fingerprint) };
    });

    // hostInfo carries the secret: only the main window and a window that owns a broadcast need it.
    ipcMain.handle('host-info', (event) => {
        if (!isAppWindow(event.sender)) return null;
        const { mainWindow, roomOwnerWindow, hostInfo } = appState;
        const ownerContents = roomOwnerWindow && !roomOwnerWindow.isDestroyed() ? roomOwnerWindow.webContents : null;
        if (event.sender === mainWindow.webContents || event.sender === ownerContents) return hostInfo;
        return hostInfo ? { port: hostInfo.port, iceServers: hostInfo.iceServers } : null;
    });

    // A device sends its screen to one place at a time.
    ipcMain.handle('outgoing:can-start', (event) => {
        if (!isAppWindow(event.sender)) return { ok: false, error: 'host-only' };
        const { roomOwnerWindow } = appState;
        return roomOwnerWindow && !roomOwnerWindow.isDestroyed() ? { ok: false, error: 'room-active' } : { ok: true };
    });

    // The local links on this network, for the join page (see backend/discovery/link-list.js).
    ipcMain.handle('links:list-local', async (event) => {
        if (!isAppWindow(event.sender)) return [];
        return (await backendProcess.request('list-links', {}, 3000)) || [];
    });
    // The global links of the links directory, newest first.
    ipcMain.handle('links:directory', async (event) => {
        if (!isAppWindow(event.sender)) return [];
        return (await backendProcess.request('list-directory', {}, 10000)) || [];
    });


    // The optional match-maker (npm run relay). Its address comes from the app's settings,
    // never from a page or a link.
    ipcMain.handle('find-global-host', async (event, { code, username } = {}) => {
        if (!isAppWindow(event.sender)) return { ok: false };
        const url = String(process.env.LABSHOW_RELAY_URL || 'http://127.0.0.1:4477');
        let parsed;
        try { parsed = new URL(url); } catch { return { ok: false, message: 'خادم المطابقة غير مُعدّ.' }; }
        if (!['http:', 'https:'].includes(parsed.protocol)) return { ok: false };
        const client = connectToRelay(url, { transports: ['websocket'], forceNew: true, reconnection: false, timeout: 5000 });
        try {
            await new Promise((resolve, reject) => {
                client.once('connect', resolve);
                client.once('connect_error', reject);
            });
            return await new Promise((resolve) => {
                client.timeout(5000).emit('relay:find', {
                    code: String(code || '').trim(),
                    username: String(username || '').trim()
                }, (error, reply) => resolve(error ? { ok: false, message: 'خادم المطابقة لم يستجب.' } : reply));
            });
        } catch (error) {
            return { ok: false, message: 'تعذر الاتصال بخادم المطابقة العالمية.' };
        } finally {
            client.disconnect();
        }
    });
}

module.exports = { registerHost };
