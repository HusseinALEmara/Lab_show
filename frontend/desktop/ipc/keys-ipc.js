// What the pages may ask about keys and saved links. The private half of a key never
// reaches a page: pages get the public key text, and ask this process to seal a join
// request to a key they were given (see backend/security/keys/join-keys.js).
const { app, ipcMain, safeStorage } = require('electron');
const { isAppWindow } = require('../start/app-state');
const { createKeyStore } = require('../config/key-store');
const { sealJoin, keyHash } = require('../../../backend/security/keys/join-keys');

// The private half is protected by Windows (DPAPI) for this Windows user. Where that is
// not available it is still kept only in the app's own data folder.
function protect(pem) {
    if (safeStorage.isEncryptionAvailable()) return `dpapi:${safeStorage.encryptString(pem).toString('base64')}`;
    return `plain:${pem}`;
}

function unprotect(stored) {
    const text = String(stored || '');
    if (text.startsWith('dpapi:')) return safeStorage.decryptString(Buffer.from(text.slice(6), 'base64'));
    if (text.startsWith('plain:')) return text.slice(6);
    throw new Error('unknown key protection');
}

function createKeys({ backendProcess }) {
    let store = null;
    const keyStore = () => {
        if (!store) store = createKeyStore({ dir: app.getPath('userData'), protect, unprotect });
        return store;
    };

    // A fresh installation gets its first key, so a link can be made at once.
    function ensureDefault(name) {
        keyStore().ensureOne(name);
    }

    // { publicText, privatePem } of this device's keys, for the back end at its start.
    const backendKeys = () => keyStore().privateKeys();

    function register() {
        const handle = (channel, fn) => ipcMain.handle(channel, (event, input) => (
            isAppWindow(event.sender) ? fn(input || {}) : null
        ));
        handle('keys:mine', () => keyStore().mine());
        handle('keys:generate', async ({ name }) => {
            const made = keyStore().generate(String(name || ''));
            if (made.error) return { ok: false, error: made.error };
            await backendProcess.request('add-key', { publicText: made.entry.publicText, privatePem: made.privatePem });
            return { ok: true, entry: made.entry };
        });
        handle('keys:rename-mine', ({ id, name }) => keyStore().renameMine(String(id || ''), String(name || '')));
        handle('keys:remove-mine', async ({ id }) => {
            const publicText = keyStore().removeMine(String(id || ''));
            if (publicText) await backendProcess.request('remove-key', { publicText });
            return Boolean(publicText);
        });
        handle('keys:saved', () => keyStore().saved());
        handle('keys:save', ({ name, key }) => keyStore().saveKey({ name, key }));
        handle('keys:remove-saved', ({ id }) => keyStore().removeSaved(String(id || '')));
        handle('links:saved', () => keyStore().links());
        handle('links:save', ({ title, link }) => keyStore().saveLink({ title, link }));
        handle('links:remove', ({ id }) => keyStore().removeLink(String(id || '')));
        // The join request a page sends: sealed here to the key the person typed.
        handle('keys:seal', ({ key, token }) => {
            try {
                const text = String(key || '').slice(0, 200);
                // The key's hash goes with the request; the key itself never leaves this device.
                return { ok: true, sealed: sealJoin(text, String(token || '').slice(0, 64)), keyHash: keyHash(text) };
            } catch {
                return { ok: false, error: 'bad-key-format' };
            }
        });
    }

    return { ensureDefault, backendKeys, register };
}

module.exports = { createKeys };
