// Local-network code check: before a device offers a code it asks the other Lab show
// devices on the same network (UDP broadcast) whether they already use it, so two live
// sessions cannot silently share one code.
const dgram = require('node:dgram');
const os = require('node:os');

const UDP_DISCOVERY_PORT = 41234;
const CODE_PROBE_TIMEOUT_MS = 350;

function broadcastUdp(socket, payload) {
    const packet = Buffer.from(payload);
    socket.send(packet, UDP_DISCOVERY_PORT, '255.255.255.255');
    for (const interfaces of Object.values(os.networkInterfaces())) {
        for (const iface of interfaces || []) {
            if (iface.family !== 'IPv4' || iface.internal || !iface.netmask) continue;
            const ip = iface.address.split('.').map(Number);
            const mask = iface.netmask.split('.').map(Number);
            const bcast = ip.map((part, i) => (part | (~mask[i] & 255))).join('.');
            socket.send(packet, UDP_DISCOVERY_PORT, bcast);
        }
    }
}

// onBound receives the probe's local UDP port, so this node's own responder can
// recognise (and ignore) its own probe instead of reporting every code as taken.
function probeCodeOnLan(code, onBound = () => {}) {
    return new Promise((resolve) => {
        const probe = dgram.createSocket('udp4');
        let done = false;
        const finish = (taken) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            try { probe.close(); } catch { /* already closed */ }
            resolve(taken);
        };
        const timer = setTimeout(() => finish(false), CODE_PROBE_TIMEOUT_MS);
        probe.on('message', (msg) => {
            if (msg.toString() === `LAB_SHOW_CODE_TAKEN:${code}`) finish(true);
        });
        probe.on('error', () => finish(false));
        probe.bind(() => {
            probe.setBroadcast(true);
            onBound(probe.address().port);
            broadcastUdp(probe, `LAB_SHOW_CHECK_CODE:${code}`);
        });
    });
}

module.exports = { UDP_DISCOVERY_PORT, CODE_PROBE_TIMEOUT_MS, broadcastUdp, probeCodeOnLan };
