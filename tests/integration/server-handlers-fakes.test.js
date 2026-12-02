// Runs the REAL handlers of backend/server/server.js against tiny in-memory stand-ins for
// `express` and `socket.io`, so the brute-force guard, the link token and the
// router-port clean-up are verified without the network packages or real sockets.
// (tests/integration/server.test.js covers the same server over real sockets when the packages are
// installed; this file never replaces it.)
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// ---------- stand-ins ----------
class FakeSocket {
    constructor(address, headers = {}) {
        this.id = `s${FakeSocket.next += 1}`;
        this.handshake = { address, headers };
        this.handlers = new Map();
        this.sent = [];
    }
    on(event, handler) { this.handlers.set(event, handler); }
    once(event, handler) { this.handlers.set(`once:${event}`, handler); }
    use() {}
    disconnect() { this.connected = false; }
    emit(event, payload) { this.sent.push({ event, payload }); }
    join() {}
    leave() {}
    // Calls a server handler like a client emit with an acknowledgement.
    ask(event, payload) {
        return new Promise((resolve) => {
            const handler = this.handlers.get(event);
            if (!handler) throw new Error(`no handler for ${event}`);
            handler(payload, (reply) => resolve(reply));
        });
    }
}
FakeSocket.next = 0;

let lastIo = null;
class FakeServer {
    constructor() {
        this.handlers = {};
        this.sockets = { sockets: new Map() };
        this.engine = { on() {} };
        lastIo = this;
    }
    on(event, handler) { this.handlers[event] = handler; }
    to() { return { emit() {} }; }
    emit() {}
    close() {}
    connect(socket) {
        this.sockets.sockets.set(socket.id, socket);
        this.handlers.connection(socket);
        return socket;
    }
}

const realLoad = Module._load;
Module._load = function patched(request, ...rest) {
    if (request === 'socket.io') return { Server: FakeServer };
    if (request === 'express') {
        const express = () => Object.assign(() => {}, { get() {} });
        return express;
    }
    return realLoad.call(this, request, ...rest);
};
const { createLocalHostNode } = require('../../backend/server/server');
Module._load = realLoad;

// ---------- helpers ----------
const SECRET = 'host-secret-for-tests';
const CODE = 'ABCDEFGHJKLM';

async function boot(options = {}) {
    const node = createLocalHostNode({
        hostSecret: SECRET, turn: false, port: 0, udpPort: 0,
        joinLimits: { maxFailures: 3, windowMs: 60_000, lockMs: 60_000 },
        ...options
    });
    await node.start();
    const io = lastIo;
    const host = io.connect(new FakeSocket('127.0.0.1'));
    assert.equal((await host.ask('host:register', { secret: SECRET })).ok, true);
    return { node, io, host };
}

const visitor = (io, address, headers) => io.connect(new FakeSocket(address, headers));

// ---------- brute-force guard ----------
// The joiner needs the link's random token and types the code; neither travels alone.
test('student:join locks a client after repeated wrong codes, and only that client', async () => {
    const { node, io, host } = await boot();
    try {
        const created = await host.ask('host:create', { code: CODE, durationMinutes: 60 });
        assert.equal(created.ok, true, JSON.stringify(created));
        const token = created.session.relayToken;

        const guesser = visitor(io, '192.168.1.50');
        const join = (socket, code) => socket.ask('student:join', { code, token, title: 'x', protocolVersion: 5 });
        assert.equal((await join(guesser, 'AAAAAAAAAAAA')).error, 'bad-code');
        assert.equal((await join(guesser, 'BBBBBBBBBBBB')).error, 'bad-code');
        assert.equal((await join(guesser, 'CCCCCCCCCCCC')).error, 'too-many-attempts', 'the 3rd failure locks');
        assert.equal((await join(guesser, CODE)).error, 'too-many-attempts',
            'even the right code is refused while locked');

        const other = visitor(io, '192.168.1.51');
        assert.equal((await join(other, CODE)).ok, true, 'another address still gets in');
    } finally {
        await node.stop();
    }
});

test('student:join: through the tunnel each visitor is limited by the address Cloudflare reports', async () => {
    const { node, io, host } = await boot();
    try {
        const created = await host.ask('host:create', { code: CODE, durationMinutes: 60 });
        const token = created.session.relayToken;
        const join = (socket, code) => socket.ask('student:join', { code, token, title: 'x', protocolVersion: 5 });
        const attacker = visitor(io, '127.0.0.1', { 'cf-connecting-ip': '203.0.113.9' });
        for (let i = 0; i < 3; i += 1) await join(attacker, `WRONGCODE${i}AA`);
        assert.equal((await join(attacker, CODE)).error, 'too-many-attempts');

        const honest = visitor(io, '127.0.0.1', { 'cf-connecting-ip': '198.51.100.7' });
        assert.equal((await join(honest, CODE)).ok, true,
            'a different visitor behind the same tunnel is not locked out');
    } finally {
        await node.stop();
    }
});

test('student:join: a wrong link TOKEN is counted too, even on a local session', async () => {
    const { node, io, host } = await boot();
    try {
        await host.ask('host:create', { code: CODE, durationMinutes: 60 });
        const guesser = visitor(io, '10.0.0.9');
        const join = (token) => guesser.ask('student:join', { code: CODE, token, title: 'x', protocolVersion: 5 });
        assert.equal((await join('AAAAAAAAAAAA')).error, 'bad-token');
        assert.equal((await join(undefined)).error, 'bad-token', 'a join without the link is refused');
        assert.equal((await join('CCCCCCCCCCCC')).error, 'too-many-attempts');
    } finally {
        await node.stop();
    }
});

