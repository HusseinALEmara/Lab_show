// The checks every visitor meets before it joins anything:
//  - before signing in it may send only a small sign-in message, and it must sign in
//    within the deadline (no 4 MB messages, no idle sockets held open);
//  - wrong codes and tokens are counted per address and lock that address for a while,
//    and counted for the link as a whole: many addresses guessing together (a botnet)
//    pause new joins to this device for a few minutes;
//  - when this device is too busy (processor or memory at the limit, measured over five
//    seconds for each request), nobody new joins.
const { clientAddress } = require('../../../common/net-utils');
const { fail, safeCallback } = require('../../messages/socket-helpers');
const { approxPacketBytes } = require('../../../security/limits/connection-guard');
const { MESSAGES } = require('../../messages/errors');
const { createAttemptLimiter } = require('../../../security/limits/attempt-limiter');

// 100 wrong guesses in 10 minutes from any addresses together: far above a class making
// typing mistakes, far below what guessing even a 6-digit password needs (1,000,000).
const LINK_LIMITS = { maxFailures: 100, windowMs: 10 * 60_000, lockMs: 5 * 60_000, maxEntries: 4 };
const WHOLE_LINK = 'all';

// Only a wrong secret counts as a guess; a full session or an old app version is not an attack.
const GUESSABLE = new Set(['bad-code', 'bad-key', 'bad-token', 'global-auth']);

function createJoinGuard(node, { connections, joinAttempts, deviceLoad, linkAttempts = createAttemptLimiter(LINK_LIMITS) }) {
    // Applied to each new socket once.
    function guardConnection(socket) {
        socket.use((packet, next) => {
            if (node.isMember(socket)) return next();
            const [event, ...args] = Array.isArray(packet) ? packet : [];
            if (connections.allowsBeforeJoin(event, approxPacketBytes(args))) return next();
            socket.disconnect(true);
        });
        const joinDeadline = setTimeout(() => {
            if (socket.connected && !node.isMember(socket) && !node.isAwaitingApproval(socket)) socket.disconnect(true);
        }, connections.limits.joinDeadlineMs);
        joinDeadline.unref?.();
        socket.once('disconnect', () => clearTimeout(joinDeadline));
    }

    // Runs attempt() (which returns { ok, result } or { ok: false, error }) behind the
    // brute-force lock. Returns the outcome, or undefined when the refusal was already sent.
    function guardedJoin(socket, callback, attempt) {
        const key = clientAddress(socket.handshake);
        if (joinAttempts.isLocked(key)) return fail(callback, 'too-many-attempts');
        if (linkAttempts.isLocked(WHOLE_LINK)) return fail(callback, 'link-paused');
        const outcome = attempt();
        if (outcome.ok) {
            joinAttempts.reset(key);
            return outcome;
        }
        if (!GUESSABLE.has(outcome.error)) return outcome;
        const linkLocked = linkAttempts.fail(WHOLE_LINK);
        if (joinAttempts.fail(key)) return fail(callback, 'too-many-attempts');
        if (linkLocked) return fail(callback, 'link-paused');
        return outcome;
    }

    // This device cannot take one more person now: the processor or the memory in use,
    // averaged over the next five seconds, is at the limit. Resolves true or false.
    const isBusy = async () => Boolean(deviceLoad && await deviceLoad.isOverloaded());

    // Sends a refusal. A busy device also says how many people it already carries.
    function refuse(callback, outcome) {
        if (outcome.error !== 'device-busy') return fail(callback, outcome.error);
        safeCallback(callback, {
            ok: false, error: 'device-busy', message: MESSAGES['device-busy'], limit: outcome.limit || 0
        });
    }

    return { guardConnection, guardedJoin, isBusy, refuse };
}

module.exports = { createJoinGuard, GUESSABLE, LINK_LIMITS };
