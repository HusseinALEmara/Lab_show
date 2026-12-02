// The direct global path over real sockets: this device's TLS port, its pinned certificate,
// and the bounds on visitors that have not signed in.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
const crypto = require('node:crypto');
const { io } = require('socket.io-client');

const { createLocalHostNode } = require('../../backend/server/server');
const { loadOrCreateIdentity, fingerprintOf } = require('../../backend/server/tls-identity');

// What the joining app does: trust only this one certificate, and only if its fingerprint
// is the one in the link (Node calls checkServerIdentity only for verified chains).
const pinnedAgentOptions = (fingerprint, certPem) => ({
    ca: certPem,
    rejectUnauthorized: true,
    checkServerIdentity: (_host, cert) => {
        const actual = crypto.createHash('sha256').update(cert.raw).digest('base64url');
        return actual === fingerprint ? undefined : new Error('certificate fingerprint mismatch');
    }
});

function connect(url, options = {}) {
    return new Promise((resolve, reject) => {
        const socket = io(url, { transports: ['websocket'], forceNew: true, reconnection: false, timeout: 4000, ...options });
        socket.once('connect', () => resolve(socket));
        socket.once('connect_error', (error) => { socket.close(); reject(error); });
    });
}

test('identity: made once, kept on disk, the same fingerprint after a restart', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'labshow-tls-'));
    try {
        const first = await loadOrCreateIdentity({ dir });
        assert.match(first.fingerprint, /^[A-Za-z0-9_-]{43}$/);
        assert.equal(fingerprintOf(first.cert), first.fingerprint);
        const second = await loadOrCreateIdentity({ dir });
        assert.equal(second.fingerprint, first.fingerprint, 'a stable identity across restarts');
        fs.writeFileSync(path.join(dir, 'cert.pem'), 'damaged');
        const third = await loadOrCreateIdentity({ dir });
        assert.notEqual(third.fingerprint, first.fingerprint, 'a damaged file is replaced, not trusted');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('the TLS port serves the same server; the pinned certificate is accepted, any other refused', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'labshow-tls-'));
    const node = createLocalHostNode({ turn: false, udpPort: 0, tlsDir: dir });
    const info = await node.start();
    const certPem = fs.readFileSync(path.join(dir, 'cert.pem'), 'utf8');
    try {
        assert.ok(info.tlsPort > 0);
        const url = `https://127.0.0.1:${info.tlsPort}`;
        const health = await new Promise((resolve, reject) => {
            const socket = tls.connect({ host: '127.0.0.1', port: info.tlsPort, ...pinnedAgentOptions(info.tlsFingerprint, certPem) }, () => {
                socket.write('GET /health HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
            });
            let body = '';
            socket.on('data', (chunk) => { body += chunk; });
            socket.on('end', () => resolve(body));
            socket.on('error', reject);
        });
        assert.match(health, /200 OK[\s\S]*"ok":true/, 'plain HTTP handlers answer over TLS');

        const pinned = await connect(url, pinnedAgentOptions(info.tlsFingerprint, certPem));
        assert.equal(pinned.connected, true, 'socket.io over the pinned TLS port');
        pinned.close();

        await assert.rejects(connect(url, pinnedAgentOptions('x'.repeat(43), certPem)), 'a different fingerprint is refused');
        await assert.rejects(connect(url, { rejectUnauthorized: true }), 'no authority vouches for it: only the pin works');
    } finally {
        await node.stop();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('visitors that never sign in: big messages and idle sockets are dropped, connections are capped', async () => {
    const node = createLocalHostNode({
        turn: false, udpPort: 0, tlsEnabled: false,
        connectionLimits: { perAddress: 3, joinDeadlineMs: 300 }
    });
    const info = await node.start();
    const url = `http://127.0.0.1:${info.port}`;
    const opened = [];
    try {
        const big = await connect(url);
        opened.push(big);
        const dropped = new Promise((resolve) => big.once('disconnect', resolve));
        big.emit('room:comment', { text: 'x'.repeat(100_000) });
        assert.equal(await dropped, 'io server disconnect', 'a large message before sign-in closes the socket');

        const idle = await connect(url);
        opened.push(idle);
        const idleDropped = new Promise((resolve) => idle.once('disconnect', resolve));
        assert.equal(await idleDropped, 'io server disconnect', 'no sign-in within the deadline');

        const small = await connect(url);
        opened.push(small);
        const reply = await new Promise((resolve) => small.emit('host:create', {}, resolve));
        assert.equal(reply.error, 'host-only', 'a small message still gets its normal refusal');

        for (let i = 0; i < 2; i += 1) opened.push(await connect(url));
        await assert.rejects(connect(url), 'a 4th open connection from one address is refused');
    } finally {
        opened.forEach((socket) => socket.close());
        await node.stop();
    }
});