test('room:join locks a client after repeated wrong link tokens', async () => {
    const { node, io, host } = await boot();
    try {
        const created = await host.ask('host:create', { code: CODE, durationMinutes: 60, broadcastMode: 'single' });
        assert.equal(created.ok, true, JSON.stringify(created));
        const owner = io.connect(new FakeSocket('127.0.0.1'));
        assert.equal((await owner.ask('room:owner', { secret: SECRET })).ok, true);
        const made = await owner.ask('room:create-from-session', {});
        assert.equal(made.ok, true, JSON.stringify(made));

        const guesser = visitor(io, '172.16.0.4');
        const join = (token) => guesser.ask('room:join', { code: CODE, token, name: 'x', protocolVersion: 5 });
        assert.equal((await join('WRONGTOKEN01')).error, 'bad-token');
        assert.equal((await join('WRONGTOKEN02')).error, 'bad-token');
        assert.equal((await join('WRONGTOKEN03')).error, 'too-many-attempts');
        assert.equal((await join(created.session.relayToken)).error, 'too-many-attempts');
    } finally {
        await node.stop();
    }
});

// ---------- links ----------
test('every link carries a random token and never the typed code', async () => {
    const { node, host } = await boot();
    try {
        const created = await host.ask('host:create', { code: CODE, durationMinutes: 60 });
        assert.equal(created.ok, true, JSON.stringify(created));
        assert.match(created.session.relayToken, /^[A-Z2-9]{12}$/);
        const link = new URL(created.session.globalUrl);
        assert.equal(link.searchParams.get('t'), created.session.relayToken);
        assert.equal(link.searchParams.get('c'), null, 'the code is typed, never carried by the link');
        assert.doesNotMatch(created.session.globalUrl, new RegExp(CODE));
    } finally {
        await node.stop();
    }
});

// ---------- router port clean-up ----------
function fakeRouter() {
    const calls = { mapped: [], released: [] };
    return {
        calls,
        resolvePublicEndpoint: async (port, protocol) => {
            calls.mapped.push([port, protocol]);
            return { reachable: true, ip: '203.0.113.5', port: 45555 };
        },
        releasePublicEndpoint: async (port, protocol) => { calls.released.push([port, protocol]); return true; }
    };
}

test('global: the router opens only the TLS port, and the link pins its certificate next to the tunnel', async () => {
    const router = fakeRouter();
    const { node, host } = await boot({
        ...router, resolveWebUrl: async () => 'https://quiet-river.trycloudflare.com'
    });
    try {
        const info = node.getInfo();
        assert.ok(info.tlsPort > 0 && info.tlsPort !== info.port, 'a separate TLS port');
        assert.match(info.tlsFingerprint, /^[A-Za-z0-9_-]{43}$/);
        const created = await host.ask('host:create', {
            code: CODE, durationMinutes: 60, networkMode: 'global', username: 'Hussein'
        });
        assert.equal(created.ok, true, JSON.stringify(created));
        assert.deepEqual(router.calls.mapped.filter(([, p]) => p === 'TCP'), [[info.tlsPort, 'TCP']],
            'only the TLS port is opened on the router, never the plain one');
        const link = new URL(created.session.globalUrl);
        assert.equal(link.origin, 'https://quiet-river.trycloudflare.com');
        assert.equal(link.searchParams.get('e'), '203.0.113.5:45555', 'the direct address comes first');
        assert.equal(link.searchParams.get('f'), info.tlsFingerprint, 'pinned by the certificate fingerprint');
        assert.doesNotMatch(created.session.globalUrl, /http:\/\//, 'nothing plain in a global link');
    } finally {
        await node.stop();
    }
});

test('global without a tunnel: the direct TLS address is the link, and ending the session closes the port and the tunnel', async () => {
    const router = fakeRouter();
    let tunnelReleased = 0;
    const { node, host } = await boot({
        ...router, resolveWebUrl: async () => '', releaseWebUrl: () => { tunnelReleased += 1; }
    });
    try {
        const info = node.getInfo();
        const created = await host.ask('host:create', {
            code: CODE, durationMinutes: 60, networkMode: 'global', username: 'Hussein'
        });
        assert.equal(created.ok, true, JSON.stringify(created));
        assert.match(created.session.globalUrl, /^https:\/\/203\.0\.113\.5:45555\/j\?/);
        assert.deepEqual(router.calls.released, [], 'still needed while the session lives');
        host.handlers.get('host:delete')({});
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepEqual(router.calls.released, [[info.tlsPort, 'TCP']], 'closed when the session ended');
        assert.equal(tunnelReleased, 1, 'the tunnel is stopped with the last global session');
    } finally {
        await node.stop();
    }
});

test('global without TLS and without a tunnel: no plain address is ever put in the link', async () => {
    const router = fakeRouter();
    const { node, host } = await boot({ ...router, resolveWebUrl: async () => '', tlsEnabled: false });
    try {
        const created = await host.ask('host:create', {
            code: CODE, durationMinutes: 60, networkMode: 'global', username: 'Hussein'
        });
        assert.equal(created.ok, true, JSON.stringify(created));
        assert.equal(created.session.publicReach, false, 'shown as not reachable, not as a global link');
        assert.equal(new URL(created.session.globalUrl).searchParams.get('e'), null);
        assert.doesNotMatch(created.session.globalUrl, /^http:/);
    } finally {
        await node.stop();
    }
});

test('a local session never touches the router', async () => {
    const router = fakeRouter();
    const { node, host } = await boot({ ...router, resolveWebUrl: async () => '' });
    try {
        await host.ask('host:create', { code: CODE, durationMinutes: 60 });
        host.handlers.get('host:delete')({});
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepEqual(router.calls, { mapped: [], released: [] });
    } finally {
        await node.stop();
    }
});
