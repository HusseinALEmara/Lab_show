// Join requests waiting for the link owner (the "ask me first" switch on the create page).
// Someone whose request opened with the right key does not enter at once: the owner is
// shown the name they typed with accept and refuse, and they wait. A request nobody
// answers is refused after two minutes; a request whose sender leaves is dropped.
const DEFAULT_TIMEOUT_MS = 2 * 60_000;
const MAX_PENDING = 50;

// notify(event, payload) tells the owner's window: 'join:request' { requestId, name, kind }
// and 'join:request-gone' { requestId }.
function createJoinApprovals({ notify, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    const pending = new Map(); // requestId -> { socketId, name, kind, decide, timer }
    let next = 1;

    function finish(requestId, accepted, reason) {
        const entry = pending.get(requestId);
        if (!entry) return false;
        pending.delete(requestId);
        clearTimeout(entry.timer);
        notify('join:request-gone', { requestId });
        entry.decide(accepted, reason);
        return true;
    }

    // decide(accepted, reason) is called once: by the owner, the timer, or a cleanup.
    // Returns the request id, or null when too many are waiting already.
    function request({ socketId, name, kind, decide }) {
        if (pending.size >= MAX_PENDING) return null;
        for (const [id, entry] of pending) {
            if (entry.socketId === socketId) finish(id, false, 'replaced');
        }
        const requestId = `r${next++}`;
        const timer = setTimeout(() => finish(requestId, false, 'timeout'), timeoutMs);
        timer.unref?.();
        pending.set(requestId, { socketId, name, kind, decide, timer });
        notify('join:request', { requestId, name, kind });
        return requestId;
    }

    return {
        request,
        // The owner's answer.
        decide: (requestId, accepted) => finish(String(requestId || ''), Boolean(accepted), accepted ? 'accepted' : 'refused'),
        // The waiting person left.
        dropSocket(socketId) {
            for (const [id, entry] of pending) if (entry.socketId === socketId) finish(id, false, 'left');
        },
        // The link ended: everyone waiting is refused.
        clear(kind = null) {
            for (const [id, entry] of pending) if (!kind || entry.kind === kind) finish(id, false, 'ended');
        },
        has(socketId) {
            for (const entry of pending.values()) if (entry.socketId === socketId) return true;
            return false;
        },
        // What the owner's window shows after reconnecting.
        list: () => Array.from(pending, ([requestId, entry]) => ({ requestId, name: entry.name, kind: entry.kind })),
        get size() { return pending.size; }
    };
}

module.exports = { createJoinApprovals, DEFAULT_TIMEOUT_MS };
