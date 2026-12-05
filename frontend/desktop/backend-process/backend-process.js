// The back end (backend/backend.js) runs in its own isolated process with only a message
// channel to the app. If it stops, it is started again with the same secret and port, so
// the windows reconnect by themselves. A rapid crash loop stops after 20 tries.
const path = require('node:path');
const crypto = require('node:crypto');
const { utilityProcess } = require('electron');
const { APP_ROOT, WORK_DIR } = require('../config/data-folder');
const { INSTITUTION_TURN, cloudflaredPath, DIRECTORY_URL, NOSTR_RELAYS } = require('../config/network-settings');

// Proves a socket belongs to this computer's own Lab show windows (see backend node-state.js).
const HOST_SECRET = crypto.randomBytes(32).toString('hex');

// getKeys() -> this device's keys ({ publicText, privatePem }), handed to the back end at start.
function createBackendProcess({ isQuitting, getKeys = () => [] }) {
    let backend = null;
    let port = Number(process.env.LABSHOW_PORT) || 0;
    let restarts = 0;
    let requestId = 0;
    const pending = new Map();

    function config() {
        return {
            secret: HOST_SECRET,
            port,
            cloudflared: cloudflaredPath(),
            tunnelOff: process.env.LABSHOW_TUNNEL === 'off',
            tunnelToken: process.env.LABSHOW_TUNNEL_TOKEN || '',
            publicUrl: process.env.LABSHOW_PUBLIC_URL || '',
            extraIceServers: INSTITUTION_TURN,
            workDir: WORK_DIR,
            directoryUrl: DIRECTORY_URL,
            nostrRelays: NOSTR_RELAYS.length ? NOSTR_RELAYS : undefined,
            keys: getKeys()
        };
    }

    function start() {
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
                    port = message.info.port;
                    resolve(message.info);
                } else if (message.type === 'reply' || (message.type === 'error' && message.id)) {
                    const answer = pending.get(message.id);
                    if (answer) {
                        pending.delete(message.id);
                        answer(message.type === 'reply' ? message.result : null);
                    }
                } else if (message.type === 'error' && !ready) {
                    reject(new Error(message.message));
                } else if (message.type === 'log') {
                    console.log(message.message);
                }
            });
            child.on('exit', (code) => {
                if (backend === child) backend = null;
                for (const [id, answer] of pending) {
                    pending.delete(id);
                    answer(null);
                }
                if (!ready) reject(new Error(`back end exited (${code})`));
                else if (!isQuitting() && restarts < 20) {
                    // A long healthy run earns fresh restart attempts.
                    if (readyAt && Date.now() - readyAt > 60_000) restarts = 0;
                    restarts += 1;
                    setTimeout(() => start().catch((error) => console.error('back end', error)), 1000);
                }
            });
            child.postMessage({ type: 'start', config: config() });
        });
    }

    // One question to the back end; null when it does not answer in time.
    function request(type, payload, timeoutMs = 5000) {
        if (!backend) return Promise.resolve(null);
        const id = ++requestId;
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                pending.delete(id);
                resolve(null);
            }, timeoutMs);
            pending.set(id, (result) => {
                clearTimeout(timer);
                resolve(result);
            });
            backend.postMessage({ type, id, ...payload });
        });
    }

    function stop() {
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

    return { start, request, stop };
}

module.exports = { createBackendProcess, HOST_SECRET };
