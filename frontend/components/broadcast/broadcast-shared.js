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

    // The link's addresses in order (direct first, then the tunnel); the first that answers wins.
    async function connectFirst(urls) {
        for (const url of urls) {
            const candidate = io(url, { timeout: 6000, reconnection: false, forceNew: true });
            const ok = await new Promise((resolve) => {
                candidate.once('connect', () => resolve(true));
                candidate.once('connect_error', () => resolve(false));
            });
            if (ok) return candidate;
            candidate.close();
        }
        return null;
    }

    // Calls a page's handler by name when the page gave one.
    function notifier(handlers) {
        return (name, ...args) => {
            if (handlers && typeof handlers[name] === 'function') handlers[name](...args);
        };
    }

    window.LabShowBroadcastShared = {
        OWNER_ID, DIRECT_TIMEOUT_MS, failureKey, protocolVersion, openMicStream, captureScreen, connectFirst, notifier
    };
}());
