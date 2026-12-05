// The life of this device's public broadcast ("room"): telling everyone who is watching,
// the owner's own preview, the expiry timer, and ending it cleanly.
const { OWNER_ID } = require('./room-store');

function installRoomLifecycle(node, { closeRelay, closePublicPathsIfUnused }) {
    const { io, store, rooms } = node;

    node.emitRoom = (event, payload) => {
        io.to('room').emit(event, payload);
        if (node.roomOwnerSocketId) io.to(node.roomOwnerSocketId).emit(event, payload);
        // The session owner watches the same public broadcast on the main page.
        if (node.hostSocketId) io.to(node.hostSocketId).emit(event, payload);
    };

    node.emitParticipants = () => node.emitRoom('room:participants', rooms.participants());

    // The main window watches its own public broadcast only while that preview is open.
    // The streaming window gets the same "WebSocket viewer" instruction a remote viewer
    // gives it, so one encoded picture serves both with no second capture.
    node.notifyRoomPreview = (on) => {
        node.hostPreviewOn = Boolean(on);
        if (!node.roomOwnerSocketId || !rooms.room || !store.session) return;
        if (store.session.broadcastMode !== 'single' || rooms.room.code !== store.session.code) return;
        io.to(node.roomOwnerSocketId).emit('room:viewer-transport', {
            viewerId: OWNER_ID,
            mode: node.hostPreviewOn ? 'ws' : 'off'
        });
    };

    node.scheduleRoomTimer = (room) => {
        if (!room.expiresAt) return;
        node.roomTimer = setTimeout(() => node.endRoom('expired'), room.expiresAt - Date.now());
        node.roomTimer.unref?.();
    };

    // While a stopped broadcast's link waits its five minutes, its room stays: the picture
    // stops, the people watching may leave, and starting again reaches those still there.
    node.holdsClosingRoom = () => Boolean(rooms.room && store.session && store.session.closingUntil &&
        store.session.code === rooms.room.code);

    node.endRoom = (reason) => {
        node.hostPreviewOn = false;
        if (!rooms.room) return;
        if (node.approvals) node.approvals.clear('room');
        if (node.roomTimer) clearTimeout(node.roomTimer);
        node.roomTimer = null;
        for (const viewer of rooms.viewers()) {
            const socket = io.sockets.sockets.get(viewer.socketId);
            if (socket) {
                socket.emit('room:ended', { reason });
                socket.leave('room');
            }
        }
        node.roomHeld = false;
        rooms.clear();
        closeRelay(node.roomRelay);
        node.roomRelay = null;
        // Nothing public stays open unless a global session still needs it.
        closePublicPathsIfUnused();
        if (node.roomOwnerSocketId) io.to(node.roomOwnerSocketId).emit('room:state', null);
        if (node.hostSocketId) {
            io.to(node.hostSocketId).emit('room:state', null);
            io.to(node.hostSocketId).emit('room:ended', { reason });
        }
    };
}

module.exports = { installRoomLifecycle };
