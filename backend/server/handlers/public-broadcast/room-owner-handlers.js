// What this computer's own streaming window may do with its public broadcast ("room"):
// sign in with the secret, open the broadcast (its own, a member's feed, or the single
// broadcast of a session), end it, remove a viewer, and send the picture and voices.
const { on, fail, safeCallback, isMediaChunk } = require('../../messages/socket-helpers');
const { OWNER_ID } = require('../../../sessions/public-broadcast/room-store');
const { buildLink } = require('../../../shared/links');
const { generateSessionCode } = require('../../../sessions/links/session-fields');
const { linkEndpoint } = require('../../../reach/public-reach');

function registerRoomOwnerHandlers(node, socket, { reach, relay, allowTraffic }) {
    const { io, store, rooms } = node;

    on(socket, 'room:owner', (payload, callback) => {
        if (!node.isTrustedLocal(socket, payload && payload.secret)) return fail(callback, 'host-only');
        node.roomOwnerSocketId = socket.id;
        socket.emit('room:state', rooms.serialize());
        safeCallback(callback, { ok: true });
    });

    // A broadcast of its own: its reach (LAN, or direct TLS and tunnel) and its token.
    // A member who shares its screen in a session opens one of these as its feed.
    on(socket, 'room:create', async (payload, callback) => {
        if (!node.isRoomOwner(socket)) return fail(callback, 'host-only');
        const { title, networkMode, durationMinutes, ownerName, maxViewers } = payload || {};
        const global = networkMode === 'global';
        node.endRoom('replaced');
        // Its own internal name (an identifier, never typed): any key of this device opens it.
        const code = generateSessionCode(12);
        const { endpoint, reachability, webUrl, direct, fingerprint } = await reach.reachFor(global ? 'global' : 'local');
        if (!global && reachability === 'tls-unavailable') return fail(callback, 'tls-unavailable');
        if (global && !webUrl && !direct) {
            return fail(callback, reachability === 'tunnel-rate-limited' ? 'tunnel-rate-limited' : 'no-public-address');
        }
        const token = generateSessionCode(12);
        if (global && direct) node.roomRelay = await relay.openRelay();
        const link = buildLink({
            kind: 'room', mode: global ? 'global' : 'local',
            endpoint: linkEndpoint(endpoint, fingerprint), token, webUrl, fingerprint
        });
        const room = rooms.create({
            code, title, networkMode: global ? 'global' : 'local',
            token, link, reachability, durationMinutes, ownerName, maxViewers
        });
        node.scheduleRoomTimer(room);
        socket.emit('room:state', room);
        safeCallback(callback, { ok: true, room });
    });

    // The public broadcast of a session is made from that session, not as a second code:
    // one typed code, one token, one owner-controlled limit.
    on(socket, 'room:create-from-session', (payload, callback) => {
        if (!node.isRoomOwner(socket)) return fail(callback, 'host-only');
        const session = store.session;
        if (!session || session.broadcastMode !== 'single') return fail(callback, 'no-session');
        let room = rooms.serialize();
        if (!room || room.code !== session.code) {
            node.endRoom('replaced');
            let endpoint = '';
            let webUrl = '';
            let fingerprint = '';
            try {
                const parsed = new URL(session.globalUrl);
                endpoint = parsed.searchParams.get('e') || '';
                fingerprint = parsed.searchParams.get('f') || '';
                webUrl = /^https?:\/\//i.test(parsed.origin) ? parsed.origin : '';
            } catch (error) { /* the session link is made by this server */ }
            const link = buildLink({
                kind: 'room', mode: session.networkMode,
                endpoint, token: session.relayToken, username: session.username, webUrl, fingerprint
            });
            room = rooms.create({
                code: session.code, requireApproval: session.requireApproval,
                title: session.title, networkMode: session.networkMode,
                token: session.relayToken, link, reachability: session.reachability,
                durationMinutes: session.durationMinutes,
                ownerName: session.username || 'Host',
                maxViewers: session.publicMaxViewers
            });
            node.scheduleRoomTimer(room);
        } else if (node.roomHeld) {
            // Started again after a stop: the new streaming window reaches who stayed.
            node.roomHeld = false;
            for (const viewer of rooms.viewers()) {
                socket.emit('room:viewer-joined', { viewerId: viewer.id, name: viewer.name });
                if (viewer.transport === 'ws') socket.emit('room:viewer-transport', { viewerId: viewer.id, mode: 'ws' });
            }
        }
        socket.emit('room:state', room);
        if (node.hostSocketId) io.to(node.hostSocketId).emit('room:state', room);
        node.emitParticipants();
        safeCallback(callback, { ok: true, room });
    });

    // The main window asks to watch its own broadcast as a viewer would. A separate,
    // explicit action: no second capture and no decoding until the person asks.
    on(socket, 'room:preview', ({ on: open } = {}) => {
        if (socket.id !== node.hostSocketId && !node.isRoomOwner(socket)) return fail(null, 'host-only');
        node.notifyRoomPreview(open);
    });

    on(socket, 'room:end', () => {
        if (!node.isRoomOwner(socket)) return;
        if (node.holdsClosingRoom()) node.roomHeld = true;
        else node.endRoom('ended');
    });

    on(socket, 'room:kick', ({ viewerId } = {}) => {
        if (!node.isRoomOwner(socket)) return;
        const viewer = rooms.remove(viewerId);
        if (!viewer) return;
        const target = io.sockets.sockets.get(viewer.socketId);
        if (target) {
            target.emit('room:ended', { reason: 'removed' });
            target.leave('room');
        }
        if (node.roomOwnerSocketId) io.to(node.roomOwnerSocketId).emit('room:viewer-left', { viewerId });
        node.emitParticipants();
    });

    // The encoded picture for viewers without a direct WebRTC path (UDP blocked).
    on(socket, 'room:video', (meta, data) => {
        if (!node.isRoomOwner(socket) || !isMediaChunk(meta, data) || !allowTraffic(socket.id, data.byteLength)) return;
        for (const viewer of rooms.viewers()) {
            if (viewer.transport !== 'ws') continue;
            const target = io.sockets.sockets.get(viewer.socketId);
            if (!target) continue;
            // Per-viewer congestion control: a viewer whose connection is backed up skips
            // frames until the next key frame instead of falling further behind.
            const backlog = target.conn && target.conn.writeBuffer ? target.conn.writeBuffer.length : 0;
            if (meta.type !== 'key' && (viewer.needsKey || backlog > 30)) {
                viewer.needsKey = true;
                continue;
            }
            viewer.needsKey = false;
            target.emit('room:video', { type: meta.type, ts: meta.ts, codec: meta.codec }, data);
        }
        // The session owner watches the same broadcast only while its preview is open.
        if (node.hostPreviewOn && node.hostSocketId && rooms.room && store.session &&
            store.session.code === rooms.room.code && store.session.broadcastMode === 'single') {
            io.to(node.hostSocketId).emit('room:video', { type: meta.type, ts: meta.ts, codec: meta.codec }, data);
        }
    });

    // Each viewer gets its own voice mix (everyone but itself).
    on(socket, 'room:audio-to', (meta, data) => {
        if (!node.isRoomOwner(socket) || !meta || !isMediaChunk(meta, data) || !allowTraffic(socket.id, data.byteLength, 0, 'audio')) return;
        // OWNER_ID means the main window's own preview, not a second capture.
        const targetSocketId = meta.to === OWNER_ID
            ? (node.hostPreviewOn ? node.hostSocketId : null)
            : (rooms.get(meta.to) || {}).socketId;
        if (targetSocketId) {
            io.to(targetSocketId).emit('room:audio', { from: OWNER_ID, ts: meta.ts, sr: meta.sr, ch: meta.ch }, data);
        }
    });
}

module.exports = { registerRoomOwnerHandlers };
