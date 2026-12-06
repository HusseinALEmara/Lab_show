// What a member of a session (a device that joined with the link and the typed code) may
// do here: join, start and stop sharing, tell where its own broadcast is served (its feed),
// pause, rename itself, allow key control, and talk.
// The member's screen never passes through this device: the member serves it from its
// own device, and only this session's owner is told where (see handleFeed below).
const { clientAddress } = require('../../../common/net-utils');
const { tooSoon } = require('./join-wait');
const { on, fail, safeCallback } = require('../../messages/socket-helpers');
const { isCompatible, isSessionCompatible } = require('../../../shared/protocol');
const { parseLink, connectTargets } = require('../../../shared/links');
const { normalizeTitle } = require('../../../sessions/links/session-fields');
const { normalizeKeyText, checkJoinAgainst } = require('../../../security/keys/join-keys');
const {
    secretsMatch, isOnLocalSubnet, isLoopbackAddress, stripIpv6Prefix, getLocalIPs
} = require('../../../common/net-utils');

// A feed must point at the member's own device: on a LAN its own address (or this
// device's when both run here), on the internet an encrypted address only.
function feedIsValid(session, socket, link, key) {
    const parsed = parseLink(link);
    if (!parsed || parsed.kind !== 'room' || parsed.mode !== session.networkMode) return false;
    if (typeof key !== 'string' || normalizeKeyText(key) !== key) return false;
    if (session.networkMode === 'global') return connectTargets(parsed).length > 0;
    const from = stripIpv6Prefix(socket.handshake.address);
    return Boolean(parsed.host) && (parsed.host === from ||
        (isLoopbackAddress(from) && getLocalIPs().includes(parsed.host)));
}

