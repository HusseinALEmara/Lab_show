const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createTunnel, parseEnv, waitForDns } = require('../../backend/reach/tunnel');

// A stand-in for the cloudflared program: prints what the real one prints.
function fakeSpawn(lines, { exitAfterMs = null } = {}) {
    const calls = [];
    const spawnFn = (binary, args, options) => {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.killed = false;
        child.kill = () => { child.killed = true; child.emit('exit', null); };
        calls.push({ binary, args, options, child });
        setTimeout(() => lines.forEach((line) => child.stderr.emit('data', Buffer.from(`${line}\n`))), 20);
        if (exitAfterMs !== null) setTimeout(() => child.emit('exit', 1), exitAfterMs);
        return child;
    };
    return { spawnFn, calls };
}

test('quick tunnel: starts cloudflared towards the local port and reads its public address', async () => {
    const fake = fakeSpawn([
        'INF Requesting new quick Tunnel on trycloudflare.com...',
        'INF |  https://silver-lake-moon.trycloudflare.com  |',
        'INF Registered tunnel connection connIndex=0'
    ]);
    const checked = [];
    const tunnel = createTunnel({
        binary: 'cloudflared', localPort: 47800, spawnFn: fake.spawnFn,
        dnsCheck: async (host) => { checked.push(host); return true; }
    });
    assert.equal(await tunnel.start(), 'https://silver-lake-moon.trycloudflare.com');
    assert.deepEqual(checked, ['silver-lake-moon.trycloudflare.com'], 'handed out only after its name resolves');
    assert.deepEqual(fake.calls[0].args, ['tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:47800']);
    assert.equal(await tunnel.start(), 'https://silver-lake-moon.trycloudflare.com', 'started once, then reused');
    assert.equal(fake.calls.length, 1);
    tunnel.stop();
    assert.equal(fake.calls[0].child.killed, true);
    assert.equal(tunnel.url, null);
});

test('named tunnel (institution domain): token goes through the environment, not argv', async () => {
    const fake = fakeSpawn(['INF Registered tunnel connection connIndex=0 location=fra08']);
    const tunnel = createTunnel({
        binary: 'cloudflared', localPort: 47800, token: 'eyJ-token', publicUrl: 'https://live.university.edu/', spawnFn: fake.spawnFn
    });
    assert.equal(await tunnel.start(), 'https://live.university.edu');
    assert.deepEqual(fake.calls[0].args, ['tunnel', '--no-autoupdate', 'run']);
    assert.equal(fake.calls[0].args.includes('eyJ-token'), false, 'secret is not visible in the process list');
    assert.equal(fake.calls[0].options.env.TUNNEL_TOKEN, 'eyJ-token');
    tunnel.stop();
});

test('a quick tunnel is not handed out before it is registered and its name resolves', async () => {
    const onlyUrl = createTunnel({
        binary: 'x', localPort: 1, startTimeoutMs: 300, dnsCheck: async () => true,
        spawnFn: fakeSpawn(['INF |  https://early-bird.trycloudflare.com  |']).spawnFn
    });
    await assert.rejects(onlyUrl.start(), /in time/, 'no "registered" line yet: not ready');
    const noDns = createTunnel({
        binary: 'x', localPort: 1, startTimeoutMs: 300, dnsCheck: async () => false,
        spawnFn: fakeSpawn(['INF |  https://ghost-name.trycloudflare.com  |', 'INF Registered tunnel connection connIndex=0']).spawnFn
    });
    await assert.rejects(noDns.start(), /DNS/);
});

test('a registered tunnel is retried until its name resolves inside the startup window', async () => {
    let checks = 0;
    const fake = fakeSpawn([
        'INF |  https://late-name.trycloudflare.com  |',
        'INF Registered tunnel connection connIndex=0'
    ]);
    const tunnel = createTunnel({
        binary: 'cloudflared', localPort: 47800, startTimeoutMs: 5000, spawnFn: fake.spawnFn,
        dnsCheck: async () => { checks += 1; return checks >= 3; }
    });
    assert.equal(await tunnel.start(), 'https://late-name.trycloudflare.com');
    assert.equal(checks, 3, 'an early DNS miss did not discard a working tunnel');
    tunnel.stop();
});

