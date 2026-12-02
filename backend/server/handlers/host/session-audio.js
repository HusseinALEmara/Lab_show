// Voices inside a session (a link with several members). A microphone is independent of
// who shares a screen: each encoded voice chunk goes to everyone else in the session and
// to the link's owner, never back to the speaker.
const { isMediaChunk } = require('../../messages/socket-helpers');

function createSessionAudio(node, allowTraffic) {
    const { io, store } = node;

    return function forwardSessionAudio(senderSocketId, from, meta, data) {
        if (!meta || meta.type !== 'audio' || !isMediaChunk(meta, data)) return;
        if (!allowTraffic(senderSocketId, data.byteLength, 0, 'audio')) return;
        const forwarded = { from, ts: meta.ts, sr: meta.sr, ch: meta.ch };
        for (const other of store.serialize()?.students || []) {
            if (other.id === from || !other.socketId) continue;
            io.to(other.socketId).emit('session:audio', forwarded, data);
        }
        if (node.hostSocketId && node.hostSocketId !== senderSocketId) {
            io.to(node.hostSocketId).emit('session:audio', forwarded, data);
        }
    };
}

module.exports = { createSessionAudio };
