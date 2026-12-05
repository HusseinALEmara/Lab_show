// The person's keys and saved items, kept in the app's data folder (updates keep it):
//   my-keys.json     this device's own broadcast keys: a name, the public key (what people
//                    type) and the private half, protected by Windows (DPAPI) through
//                    Electron's safeStorage. The private half is never given to a page.
//   saved-keys.json  keys other people gave this person, each with a name of their choice.
//   saved-links.json global links this person used or saved, with their broadcast title.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const keys = require('../../../backend/security/keys/join-keys');
const { parseLink } = require('../../../backend/shared/links');

const MAX_ITEMS = 200;
const MAX_NAME = 60;

function cleanName(value, fallback) {
    const name = String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
    return name || fallback;
}

// protect(text) -> stored text; unprotect(stored) -> text. Injected so tests need no Electron.
function createKeyStore({ dir, protect, unprotect }) {
    const file = (name) => path.join(dir, name);

    function readList(name) {
        try {
            const list = JSON.parse(fs.readFileSync(file(name), 'utf8'));
            return Array.isArray(list) ? list : [];
        } catch {
            return [];
        }
    }

    function writeList(name, list) {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(file(name), JSON.stringify(list.slice(0, MAX_ITEMS), null, 2), { mode: 0o600 });
    }

    const newId = () => crypto.randomBytes(6).toString('hex');

    // ---- this device's own keys
    function mine() {
        return readList('my-keys.json').map(({ id, name, publicText, createdAt }) => ({ id, name, publicText, createdAt }));
    }

    // Makes a key. Returns { entry, privatePem } (the PEM only for the back end).
    function generate(name) {
        const list = readList('my-keys.json');
        if (list.length >= MAX_ITEMS) return { error: 'too-many' };
        const pair = keys.generateKeyPair();
        const entry = {
            id: newId(),
            name: cleanName(name, `Key ${list.length + 1}`),
            publicText: pair.publicText,
            privateProtected: protect(pair.privatePem),
            createdAt: Date.now()
        };
        writeList('my-keys.json', [...list, entry]);
        return { entry: { id: entry.id, name: entry.name, publicText: entry.publicText, createdAt: entry.createdAt }, privatePem: pair.privatePem };
    }

    // The first key, made once on a fresh installation so the app always has one.
    function ensureOne(name) {
        return mine().length ? null : generate(name);
    }

    // { publicText, privatePem } of every own key (for the back end only). A key whose
    // private half cannot be read (another Windows account's file) is skipped.
    function privateKeys() {
        const out = [];
        for (const entry of readList('my-keys.json')) {
            try {
                out.push({ publicText: entry.publicText, privatePem: unprotect(entry.privateProtected) });
            } catch { /* not readable here */ }
        }
        return out;
    }

    function renameMine(id, name) {
        const list = readList('my-keys.json');
        const entry = list.find((item) => item.id === id);
        if (!entry) return false;
        entry.name = cleanName(name, entry.name);
        writeList('my-keys.json', list);
        return true;
    }

    function removeMine(id) {
        const list = readList('my-keys.json');
        const gone = list.find((entry) => entry.id === id);
        if (!gone) return null;
        writeList('my-keys.json', list.filter((entry) => entry.id !== id));
        return gone.publicText;
    }

    // ---- keys other people gave
    function saved() {
        return readList('saved-keys.json').map(({ id, name, key }) => ({ id, name, key }));
    }

    function saveKey({ name, key }) {
        const text = keys.normalizeKeyText(key);
        if (!text) return { ok: false, error: 'bad-key-format' };
        const list = readList('saved-keys.json').filter((entry) => entry.key !== text);
        const entry = { id: newId(), name: cleanName(name, text.slice(0, 14)), key: text };
        writeList('saved-keys.json', [entry, ...list]);
        return { ok: true, entry };
    }

    function removeSaved(id) {
        const list = readList('saved-keys.json');
        writeList('saved-keys.json', list.filter((entry) => entry.id !== id));
        return true;
    }

    // ---- global links
    function links() {
        return readList('saved-links.json').map(({ id, title, link, savedAt }) => ({ id, title, link, savedAt }));
    }

    function saveLink({ title, link }) {
        const parsed = parseLink(link);
        if (!parsed || parsed.mode !== 'global') return { ok: false, error: 'bad-link' };
        const text = String(link).trim();
        const list = readList('saved-links.json').filter((entry) => entry.link !== text);
        const entry = { id: newId(), title: cleanName(title, parsed.username || 'Lab show'), link: text, savedAt: Date.now() };
        writeList('saved-links.json', [entry, ...list]);
        return { ok: true, entry };
    }

    function removeLink(id) {
        writeList('saved-links.json', readList('saved-links.json').filter((entry) => entry.id !== id));
        return true;
    }

    return { mine, generate, ensureOne, privateKeys, renameMine, removeMine, saved, saveKey, removeSaved, links, saveLink, removeLink };
}

module.exports = { createKeyStore, MAX_ITEMS };
