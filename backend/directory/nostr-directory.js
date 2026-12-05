// Global links broadcast to everyone over the public Nostr network, the way local links are
// told on the local network (founder's order, 2026-12-05): no server of our own, no account.
// Each global link this device makes is sent, signed with this device's own Nostr key, to
// several public relays at once; every app reads them back, newest first. The broadcast key
// is never sent: joining still needs it, given privately by the link owner.
//
// Events (NIP-01): kind 30078 (application data, NIP-78), replaceable per link ("d" tag =
// the link's token), tag "t" = labshow-link-v1, and an expiry (NIP-40). Every event read is
// checked here too (its id and BIP-340 signature), never trusted because a relay passed it.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const WebSocket = require('ws');
const { schnorr } = require('@noble/curves/secp256k1');

const KIND = 30078;
const TOPIC = 'labshow-link-v1';
const MAX_LIFETIME_S = 8 * 60 * 60;
const WAIT_MS = 5000;
const DEFAULT_RELAYS = ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net', 'wss://relay.nostr.band'];

const hex = (bytes) => Buffer.from(bytes).toString('hex');

// This device's Nostr key: made once, kept in the work folder (readable by this Windows user).
function loadOrCreateKey(dir) {
    const file = dir ? path.join(dir, 'nostr-key.hex') : null;
    let secret = null;
    if (file) {
        try { secret = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex'); } catch { /* none yet */ }
    }
    if (!secret || secret.length !== 32) {
        secret = Buffer.from(schnorr.utils.randomPrivateKey());
        if (file) {
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(file, secret.toString('hex'), { mode: 0o600 });
        }
    }
    return { secret, pubkey: hex(schnorr.getPublicKey(secret)) };
}

function eventId(event) {
    const serial = JSON.stringify([0, event.pubkey, event.created_at, event.kind, event.tags, event.content]);
    return crypto.createHash('sha256').update(serial).digest('hex');
}

function signEvent({ secret, pubkey }, fields) {
    const event = { pubkey, created_at: Math.floor(Date.now() / 1000), ...fields };
    event.id = eventId(event);
    event.sig = hex(schnorr.sign(event.id, secret));
    return event;
}

function verifyEvent(event) {
    try {
        if (!event || typeof event.id !== 'string' || typeof event.sig !== 'string' || typeof event.pubkey !== 'string') return false;
        if (eventId(event) !== event.id) return false;
        return schnorr.verify(event.sig, event.id, event.pubkey);
    } catch {
        return false;
    }
}

// A global Lab show link: https, the /j page, a 12-letter token, global mode.
function linkToken(link) {
    try {
        const url = new URL(String(link));
        if (url.protocol !== 'https:' || !/\/j\/?$/.test(url.pathname) || url.searchParams.get('m') !== 'g') return '';
        const token = url.searchParams.get('t') || '';
        return /^[A-Z2-9]{12}$/.test(token) && String(link).length <= 600 ? token : '';
    } catch {
        return '';
    }
}

// Sends one message to a relay and collects what it answers until `done` says so or the wait ends.
function talk(relay, messages, done, waitMs = WAIT_MS) {
    return new Promise((resolve) => {
        const received = [];
        let socket;
        const finish = () => {
            clearTimeout(timer);
            try { socket.close(); } catch { /* closed */ }
            resolve(received);
        };
        const timer = setTimeout(finish, waitMs);
        try {
            socket = new WebSocket(relay, { handshakeTimeout: waitMs });
        } catch {
            clearTimeout(timer);
            resolve(received);
            return;
        }
        socket.on('open', () => messages.forEach((m) => socket.send(JSON.stringify(m))));
        socket.on('message', (data) => {
            try {
                const message = JSON.parse(String(data));
                received.push(message);
                if (done(message, received)) finish();
            } catch { /* not JSON */ }
        });
        socket.on('error', finish);
        socket.on('close', () => { clearTimeout(timer); resolve(received); });
    });
}

// Newest first; one entry per link (the first device that told it); ended or removed links left out.
function linksFrom(events, now = Date.now()) {
    const latest = new Map(); // pubkey:d -> newest event of that author for that link
    for (const event of events) {
        if (!verifyEvent(event) || event.kind !== KIND) continue;
        const d = (event.tags.find((t) => t[0] === 'd') || [])[1];
        if (!d) continue;
        const key = `${event.pubkey}:${d}`;
        if (!latest.has(key) || latest.get(key).created_at < event.created_at) latest.set(key, event);
    }
    const byLink = new Map();
    for (const event of latest.values()) {
        let entry;
        try { entry = JSON.parse(event.content); } catch { continue; }
        if (!entry || entry.removed || !linkToken(entry.link)) continue;
        const d = (event.tags.find((t) => t[0] === 'd') || [])[1];
        if (d !== linkToken(entry.link)) continue;
        const expires = Number((event.tags.find((t) => t[0] === 'expiration') || [])[1]) * 1000;
        if (!expires || expires <= now || expires - event.created_at * 1000 > MAX_LIFETIME_S * 1000 + 60000) continue;
        const shown = {
            link: entry.link,
            title: String(entry.title || '').slice(0, 80),
            kind: entry.kind === 'room' ? 'room' : 'send',
            createdAt: event.created_at * 1000,
            expiresAt: expires,
            publisher: event.pubkey.slice(0, 12)
        };
        // A link copied by someone else later never replaces the one its maker told first.
        const earlier = byLink.get(entry.link);
        if (!earlier || earlier.createdAt > shown.createdAt) byLink.set(entry.link, shown);
    }
    return Array.from(byLink.values()).sort((a, b) => b.createdAt - a.createdAt);
}

function createNostrDirectory({ relays = DEFAULT_RELAYS, dir = null, connect = talk } = {}) {
    let identity = null;
    const me = () => {
        if (!identity) identity = loadOrCreateKey(dir);
        return identity;
    };

    // Sends to every relay at once; ok when at least one stored it.
    async function broadcast(event) {
        const answers = await Promise.all(relays.map((relay) => connect(relay, [['EVENT', event]],
            (m) => m[0] === 'OK' && m[1] === event.id)));
        const stored = answers.filter((list) => list.some((m) => m[0] === 'OK' && m[1] === event.id && m[2] === true)).length;
        return stored > 0 ? { ok: true, relays: stored } : { ok: false, error: 'no-relay' };
    }

    function linkEvent(link, content, expiresAtMs) {
        const token = linkToken(link);
        return signEvent(me(), {
            kind: KIND,
            tags: [['d', token], ['t', TOPIC], ['expiration', String(Math.floor(expiresAtMs / 1000))]],
            content: JSON.stringify(content)
        });
    }

    return {
        enabled: relays.length > 0,
        publish: async ({ link, title, kind, expiresAt }) => {
            if (!linkToken(link)) return { ok: false, error: 'bad-link' };
            const until = Math.min(expiresAt || Date.now() + MAX_LIFETIME_S * 1000, Date.now() + MAX_LIFETIME_S * 1000);
            return broadcast(linkEvent(link, { link, title: String(title || '').slice(0, 80), kind: kind === 'room' ? 'room' : 'send' }, until));
        },
        // The same link told again as removed (it replaces the first; it ends at once).
        remove: async (link) => {
            if (!linkToken(link)) return { ok: false, error: 'bad-link' };
            return broadcast(linkEvent(link, { link, removed: true }, Date.now() + 60000));
        },
        list: async () => {
            const sub = crypto.randomBytes(6).toString('hex');
            const filter = { kinds: [KIND], '#t': [TOPIC], since: Math.floor(Date.now() / 1000) - MAX_LIFETIME_S, limit: 500 };
            const answers = await Promise.all(relays.map((relay) => connect(relay, [['REQ', sub, filter]],
                (m) => m[0] === 'EOSE' && m[1] === sub)));
            const events = answers.flat().filter((m) => m[0] === 'EVENT' && m[1] === sub).map((m) => m[2]);
            return linksFrom(events);
        }
    };
}

module.exports = { createNostrDirectory, linksFrom, signEvent, verifyEvent, loadOrCreateKey, DEFAULT_RELAYS, KIND, TOPIC };
