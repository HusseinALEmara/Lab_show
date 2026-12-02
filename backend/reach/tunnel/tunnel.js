// The free Cloudflare quick tunnel (or an institution's named tunnel): starts cloudflared,
// reads the https address it gives, checks that it answers, and stops it again.
const { spawn } = require('node:child_process');
const dns = require('node:dns');
const https = require('node:https');

// A public https address for this device, without opening any port: cloudflared makes an
// OUTBOUND connection to Cloudflare (port 443, allowed by almost every organization's
// firewall) and Cloudflare forwards requests for the public address back through it.
//
//  - quick tunnel (default, free, no account): a fresh https://<words>.trycloudflare.com
//    address each time the app starts it.
//  - named tunnel (when the institution provides a domain): a fixed address such as
//    https://live.example.edu, set in .env (LABSHOW_TUNNEL_TOKEN, LABSHOW_PUBLIC_URL).
//
// The device stays the server of its own sessions; Cloudflare only carries the bytes.
const QUICK_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;
const REGISTERED = /Registered tunnel connection|Connection [0-9a-f-]+ registered/i;
// Cloudflare refuses new quick tunnels for a while after many from one network
// ("quick tunnel provisioning failed with status 429", seen on 2026-12-02 after a day of
// tests). Retrying only extends the refusal, so it is reported at once and not retried.
const RATE_LIMITED = /status 429|too many requests/i;

// cloudflared prints a quick tunnel's address before its name exists in DNS; a resolver
// asked too early remembers "no such name" for minutes. So the address is handed out
// only once it resolves. The device's own DNS is tried FIRST: on many networks (and in
// several countries) queries to 1.1.1.1 are blocked, which made a working tunnel look
// dead and left a global link with only a local address. Cloudflare's resolvers are a
// fallback, not the only way to check.
async function waitForDns(hostname, {
    timeoutMs = 40000,
    servers = ['1.1.1.1', '1.0.0.1'],
    makeResolver = () => new dns.promises.Resolver({ timeout: 3000, tries: 1 }),
    lookup = dns.promises.lookup
} = {}) {
    const system = makeResolver();
    const cloudflare = makeResolver();
    cloudflare.setServers(servers);
    const resolvers = [system, cloudflare];
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
        // getaddrinfo uses the operating system's own cache and hosts file, which
        // can know the new tunnel name even when a c-ares resolver remembers a
        // stale "no such name". Try it before the direct resolvers.
        try {
            const found = await lookup(hostname, { family: 4 });
            if (found && (found.address || (Array.isArray(found) && found.length))) return true;
        } catch (error) { /* not in the OS resolver yet */ }
        for (const resolver of resolvers) {
            try {
                const addresses = await resolver.resolve4(hostname);
                if (addresses.length) return true;
            } catch (error) { /* not yet, or this resolver is blocked */ }
        }
        await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    return false;
}

// Is the new tunnel name answering, asked WITHOUT a DNS question for that name? Any
// question about the name asked in the first seconds after cloudflared registers is
// answered "not there", and that answer is remembered for about a minute - by DNS
// resolvers ("no such name") and by Cloudflare's own edge (status 530). Measured on
// 2026-12-02: asking at once made links take 60-73 s; waiting 5 s first, then asking the
// edge directly (its address comes from the stable name trycloudflare.com; the new name
// goes in the TLS server name and the Host header), gave links in 11-14 s. Only when the
// edge cannot be reached this way does the DNS check run instead.
function edgeStatus(edgeIp, hostname, request = https.request) {
    return new Promise((resolve) => {
        const req = request({
            host: edgeIp, servername: hostname, headers: { Host: hostname }, path: '/health', timeout: 4000
        }, (res) => { res.resume(); resolve(res.statusCode); });
        req.on('timeout', () => { req.destroy(); resolve('timeout'); });
        req.on('error', (error) => resolve(error.code || 'error'));
        req.end();
    });
}

