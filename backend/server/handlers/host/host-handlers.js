// What this computer's own main window may do on its server: sign in with the secret,
// make a link (its code, reach and limits), stop or delete it, and manage the members
// who share their screens (select, pause, stop, send keys).
const { on, fail, safeCallback } = require('../../messages/socket-helpers');
const { MESSAGES } = require('../../messages/errors');
const { PROTOCOL_VERSION } = require('../../../shared/protocol');
const { buildLink } = require('../../../shared/links');
const { generateSessionCode } = require('../../../sessions/links/session-fields');
const { USERNAME_PATTERN } = require('../../../relay/match-making/global-relay');
const { isAllowedControlKey } = require('../../../security/key-control/keyboard-controls');
const { linkEndpoint } = require('../../../reach/public-reach');

// How long a stopped broadcast's link stays open so the people watching can leave.
const CLOSE_GRACE_MS = 5 * 60_000;

function registerHostHandlers(node, socket, { reach, relay, forwardSessionAudio }) {
    const { store, rooms } = node;

    on(socket, 'host:register', (payload, callback) => {
        if (typeof payload === 'function') {
            callback = payload;
            payload = {};
        }
        if (!node.isTrustedLocal(socket, payload && payload.secret)) return fail(callback, 'host-only');
        node.hostSocketId = socket.id;
        node.emitState();
        // A window that signs in again (reload) learns again where every shared screen is served.
        for (const feed of store.feeds()) socket.emit('session:feed', feed);
        safeCallback(callback, { ok: true });
    });

    on(socket, 'host:create', async (payload, callback) => {
        if (!node.isHost(socket)) return fail(callback, 'host-only');
        const {
            title, durationMinutes, networkMode, username, maxViewers,
            broadcastMode, publicMaxViewers, protocolVersion, createId, requireApproval
        } = payload || {};
        const global = networkMode === 'global';
        const single = broadcastMode === 'single';
        const name = String(username || '').trim();
        if (global && name && !USERNAME_PATTERN.test(name)) return fail(callback, 'bad-name');

        // A new request supersedes any earlier one that is still waiting. Its callback is
        // kept so the stop button can answer at once and no half-made session survives.
        node.cancelActiveCreate();
        const active = { id: String(createId || ''), socketId: socket.id, cancelled: false, callback };
        node.activeCreate = active;
        const cancelled = () => active.cancelled || node.activeCreate !== active;
        const respond = (result) => {
            if (node.activeCreate === active) node.activeCreate = null;
            safeCallback(callback, result);
        };
        const failCreate = (error) => respond({ ok: false, error, message: MESSAGES[error] || error });
        const progress = (stage) => {
            if (!cancelled() && socket.connected) socket.emit('host:create-progress', { stage, createId: active.id });
        };

        try {
            progress('code');
            const reserved = await node.reserveLink();
            if (cancelled()) return;
            if (!reserved.ok) return failCreate(reserved.error);
            const code = reserved.code;
            if (store.session) node.endSession('replaced', 'تم استبدال الرمز برمز جديد.');
            if (!global) progress('address');
            const { endpoint, reachability, webUrl, direct, fingerprint } = await reach.reachFor(global ? 'global' : 'local', progress);
            if (cancelled()) return;
            if (!global && reachability === 'tls-unavailable') return failCreate('tls-unavailable');

            // Every link carries its own token. It names the broadcast; the code is typed
            // by the joiner and never travels in the link.
            const relayToken = generateSessionCode(12);
            // Only a single broadcast streams from this device to many viewers, so only it
            // needs this device's relay. Members who share their screens serve them themselves.
            let publicRelay = null;
            if (global && direct && single) {
                publicRelay = await relay.openRelay();
                if (cancelled()) {
                    relay.closeRelay(publicRelay);
                    return;
                }
            }
            const globalUrl = buildLink({
                kind: single ? 'room' : 'send', mode: global ? 'global' : 'local',
                endpoint: linkEndpoint(endpoint, fingerprint), token: relayToken,
                username: name, webUrl, fingerprint
            });

            const session = store.create({
                code, requireApproval: requireApproval === true, title, durationMinutes, networkMode,
                username: global ? name : '', relayToken, globalUrl, reachability,
                publicReach: Boolean(webUrl || direct),
                protocolVersion: protocolVersion || PROTOCOL_VERSION,
                maxViewers: Number(maxViewers) === 0 ? 0 : (maxViewers || 30),
                broadcastMode: single ? 'single' : 'many',
                publicMaxViewers: single ? (publicMaxViewers === 0 ? 0 : (Number(publicMaxViewers) || 30)) : 30
            });
            if (cancelled()) {
                relay.closeRelay(publicRelay);
                node.endSession('deleted', MESSAGES['create-cancelled']);
                return;
            }
            node.scheduleSessionTimers(session);
            // A global link is listed in the links directory for everyone (joining still needs
            // a key). Members' own broadcasts are never listed: only the link owner sees them.
            node.listLink(session);

            // A single public broadcast is the same session viewed another way: its room is
            // made now so a shared link works at once. It reuses this code, token and limit.
            let publicRoom = null;
            if (single) {
                publicRoom = rooms.create({
                    code, requireApproval: session.requireApproval,
                    title, networkMode, token: relayToken, link: globalUrl, reachability,
                    durationMinutes: session.durationMinutes, ownerName: name || 'Host',
                    maxViewers: session.publicMaxViewers
                });
                node.roomRelay = publicRelay;
                node.scheduleRoomTimer(publicRoom);
            }
            if (cancelled()) {
                node.endSession('deleted', MESSAGES['create-cancelled']);
                return;
            }

            node.emitState();
            progress('finish');
            respond({ ok: true, session: store.serialize(), room: publicRoom, createId: active.id });
        } catch (error) {
            if (!cancelled()) {
                if (store.session) node.endSession('deleted', MESSAGES['create-cancelled']);
                failCreate('bad-request');
            }
        }
    });

    on(socket, 'host:create-cancel', (payload, callback) => {
        if (typeof payload === 'function') {
            callback = payload;
            payload = {};
        }
        if (!node.isHost(socket)) return fail(callback, 'host-only');
        const active = node.activeCreate;
        const requestedId = payload && payload.createId != null ? String(payload.createId) : '';
        if (!active || active.socketId !== socket.id || (requestedId && requestedId !== active.id)) {
            return safeCallback(callback, { ok: true });
        }
        node.cancelActiveCreate();
        safeCallback(callback, { ok: true });
    });

    // The join switch ("by request" or "without a request") can change at any time, also
    // while broadcasting: from then on everyone who joins waits for the owner (or nobody
    // does); nobody already in is removed.
    on(socket, 'host:set-approval', ({ on: enabled } = {}, callback) => {
        if (!node.isHost(socket)) return fail(callback, 'host-only');
        if (!store.setRequireApproval(enabled === true)) return fail(callback, 'no-session');
        if (rooms.room && store.session && rooms.room.code === store.session.code) rooms.setRequireApproval(enabled === true);
        node.emitState();
        safeCallback(callback, { ok: true, requireApproval: enabled === true });
    });

    // The owner stopped the broadcast: the link takes nobody new, is no longer listed, and
    // ends after five minutes so the people still watching can leave; whoever is left then
    // is disconnected. Starting again within the five minutes cancels it.
    on(socket, 'host:wind-down', (payload, callback) => {
        if (!node.isHost(socket)) return fail(callback, 'host-only');
        const session = store.serialize();
        if (!session) return fail(callback, 'no-session');
        const grace = node.options.closeGraceMs || CLOSE_GRACE_MS;
        const until = Date.now() + grace;
        store.setClosing(until);
        node.approvals.clear();
        if (node.closingTimer) clearTimeout(node.closingTimer);
        node.closingTimer = setTimeout(() => {
            node.closingTimer = null;
            node.endSession('closed', MESSAGES['link-closed']);
        }, grace);
        node.closingTimer.unref?.();
        node.unlistLink(session);
        for (const student of session.students) node.sendToStudent(student.id, 'session:closing', { until });
        node.emitRoom('session:closing', { until });
        node.emitState();
        safeCallback(callback, { ok: true, until });
    });

    on(socket, 'host:resume', (payload, callback) => {
        if (!node.isHost(socket)) return fail(callback, 'host-only');
        const session = store.serialize();
        if (!session) return fail(callback, 'no-session');
        if (node.closingTimer) clearTimeout(node.closingTimer);
        node.closingTimer = null;
        store.setClosing(0);
        node.listLink(store.serialize());
        node.emitState();
        safeCallback(callback, { ok: true });
    });

    // The owner's answer to a join request ("ask me first").
    on(socket, 'host:join-decide', ({ requestId, accept } = {}, callback) => {
        if (!node.isHost(socket)) return fail(callback, 'host-only');
        safeCallback(callback, { ok: node.approvals.decide(requestId, accept === true) });
    });

    on(socket, 'host:delete', () => {
        if (!node.isHost(socket)) return;
        // A client that timed out also deletes: a create whose answer came too late
        // must not publish a session after the person gave up.
        node.cancelActiveCreate();
        node.endSession('deleted', 'تم إيقاف البث وحذف الرمز.');
    });

    on(socket, 'host:select', ({ studentId } = {}, callback) => {
        if (!node.isHost(socket)) return fail(callback, 'host-only');
        const result = store.select(studentId);
        if (!result.ok) return fail(callback, 'not-broadcasting');
        node.sendToStudent(studentId, 'student:selected', { studentId });
        node.emitState();
        safeCallback(callback, { ok: true, studentId });
    });

    on(socket, 'host:stop-student', ({ studentId } = {}, callback) => {
        if (!node.isHost(socket)) return fail(callback, 'host-only');
        if (!store.get(studentId)) return fail(callback, 'peer-gone');
        node.sendToStudent(studentId, 'host:stop', { studentId });
        safeCallback(callback, { ok: true });
    });

    on(socket, 'host:pause-student', ({ studentId, paused } = {}, callback) => {
        if (!node.isHost(socket)) return fail(callback, 'host-only');
        if (!store.get(studentId)) return fail(callback, 'peer-gone');
        node.sendToStudent(studentId, 'host:pause', { studentId, paused: Boolean(paused) });
        safeCallback(callback, { ok: true });
    });

    on(socket, 'host:key', ({ studentId, key } = {}, callback) => {
        if (!node.isHost(socket)) return fail(callback, 'host-only');
        if (store.isGlobal()) return fail(callback, 'control-local-only');
        if (!isAllowedControlKey(key)) return fail(callback, 'key-not-allowed');
        if (!store.canSendKey(studentId)) return fail(callback, 'control-not-allowed');
        node.sendToStudent(studentId, 'control:key', { studentId, key });
        safeCallback(callback, { ok: true });
    });

    // The link's owner talks to every member without sharing a screen.
    on(socket, 'host:audio', (meta, data) => {
        if (!node.isHost(socket)) return;
        forwardSessionAudio(socket.id, 'host', meta, data);
    });
}

module.exports = { registerHostHandlers };
