// Session links: how a device tells another where it is and how to join it.
//
// A link is a real address of the device that made it (that device is the server of its
// own session): opening it in a browser reaches that device, which answers with a page
// about the session. Its form is
//     <web address of the device>/j?k=...&m=...&e=IP:PORT&t=TOKEN
// where the web address is the device's public tunnel (https://....trycloudflare.com or
// an institution's own domain) or, without a tunnel, http://<router public IP>:<port>.
// The join code is deliberately NOT part of the link: the host shares it separately and
// the person joining types it in. The token only identifies which broadcast the link
// points to; a stolen link therefore cannot join a broadcast without the typed code.
// `e` also carries the direct address, tried first because it is faster.
//
// Shared by the Node side and the interface (loaded as a plain script there).
(function (root, factory) {
    const api = factory();
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.LabShowLinks = api;
}(typeof self !== 'undefined' ? self : this, () => {
    const LEGACY_BASE = 'https://labshow.link/j';
    const CODE_PATTERN = /^(?:\d{6}|[A-Z2-9]{12})$/;
    const TOKEN_PATTERN = /^[A-Z2-9]{12}$/;
    const ENDPOINT_PATTERN = /^([A-Za-z0-9.-]+):(\d{2,5})$/;
    // SHA-256 of the device's own TLS certificate (base64url): the joining app accepts that
    // certificate on the direct address only when it matches (see backend/server/tls-identity.js).
    const FINGERPRINT_PATTERN = /^[A-Za-z0-9_-]{43}$/;

    function cleanWebUrl(value) {
        if (!value) return '';
        try {
            const url = new URL(value);
            if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
            return url.origin;
        } catch (error) {
            return '';
        }
    }

    // `code` is accepted only for compatibility with old callers and is never written:
    // the code is the separate gate the joiner types, not a property of the link.
    function buildLink({
        kind = 'send', mode = 'local', code: _code, endpoint, token = '', username = '', webUrl = '', fingerprint = ''
    }) {
        const params = new URLSearchParams({ k: kind === 'room' ? 'r' : 's', m: mode === 'global' ? 'g' : 'l' });
        if (endpoint) params.set('e', endpoint);
        if (token) params.set('t', token);
        if (username) params.set('u', username);
        const pinned = FINGERPRINT_PATTERN.test(String(fingerprint || '')) ? fingerprint : '';
        if (endpoint && pinned) params.set('f', pinned);
        // The direct address is TLS when the link pins its certificate; plain only on a LAN.
        const origin = cleanWebUrl(webUrl) || (endpoint ? `${pinned ? 'https' : 'http'}://${endpoint}` : '');
        return `${origin ? `${origin}/j` : LEGACY_BASE}?${params.toString()}`;
    }

    // Returns { kind, mode, host, port, webUrl, token, username } or null when the text
    // is not a Lab show link. Old links (labshow.link, without k/m) still parse when they
    // carry a token. Any `c` from an old link is validated but never returned: the joiner
    // must type the code, so a link alone is never enough to join.
    function parseLink(raw) {
        let url;
        try {
            url = new URL(String(raw || '').trim());
        } catch (error) {
            return null;
        }
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
        if (!/\/j\/?$/.test(url.pathname)) return null;
        const p = url.searchParams;
        const legacyCode = String(p.get('c') || '').trim().toUpperCase();
        if (legacyCode && !CODE_PATTERN.test(legacyCode)) return null;
        const token = String(p.get('t') || '').trim().toUpperCase();
        if (!TOKEN_PATTERN.test(token)) return null;

        let host = null;
        let port = null;
        const endpointText = String(p.get('e') || '').trim();
        if (endpointText) {
            const endpoint = ENDPOINT_PATTERN.exec(endpointText);
            if (!endpoint) return null;
            port = Number(endpoint[2]);
            if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
            host = endpoint[1];
        }
        const fingerprintText = String(p.get('f') || '').trim();
        if (fingerprintText && !FINGERPRINT_PATTERN.test(fingerprintText)) return null;
        const fingerprint = host ? fingerprintText : '';
        // A link whose own address is the pinned direct one is not a separate web address.
        const sameAsDirect = Boolean(host && url.hostname === host && Number(url.port) === port);
        const webUrl = url.hostname === 'labshow.link' || sameAsDirect ? '' : url.origin;
        if (!host && !webUrl) return null;

        const kind = p.get('k') === 'r' ? 'room' : 'send';
        const mode = p.get('m') === 'g' || (!p.get('m') && token) ? 'global' : 'local';
        return { kind, mode, host, port, fingerprint, webUrl, token, username: String(p.get('u') || '').trim() };
    }

    // Addresses to try, in order: the direct one first (fastest), then the web address
    // (the tunnel), which also works behind firewalls that allow only port 443.
    function connectTargets(parsed) {
        const targets = [];
        if (parsed && parsed.host && parsed.port) {
            targets.push(`${parsed.fingerprint ? 'https' : 'http'}://${parsed.host}:${parsed.port}`);
        }
        if (parsed && parsed.webUrl && !targets.includes(parsed.webUrl)) targets.push(parsed.webUrl);
        // A global join never hands its token to a plaintext address: only TLS targets (the
        // pinned direct address, the tunnel, the institution's domain) are kept, even when
        // that leaves none.
        if (parsed && parsed.mode === 'global') return targets.filter((url) => /^(https|wss):\/\//i.test(url));
        // A local link that pins a certificate is never downgraded to plain http either.
        if (parsed && parsed.fingerprint) return targets.filter((url) => /^(https|wss):\/\//i.test(url));
        return targets;
    }

    return { LEGACY_BASE, CODE_PATTERN, TOKEN_PATTERN, FINGERPRINT_PATTERN, buildLink, parseLink, connectTargets };
}));
