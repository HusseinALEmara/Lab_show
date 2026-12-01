// Runs the REAL handlers of src/network/server.js against tiny in-memory stand-ins for
// `express` and `socket.io`, so the brute-force guard, the password policy and the
// router-port clean-up are verified without the network packages or real sockets.
// (tests/server.test.js covers the same server over real sockets when the packages are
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
const { createLocalHostNode } = require('../src/network/server');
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
test('student:join locks a client after repeated wrong passwords, and only that client', async () => {
    const { node, io, host } = await boot();
    try {
        const created = await host.ask('host:create', { code: CODE, durationMinutes: 60, password: 'abc12345' });
        assert.equal(created.ok, true, JSON.stringify(created));

        const guesser = visitor(io, '192.168.1.50');
        const join = (socket, password) => socket.ask('student:join', { code: CODE, password, title: 'x', protocolVersion: 3 });
        assert.equal((await join(guesser, 'wrong-1')).error, 'bad-password');
        assert.equal((await join(guesser, 'wrong-2')).error, 'bad-password');
        assert.equal((await join(guesser, 'wrong-3')).error, 'too-many-attempts', 'the 3rd failure locks');
        assert.equal((await join(guesser, 'abc12345')).error, 'too-many-attempts',
            'even the right password is refused while locked');

        const other = visitor(io, '192.168.1.51');
        assert.equal((await join(other, 'abc12345')).ok, true, 'another address still gets in');
    } finally {
        await node.stop();
    }
});

test('student:join: through the tunnel each visitor is limited by the address Cloudflare reports', async () => {
    const { node, io, host } = await boot();
    try {
        await host.ask('host:create', { code: CODE, durationMinutes: 60, password: 'abc12345' });
        const join = (socket, password) => socket.ask('student:join', { code: CODE, password, title: 'x', protocolVersion: 3 });
        const attacker = visitor(io, '127.0.0.1', { 'cf-connecting-ip': '203.0.113.9' });
        for (let i = 0; i < 3; i += 1) await join(attacker, `wrong-${i}`);
        assert.equal((await join(attacker, 'abc12345')).error, 'too-many-attempts');

        const honest = visitor(io, '127.0.0.1', { 'cf-connecting-ip': '198.51.100.7' });
        assert.equal((await join(honest, 'abc12345')).ok, true,
            'a different visitor behind the same tunnel is not locked out');
    } finally {
        await node.stop();
    }
});

test('student:join: a wrong CODE is also counted (the code can be guessed too)', async () => {
    const { node, io, host } = await boot();
    try {
        await host.ask('host:create', { code: CODE, durationMinutes: 60 });
        const guesser = visitor(io, '10.0.0.9');
        const join = (code) => guesser.ask('student:join', { code, title: 'x', protocolVersion: 3 });
        assert.equal((await join('AAAAAAAAAAAA')).error, 'bad-code');
        assert.equal((await join('BBBBBBBBBBBB')).error, 'bad-code');
        assert.equal((await join('CCCCCCCCCCCC')).error, 'too-many-attempts');
    } finally {
        await node.stop();
    }
});

test('room:join locks a client after repeated wrong link tokens', async () => {
    const { node, io, host } = await boot();
    try {
        const created = await host.ask('host:create', { code: CODE, durationMinutes: 60, broadcastMode: 'single', password: 'abc12345' });
        assert.equal(created.ok, true, JSON.stringify(created));
        const owner = io.connect(new FakeSocket('127.0.0.1'));
        assert.equal((await owner.ask('room:owner', { secret: SECRET })).ok, true);
        const made = await owner.ask('room:create-from-session', {});
        assert.equal(made.ok, true, JSON.stringify(made));

        const guesser = visitor(io, '172.16.0.4');
        const join = (token, password = 'abc12345') => guesser.ask('room:join', { code: CODE, token, password, name: 'x', protocolVersion: 3 });
        assert.equal((await join('WRONGTOKEN01')).error, 'bad-token');
        assert.equal((await join('WRONGTOKEN02')).error, 'bad-token');
        assert.equal((await join('WRONGTOKEN03')).error, 'too-many-attempts');
        assert.equal((await join('WRONGTOKEN04')).error, 'too-many-attempts');
    } finally {
        await node.stop();
    }
});

// ---------- password policy ----------
test('host:create refuses short, unsafe and trivial passwords', async () => {
    const { node, host } = await boot();
    try {
        const create = (password) => host.ask('host:create', { code: CODE, durationMinutes: 60, password });
        assert.equal((await create('abcd')).error, 'weak-password', '4 characters used to pass');
        assert.equal((await create('abc 12345')).error, 'weak-password');
        assert.equal((await create('123456')).error, 'weak-password');
        assert.equal((await create('aaaaaaaa')).error, 'weak-password');
        assert.equal((await create('abc12345')).ok, true);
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

test('with a working https tunnel the plaintext router port is closed at once, and the link has no direct address', async () => {
    const router = fakeRouter();
    const { node, host } = await boot({
        ...router, resolveWebUrl: async () => 'https://quiet-river.trycloudflare.com'
    });
    try {
        const info = node.getInfo();
        const created = await host.ask('host:create', {
            code: CODE, durationMinutes: 60, networkMode: 'global', username: 'Hussein'
        });
        assert.equal(created.ok, true, JSON.stringify(created));
        assert.deepEqual(router.calls.released, [[info.port, 'TCP']], 'the TCP mapping was closed');
        const link = created.session.globalUrl;
        assert.match(link, /^https:\/\/quiet-river\.trycloudflare\.com/);
        assert.doesNotMatch(link, /203\.0\.113\.5|45555/, 'the closed address is not in the link');
    } finally {
        await node.stop();
    }
});

test('without a tunnel the router port stays open for the session and is closed when the session ends', async () => {
    const router = fakeRouter();
    const { node, host } = await boot({ ...router, resolveWebUrl: async () => '' });
    try {
        const info = node.getInfo();
        const created = await host.ask('host:create', {
            code: CODE, durationMinutes: 60, networkMode: 'global', username: 'Hussein'
        });
        assert.equal(created.ok, true, JSON.stringify(created));
        assert.deepEqual(router.calls.released, [], 'still needed: it is the only way in');
        host.handlers.get('host:delete')({});
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepEqual(router.calls.released, [[info.port, 'TCP']], 'closed when the session ended');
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
