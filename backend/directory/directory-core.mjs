// The links directory's rules, shared by the public directory (a Cloudflare Worker,
// worker.mjs) and an institution's own (directory-server.js): which entries are accepted,
// who may remove them, and the list everyone reads, newest first.
// Only the WebCrypto API is used, so the same file runs in Node and in a Worker.
//
// An entry is a global Lab show link with its title, published and signed by the device
// that made it (its Ed25519 publisher key). Nobody can publish in another device's name,
// change its entry, or remove it. Joining still needs the broadcast key: the directory only
// tells people that a link exists.

export const LIMITS = {
    maxEntries: 1000,        // the whole list
    maxPerPublisher: 5,      // live links of one device
    maxLifetimeMs: 8 * 60 * 60 * 1000,
    clockSkewMs: 5 * 60 * 1000,
    maxBodyBytes: 4096,
    maxTitle: 80
};

const TOKEN = /^[A-Z2-9]{12}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;

function b64urlToBytes(text) {
    const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
    const binary = atob(padded);
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

// The exact text a publisher signs: the fields in a fixed order.
export function signedText(fields) {
    return JSON.stringify([fields.action, fields.link, fields.title || '', fields.kind || '', fields.createdAt || 0,
        fields.expiresAt || 0, fields.publisher, fields.at || 0]);
}

export async function verifySignature(fields) {
    try {
        if (!B64URL.test(fields.publisher || '') || !B64URL.test(fields.signature || '')) return false;
        const key = await crypto.subtle.importKey('raw', b64urlToBytes(fields.publisher), { name: 'Ed25519' }, false, ['verify']);
        return await crypto.subtle.verify({ name: 'Ed25519' }, key, b64urlToBytes(fields.signature),
            new TextEncoder().encode(signedText(fields)));
    } catch {
        return false;
    }
}

// A global Lab show link: https, the /j page, a 12-letter token, global mode.
export function isGlobalLink(link) {
    let url;
    try { url = new URL(String(link)); } catch { return false; }
    if (url.protocol !== 'https:' || !/\/j\/?$/.test(url.pathname) || url.username || url.password) return false;
    return url.searchParams.get('m') === 'g' && TOKEN.test(url.searchParams.get('t') || '') && String(link).length <= 600;
}

// Returns an error code, or '' when the entry may be published.
export function checkEntry(entry, now) {
    if (!entry || typeof entry !== 'object') return 'bad-entry';
    if (entry.action !== 'publish') return 'bad-entry';
    if (!isGlobalLink(entry.link)) return 'bad-link';
    if (typeof entry.title !== 'string' || entry.title.length > LIMITS.maxTitle) return 'bad-title';
    if (entry.kind !== 'room' && entry.kind !== 'send') return 'bad-kind';
    if (!Number.isFinite(entry.createdAt) || Math.abs(entry.createdAt - now) > LIMITS.clockSkewMs) return 'bad-time';
    if (!Number.isFinite(entry.expiresAt) || entry.expiresAt <= now || entry.expiresAt - entry.createdAt > LIMITS.maxLifetimeMs) return 'bad-time';
    return '';
}

// The directory itself. `load()` and `save(entries)` keep it (memory, a file, Worker storage).
export function createDirectory({ now = () => Date.now(), load = async () => [], save = async () => {} } = {}) {
    let entries = null; // link -> entry

    async function ready() {
        if (!entries) entries = new Map((await load()).map((entry) => [entry.link, entry]));
        const current = now();
        for (const [link, entry] of entries) if (entry.expiresAt <= current) entries.delete(link);
        return entries;
    }

    const shown = (entry) => ({
        link: entry.link, title: entry.title, kind: entry.kind, createdAt: entry.createdAt,
        expiresAt: entry.expiresAt, publisher: entry.publisher.slice(0, 12)
    });

    // Newest first; only links that have not ended.
    async function list() {
        const all = await ready();
        return Array.from(all.values()).sort((a, b) => b.createdAt - a.createdAt).map(shown);
    }

    async function publish(entry) {
        const all = await ready();
        const problem = checkEntry(entry, now());
        if (problem) return { ok: false, error: problem };
        if (!(await verifySignature(entry))) return { ok: false, error: 'bad-signature' };
        const existing = all.get(entry.link);
        if (existing && existing.publisher !== entry.publisher) return { ok: false, error: 'taken' };
        const own = Array.from(all.values()).filter((item) => item.publisher === entry.publisher && item.link !== entry.link);
        if (own.length >= LIMITS.maxPerPublisher) return { ok: false, error: 'too-many' };
        if (!existing && all.size >= LIMITS.maxEntries) return { ok: false, error: 'full' };
        all.set(entry.link, {
            link: entry.link, title: entry.title, kind: entry.kind, createdAt: entry.createdAt,
            expiresAt: entry.expiresAt, publisher: entry.publisher
        });
        await save(Array.from(all.values()));
        return { ok: true };
    }

    // Only the device that published a link may remove it.
    async function remove(request) {
        const all = await ready();
        if (!request || request.action !== 'remove' || typeof request.link !== 'string') return { ok: false, error: 'bad-entry' };
        if (!Number.isFinite(request.at) || Math.abs(request.at - now()) > LIMITS.clockSkewMs) return { ok: false, error: 'bad-time' };
        const existing = all.get(request.link);
        if (!existing) return { ok: true };
        if (existing.publisher !== request.publisher || !(await verifySignature(request))) return { ok: false, error: 'bad-signature' };
        all.delete(request.link);
        await save(Array.from(all.values()));
        return { ok: true };
    }

    return { list, publish, remove };
}

// A small per-address limit for publishing and removing (abuse, floods).
export function createRateLimit({ perMinute = 20, now = () => Date.now() } = {}) {
    const seen = new Map();
    return (address) => {
        const current = now();
        const recent = (seen.get(address) || []).filter((t) => current - t < 60000);
        if (recent.length >= perMinute) return false;
        recent.push(current);
        seen.set(address, recent);
        if (seen.size > 10000) seen.delete(seen.keys().next().value);
        return true;
    };
}

// One HTTP request -> { status, body }. Used by both the Worker and the Node server.
//   GET  /links         the list, newest first
//   POST /links         publish (signed entry)
//   POST /links/remove  remove (signed request)
export async function handle(directory, allow, { method, path, address, bodyText }) {
    if (method === 'GET' && path === '/links') return { status: 200, body: { ok: true, links: await directory.list() } };
    if (method !== 'POST' || (path !== '/links' && path !== '/links/remove')) return { status: 404, body: { ok: false, error: 'not-found' } };
    if (!allow(address)) return { status: 429, body: { ok: false, error: 'slow-down' } };
    if (typeof bodyText !== 'string' || bodyText.length > LIMITS.maxBodyBytes) return { status: 413, body: { ok: false, error: 'too-large' } };
    let input;
    try { input = JSON.parse(bodyText); } catch { return { status: 400, body: { ok: false, error: 'bad-json' } }; }
    const result = path === '/links' ? await directory.publish(input) : await directory.remove(input);
    return { status: result.ok ? 200 : 400, body: result };
}
