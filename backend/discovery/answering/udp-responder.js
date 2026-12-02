// The LAN answering machine: other Lab show devices ask on UDP whether a code is already
// used (so two live links never share one), where a code's session is, or which local
// links exist (for the join page). Each address
// gets only a few answers, so the codes cannot be enumerated.
const dgram = require('node:dgram');
const { isLoopbackAddress, stripIpv6Prefix, getLocalIPs } = require('../../common/net-utils');
const { LIST_QUESTION, localLinkAnswer } = require('../asking/link-list');

function createUdpResponder(node, { udpPort, udpLimiter }) {
    let udpSocket = null;

    // This device's own probe (made while it reserves a code) is never answered.
    function isOwnProbe(rinfo) {
        if (!node.ownProbePort || rinfo.port !== node.ownProbePort) return false;
        const address = stripIpv6Prefix(rinfo.address);
        return isLoopbackAddress(address) || getLocalIPs().includes(address);
    }

    function answer(msg, rinfo) {
        if (msg.length > 64 || !udpLimiter.allow(rinfo.address)) return;
        const text = msg.toString();
        if (text.startsWith('LAB_SHOW_CHECK_CODE:')) {
            const candidate = text.slice('LAB_SHOW_CHECK_CODE:'.length).trim();
            if (isOwnProbe(rinfo)) return;
            const current = node.store.serialize();
            const room = node.rooms.room;
            if ((current && current.code === candidate) || (room && room.code === candidate) ||
                node.reservingCode === candidate) {
                udpSocket.send(Buffer.from(`LAB_SHOW_CODE_TAKEN:${candidate}`), rinfo.port, rinfo.address);
            }
            return;
        }
        // The join page lists the local links on this network (see link-list.js).
        if (text === LIST_QUESTION) {
            const answer = localLinkAnswer(node.store.serialize());
            if (answer) udpSocket.send(Buffer.from(answer), rinfo.port, rinfo.address);
            return;
        }
        if (text.startsWith('LAB_SHOW_FIND:')) {
            const code = text.slice('LAB_SHOW_FIND:'.length).trim();
            const current = node.store.serialize();
            if (current && current.code === code && (!current.expiresAt || Date.now() < current.expiresAt)) {
                udpSocket.send(Buffer.from(`LAB_SHOW_MATCH:${code}:${node.listeningPort}`), rinfo.port, rinfo.address);
            }
        }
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
