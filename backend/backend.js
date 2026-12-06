// The device's back end, isolated in its own process: the session server, the device's
// own TURN relay, UPnP port mapping, the public tunnel and local-network discovery.
// The desktop app starts it with Electron's utilityProcess (a separate process with only
// a message channel to the windows' process) and restarts it if it stops; tests start
// it as a plain Node child process. It keeps nothing outside the folders it is given.
const path = require('node:path');
const { createLocalHostNode } = require('./server/core/server');
const { createDeviceLoad } = require('./security/limits/device-load');
const { createPortMapper } = require('./reach/router/upnp');
const { createTunnelRace } = require('./reach/tunnel/tunnel-race');
const { listLinksOnLan } = require('./discovery/asking/link-list');
const { liveOnly } = require('./directory/link-alive');
const { createDirectoryClient } = require('./directory/directory-client');
const { createNostrDirectory } = require('./directory/nostr-directory');
const { privateKeyObject, normalizeKeyText, keyHash } = require('./security/keys/join-keys');

// This device's own broadcast keys (private halves), sent by the desktop app at start and
// whenever a key is made or removed. Never sent to a page and never written by the back end.
// Kept by each key's hash: a joiner sends the hash, never the key itself.
const keyring = new Map(); // keyHash -> { keyText, privateKey }
function addKey({ publicText, privatePem }) {
    const key = normalizeKeyText(publicText);
    if (!key || typeof privatePem !== 'string') return;
    try { keyring.set(keyHash(key), { keyText: key, privateKey: privateKeyObject(privatePem) }); } catch { /* not a key */ }
}

const channel = process.parentPort
    ? { send: (message) => process.parentPort.postMessage(message), on: (fn) => process.parentPort.on('message', (event) => fn(event.data)) }
    : { send: (message) => process.send && process.send(message), on: (fn) => process.on('message', fn) };

let node = null;
let directory = null;
let mapper = null;
let tunnel = null;
let tunnelPort = 0;
let tunnelStart = null;

function log(message) {
    channel.send({ type: 'log', message });
}

function stopTunnel() {
    if (tunnel) tunnel.stop();
    tunnel = null;
    tunnelPort = 0;
    tunnelStart = null;
}

