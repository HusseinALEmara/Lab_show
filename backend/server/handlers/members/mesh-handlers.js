// Relay tree of a session ("mesh"): a member offers to pass a broadcast on to other
// members. The interface does not offer it yet (the negotiation is not finished end to
// end); the server keeps the membership rules so nobody can bend the viewer limit.
const { on, fail, safeCallback } = require('../../messages/socket-helpers');

function registerMeshHandlers(node, socket) {
    const { io, store } = node;

    on(socket, 'mesh:offer-relay', ({ from, to, offer } = {}, callback) => {
        const viewer = store.findBySocket(socket.id);
        if (!viewer || viewer.id !== from) return fail(callback, 'not-in-session');
        if (!store.get(to)) return fail(callback, 'peer-gone');
        if (node.hostSocketId) io.to(node.hostSocketId).emit('mesh:relay-offer', { from, to, offer });
        safeCallback(callback, { ok: true });
    });

    on(socket, 'mesh:relay-answer', ({ from, to, answer } = {}, callback) => {
        const viewer = store.findBySocket(socket.id);
        if (!viewer || viewer.id !== to) return fail(callback, 'not-in-session');
        if (!store.get(from)) return fail(callback, 'peer-gone');
        if (node.hostSocketId) io.to(node.hostSocketId).emit('mesh:relay-answer', { from, to, answer });
        safeCallback(callback, { ok: true });
    });

    on(socket, 'mesh:relay-ice', ({ from, to, candidate } = {}) => {
        const viewer = store.findBySocket(socket.id);
        if (!viewer || (viewer.id !== from && viewer.id !== to)) return;
        if (node.hostSocketId) io.to(node.hostSocketId).emit('mesh:relay-ice', { from, to, candidate });
    });

    // Only a member of this session (or this computer's window) may change its relay
    // tree; otherwise any socket could attach every viewer and bypass the viewer limit.
    function mayChangeRelay(parentId, childId) {
        if (node.isHost(socket)) return true;
        const caller = store.findBySocket(socket.id);
        return Boolean(caller && (caller.id === parentId || caller.id === childId));
    }

    on(socket, 'mesh:attach-child', ({ parentId, childId } = {}, callback) => {
        if (!mayChangeRelay(parentId, childId)) return fail(callback, 'not-in-session');
        if (!store.addRelayChild(parentId, childId)) return fail(callback, 'relay-attach-failed');
        node.emitState();
        safeCallback(callback, { ok: true });
    });

    on(socket, 'mesh:detach-child', ({ parentId, childId } = {}, callback) => {
        if (!mayChangeRelay(parentId, childId)) return fail(callback, 'not-in-session');
        store.removeRelayChild(parentId, childId);
        node.emitState();
        safeCallback(callback, { ok: true });
    });
}

module.exports = { registerMeshHandlers };