function registerStudentHandlers(node, socket, { guard, forwardSessionAudio }) {
    const { io, store } = node;

    on(socket, 'student:join', async ({ keyHash, sealed, title, username, token, protocolVersion } = {}, callback) => {
        const attempt = guard.guardedJoin(socket, callback, () => {
            const current = store.serialize();
            if (!isSessionCompatible(protocolVersion) || (current && !isCompatible(protocolVersion, current.protocolVersion))) {
                return { ok: false, error: 'incompatible' };
            }
            // Every session link carries a token (local ones too); the key is typed by the
            // joiner and never travels in the link. The key is matched against the keys made
            // on this device, and the request must open with that key's private half.
            if (current) {
                const nameOk = current.networkMode !== 'global'
                    || !current.username || String(username || '').trim() === current.username;
                if (!nameOk || !secretsMatch(current.relayToken, token)) {
                    return { ok: false, error: current.networkMode === 'global' ? 'global-auth' : 'bad-token' };
                }
                if (checkJoinAgainst(node.options.keyring, keyHash, current.relayToken, sealed) !== 'ok') {
                    return { ok: false, error: 'bad-key' };
                }
            }
            if (!current) return { ok: false, error: 'no-session' };
            // A stopped broadcast's link only lets people leave.
            if (current.closingUntil && !store.findBySocket(socket.id)) return { ok: false, error: 'link-closing' };
            return { ok: true, code: current.code };
        });
        // The guard already answered a locked visitor or the attempt that locked it.
        if (!attempt || attempt.ok === undefined) return;
        if (!attempt.ok) return guard.refuse(callback, attempt);
        const already = Boolean(store.findBySocket(socket.id));
        // No fixed limit (maxViewers 0): the device's own load decides, measured now over five
        // seconds and only for someone holding the right link and key (guessers learn nothing).
        const before = store.serialize();
        if (before && before.maxViewers === 0 && !already && await guard.isBusy()) {
            return guard.refuse(callback, { error: 'device-busy', limit: store.countDirectViewers() });
        }
        if (!socket.connected) return;
        // The link may have ended, changed or begun closing during the measurement.
        const current = store.serialize();
        if (!current || current.code !== attempt.code) return fail(callback, 'no-session');
        if (current.closingUntil && !store.findBySocket(socket.id)) return fail(callback, 'link-closing');
        // Joining by request: the right key is not enough; the owner accepts or refuses.
        if (current.requireApproval && !store.findBySocket(socket.id)) return waitForOwner(title, callback);
        // Joining always creates a viewer: nobody can claim a role by itself.
        const joined = store.join({ code: current.code, title, socketId: socket.id, role: 'viewer' });
        if (!joined.ok) return fail(callback, joined.reason === 'session-full' ? 'session-full' : 'bad-key');
        welcome(joined, callback);
    });

    // The owner decides; the person waits on this same connection.
    function waitForOwner(title, callback) {
        const asked = node.approvals.request({
            requester: clientAddress(socket.handshake),
            socketId: socket.id,
            name: normalizeTitle(title, 'Guest'),
            kind: 'session',
            decide: (accepted, reason) => {
                if (!accepted) return fail(callback, reason === 'timeout' ? 'join-timeout' : 'join-refused');
                const current = store.serialize();
                if (!current || !socket.connected) return fail(callback, 'no-session');
                const joined = store.join({ code: current.code, title, socketId: socket.id, role: 'viewer' });
                if (!joined.ok) return fail(callback, joined.reason === 'session-full' ? 'session-full' : 'no-session');
                welcome(joined, callback);
            }
        });
        if (asked.full) return fail(callback, 'too-many-requests');
        if (asked.waitMs) return tooSoon(callback, asked.waitMs);
        socket.emit('join:waiting');
    }

    function welcome(joined, callback) {
        node.emitState();
        const session = store.serialize();
        safeCallback(callback, {
            ok: true,
            studentId: joined.student.id,
            role: joined.student.role,
            broadcasterId: session.broadcasterId,
            broadcastMode: session.broadcastMode,
            networkMode: session.networkMode,
            title: session.title,
            expiresAt: session.expiresAt,
            maxViewers: session.maxViewers,
            directViewers: store.countDirectViewers(),
            relayCount: store.countRelays()
        });
    }

    on(socket, 'student:start', () => {
        const student = store.findBySocket(socket.id);
        if (!student) return;
        // The first device that actually starts sharing owns the presenter slot.
        if (!store.serialize().broadcasterId) store.setBroadcaster(student.id);
        store.markSharing(student.id, true);
        // Key control is only useful on the selected presenter, so select it.
        const current = store.serialize();
        if (current.broadcasterId === student.id && current.selectedStudentId !== student.id) {
            store.select(student.id);
        }
        node.emitState();
        socket.emit('preview:start', { studentId: student.id });
    });

    // The member's device now serves its screen: the link and code of that broadcast go
    // to this session's owner only, who connects there to watch it.
    on(socket, 'student:feed', ({ link, key } = {}, callback) => {
        const student = store.findBySocket(socket.id);
        const session = store.serialize();
        if (!student || !session) return fail(callback, 'not-in-session');
        if (!student.isSharing || !feedIsValid(session, socket, link, key)) return fail(callback, 'bad-feed');
        store.setFeed(student.id, { link, key });
        node.emitFeed(student.id);
        safeCallback(callback, { ok: true });
    });

    on(socket, 'student:update-title', ({ title } = {}, callback) => {
        const student = store.findBySocket(socket.id);
        if (!student) return fail(callback, 'no-active-share');
        store.updateTitle(student.id, title);
        const updatedTitle = store.get(student.id).title;
        if (node.hostSocketId) {
            io.to(node.hostSocketId).emit('student:event', { studentId: student.id, type: 'title-updated', title: updatedTitle });
        }
        node.emitState();
        safeCallback(callback, { ok: true, title: updatedTitle });
    });

    on(socket, 'student:pause', () => {
        const student = store.findBySocket(socket.id);
        if (!student || !store.markPaused(student.id, true)) return;
        node.emitState();
        node.emitStudentEvent(student.id, 'paused');
    });

    on(socket, 'student:resume', () => {
        const student = store.findBySocket(socket.id);
        if (!student || !store.markPaused(student.id, false)) return;
        node.emitState();
        node.emitStudentEvent(student.id, 'resumed');
    });

    on(socket, 'student:stop', () => {
        const student = store.findBySocket(socket.id);
        if (!student) return;
        const hadFeed = Boolean(student.feed);
        store.markSharing(student.id, false);
        socket.emit('preview:stop', { studentId: student.id });
        if (hadFeed) node.emitFeed(student.id);
        node.emitState();
        node.emitStudentEvent(student.id, 'stopped');
    });

    on(socket, 'student:permission', ({ enabled } = {}, callback) => {
        const student = store.findBySocket(socket.id);
        if (!student || typeof enabled !== 'boolean') return fail(callback, 'no-active-share');
        if (enabled && store.isGlobal()) return fail(callback, 'control-local-only');
        if (enabled && (!student.isSharing || student.isPaused)) return fail(callback, 'start-sharing-first');
        if (enabled && !isOnLocalSubnet(socket.handshake.address)) return fail(callback, 'control-local-only');
        store.setControl(student.id, enabled);
        if (node.hostSocketId) io.to(node.hostSocketId).emit('control:permission', { studentId: student.id, enabled });
        socket.emit('control:permission', { studentId: student.id, enabled });
        node.emitState();
        safeCallback(callback, { ok: true, enabled });
    });

    on(socket, 'student:audio', (meta, data) => {
        const student = store.findBySocket(socket.id);
        if (!student) return;
        forwardSessionAudio(socket.id, student.id, meta, data);
    });
}

module.exports = { registerStudentHandlers, feedIsValid };
