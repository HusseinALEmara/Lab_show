// Small pieces both sides of a broadcast use: the owner's id, how long a direct WebRTC
// path may take before the WebSocket path is used, error keys, the protocol version,
// opening the microphone, and connecting to the first address of a link that answers.
(function () {
    'use strict';

    const OWNER_ID = 'owner';
    // Direct WebRTC on a LAN connects in a few hundred milliseconds; waiting longer only
    // delays the picture on networks that block UDP, where it never connects at all.
    const DIRECT_TIMEOUT_MS = 2000;

    function failureKey(reply, fallback) {
        const error = reply && typeof reply.error === 'string' ? reply.error : '';
        return /^[a-z][a-z-]*$/.test(error) ? `err.${error}` : fallback;
    }

    function protocolVersion() {
        return window.LabShowProtocol ? window.LabShowProtocol.PROTOCOL_VERSION : undefined;
    }

    // The microphone starts off; it opens only when the person presses the mic button.
    function openMicStream() {
        return navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            video: false
        });
    }

    // The screen, at up to 1080p and 60 frames per second, without sound.
    function captureScreen() {
        return navigator.mediaDevices.getDisplayMedia({
            video: { frameRate: { ideal: 60, max: 60 }, width: { ideal: 1920, max: 1920 }, height: { ideal: 1080, max: 1080 } },
            audio: false
        });
    }

    // The link's addresses (direct, tunnel, institution domain) are all tried at once and the
    // first that answers wins; the others are closed. Trying them one after another made a
    // global join wait for a silent direct address to time out before the tunnel was tried.
    // Resolves with the connected socket, or null when none answers within timeoutMs.
    function connectFirst(urls, timeoutMs = 10000) {
        const list = Array.from(new Set(urls || []));
        if (list.length === 0) return Promise.resolve(null);
        return new Promise((resolve) => {
            let done = false;
            let failed = 0;
            const candidates = list.map((url) => io(url, { timeout: timeoutMs, reconnection: false, forceNew: true }));
            const finish = (socket) => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                for (const other of candidates) if (other !== socket) other.close();
                resolve(socket || null);
            };
            const timer = setTimeout(() => finish(null), timeoutMs);
            for (const candidate of candidates) {
                candidate.once('connect', () => (done ? candidate.close() : finish(candidate)));
                candidate.once('connect_error', () => {
                    candidate.close();
                    failed += 1;
                    if (failed === candidates.length) finish(null);
                });
            }
        });
    }

    // The join request sealed to a typed key, by the app's main process (the page never
    // handles a private key). Returns { ok, sealed } or { ok: false, error }.
    async function sealJoin(key, token) {
        const api = window.electronAPI;
        if (!api || !api.sealJoin) return { ok: false, error: 'bad-key-format' };
        return (await api.sealJoin(String(key || ''), String(token || ''))) || { ok: false, error: 'bad-key-format' };
    }

    // Calls a page's handler by name when the page gave one.
    function notifier(handlers) {
        return (name, ...args) => {
            if (handlers && typeof handlers[name] === 'function') handlers[name](...args);
        };
    }

    window.LabShowBroadcastShared = {
        OWNER_ID, DIRECT_TIMEOUT_MS, failureKey, protocolVersion, openMicStream, captureScreen, connectFirst, notifier, sealJoin
    };
}());
