// A small TURN server (RFC 5766 / RFC 8656, UDP) that this device runs for its own
// global sessions. When two devices are both behind home routers, a direct WebRTC
// path often cannot be opened (the routers rewrite ports). The device that made the
// code is the server of its session, so it also offers this relay: the remote device
// sends its media to the relay's port (opened on the router through UPnP), and the
// relay hands it to the app on this same device.
//
// It only ever relays to this device's own addresses: it can never be used as an open
// relay towards anyone else on the internet. Only users of active sessions (random
// per-session credentials) can allocate.
const dgram = require('node:dgram');
const crypto = require('node:crypto');
const {
    METHOD, CLASS, ATTR, parseMessage, xorAddress, encodeXorAddress,
    buildMessage, longTermKey, integrityValid
} = require('./stun-message');

const DEFAULT_LIFETIME = 600;
const MAX_LIFETIME = 3600;
const PERMISSION_LIFETIME = 300;
const CHANNEL_LIFETIME = 600;
const MAX_ALLOCATIONS = 100;
const MAX_PEERS_PER_REQUEST = 8;
const MAX_PERMISSIONS = 16;

function createTurnServer({
    port = 0,
    realm = 'labshow',
    relayAddress,
    isAllowedPeer,
    now = Date.now
}) {
    const users = new Map(); // username -> password
    const allocations = new Map(); // "ip:port" -> allocation
    const nonce = crypto.randomBytes(12).toString('hex');
    let socket = null;
    let sweepTimer = null;

    function send(buffer, rinfo) {
        if (socket) socket.send(buffer, rinfo.port, rinfo.address);
    }

    function error(message, rinfo, code, reason, key = null, extra = []) {
        const value = Buffer.concat([Buffer.from([0, 0, Math.floor(code / 100), code % 100]), Buffer.from(reason)]);
        send(buildMessage(message.method, CLASS.ERROR, message.transactionId, [[ATTR.ERROR_CODE, value], ...extra], key), rinfo);
    }

    // Long-term credential check (RFC 5389 section 10.2). Returns the key, or null after
    // answering 401 / 438 itself.
    function authenticate(message, rinfo) {
        const username = message.attrs.get(ATTR.USERNAME);
        const given = message.attrs.get(ATTR.NONCE);
        const challenge = [[ATTR.REALM, Buffer.from(realm)], [ATTR.NONCE, Buffer.from(nonce)]];
        if (!username || message.integrityOffset < 0) {
            error(message, rinfo, 401, 'Unauthorized', null, challenge);
            return null;
        }
        if (!given || given.toString() !== nonce) {
            error(message, rinfo, 438, 'Stale Nonce', null, challenge);
            return null;
        }
        const password = users.get(username.toString());
        const key = password ? longTermKey(username.toString(), realm, password) : null;
        if (!key || !integrityValid(message, key)) {
            error(message, rinfo, 401, 'Unauthorized', null, challenge);
            return null;
        }
        return { key, username: username.toString() };
    }

    function closeAllocation(id) {
        const allocation = allocations.get(id);
        if (!allocation) return;
        allocations.delete(id);
        try { allocation.relay.close(); } catch { /* closed */ }
    }

    function permitted(allocation, address) {
        const expires = allocation.permissions.get(address);
        return Boolean(expires && expires > now());
    }

    function onRelayMessage(allocation, data, peer) {
        if (!permitted(allocation, peer.address)) return;
        const channel = allocation.channelByPeer.get(`${peer.address}:${peer.port}`);
        if (channel && channel.expires > now()) {
            const header = Buffer.alloc(4);
            header.writeUInt16BE(channel.number, 0);
            header.writeUInt16BE(data.length, 2);
            send(Buffer.concat([header, data, Buffer.alloc((4 - (data.length % 4)) % 4)]), allocation.client);
            return;
        }
        send(buildMessage(METHOD.DATA, CLASS.INDICATION, crypto.randomBytes(12), [
            [ATTR.XOR_PEER_ADDRESS, encodeXorAddress(peer.address, peer.port)],
            [ATTR.DATA, data]
        ]), allocation.client);
    }

    function lifetimeFrom(message) {
        const value = message.attrs.get(ATTR.LIFETIME);
        const asked = value && value.length === 4 ? value.readUInt32BE(0) : DEFAULT_LIFETIME;
        return Math.min(asked, MAX_LIFETIME);
    }

    function handleAllocate(message, rinfo, id) {
        const auth = authenticate(message, rinfo);
        if (!auth) return;
        const existing = allocations.get(id);
        if (existing) {
            if (existing.transactionId.equals(message.transactionId)) return sendAllocateSuccess(existing, message, auth.key);
            return error(message, rinfo, 437, 'Allocation Mismatch', auth.key);
        }
        const transport = message.attrs.get(ATTR.REQUESTED_TRANSPORT);
        if (!transport || transport[0] !== 17) return error(message, rinfo, 442, 'Unsupported Transport Protocol', auth.key);
        if (allocations.size >= MAX_ALLOCATIONS) return error(message, rinfo, 486, 'Allocation Quota Reached', auth.key);

        const relay = dgram.createSocket('udp4');
        const allocation = {
            client: { address: rinfo.address, port: rinfo.port },
            username: auth.username,
            transactionId: Buffer.from(message.transactionId),
            relay,
            relayPort: 0,
            expires: now() + lifetimeFrom(message) * 1000,
            permissions: new Map(),
            channels: new Map(),
            channelByPeer: new Map()
        };
        relay.on('message', (data, peer) => onRelayMessage(allocation, data, peer));
        relay.on('error', () => closeAllocation(id));
        relay.bind(0, relayAddress, () => {
            allocation.relayPort = relay.address().port;
            allocations.set(id, allocation);
            sendAllocateSuccess(allocation, message, auth.key);
        });
    }

    function sendAllocateSuccess(allocation, message, key) {
        const lifetime = Buffer.alloc(4);
        lifetime.writeUInt32BE(Math.max(0, Math.round((allocation.expires - now()) / 1000)), 0);
        send(buildMessage(METHOD.ALLOCATE, CLASS.SUCCESS, message.transactionId, [
            [ATTR.XOR_RELAYED_ADDRESS, encodeXorAddress(relayAddress, allocation.relayPort)],
            [ATTR.XOR_MAPPED_ADDRESS, encodeXorAddress(allocation.client.address, allocation.client.port)],
            [ATTR.LIFETIME, lifetime]
        ], key), allocation.client);
    }

    function handleRequest(message, rinfo, id) {
        if (message.method === METHOD.BINDING) {
            send(buildMessage(METHOD.BINDING, CLASS.SUCCESS, message.transactionId, [
                [ATTR.XOR_MAPPED_ADDRESS, encodeXorAddress(rinfo.address, rinfo.port)]
            ]), rinfo);
            return;
        }
        if (message.method === METHOD.ALLOCATE) return handleAllocate(message, rinfo, id);

        const auth = authenticate(message, rinfo);
        if (!auth) return;
        const allocation = allocations.get(id);
        if (!allocation || allocation.username !== auth.username) {
            return error(message, rinfo, 437, 'Allocation Mismatch', auth.key);
        }

        if (message.method === METHOD.REFRESH) {
            const lifetime = lifetimeFrom(message);
            if (lifetime === 0) closeAllocation(id);
            else allocation.expires = now() + lifetime * 1000;
            const value = Buffer.alloc(4);
            value.writeUInt32BE(lifetime, 0);
            send(buildMessage(METHOD.REFRESH, CLASS.SUCCESS, message.transactionId, [[ATTR.LIFETIME, value]], auth.key), rinfo);
            return;
        }

        const peers = (message.attrs.get('peers') || []).map((value) => xorAddress(value));
        if (!peers.length || peers.length > MAX_PEERS_PER_REQUEST || peers.some((peer) => !peer)) {
            return error(message, rinfo, 400, 'Bad Request', auth.key);
        }
        if (peers.some((peer) => !isAllowedPeer(peer.address))) return error(message, rinfo, 403, 'Forbidden', auth.key);
        if (allocation.permissions.size + peers.length > MAX_PERMISSIONS) {
            return error(message, rinfo, 400, 'Too Many Peers', auth.key);
        }

        if (message.method === METHOD.CREATE_PERMISSION) {
            for (const peer of peers) allocation.permissions.set(peer.address, now() + PERMISSION_LIFETIME * 1000);
            send(buildMessage(METHOD.CREATE_PERMISSION, CLASS.SUCCESS, message.transactionId, [], auth.key), rinfo);
            return;
        }
        if (message.method === METHOD.CHANNEL_BIND) {
            const value = message.attrs.get(ATTR.CHANNEL_NUMBER);
            const number = value && value.length === 4 ? value.readUInt16BE(0) : 0;
            if (number < 0x4000 || number > 0x7ffe) return error(message, rinfo, 400, 'Bad Request', auth.key);
            const peer = peers[0];
            const peerKey = `${peer.address}:${peer.port}`;
            const current = allocation.channels.get(number);
            const bound = allocation.channelByPeer.get(peerKey);
            if ((current && current.peerKey !== peerKey) || (bound && bound.number !== number)) {
                return error(message, rinfo, 400, 'Bad Request', auth.key);
            }
            const channel = { number, peer, peerKey, expires: now() + CHANNEL_LIFETIME * 1000 };
            allocation.channels.set(number, channel);
            allocation.channelByPeer.set(peerKey, channel);
            allocation.permissions.set(peer.address, now() + PERMISSION_LIFETIME * 1000);
            send(buildMessage(METHOD.CHANNEL_BIND, CLASS.SUCCESS, message.transactionId, [], auth.key), rinfo);
            return;
        }
        error(message, rinfo, 400, 'Bad Request', auth.key);
    }

    function onMessage(buffer, rinfo) {
        const id = `${rinfo.address}:${rinfo.port}`;
        // ChannelData: first two bits 01.
        if (buffer.length >= 4 && (buffer[0] & 0xc0) === 0x40) {
            const allocation = allocations.get(id);
            if (!allocation) return;
            const channel = allocation.channels.get(buffer.readUInt16BE(0));
            const length = buffer.readUInt16BE(2);
            if (!channel || channel.expires <= now() || length + 4 > buffer.length) return;
            if (!permitted(allocation, channel.peer.address)) return;
            allocation.relay.send(buffer.subarray(4, 4 + length), channel.peer.port, channel.peer.address);
            return;
        }
        const message = parseMessage(buffer);
        if (!message) return;
        if (message.cls === CLASS.REQUEST) return handleRequest(message, rinfo, id);
        if (message.cls === CLASS.INDICATION && message.method === METHOD.SEND) {
            const allocation = allocations.get(id);
            const peer = xorAddress(message.attrs.get(ATTR.XOR_PEER_ADDRESS));
            const data = message.attrs.get(ATTR.DATA);
            if (allocation && peer && data && permitted(allocation, peer.address)) {
                allocation.relay.send(data, peer.port, peer.address);
            }
        }
    }

    function sweep() {
        const current = now();
        for (const [id, allocation] of allocations) {
            if (allocation.expires <= current || !users.has(allocation.username)) closeAllocation(id);
        }
    }

    return {
        start: () => new Promise((resolve, reject) => {
            socket = dgram.createSocket('udp4');
            socket.on('message', onMessage);
            socket.once('error', reject);
            socket.bind(port, '0.0.0.0', () => {
                sweepTimer = setInterval(sweep, 15000);
                sweepTimer.unref?.();
                resolve({ port: socket.address().port });
            });
        }),
        stop: () => new Promise((resolve) => {
            if (sweepTimer) clearInterval(sweepTimer);
            for (const id of Array.from(allocations.keys())) closeAllocation(id);
            if (!socket) return resolve();
            const current = socket;
            socket = null;
            current.close(() => resolve());
        }),
        addUser: (username, password) => users.set(username, password),
        removeUser: (username) => {
            users.delete(username);
            sweep();
        },
        get port() { return socket ? socket.address().port : 0; },
        get allocationCount() { return allocations.size; }
    };
}

module.exports = {
    createTurnServer,
    // exported for tests (a minimal TURN client)
    buildMessage, parseMessage, longTermKey, encodeXorAddress, xorAddress, METHOD, CLASS, ATTR
};
