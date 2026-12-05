// What happens when a connection closes: this computer's window leaving ends what it owned
// (a session nobody manages, a broadcast nobody streams); a viewer or member leaving is
// removed and everyone is told.
const { on } = require('../../messages/socket-helpers');

function registerDisconnectHandler(node, socket, { trafficLimiter }) {
    const { io, store, rooms } = node;

    on(socket, 'disconnect', () => {
        trafficLimiter.forget(socket.id);
        if (node.approvals) node.approvals.dropSocket(socket.id);
        if (socket.id === node.hostSocketId) {
            node.hostSocketId = null;
            // A session whose owner is gone cannot be joined or managed: end it instead
            // of leaving a live code and token with nobody watching.
            if (store.session) node.endSession('host-left', 'انقطع اتصال المضيف؛ انتهت الجلسة.');
        }
        if (socket.id === node.roomOwnerSocketId) {
            if (node.holdsClosingRoom()) node.roomHeld = true;
            else node.endRoom('owner-left');
            node.roomOwnerSocketId = null;
        }
        const viewer = rooms.leaveBySocket(socket.id);
        if (viewer) {
            if (node.roomOwnerSocketId) io.to(node.roomOwnerSocketId).emit('room:viewer-left', { viewerId: viewer.id });
            node.emitParticipants();
        }
        const student = store.findBySocket(socket.id);
        const hadFeed = Boolean(student && student.feed);
        if (!store.removeBySocket(socket.id)) return;
        if (hadFeed && node.hostSocketId) io.to(node.hostSocketId).emit('session:feed-ended', { studentId: student.id });
        node.emitState();
        node.emitStudentEvent(student.id, 'left');
    });
}

module.exports = { registerDisconnectHandler };
