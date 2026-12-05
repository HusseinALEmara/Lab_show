// The LAN answering machine: other Lab show devices ask on UDP which local links exist,
// for the join page's list. Nothing else is answered: no question names a password, so
// the network cannot be used to test password guesses (security review, 2026-12-05).
// Each address gets only a few answers.
const dgram = require('node:dgram');
const { LIST_QUESTION, localLinkAnswer } = require('../asking/link-list');

function createUdpResponder(node, { udpPort, udpLimiter }) {
    let udpSocket = null;

    function answer(msg, rinfo) {
        if (msg.length > 64 || !udpLimiter.allow(rinfo.address)) return;
        if (msg.toString() !== LIST_QUESTION) return;
        const reply = localLinkAnswer(node.store.serialize());
        if (reply) udpSocket.send(Buffer.from(reply), rinfo.port, rinfo.address);
    }

    // Resolves with the bound port, or 0 when discovery is unavailable (it is best-effort).
    function start() {
        return new Promise((resolve) => {
            udpSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
            udpSocket.on('message', answer);
            udpSocket.on('error', () => resolve(0));
            udpSocket.bind(udpPort, '0.0.0.0', () => {
                try { resolve(udpSocket.address().port); } catch { resolve(0); }
            });
        });
    }

    function stop() {
        if (!udpSocket) return;
        try { udpSocket.close(); } catch { /* already closed */ }
        udpSocket = null;
    }

    return { start, stop };
}

module.exports = { createUdpResponder };