async function waitForTunnel(hostname, {
    timeoutMs = 60000,
    lookup = dns.promises.lookup,
    status = edgeStatus,
    dnsFallback = waitForDns,
    settleMs = 5000,
    graceMs = 2000
} = {}) {
    const until = Date.now() + timeoutMs;
    // Nothing is asked about the new name until Cloudflare has had time to publish it.
    await new Promise((resolve) => setTimeout(resolve, Math.min(settleMs, timeoutMs)));
    let edge = null;
    try {
        edge = (await lookup('trycloudflare.com', { family: 4 })).address;
    } catch (error) { /* the stable name is not reachable here: use DNS */ }
    if (edge) {
        let failures = 0;
        while (Date.now() < until) {
            const answer = await status(edge, hostname);
            if (answer === 200) {
                // Cloudflare routes the name; give its DNS a moment before anyone asks.
                await new Promise((resolve) => setTimeout(resolve, graceMs));
                return true;
            }
            // 530 means "known edge, tunnel not routed yet"; anything else means this path fails.
            if (answer !== 530 && ++failures >= 3) break;
            await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        if (Date.now() >= until) return false;
    }
    return dnsFallback(hostname, { timeoutMs: Math.max(1, until - Date.now()) });
}

function createTunnel({
    binary,
    localPort,
    token = '',
    publicUrl = '',
    startTimeoutMs = 45000,
    cwd = undefined,
    spawnFn = spawn,
    dnsCheck = waitForTunnel
}) {
    const named = Boolean(token && publicUrl);
    let child = null;
    let url = null;
    let stopping = false;
    let starting = null;

    function args() {
        // Never put the secret on the command line: other local processes can
        // read argv. cloudflared accepts TUNNEL_TOKEN from the environment.
        return named
            ? ['tunnel', '--no-autoupdate', 'run']
            // HTTP/2 over TCP 443: measured on 2026-12-02, the default QUIC (UDP) connection
            // dropped and never came back on a flaky network, while HTTP/2 registered every time;
            // it is also what passes firewalls that block UDP.
            : ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', `http://127.0.0.1:${localPort}`];
    }

    function start() {
        if (url) return Promise.resolve(url);
        if (starting) return starting;
        stopping = false;
        const startedAt = Date.now();
        starting = new Promise((resolve, reject) => {
            let settled = false;
            let dnsFailure = null;
            const finish = (error, value) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                starting = null;
                if (error) {
                    stop();
                    reject(error);
                } else {
                    url = value;
                    resolve(value);
                }
            };
            const timer = setTimeout(() => finish(dnsFailure || new Error('tunnel did not start in time')), startTimeoutMs);
            try {
                child = spawnFn(binary, args(), {
                    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], cwd,
                    env: named ? { ...process.env, TUNNEL_TOKEN: token } : undefined
                });
            } catch (error) {
                finish(error);
                return;
            }
            let quickUrl = null;
            let registered = false;
            let checking = false;
            const tryFinish = async () => {
                if (!quickUrl || !registered || checking || settled) return;
                checking = true;
                const remaining = startTimeoutMs - (Date.now() - startedAt);
                if (remaining <= 0) return;
                let ok = false;
                try {
                    ok = await dnsCheck(new URL(quickUrl).hostname, {
                        timeoutMs: Math.max(1, Math.min(60000, remaining))
                    });
                } catch (error) {
                    dnsFailure = error;
                }
                if (settled) return;
                if (ok) {
                    dnsFailure = null;
                    finish(null, quickUrl);
                    return;
                }
                dnsFailure = new Error('tunnel address did not appear in DNS');
                // A fresh quick-tunnel name can stay missing from one resolver for a
                // while. Keep trying until the whole bounded startup window ends
                // instead of abandoning a tunnel that is already registered.
                if (Date.now() - startedAt < startTimeoutMs) {
                    setTimeout(() => { checking = false; tryFinish(); }, 1000);
                } else {
                    checking = false;
                    finish(dnsFailure);
                }
            };
            const onOutput = (chunk) => {
                const text = chunk.toString();
                if (named) {
                    if (REGISTERED.test(text)) finish(null, publicUrl.replace(/\/+$/, ''));
                    return;
                }
                if (RATE_LIMITED.test(text)) {
                    finish(Object.assign(new Error('the free tunnel service refused new tunnels from this network for now'),
                        { code: 'tunnel-rate-limited' }));
                    return;
                }
                const match = QUICK_URL.exec(text);
                if (match) quickUrl = match[0];
                if (REGISTERED.test(text)) registered = true;
                tryFinish();
            };
            child.stdout.on('data', onOutput);
            child.stderr.on('data', onOutput);
            child.on('error', (error) => finish(error));
            child.on('exit', (code) => {
                child = null;
                url = null;
                if (!settled) finish(new Error(`cloudflared exited (${code})`));
            });
        });
        return starting;
    }

    function stop() {
        stopping = true;
        url = null;
        if (child) {
            try { child.kill(); } catch { /* already gone */ }
            child = null;
        }
    }

    return {
        start,
        stop,
        get url() { return url; },
        get named() { return named; },
        get stopping() { return stopping; }
    };
}

// Reads KEY=VALUE lines (the .env format: # comments, optional quotes).
function parseEnv(text) {
    const values = {};
    for (const raw of String(text || '').split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const eq = line.indexOf('=');
        if (eq < 1) continue;
        const key = line.slice(0, eq).trim();
        let value = line.slice(eq + 1).trim();
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
            value = value.slice(1, -1);
        }
        if (/^[A-Z][A-Z0-9_]*$/.test(key)) values[key] = value;
    }
    return values;
}

module.exports = { createTunnel, parseEnv, waitForDns, waitForTunnel, edgeStatus, QUICK_URL };
