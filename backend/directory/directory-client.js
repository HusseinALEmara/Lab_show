// This device's side of the links directory: it publishes its global links (signed with its
// own Ed25519 publisher key, kept in its data folder) and removes them when they end, and
// reads the list for the join page. The directory is the public one, or an institution's
// own (LABSHOW_DIRECTORY_URL in .env). Failures never stop a broadcast: a link that is not
// listed still works for whoever has it.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const TIMEOUT_MS = 8000;

// The publisher key: made once, kept in the work folder (readable by this Windows user).
function loadOrCreatePublisher(dir) {
    const file = dir ? path.join(dir, 'publisher-key.pem') : null;
    let privateKey = null;
    if (file) {
        try { privateKey = crypto.createPrivateKey(fs.readFileSync(file, 'utf8')); } catch { /* none yet */ }
    }
    if (!privateKey) {
        privateKey = crypto.generateKeyPairSync('ed25519').privateKey;
        if (file) {
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(file, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
        }
    }
    const publisher = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
    return { privateKey, publisher };
}

// The same text the directory checks (directory-core.mjs signedText).
function signedText(fields) {
    return JSON.stringify([fields.action, fields.link, fields.title || '', fields.kind || '', fields.createdAt || 0,
        fields.expiresAt || 0, fields.publisher, fields.at || 0]);
}

function createDirectoryClient({ url = '', dir = null, now = () => Date.now(), fetchFn = globalThis.fetch } = {}) {
    const base = String(url || '').replace(/\/+$/, '');
    let identity = null;
    const me = () => {
        if (!identity) identity = loadOrCreatePublisher(dir);
        return identity;
    };

    function sign(fields) {
        const { privateKey, publisher } = me();
        const signed = { ...fields, publisher };
        signed.signature = crypto.sign(null, Buffer.from(signedText(signed)), privateKey).toString('base64url');
        return signed;
    }

    async function call(method, pathName, body) {
        if (!base) return null;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
        try {
            const response = await fetchFn(`${base}${pathName}`, {
                method, signal: controller.signal,
                headers: body ? { 'content-type': 'application/json' } : {},
                body: body ? JSON.stringify(body) : undefined
            });
            return await response.json();
        } catch {
            return null;
        } finally {
            clearTimeout(timer);
        }
    }

    return {
        enabled: Boolean(base),
        // { link, title, kind, expiresAt } of a global link this device just made.
        publish: ({ link, title, kind, expiresAt }) => call('POST', '/links', sign({
            action: 'publish', link, title: String(title || '').slice(0, 80), kind: kind === 'room' ? 'room' : 'send',
            createdAt: now(), expiresAt: expiresAt || now() + 8 * 60 * 60 * 1000
        })),
        remove: (link) => call('POST', '/links/remove', sign({ action: 'remove', link, at: now() })),
        // [{ link, title, kind, createdAt, expiresAt, publisher }], newest first ([] when unreachable).
        list: async () => {
            const result = await call('GET', '/links');
            return result && result.ok && Array.isArray(result.links) ? result.links : [];
        }
    };
}

module.exports = { createDirectoryClient, loadOrCreatePublisher, signedText };
