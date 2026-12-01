// Small address and secret helpers shared by the session server and the UPnP client.
// Pure functions (apart from reading the machine's own network interfaces); nothing here
// opens a socket.
const os = require('node:os');
const net = require('node:net');
const crypto = require('node:crypto');

function isLoopbackAddress(address) {
    return address === '::1' || address === '127.0.0.1' || address === '::ffff:127.0.0.1';
}

function stripIpv6Prefix(address) {
    return typeof address === 'string' && address.startsWith('::ffff:') ? address.slice(7) : address;
}

// Constant-time comparison of secrets, so their value cannot be guessed byte by byte.
function secretsMatch(expected, provided) {
    if (typeof expected !== 'string' || typeof provided !== 'string' || !expected) return false;
    const a = Buffer.from(expected);
    const b = Buffer.from(provided);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function ipv4ToNumber(address) {
    if (typeof address !== 'string') return null;
    const parts = address.split('.').map(Number);
    if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null;
    return parts.reduce((value, part) => ((value << 8) | part) >>> 0, 0);
}

function isOnLocalSubnet(address) {
    if (isLoopbackAddress(address)) return true;
    const remote = ipv4ToNumber(stripIpv6Prefix(address));
    if (remote === null) return false;

    return Object.values(os.networkInterfaces()).some((interfaces) =>
        interfaces && interfaces.some((iface) => {
            if (iface.family !== 'IPv4' || iface.internal || !iface.netmask) return false;
            const local = ipv4ToNumber(iface.address);
            const mask = ipv4ToNumber(iface.netmask);
            return local !== null && mask !== null && (remote & mask) === (local & mask);
        })
    );
}

function getLocalIPs() {
    const ips = [];
    for (const interfaces of Object.values(os.networkInterfaces())) {
        for (const iface of interfaces || []) {
            if (iface.family === 'IPv4' && !iface.internal) ips.push(iface.address);
        }
    }
    return ips;
}

// The address a socket.io client really comes from, used as the key for brute-force
// limits. Through the tunnel every visitor reaches this server from 127.0.0.1 (the
// tunnel program runs on this device), so the real address is in Cloudflare's
// `cf-connecting-ip` header. That header is believed ONLY when the connection itself is
// from loopback; a device on the network or the internet cannot forge it.
function clientAddress(handshake) {
    const address = stripIpv6Prefix(handshake && handshake.address);
    if (typeof address !== 'string' || !address) return 'unknown';
    if (isLoopbackAddress(handshake.address) || address === '127.0.0.1') {
        const forwarded = handshake.headers && handshake.headers['cf-connecting-ip'];
        const candidate = typeof forwarded === 'string' ? forwarded.trim() : '';
        if (candidate && net.isIP(candidate)) return candidate;
    }
    return address;
}

module.exports = {
    isLoopbackAddress, stripIpv6Prefix, secretsMatch, ipv4ToNumber,
    isOnLocalSubnet, getLocalIPs, clientAddress
};
