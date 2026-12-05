// Broadcast keys: what a person types to join instead of a password (founder's design,
// 2026-12-05). Each copy of the app can make key pairs (X25519). The private half never
// leaves the device that made it; the public half is the "key" given to people, as text
// such as LSK1-....
//
// Joining: the public key is the password. The joining app seals its request to the key it
// was given (ECIES: X25519, HKDF-SHA256, AES-256-GCM) and puts that key and the link's
// token inside. The link owner's device opens it with the matching private key and checks
// that the key inside is the link's key: a request that opens and matches is accepted; any
// other key does not open, or does not match. No password is ever generated; the request
// travels inside the link's TLS connection, so it cannot be caught and sent again.
// (Each seal uses a fresh X25519 half internally, as ECIES requires.)
const crypto = require('node:crypto');

const PREFIX = 'LSK1-';
const VERSION = 1;
const INFO = Buffer.from('lab-show join key v1');
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I: easy to read aloud
const SPKI_X25519 = Buffer.from('302a300506032b656e032100', 'hex'); // DER prefix of a raw key
const MAX_SEALED_CHARS = 2048;

function base32(bytes) {
    let bits = 0;
    let value = 0;
    let out = '';
    for (const byte of bytes) {
        value = (value << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            out += ALPHABET[(value >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }
    if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
    return out;
}

function unbase32(text) {
    let bits = 0;
    let value = 0;
    const out = [];
    for (const char of text) {
        const index = ALPHABET.indexOf(char);
        if (index < 0) return null;
        value = (value << 5) | index;
        bits += 5;
        if (bits >= 8) {
            out.push((value >>> (bits - 8)) & 255);
            bits -= 8;
        }
    }
    return Buffer.from(out);
}

const checksum = (raw) => crypto.createHash('sha256').update(raw).digest().subarray(0, 3);

// The 32-byte public key as text, with a 3-byte checksum so a copying mistake is caught.
function publicKeyText(raw) {
    return PREFIX + base32(Buffer.concat([raw, checksum(raw)]));
}

// Text as typed or pasted (spaces, dashes and lower case allowed) -> the raw 32 bytes, or null.
function parsePublicKey(text) {
    const cleaned = String(text || '').toUpperCase().replace(/[\s-]/g, '');
    if (!cleaned.startsWith(PREFIX.replace('-', ''))) return null;
    const bytes = unbase32(cleaned.slice(PREFIX.length - 1));
    if (!bytes || bytes.length < 35) return null;
    const raw = bytes.subarray(0, 32);
    return checksum(raw).equals(bytes.subarray(32, 35)) ? Buffer.from(raw) : null;
}

// The canonical text of a key (or '' when it is not a valid key).
function normalizeKeyText(text) {
    const raw = parsePublicKey(text);
    return raw ? publicKeyText(raw) : '';
}

// The request a joining app sends: sealed to the key, holding the key and the link token.
function sealJoin(keyText, token) {
    const key = normalizeKeyText(keyText);
    if (!key) throw Object.assign(new Error('not a valid key'), { code: 'bad-key-format' });
    return seal(key, { k: key, t: String(token || '') });
}

// The owner's check of one key: the request opens with that key's private half and names
// this very key and this link's token. Returns 'ok', 'bad-key' or 'bad-token'.
function checkJoin(privateKey, keyText, token, sealedText) {
    const payload = open(privateKey, sealedText);
    if (!payload || payload.k !== keyText) return 'bad-key';
    if (typeof payload.t !== 'string' || payload.t.length !== String(token || '').length) return 'bad-token';
    return crypto.timingSafeEqual(Buffer.from(payload.t), Buffer.from(String(token))) ? 'ok' : 'bad-token';
}

// What the joining app sends instead of the key itself: its SHA-256 (base64url). The key is
// a secret people type; sending it would hand it to whoever runs the link, a fake link made
// to look like a real lecture included (security review, 2026-12-05). A hash cannot be
// turned back into the key, and a request sealed for one link does not open another.
function keyHash(keyText) {
    const key = normalizeKeyText(keyText);
    return key ? crypto.createHash('sha256').update(key).digest('base64url') : '';
}

// The owner's check (founder's design, 2026-12-05): the joiner sends its key's hash with its
// sealed request. The hash is compared with the hashes of every key made on this device
// (keyring.find); on a match, the request is opened with that key's private half. No match,
// or a request that does not open, is refused. Returns 'ok', 'bad-key' or 'bad-token'.
function checkJoinAgainst(keyring, hash, token, sealedText) {
    const entry = keyring && typeof hash === 'string' && hash.length === 43 ? keyring.find(hash) : null;
    if (!entry) return 'bad-key';
    return checkJoin(entry.privateKey, entry.keyText, token, sealedText);
}

// A short stable name for a key inside the stores (never shown, never a password).
function keyId(keyText) {
    return crypto.createHash('sha256').update(keyText).digest('base64url').slice(0, 16);
}

function rawPublic(keyObject) {
    return keyObject.export({ format: 'der', type: 'spki' }).subarray(-32);
}

function publicKeyObject(raw) {
    return crypto.createPublicKey({ key: Buffer.concat([SPKI_X25519, raw]), format: 'der', type: 'spki' });
}

// A new key pair: { publicText, privatePem }. The PEM must stay on this device.
function generateKeyPair() {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
    return {
        publicText: publicKeyText(rawPublic(publicKey)),
        privatePem: privateKey.export({ format: 'pem', type: 'pkcs8' })
    };
}

function privateKeyObject(pem) {
    return crypto.createPrivateKey(pem);
}

function deriveKey(shared, ephemeralRaw, recipientRaw) {
    const salt = Buffer.concat([ephemeralRaw, recipientRaw]);
    return Buffer.from(crypto.hkdfSync('sha256', shared, salt, INFO, 32));
}

// Seals `payload` (an object) to the public key text. Returns base64url text.
function seal(keyText, payload) {
    const recipientRaw = parsePublicKey(keyText);
    if (!recipientRaw) throw Object.assign(new Error('not a valid key'), { code: 'bad-key-format' });
    const ephemeral = crypto.generateKeyPairSync('x25519');
    const ephemeralRaw = rawPublic(ephemeral.publicKey);
    const shared = crypto.diffieHellman({ privateKey: ephemeral.privateKey, publicKey: publicKeyObject(recipientRaw) });
    const key = deriveKey(shared, ephemeralRaw, recipientRaw);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const body = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
    return Buffer.concat([Buffer.from([VERSION]), ephemeralRaw, iv, cipher.getAuthTag(), body]).toString('base64url');
}

// Opens a sealed request with this device's private key. Returns the payload, or null
// when it was sealed to another key, altered, or is not a sealed request at all.
function open(privateKey, sealedText) {
    try {
        if (typeof sealedText !== 'string' || sealedText.length > MAX_SEALED_CHARS) return null;
        const data = Buffer.from(sealedText, 'base64url');
        if (data.length < 1 + 32 + 12 + 16 + 2 || data[0] !== VERSION) return null;
        const ephemeralRaw = data.subarray(1, 33);
        const iv = data.subarray(33, 45);
        const tag = data.subarray(45, 61);
        const body = data.subarray(61);
        const recipientRaw = rawPublic(crypto.createPublicKey(privateKey));
        const shared = crypto.diffieHellman({ privateKey, publicKey: publicKeyObject(ephemeralRaw) });
        const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(shared, ephemeralRaw, recipientRaw), iv);
        decipher.setAuthTag(tag);
        const text = Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
        const payload = JSON.parse(text);
        return payload && typeof payload === 'object' ? payload : null;
    } catch {
        return null;
    }
}

module.exports = {
    PREFIX, generateKeyPair, privateKeyObject, publicKeyText, parsePublicKey, normalizeKeyText, seal, open,
    sealJoin, checkJoin, checkJoinAgainst, keyHash, keyId
};
