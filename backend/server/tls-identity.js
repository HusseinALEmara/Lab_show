// This device's own TLS identity for the direct global path (no certificate authority, no
// provider). A self-signed certificate is made once and kept in the back end's work folder;
// its SHA-256 fingerprint travels inside the session link, and the joining app accepts that
// one certificate only when the fingerprint matches (certificate pinning). The link is
// therefore encrypted (TLS) and authenticated (only the holder of the private key answers),
// like the DTLS fingerprints WebRTC exchanges in its offers.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const RENEW_BEFORE_MS = 30 * 24 * 60 * 60 * 1000; // a new certificate 30 days before expiry
const VALID_DAYS = 365;

// SHA-256 of the certificate's DER bytes, base64url without padding (43 characters).
function fingerprintOf(certPem) {
    const der = new crypto.X509Certificate(certPem).raw;
    return crypto.createHash('sha256').update(der).digest('base64url');
}

function isUsable(certPem, keyPem, now) {
    try {
        const cert = new crypto.X509Certificate(certPem);
        if (!cert.checkPrivateKey(crypto.createPrivateKey(keyPem))) return false;
        return new Date(cert.validTo).getTime() - now > RENEW_BEFORE_MS;
    } catch {
        return false;
    }
}

// Returns { key, cert, fingerprint }. `dir` keeps key.pem and cert.pem; without a folder a
// fresh identity lives in memory only (tests). `generate` is injectable for tests.
async function loadOrCreateIdentity({ dir = null, now = Date.now(), generate = null } = {}) {
    const keyFile = dir && path.join(dir, 'key.pem');
    const certFile = dir && path.join(dir, 'cert.pem');
    if (dir) {
        try {
            const key = fs.readFileSync(keyFile, 'utf8');
            const cert = fs.readFileSync(certFile, 'utf8');
            if (isUsable(cert, key, now)) return { key, cert, fingerprint: fingerprintOf(cert) };
        } catch { /* first start, or files damaged: make a new identity below */ }
    }
    const make = generate || (async () => {
        const selfsigned = require('selfsigned');
        const notBeforeDate = new Date(now - 60 * 60 * 1000); // an hour of clock skew
        const notAfterDate = new Date(now + VALID_DAYS * 24 * 60 * 60 * 1000);
        const pems = await selfsigned.generate([{ name: 'commonName', value: 'Lab show device' }], {
            keySize: 2048, algorithm: 'sha256', notBeforeDate, notAfterDate
        });
        return { key: pems.private, cert: pems.cert };
    });
    const { key, cert } = await make();
    if (dir) {
        fs.mkdirSync(dir, { recursive: true });
        // The private key is readable by this user only where the system supports modes.
        fs.writeFileSync(keyFile, key, { mode: 0o600 });
        fs.writeFileSync(certFile, cert);
    }
    return { key, cert, fingerprint: fingerprintOf(cert) };
}

// A fingerprint as it appears in a link: 43 base64url characters.
const FINGERPRINT_PATTERN = /^[A-Za-z0-9_-]{43}$/;

module.exports = { loadOrCreateIdentity, fingerprintOf, FINGERPRINT_PATTERN };