test('tunnel failures are reported, not hidden', async () => {
    const silent = createTunnel({ binary: 'x', localPort: 1, spawnFn: fakeSpawn(['nothing useful']).spawnFn, startTimeoutMs: 200 });
    await assert.rejects(silent.start(), /in time/);
    const crashing = createTunnel({ binary: 'x', localPort: 1, spawnFn: fakeSpawn([], { exitAfterMs: 50 }).spawnFn });
    await assert.rejects(crashing.start(), /exited/);
    const missing = createTunnel({ binary: 'x', localPort: 1, spawnFn: () => { throw new Error('ENOENT'); } });
    await assert.rejects(missing.start(), /ENOENT/);
});

test('the public address is checked with the device DNS first, then Cloudflare', async () => {
    async function resolveWith(firstWorks) {
        const calls = [];
        let created = 0;
        const makeResolver = () => {
            const order = created++;
            const resolver = {
                servers: null,
                setServers(list) { this.servers = list; },
                resolve4: async (host) => {
                    calls.push({ host, servers: resolver.servers });
                    if (order === 0 ? firstWorks : !firstWorks) return ['203.0.113.10'];
                    throw new Error('blocked');
                }
            };
            return resolver;
        };
        const lookup = async () => { throw new Error('the OS does not know it yet'); };
        return { calls, ok: await waitForDns('quick.trycloudflare.com', { timeoutMs: 1000, makeResolver, lookup }) };
    }
    const deviceDns = await resolveWith(true);
    assert.equal(deviceDns.ok, true);
    assert.deepEqual(deviceDns.calls, [{ host: 'quick.trycloudflare.com', servers: null }],
        'a working device DNS is enough; 1.1.1.1 must not be required');
    const fallback = await resolveWith(false);
    assert.equal(fallback.ok, true, 'Cloudflare is still used when the device DNS is blocked');
    assert.equal(fallback.calls.length, 2);
    assert.equal(fallback.calls[1].servers[0], '1.1.1.1');
});

test('the operating system resolver is also tried, so a stale c-ares cache cannot hide a live tunnel', async () => {
    let lookups = 0;
    const makeResolver = () => ({
        setServers() {},
        resolve4: async () => { throw new Error('stale negative cache'); }
    });
    const ok = await waitForDns('quick.trycloudflare.com', {
        timeoutMs: 1000, makeResolver,
        lookup: async () => { lookups += 1; return { address: '203.0.113.11', family: 4 }; }
    });
    assert.equal(ok, true);
    assert.equal(lookups, 1, 'a live name is accepted by the OS resolver at once');
});

test('.env: keys, comments, quotes; nothing else is read', () => {
    const values = parseEnv([
        '# a comment',
        'LABSHOW_PUBLIC_URL=https://live.university.edu',
        'LABSHOW_TURN_CREDENTIAL="pa ss=word"',
        "LABSHOW_PORT='47800'",
        'not a line',
        'lowercase=ignored',
        '  LABSHOW_TUNNEL = off  ',
        'LABSHOW_EMPTY='
    ].join('\r\n'));
    assert.deepEqual(values, {
        LABSHOW_PUBLIC_URL: 'https://live.university.edu',
        LABSHOW_TURN_CREDENTIAL: 'pa ss=word',
        LABSHOW_PORT: '47800',
        LABSHOW_TUNNEL: 'off',
        LABSHOW_EMPTY: ''
    });
});

test('the example settings file documents every setting the app reads', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const example = parseEnv(fs.readFileSync(path.join(__dirname, '..', '..', '.env.example'), 'utf8'));
    const main = fs.readFileSync(path.join(__dirname, '..', '..', 'desktop', 'main.js'), 'utf8');
    const used = new Set(Array.from(main.matchAll(/process\.env\.(LABSHOW_[A-Z_]+)/g), (m) => m[1]));
    for (const key of used) assert.ok(key in example, `${key} missing from .env.example`);
});
