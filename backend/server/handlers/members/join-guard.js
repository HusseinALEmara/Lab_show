// The checks every visitor meets before it joins anything:
//  - before signing in it may send only a small sign-in message, and it must sign in
//    within the deadline (no 4 MB messages, no idle sockets held open);
//  - wrong codes and tokens are counted per address and lock that address for a while;
//  - when this device is too busy (processor or memory at the limit), nobody new joins.
const { clientAddress } = require('../../../common/net-utils');
const { fail, safeCallback } = require('../../messages/socket-helpers');
const { approxPacketBytes } = require('../../../security/limits/connection-guard');
const { MESSAGES } = require('../../messages/errors');

// Only a wrong secret counts as a guess; a full session or an old app version is not an attack.
const GUESSABLE = new Set(['bad-code', 'bad-token', 'global-auth']);

function createJoinGuard(node, { connections, joinAttempts, deviceLoad }) {
    // Applied to each new socket once.
    function guardConnection(socket) {
        socket.use((packet, next) => {
            if (node.isMember(socket)) return next();
            const [event, ...args] = Array.isArray(packet) ? packet : [];
            if (connections.allowsBeforeJoin(event, approxPacketBytes(args))) return next();
            socket.disconnect(true);
        });
        const joinDeadline = setTimeout(() => {
            if (socket.connected && !node.isMember(socket)) socket.disconnect(true);
        }, connections.limits.joinDeadlineMs);
        joinDeadline.unref?.();
        socket.once('disconnect', () => clearTimeout(joinDeadline));
    }

    // Runs attempt() (which returns { ok, result } or { ok: false, error }) behind the
    // brute-force lock. Returns the outcome, or undefined when the refusal was already sent.
    function guardedJoin(socket, callback, attempt) {
        const key = clientAddress(socket.handshake);
        if (joinAttempts.isLocked(key)) return fail(callback, 'too-many-attempts');
        const outcome = attempt();
        if (outcome.ok) joinAttempts.reset(key);
        else if (GUESSABLE.has(outcome.error) && joinAttempts.fail(key)) {
            return fail(callback, 'too-many-attempts');
        }
        return outcome;
    }

    // This device cannot take one more person now (processor or memory at the limit).
    const isBusy = () => Boolean(deviceLoad && deviceLoad.isOverloaded());

    // Sends a refusal. A busy device also says how many people it already carries.
    function refuse(callback, outcome) {
        if (outcome.error !== 'device-busy') return fail(callback, outcome.error);
        safeCallback(callback, {
            ok: false, error: 'device-busy', message: MESSAGES['device-busy'], limit: outcome.limit || 0
        });
    }

    return { guardConnection, guardedJoin, isBusy, refuse };
}

module.exports = { createJoinGuard, GUESSABLE };
