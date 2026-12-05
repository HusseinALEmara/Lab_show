// What a member of a session (a device that joined with the link and the typed code) may
// do here: join, start and stop sharing, tell where its own broadcast is served (its feed),
// pause, rename itself, allow key control, and talk.
// The member's screen never passes through this device: the member serves it from its
// own device, and only this session's owner is told where (see handleFeed below).
const { on, fail, safeCallback } = require('../../messages/socket-helpers');
const { isCompatible, isSessionCompatible } = require('../../../shared/protocol');
const { parseLink, connectTargets, CODE_PATTERN } = require('../../../shared/links');
const { normalizeCode } = require('../../../sessions/links/session-fields');
const {
    secretsMatch, isOnLocalSubnet, isLoopbackAddress, stripIpv6Prefix, getLocalIPs
} = require('../../../common/net-utils');

// A feed must point at the member's own device: on a LAN its own address (or this
// device's when both run here), on the internet an encrypted address only.
function feedIsValid(session, socket, link, code) {
    const parsed = parseLink(link);
    if (!parsed || parsed.kind !== 'room' || parsed.mode !== session.networkMode) return false;
    if (!CODE_PATTERN.test(String(code || ''))) return false;
    if (session.networkMode === 'global') return connectTargets(parsed).length > 0;
    const from = stripIpv6Prefix(socket.handshake.address);
    return Boolean(parsed.host) && (parsed.host === from ||
        (isLoopbackAddress(from) && getLocalIPs().includes(parsed.host)));
}

function registerStudentHandlers(node, socket, { guard, forwardSessionAudio }) {
    const { io, store } = node;

    on(socket, 'student:join', ({ code, title, username, token, protocolVersion } = {}, callback) => {
        const attempt = guard.guardedJoin(socket, callback, () => {
            const current = store.serialize();
            if (!isSessionCompatible(protocolVersion) || (current && !isCompatible(protocolVersion, current.protocolVersion))) {
                return { ok: false, error: 'incompatible' };
            }
            // Every session link carries a random token (local ones too); the code is
            // typed by the joiner and never travels in the link. Both are required.
            if (current) {
                const nameOk = current.networkMode !== 'global'
                    || !current.username || String(username || '').trim() === current.username;
                if (!nameOk || !secretsMatch(current.relayToken, token)) {
                    return { ok: false, error: current.networkMode === 'global' ? 'global-auth' : 'bad-token' };
                }
                if (normalizeCode(code) !== current.code) return { ok: false, error: 'bad-code' };
            }
            // With the attendee switch on (no fixed limit, maxViewers 0) the device's own load
            // decides: a busy device takes nobody new. With it off, 30 is the limit and the load
            // is not judged (founder's order, 2026-12-05).
            if (current && current.maxViewers === 0 && !store.findBySocket(socket.id) && guard.isBusy()) {
                return { ok: false, error: 'device-busy', limit: store.countDirectViewers() };
            }
            // Joining always creates a viewer: nobody can claim a role by itself.
            const joined = store.join({ code: normalizeCode(code), title, socketId: socket.id, role: 'viewer' });
            if (!joined.ok) return { ok: false, error: joined.reason === 'session-full' ? 'session-full' : 'bad-code' };
            return { ok: true, result: joined };
        });
        // The guard already answered a locked visitor or the attempt that locked it.
        if (!attempt || attempt.ok === undefined) return;
        if (!attempt.ok) return guard.refuse(callback, attempt);
        const joined = attempt.result;
        node.emitState();
        const session = store.serialize();
        safeCallback(callback, {
            ok: true,
            studentId: joined.student.id,
            role: joined.student.role,
            broadcasterId: session.broadcasterId,
            broadcastMode: session.broadcastMode,
            networkMode: session.networkMode,
            expiresAt: session.expiresAt,
            maxViewers: session.maxViewers,
            directViewers: store.countDirectViewers(),
            relayCount: store.countRelays()
        });
    });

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
    on(socket, 'student:feed', ({ link, code } = {}, callback) => {
        const student = store.findBySocket(socket.id);
        const session = store.serialize();
        if (!student || !session) return fail(callback, 'not-in-session');
        if (!student.isSharing || !feedIsValid(session, socket, link, code)) return fail(callback, 'bad-feed');
        store.setFeed(student.id, { link, code });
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
