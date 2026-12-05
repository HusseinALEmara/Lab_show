// The shared state of this device's session server, in one object. Every part of the
// server (the handler files, the session and broadcast lifecycles, the public paths)
// receives this same object, so one variable can be followed through the whole server.
const { isLoopbackAddress, secretsMatch } = require('../../common/net-utils');

function createNodeState({ io, store, rooms, options }) {
    const node = {
        io,
        store, // the session (one link) this device owns: backend/sessions/session-store.js
        rooms, // the public broadcast this device streams: backend/sessions/room-store.js
        options, // what createLocalHostNode was given (secret, router and tunnel hooks, limits)

        hostSocketId: null, // this computer's main window
        roomOwnerSocketId: null, // this computer's window that streams the public broadcast
        hostPreviewOn: false, // the main window watches its own public broadcast
        activeCreate: null, // a link still being made (it can be stopped)

        expirationTimer: null,
        warningTimer: null,
        roomTimer: null,

        listeningPort: 0, // the plain port (this device and the LAN)
        tlsPort: 0, // the encrypted port (the only one ever opened on the router)
        tlsFingerprint: '',
        turnServer: null,
        roomRelay: null, // the relay credentials handed to the public broadcast's viewers
        directMapped: false, // the router port was opened by a global link
        webUrlOpened: false // the tunnel was started by a global link
    };

    // The secret proves a socket is this computer's own Lab show window: a loopback
    // address alone is not enough, since any web page on this computer can reach it.
    node.isTrustedLocal = (socket, secret) =>
        isLoopbackAddress(socket.handshake.address) && secretsMatch(options.hostSecret, secret);

    node.isHost = (socket) => Boolean(node.hostSocketId && socket.id === node.hostSocketId &&
        isLoopbackAddress(socket.handshake.address));

    node.isRoomOwner = (socket) => Boolean(node.roomOwnerSocketId && socket.id === node.roomOwnerSocketId &&
        isLoopbackAddress(socket.handshake.address));

    // A socket is a member once it is this device's own window or has joined something.
    node.isMember = (socket) => socket.id === node.hostSocketId || socket.id === node.roomOwnerSocketId ||
        Boolean(store.findBySocket(socket.id)) || Boolean(rooms.viewerBySocket(socket.id));
    // Someone whose key was right and who now waits for the owner's answer: not yet a member,
    // but not dropped by the sign-in deadline either.
    node.isAwaitingApproval = (socket) => Boolean(node.approvals && node.approvals.has(socket.id));

    return node;
}

module.exports = { createNodeState };
