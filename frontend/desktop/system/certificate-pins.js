// Certificate pinning for the direct global path. A broadcaster's direct address is its own
// TLS port with a self-signed certificate; the link carries that certificate's SHA-256
// fingerprint (base64url). Only for that address, and only for that exact certificate, is
// the connection accepted. Everything else (the tunnel, an institution's domain, any web
// address) keeps Chromium's normal verification.
const HOST_PATTERN = /^[A-Za-z0-9.-]{1,253}$/;
const FINGERPRINT_PATTERN = /^[A-Za-z0-9_-]{43}$/;

// Electron reports a certificate's fingerprint as "sha256/<base64 of SHA-256(DER)>".
function electronFingerprint(base64url) {
    const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
    return `sha256/${base64}${'='.repeat((4 - (base64.length % 4)) % 4)}`;
}

function createCertificatePins({ max = 64 } = {}) {
    const pins = new Map(); // host -> electron fingerprint

    return {
        // Returns true when the pin was stored (valid host and fingerprint).
        pin(host, fingerprint) {
            const name = String(host || '');
            const value = String(fingerprint || '');
            if (!HOST_PATTERN.test(name) || !FINGERPRINT_PATTERN.test(value)) return false;
            if (pins.size >= max && !pins.has(name)) pins.delete(pins.keys().next().value);
            pins.set(name, electronFingerprint(value));
            return true;
        },
        // 0 accepts; -3 leaves the decision to Chromium's own verification.
        verify(request) {
            const pinned = pins.get(request && request.hostname);
            return pinned && request.certificate && request.certificate.fingerprint === pinned ? 0 : -3;
        },
        install(targetSession) {
            targetSession.setCertificateVerifyProc((request, callback) => callback(this.verify(request)));
        },
        get size() { return pins.size; }
    };
}

module.exports = { createCertificatePins, electronFingerprint };