async function start(config) {
    // The router port (UPnP) now opens only the TLS port, whose certificate the link pins,
    // so the direct path is encrypted; it is tried together with the tunnel. (3.0.13
    // returned here without starting the server at all whenever the tunnel was on.)
    mapper = createPortMapper();

    // The tunnel starts when a global link is made, and stops when no global session or
    // broadcast is left (releaseWebUrl): no public address stays open while nothing is shared.
    function makeTunnel(port, startTimeoutMs) {
        if (tunnel && tunnelPort === port) return tunnel;
        stopTunnel();
        tunnel = createTunnelRace({
            binary: config.cloudflared,
            localPort: port,
            token: config.tunnelToken || '',
            publicUrl: config.publicUrl || '',
            startTimeoutMs,
            cwd: config.workDir
        });
        tunnelPort = port;
        return tunnel;
    }

    // One long first attempt: a quick tunnel that registered but whose name is slow to
    // appear in DNS used to be killed at 45 s and restarted from zero (115 s measured); letting it finish is faster.
    function ensureTunnel(port, startTimeoutMs = 100000) {
        if (config.tunnelOff) return Promise.resolve(null);
        // A tunnel that exited after a successful start has no URL; never hand out
        // the old address again.
        if (tunnel && tunnelStart && tunnelStart.done && !tunnel.url) stopTunnel();
        const active = makeTunnel(port, startTimeoutMs);
        if (!tunnelStart || tunnelStart.active !== active) {
            const starting = active.start();
            tunnelStart = { active, promise: starting, done: false };
            starting.then(() => {
                if (tunnelStart && tunnelStart.active === active) tunnelStart.done = true;
            }, () => {
                if (tunnelStart && tunnelStart.active === active) tunnelStart = null;
            });
        }
        return tunnelStart.promise;
    }

    async function retryTunnel(port) {
        stopTunnel();
        return ensureTunnel(port, 70000);
    }

    keyring.clear();
    for (const entry of Array.isArray(config.keys) ? config.keys : []) addKey(entry);
    // Global links are told to everyone: over the public Nostr network, or through the
    // institution's own directory when its address is set (LABSHOW_DIRECTORY_URL).
    const directoryDir = config.workDir ? path.join(config.workDir, 'directory') : null;
    directory = config.directoryUrl
        ? createDirectoryClient({ url: config.directoryUrl, dir: directoryDir })
        : createNostrDirectory({ relays: Array.isArray(config.nostrRelays) ? config.nostrRelays : undefined, dir: directoryDir });
    node = createLocalHostNode({
        keyring: { find: (hash) => keyring.get(hash) || null },
        directory: directory.enabled ? directory : null,
        hostSecret: config.secret,
        port: config.port || 0,
        extraIceServers: Array.isArray(config.extraIceServers) ? config.extraIceServers : [],
        resolvePublicEndpoint: (port, protocol) => mapper.map(port, protocol),
        releasePublicEndpoint: (port, protocol) => mapper.unmap(port, protocol),
        // The device's own TLS certificate for the direct path lives with its other data.
        tlsDir: config.workDir ? path.join(config.workDir, 'tls') : null,
        // Nobody new joins while this device's processor or memory is at the limit (96% by
        // default, LABSHOW_LOAD_LIMIT in .env), measured over five seconds for each request:
        // its broadcasts stay smooth for those watching.
        deviceLoad: createDeviceLoad(),
        // An institution's domain (named tunnel) is the only public address when set.
        preferWebUrl: Boolean(config.tunnelToken && config.publicUrl),
        // No global session or broadcast left: the tunnel is stopped, so an old link no
        // longer reaches this device. The next global link starts a fresh one.
        releaseWebUrl: () => stopTunnel(),
        resolveWebUrl: async (localPort) => {
            if (config.tunnelOff) return null;
            try {
                return await ensureTunnel(localPort);
            } catch (error) {
                log(`tunnel attempt 1: ${error.message}`);
                // Cloudflare refuses new tunnels from this network for now: a retry would
                // only extend the refusal. The reason is shown to the person instead.
                if (error.code === 'tunnel-rate-limited') {
                    stopTunnel();
                    throw error;
                }
                try {
                    return await retryTunnel(localPort);
                } catch (second) {
                    log(`tunnel attempt 2: ${second.message}`);
                    stopTunnel();
                    return null;
                }
            }
        }
    });
    const info = await node.start();
    log(`direct TLS path ${info.tlsPort ? 'ready' : 'unavailable'}`);
    return { port: info.port, ips: info.ips, turnPort: info.turnPort, tlsPort: info.tlsPort };
}

async function stop() {
    stopTunnel();
    if (mapper && mapper.release) {
        try { await mapper.release(); } catch (_) {}
        mapper = null;
    }
    if (node) {
        await node.unlist();
        await node.stop();
    }
    node = null;
}

channel.on(async (message) => {
    if (!message || typeof message !== 'object') return;
    try {
        if (message.type === 'start') {
            channel.send({ type: 'ready', info: await start(message.config || {}) });
        } else if (message.type === 'add-key') {
            addKey(message);
            channel.send({ type: 'reply', id: message.id, result: true });
        } else if (message.type === 'remove-key') {
            keyring.delete(keyHash(message.publicText));
            channel.send({ type: 'reply', id: message.id, result: true });
        } else if (message.type === 'list-directory') {
            // Only links whose devices answer that they still run.
            channel.send({ type: 'reply', id: message.id, result: directory ? await liveOnly(await directory.list()) : [] });
        } else if (message.type === 'list-links') {
            channel.send({ type: 'reply', id: message.id, result: await listLinksOnLan() });
        } else if (message.type === 'stop') {
            await stop();
            channel.send({ type: 'stopped' });
            setTimeout(() => process.exit(0), 50);
        }
    } catch (error) {
        channel.send({ type: 'error', id: message.id, message: error.message });
    }
});

// A Node child (tests) ends with its parent.
if (!process.parentPort) process.on('disconnect', () => stop().finally(() => process.exit(0)));
