// Per-socket ingress budget: media chunks and signaling packets must not be able to
// flood the host or the viewers by pushing frames as fast as the socket allows.
// Video runs at up to 60 fps (with headroom); the owner mixes one 20 ms voice stream per
// WebSocket viewer, so audio has its own budget (50 fps x 20 viewers).
// Extracted unchanged from server.js so it can be unit-tested.
const WINDOW_MS = 1000;
const MAX_BYTES_PER_WINDOW = 8 * 1024 * 1024;
const MAX_SIGNALS_PER_WINDOW = 60;
const MAX_AUDIO_PER_WINDOW = 1100;
const MAX_VIDEO_FRAMES_PER_WINDOW = 90;

function createTrafficLimiter({ now = Date.now } = {}) {
    const traffic = new Map();

    function allow(socketId, bytes = 0, signals = 0, kind = 'video') {
        const current = now();
        let entry = traffic.get(socketId);
        if (!entry || current - entry.start >= WINDOW_MS) {
            entry = { start: current, bytes: 0, frames: 0, audio: 0, signals: 0 };
            traffic.set(socketId, entry);
        }
        entry.bytes += bytes;
        entry.signals += signals;
        if (kind === 'audio') entry.audio += 1;
        else if (bytes > 0) entry.frames += 1;
        return entry.bytes <= MAX_BYTES_PER_WINDOW && entry.signals <= MAX_SIGNALS_PER_WINDOW &&
            (kind === 'audio' ? entry.audio <= MAX_AUDIO_PER_WINDOW : entry.frames <= MAX_VIDEO_FRAMES_PER_WINDOW);
    }

    // Forget a socket that left, so the map does not grow for the life of the server.
    function forget(socketId) {
        traffic.delete(socketId);
    }

    return { allow, forget, get size() { return traffic.size; } };
}

module.exports = { createTrafficLimiter };
