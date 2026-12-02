// Bounds on connections that have not proved anything yet. Without them any visitor (through
// the router port or the tunnel) could open thousands of sockets, or push 4 MB messages
// from a socket that never joins anything.
//  - at most `perAddress` open connections from one address, `total` in all;
//  - a socket must become a member (host window, room owner, sender or viewer) within
//    `joinDeadlineMs`, or it is closed;
//  - before it is a member, every message must stay under `maxPreJoinBytes` (a sign-in
//    needs a few hundred bytes); a larger one closes the socket. Small messages still reach
//    their handlers, which refuse a non-member exactly as before ('host-only' and so on).
// Pure bookkeeping (no sockets here), so every rule is unit-tested.
const DEFAULTS = {
    perAddress: 100,          // a whole school can share one public address
    total: 2500,              // above the largest public broadcast (2000 viewers) plus senders
    joinDeadlineMs: 20_000,
    maxPreJoinBytes: 16 * 1024
};

const SIGN_IN_EVENTS = new Set(['host:register', 'room:owner', 'student:join', 'room:join']);

function createConnectionGuard(options = {}) {
    const limits = { ...DEFAULTS, ...options };
    const open = new Map(); // address -> count
    let total = 0;

    return {
        limits,
        // Called before a connection is accepted. Returns true when it may open.
        admit(address) {
            const count = open.get(address) || 0;
            if (total >= limits.total || count >= limits.perAddress) return false;
            open.set(address, count + 1);
            total += 1;
            return true;
        },
        release(address) {
            const count = open.get(address) || 0;
            if (count <= 1) open.delete(address);
            else open.set(address, count - 1);
            if (count > 0) total -= 1;
        },
        // May a socket that is not yet a member send this packet?
        allowsBeforeJoin(event, approxBytes) {
            return typeof event === 'string' && approxBytes <= limits.maxPreJoinBytes;
        },
        get total() { return total; },
        countFor(address) { return open.get(address) || 0; }
    };
}

// A cheap upper bound of a packet's size (strings and binary payloads dominate).
function approxPacketBytes(args) {
    let bytes = 0;
    for (const arg of args) {
        if (arg === null || arg === undefined || typeof arg === 'function') continue;
        if (Buffer.isBuffer(arg) || arg instanceof ArrayBuffer || ArrayBuffer.isView(arg)) bytes += arg.byteLength;
        else if (typeof arg === 'string') bytes += arg.length * 3;
        else {
            try { bytes += JSON.stringify(arg).length * 3; } catch { bytes += Infinity; }
        }
    }
    return bytes;
}

module.exports = { createConnectionGuard, approxPacketBytes, SIGN_IN_EVENTS, DEFAULTS };
