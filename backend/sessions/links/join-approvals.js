// Join requests waiting for the link owner ("ask me first", which can be switched on at any
// time). Someone whose request opened with a right key does not enter at once: the owner is
// shown the name they typed with accept and refuse, and they wait. Answering is not
// required: a request nobody answers is refused after 45 seconds. After each refusal the
// same address waits before asking again: 10 s, then 15 s, 30 s, 1 min, then twice as long
// each time (founder's order, 2026-12-05). Accepting clears it; a request whose sender
// leaves is dropped without a wait.
const DEFAULT_TIMEOUT_MS = 45_000;
const MAX_PENDING = 50;
const RETRY_STEPS_MS = [10_000, 15_000, 30_000, 60_000];
const MAX_RETRY_MS = 30 * 60_000;
const MAX_TRACKED = 2000;

// The wait after the n-th refusal (n = 1, 2, ...).
function retryDelay(refusals) {
    if (refusals <= RETRY_STEPS_MS.length) return RETRY_STEPS_MS[refusals - 1];
    return Math.min(MAX_RETRY_MS, RETRY_STEPS_MS.at(-1) * 2 ** (refusals - RETRY_STEPS_MS.length));
}

// notify(event, payload) tells the owner's window: 'join:request' { requestId, name, kind }
// and 'join:request-gone' { requestId }.
function createJoinApprovals({ notify, timeoutMs = DEFAULT_TIMEOUT_MS, now = Date.now } = {}) {
    const pending = new Map(); // requestId -> { socketId, requester, name, kind, decide, timer }
    const refused = new Map(); // requester (address) -> { count, until }
    let next = 1;

    function finish(requestId, accepted, reason) {
        const entry = pending.get(requestId);
        if (!entry) return false;
        pending.delete(requestId);
        clearTimeout(entry.timer);
        notify('join:request-gone', { requestId });
        if (accepted) refused.delete(entry.requester);
        else if (reason === 'refused' || reason === 'timeout') {
            const count = (refused.get(entry.requester) || { count: 0 }).count + 1;
            refused.delete(entry.requester);
            refused.set(entry.requester, { count, until: now() + retryDelay(count) });
            while (refused.size > MAX_TRACKED) refused.delete(refused.keys().next().value);
        }
        entry.decide(accepted, reason);
        return true;
    }

    // How long this requester must still wait before asking again (0: may ask now).
    function waitFor(requester) {
        const entry = refused.get(requester);
        return entry ? Math.max(0, entry.until - now()) : 0;
    }

    // decide(accepted, reason) is called once: by the owner, the timer, or a cleanup.
    // Returns { requestId }, { waitMs } while a refused requester must still wait, or
    // { full: true } when too many are waiting already.
    function request({ socketId, requester = socketId, name, kind, decide }) {
        const waitMs = waitFor(requester);
        if (waitMs > 0) return { waitMs };
        if (pending.size >= MAX_PENDING) return { full: true };
        for (const [id, entry] of pending) {
            if (entry.socketId === socketId) finish(id, false, 'replaced');
        }
        const requestId = `r${next++}`;
        const timer = setTimeout(() => finish(requestId, false, 'timeout'), timeoutMs);
        timer.unref?.();
        pending.set(requestId, { socketId, requester, name, kind, decide, timer });
        notify('join:request', { requestId, name, kind });
        return { requestId };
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

module.exports = { createJoinApprovals, retryDelay, DEFAULT_TIMEOUT_MS };
