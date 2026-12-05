// What a viewer of this device's public broadcast may do: join with the link and the typed
// key, leave, comment, choose the WebSocket path, ask for a key frame, talk, and exchange
// WebRTC signaling with the streaming window (never with another viewer).
const { clientAddress } = require('../../../common/net-utils');
const { tooSoon } = require('../members/join-wait');
const { on, fail, safeCallback, isMediaChunk } = require('../../messages/socket-helpers');
const { OWNER_ID } = require('../../../sessions/public-broadcast/room-store');
const { PROTOCOL_VERSION, isCompatible } = require('../../../shared/protocol');
const { checkJoinAgainst } = require('../../../security/keys/join-keys');
const { normalizeTitle } = require('../../../sessions/links/session-fields');
const { secretsMatch } = require('../../../common/net-utils');

function registerRoomViewerHandlers(node, socket, { guard, relay, allowTraffic }) {
    const { io, store, rooms } = node;

    on(socket, 'room:join', ({ keyHash, sealed, token, name, protocolVersion } = {}, callback) => {
        const attempt = guard.guardedJoin(socket, callback, () => {
            if (!isCompatible(protocolVersion, PROTOCOL_VERSION)) return { ok: false, error: 'incompatible' };
            // A busy device takes nobody new; the refused person learns how many it carries.
            // (Told only to someone holding the right code and link, so it reveals nothing to guessers.)
            const room = rooms.room;
            if (!room) return { ok: false, error: 'no-room' };
            if (!secretsMatch(room.token, String(token || ''))) return { ok: false, error: 'bad-token' };
            // The key is matched against the keys made on this device; the request must open
            // with that key's private half.
            if (checkJoinAgainst(node.options.keyring, keyHash, room.token, sealed) !== 'ok') return { ok: false, error: 'bad-key' };
            // A stopped broadcast's link only lets people leave (told only to a right key).
            const owning = store.serialize();
            if (owning && owning.closingUntil && owning.code === room.code && !rooms.viewerBySocket(socket.id)) return { ok: false, error: 'link-closing' };
            const holdsLink = true;
            // Only with no fixed limit (the attendee switch on) does the device's load decide.
            if (holdsLink && room.maxViewers === 0 && !rooms.viewerBySocket(socket.id) && guard.isBusy()) {
                return { ok: false, error: 'device-busy', limit: rooms.viewers().length };
            }
            // "Ask me first": the right key is not enough; the owner accepts or refuses.
            if (room.requireApproval && !rooms.viewerBySocket(socket.id)) return { ok: true, pending: true };
            const joined = rooms.join({ code: room.code, token, name, socketId: socket.id });
            return joined.ok ? { ok: true, result: joined } : { ok: false, error: joined.error };
        });
        if (!attempt || attempt.ok === undefined) return;
        if (!attempt.ok) return guard.refuse(callback, attempt);
        if (attempt.pending) {
            const asked = node.approvals.request({
                requester: clientAddress(socket.handshake),
                socketId: socket.id,
                name: normalizeTitle(name, 'Guest'),
                kind: 'room',
                decide: (accepted, reason) => {
                    if (!accepted) return fail(callback, reason === 'timeout' ? 'join-timeout' : 'join-refused');
                    const room = rooms.room;
                    if (!room || !socket.connected) return fail(callback, 'no-room');
                    const joined = rooms.join({ code: room.code, token, name, socketId: socket.id });
                    if (!joined.ok) return fail(callback, joined.error);
                    welcomeViewer(joined, callback);
                }
            });
            if (asked.full) return fail(callback, 'too-many-requests');
            if (asked.waitMs) return tooSoon(callback, asked.waitMs);
            socket.emit('join:waiting');
            return;
        }
        welcomeViewer(attempt.result, callback);
    });

    function welcomeViewer(result, callback) {
        socket.join('room');
        const room = rooms.serialize();
        safeCallback(callback, {
            ok: true,
            viewerId: result.viewer.id,
            room: {
                code: room.code,
                title: room.title,
                networkMode: room.networkMode,
                participants: room.participants,
                comments: room.comments
            },
            iceServers: room.networkMode === 'global' ? relay.iceFor(node.roomRelay) : []
        });
        if (node.roomOwnerSocketId) {
            io.to(node.roomOwnerSocketId).emit('room:viewer-joined', { viewerId: result.viewer.id, name: result.viewer.name });
        }
        node.emitParticipants();
    }

    on(socket, 'room:leave', () => {
        const viewer = rooms.leaveBySocket(socket.id);
        if (!viewer) return;
        socket.leave('room');
        if (node.roomOwnerSocketId) io.to(node.roomOwnerSocketId).emit('room:viewer-left', { viewerId: viewer.id });
        node.emitParticipants();
    });

    on(socket, 'room:comment', ({ text } = {}, callback) => {
        const senderId = node.isRoomOwner(socket) ? OWNER_ID : (rooms.viewerBySocket(socket.id) || {}).id;
        if (!senderId) return fail(callback, 'not-in-room');
        const result = rooms.addComment(senderId, text);
        if (!result.ok) return fail(callback, result.error);
        node.emitRoom('room:comment', result.comment);
        safeCallback(callback, { ok: true, comment: result.comment });
    });

    // A viewer with no direct WebRTC path receives the encoded picture and its voice mix
    // over this WebSocket, and sends its microphone the same way.
    on(socket, 'room:transport', ({ mode } = {}) => {
        const viewer = rooms.viewerBySocket(socket.id);
        if (!viewer) return;
        viewer.transport = mode === 'ws' ? 'ws' : 'rtc';
        if (viewer.transport === 'ws') socket.join('room-ws');
        else socket.leave('room-ws');
        if (node.roomOwnerSocketId) io.to(node.roomOwnerSocketId).emit('room:viewer-transport', { viewerId: viewer.id, mode: viewer.transport });
    });

    on(socket, 'room:keyframe', () => {
        if (!allowTraffic(socket.id, 0, 1)) return;
        const viewer = rooms.viewerBySocket(socket.id);
        if (viewer && node.roomOwnerSocketId) {
            io.to(node.roomOwnerSocketId).emit('room:keyframe-request', { viewerId: viewer.id });
        } else if (socket.id === node.hostSocketId && rooms.room && store.session && store.session.code === rooms.room.code) {
            if (node.roomOwnerSocketId) io.to(node.roomOwnerSocketId).emit('room:keyframe-request', { viewerId: OWNER_ID });
        }
    });

    on(socket, 'room:audio', (meta, data) => {
        const viewer = rooms.viewerBySocket(socket.id);
        if (!viewer || !node.roomOwnerSocketId || !isMediaChunk(meta, data) || !allowTraffic(socket.id, data.byteLength, 0, 'audio')) return;
        io.to(node.roomOwnerSocketId).emit('room:audio', { from: viewer.id, ts: meta.ts, sr: meta.sr, ch: meta.ch }, data);
    });

    on(socket, 'room:mic', ({ on: micOn } = {}) => {
        const senderId = node.isRoomOwner(socket) ? OWNER_ID : (rooms.viewerBySocket(socket.id) || {}).id;
        if (!senderId || !rooms.setMic(senderId, micOn)) return;
        node.emitParticipants();
    });

    // WebRTC signaling: the owner talks to one viewer at a time; a viewer only to the owner.
    on(socket, 'room:signal', ({ to, data } = {}) => {
        if (!allowTraffic(socket.id, 0, 1)) return;
        try { if (JSON.stringify(data || {}).length > 4096) return; } catch { return; }
        if (node.isRoomOwner(socket)) {
            const viewer = rooms.get(to);
            if (viewer) io.to(viewer.socketId).emit('room:signal', { from: OWNER_ID, data });
            return;
        }
        const viewer = rooms.viewerBySocket(socket.id);
        if (viewer && node.roomOwnerSocketId) io.to(node.roomOwnerSocketId).emit('room:signal', { from: viewer.id, data });
    });
}

module.exports = { registerRoomViewerHandlers };
