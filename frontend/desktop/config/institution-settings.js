// An institution's own fixed address, set from the app's settings window instead of a
// hand-edited file: a public address on its own domain and the Cloudflare tunnel token
// behind it. Saved as ".env" in the app's data folder, which updates keep (a file next to
// the program would be removed by the next update), and read at the next start.
// With both set, every global link uses that address only (see backend/reach).
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('../../../backend/reach/tunnel/tunnel');

// The local port the named tunnel points at, written for the institution.
const DEFAULT_PORT = 47800;
// A Cloudflare tunnel token is a long base64 text; anything else is refused.
const TOKEN_PATTERN = /^[A-Za-z0-9+/=_-]{40,4096}$/;
const KEYS = ['LABSHOW_PUBLIC_URL', 'LABSHOW_TUNNEL_TOKEN', 'LABSHOW_PORT'];

function readValues(file) {
    try {
        return parseEnv(fs.readFileSync(file, 'utf8'));
    } catch {
        return {};
    }
}

// What the settings window shows: the address and whether a token is stored (never the token).
function view(file) {
    const values = readValues(file);
    return {
        publicUrl: values.LABSHOW_PUBLIC_URL || '',
        hasToken: Boolean(values.LABSHOW_TUNNEL_TOKEN),
        port: Number(values.LABSHOW_PORT) || DEFAULT_PORT
    };
}

// An https address on a real domain, with nothing after the host name.
function cleanAddress(raw) {
    let url;
    try {
        url = new URL(String(raw || '').trim());
    } catch {
        return '';
    }
    if (url.protocol !== 'https:' || !url.hostname.includes('.') || url.username || url.password) return '';
    if (url.pathname !== '/' || url.search || url.hash) return '';
    if (/\.trycloudflare\.com$/i.test(url.hostname)) return '';
    return url.origin;
}

// input: { publicUrl, tunnelToken }. An empty token keeps the stored one. Both empty
// removes the institution address. Returns { ok, error } with error one of
// institution-url, institution-token, institution-both, institution-write.
function save(file, input = {}) {
    const values = readValues(file);
    const rawUrl = String(input.publicUrl || '').trim();
    const rawToken = String(input.tunnelToken || '').trim();

    if (!rawUrl && !rawToken) {
        for (const key of KEYS) delete values[key];
    } else {
        const publicUrl = cleanAddress(rawUrl);
        if (!publicUrl) return { ok: false, error: 'institution-url' };
        const token = rawToken || values.LABSHOW_TUNNEL_TOKEN || '';
        if (!token) return { ok: false, error: 'institution-both' };
        if (!TOKEN_PATTERN.test(token)) return { ok: false, error: 'institution-token' };
        values.LABSHOW_PUBLIC_URL = publicUrl;
        values.LABSHOW_TUNNEL_TOKEN = token;
        values.LABSHOW_PORT = String(Number(values.LABSHOW_PORT) || DEFAULT_PORT);
    }

    const lines = ['# Lab show settings written by the app (settings window, institution address).'];
    for (const [key, value] of Object.entries(values)) lines.push(`${key}=${value}`);
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        // The token is a secret: readable by this Windows user only where the system allows it.
        fs.writeFileSync(file, `${lines.join('\n')}\n`, { mode: 0o600 });
    } catch {
        return { ok: false, error: 'institution-write' };
    }
    return { ok: true, ...view(file) };
}

module.exports = { view, save, cleanAddress, DEFAULT_PORT };
