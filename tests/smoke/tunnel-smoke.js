// Real-internet check, run on GitHub's servers by the release workflow (this needs
// outbound access to Cloudflare): a device's server gets a free quick tunnel, and a
// client reaches it through the public https address - the landing page of a session
// link, and a Socket.IO session with binary media chunks, exactly as the app does.
// Usage: node tests/smoke/tunnel-smoke.js <path-to-cloudflared>
const assert = require('node:assert/strict');
const { io } = require('socket.io-client');
const { createLocalHostNode } = require('../../backend/server/server');
const { createTunnelRace } = require('../../backend/reach/tunnel-race');
const { parseLink, connectTargets } = require('../../shared/links');

async function main() {
    const binary = process.argv[2] || 'cloudflared';
    let tunnel = null;
    const node = createLocalHostNode({
        turn: false,
        resolveWebUrl: async (port) => {
            tunnel = createTunnelRace({ binary, localPort: port, startTimeoutMs: 90000 });
            return tunnel.start();
        }
    });
    const info = await node.start();
    const host = io(`http://127.0.0.1:${info.port}`, { transports: ['websocket'] });
    await new Promise((resolve) => host.once('connect', resolve));
    await host.timeout(5000).emitWithAck('host:register', { secret: info.hostSecret });
    // One broadcast to everyone: the picture goes from this device's streaming window to a
    // viewer who reached the device only through the public https address.
    const owner = io(`http://127.0.0.1:${info.port}`, { transports: ['websocket'] });
    await new Promise((resolve) => owner.once('connect', resolve));
    await owner.timeout(5000).emitWithAck('room:owner', { secret: info.hostSecret });
    const startedAt = Date.now();
    const created = await host.timeout(120000).emitWithAck('host:create', {
        code: 'ABCDEF234567', networkMode: 'global', durationMinutes: 20, broadcastMode: 'single', protocolVersion: 5
    });
    assert.equal(created.ok, true, created.message);
    const link = created.session.globalUrl;
    console.log(`link in ${Math.round((Date.now() - startedAt) / 1000)} s:`, link.replace(/t=[A-Z2-9]{12}/, 't=<token>'));
    assert.match(link, /^https:\/\/[a-z0-9-]+\.trycloudflare\.com\/j\?/);
    assert.equal(created.session.reachability, 'tunnel');

    // The app hands out the link only once Cloudflare routes the name, so it opens at once;
    // a few retries cover a slow resolver on the machine running this check.
    let page = null;
    for (let i = 0; i < 15 && !page; i++) {
        try {
            const response = await fetch(link);
            if (response.ok) page = await response.text();
        } catch (error) { console.log('retry:', error.cause ? error.cause.code : error.message); }
        if (!page) await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    assert.ok(page && page.includes('Lab show'), 'the link opens the page of the device');
    console.log('landing page reached through the public address');

    const parsed = parseLink(link);
    const web = connectTargets(parsed).find((url) => url.startsWith('https://'));
    const viewer = io(web, { timeout: 20000 });
    await new Promise((resolve, reject) => {
        viewer.once('connect', resolve);
        viewer.once('connect_error', reject);
    });
    const joined = await viewer.timeout(20000).emitWithAck('room:join', {
        code: 'ABCDEF234567', token: parsed.token, name: 'over the tunnel', protocolVersion: 5
    });
    assert.equal(joined.ok, true, joined.message);
    viewer.emit('room:transport', { mode: 'ws' });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const chunk = Buffer.alloc(200 * 1024, 7); // a key-frame-sized chunk
    const received = new Promise((resolve) => viewer.once('room:video', (meta, data) => resolve({ meta, size: data.byteLength })));
    owner.emit('room:video', { type: 'key', ts: 1, codec: 'vp8' }, chunk);
    const got = await received;
    assert.equal(got.size, chunk.length);
    assert.equal(got.meta.type, 'key');
    console.log(`picture chunk of ${got.size} bytes passed through the tunnel`);

    owner.close();
    const sender = viewer;
    sender.close();
    host.close();
    tunnel.stop();
    await node.stop();
    console.log('tunnel smoke test passed');
}

main().then(() => process.exit(0)).catch((error) => {
    console.error('tunnel smoke test FAILED:', error.message);
    process.exit(1);
});
