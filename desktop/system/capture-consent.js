// Screen capture without a pop-up, but never without the user's own act. A click inside one
// of the app's windows (create a link, join a broadcast, open the public broadcast) arms one
// capture for that window; the capture request that follows is granted at once and uses the
// arm up. A request with no arm (a page that was not clicked, a stale arm) is refused.
// Link creation can wait on the router and the tunnel for up to about two minutes, so an
// arm lives ARM_MS. Pure bookkeeping; the clock is injectable for tests.
const ARM_MS = 5 * 60_000;

function createCaptureConsent({ now = Date.now, armMs = ARM_MS } = {}) {
    const armed = new Map(); // webContents id -> expiry
    const capturing = new Set(); // webContents ids with a live capture

    return {
        arm(id) { armed.set(id, now() + armMs); },
        // Grants (and uses up) the arm of this window, if any.
        consume(id) {
            const until = armed.get(id);
            armed.delete(id);
            return Boolean(until && until > now());
        },
        setActive(id, active) {
            if (active) capturing.add(id);
            else capturing.delete(id);
        },
        forget(id) {
            armed.delete(id);
            capturing.delete(id);
        },
        get anyActive() { return capturing.size > 0; },
        activeIds() { return Array.from(capturing); }
    };
}

module.exports = { createCaptureConsent, ARM_MS };
