// Small helpers every socket.io handler of the session server goes through. They hold no
// state, so they are used (and tested) without a running server.
const { MESSAGES } = require('./errors');

// An encoded media chunk: small metadata and a binary payload of at most 2 MB.
function isMediaChunk(meta, data) {
    return Boolean(meta && typeof meta === 'object' && (meta.type === 'key' || meta.type === 'delta' || meta.type === 'audio') &&
        Number.isFinite(meta.ts) && (Buffer.isBuffer(data) || data instanceof ArrayBuffer) && data.byteLength > 0 &&
        data.byteLength <= 2 * 1024 * 1024);
}

function safeCallback(callback, payload) {
    if (typeof callback === 'function') callback(payload);
}

function fail(callback, error) {
    safeCallback(callback, { ok: false, error, message: MESSAGES[error] || error });
}

// Every signaling event goes through here: a malformed payload (notably `null`,
// which bypasses a `= {}` default) becomes an empty object, and any handler
// exception is answered instead of crashing the whole signaling process.
function safePayload(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function on(socket, event, handler) {
    socket.on(event, (...args) => {
        const callback = args.find((arg) => typeof arg === 'function');
        // A callback-only emit (host:register) must keep its function in slot 0.
        if (args.length && typeof args[0] !== 'function') args[0] = safePayload(args[0]);
        const report = (error) => {
            console.error(`[lab-show] signaling event ${event} failed:`, error && error.message);
            fail(callback, 'bad-request');
        };
        try {
            const result = handler(...args);
            // Async handlers (create/register) must not become unhandled rejections.
            if (result && typeof result.catch === 'function') result.catch(report);
            return result;
        } catch (error) {
            report(error);
        }
    });
}

module.exports = { isMediaChunk, safeCallback, fail, safePayload, on };
