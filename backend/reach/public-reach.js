// How a link reaches this device, and how that path is closed again.
// A global link can reach this device in this order of preference:
//  1. the institution's own domain (named tunnel in .env): the only address when set;
//  2. directly, with no provider at all: the router opens a port (UPnP) to this device's
//     TLS port, and the link pins this device's certificate (encrypted and verified);
//  3. the free Cloudflare quick tunnel (https on port 443), which also works where the
//     router refuses UPnP or the provider shares one address among many (CGNAT).
// 2 and 3 are tried at once and both go into the link; the joiner tries them in order.
// The plain-http port is never opened on the router.
const { getLocalIPs, refreshPrimaryIPv4 } = require('../common/net-utils');

function hasHttpsTunnel(webUrl) {
    return typeof webUrl === 'string' && /^https:\/\//i.test(webUrl);
}

// The direct address a link may carry: on a LAN the plain local address; on the
// internet only the router-mapped TLS address (pinned by its fingerprint), never plain.
// Every direct address in a link is the pinned TLS one; without a fingerprint, none is written.
function linkEndpoint(endpoint, fingerprint) {
    return fingerprint ? endpoint : '';
}

function createPublicReach(node) {
    const { resolvePublicEndpoint, resolveWebUrl, releasePublicEndpoint, releaseWebUrl, preferWebUrl } = node.options;

    // progress(stage) names the part still waiting ('router' or 'tunnel') for the create strip.
    async function reachFor(networkMode, progress = () => {}) {
        // The link must carry the address of the real connection, not a virtual adapter's.
        await refreshPrimaryIPv4().catch(() => null);
        // A local link is encrypted too: it points at this device's TLS port and carries its
        // certificate's fingerprint, so nobody on the same Wi-Fi can read the password or the
        // picture (security review, 2026-12-05). Without TLS no local link is made at all.
        if (networkMode !== 'global') {
            if (!node.tlsPort || !node.tlsFingerprint) {
                return { endpoint: '', reachability: 'tls-unavailable', webUrl: '', direct: false, fingerprint: '' };
            }
            const lanEndpoint = `${getLocalIPs()[0] || '127.0.0.1'}:${node.tlsPort}`;
            return { endpoint: lanEndpoint, reachability: 'lan', webUrl: '', direct: false, fingerprint: node.tlsFingerprint };
        }
        progress('router');
        let routerDone = false;
        let tunnelDone = false;
        const direct = (async () => {
            if (preferWebUrl) return { reachable: false, reason: 'institution-domain' };
            if (!node.tlsPort) return { reachable: false, reason: 'tls-unavailable' };
            if (typeof resolvePublicEndpoint !== 'function') return { reachable: false, reason: 'upnp-unavailable' };
            try {
                const mapped = (await resolvePublicEndpoint(node.tlsPort, 'TCP')) || { reachable: false, reason: 'upnp-unavailable' };
                if (mapped.reachable) node.directMapped = true;
                return mapped;
            } catch (error) {
                return { reachable: false, reason: 'upnp-unavailable' };
            }
        })().finally(() => {
            routerDone = true;
            // The HTTPS tunnel is the remaining wait whenever the router answers first.
            if (!tunnelDone) progress('tunnel');
        });
        progress('tunnel');
        let webFailure = '';
        const web = (async () => {
            if (typeof resolveWebUrl !== 'function') return '';
            node.webUrlOpened = true;
            try {
                return (await resolveWebUrl(node.listeningPort)) || '';
            } catch (error) {
                webFailure = (error && error.code) || '';
                return '';
            }
        })().finally(() => {
            tunnelDone = true;
            // A slow router port is the real stall once the tunnel is ready.
            if (!routerDone) progress('router');
        });
        const [upnp, rawWebUrl] = await Promise.all([direct, web]);
        // Only an https address may carry a global link (never plain http).
        const webUrl = hasHttpsTunnel(rawWebUrl) ? rawWebUrl : '';
        const directOk = Boolean(upnp.reachable && upnp.ip && upnp.port && node.tlsFingerprint);
        return {
            endpoint: directOk ? `${upnp.ip}:${upnp.port}` : '',
            fingerprint: directOk ? node.tlsFingerprint : '',
            webUrl,
            direct: directOk,
            reachability: directOk ? 'internet' : webUrl ? 'tunnel'
                : webFailure === 'tunnel-rate-limited' ? 'tunnel-rate-limited' : (upnp.reason || 'upnp-unavailable')
        };
    }

    // Closes the router's TCP mapping of the TLS port (never throws).
    async function closeDirectPort() {
        if (typeof releasePublicEndpoint !== 'function' || !node.tlsPort || !node.directMapped) return;
        node.directMapped = false;
        try {
            await releasePublicEndpoint(node.tlsPort, 'TCP');
        } catch (error) { /* the router may already have dropped it */ }
    }

    // When no global session and no global broadcast remain, nothing public stays open:
    // the router port is closed and the tunnel is stopped, so an old link no longer
    // reaches this device.
    function closePublicPathsIfUnused() {
        const session = node.store.serialize();
        const room = node.rooms.room;
        const globalLeft = (session && session.networkMode === 'global') || (room && room.networkMode === 'global');
        if (globalLeft) return;
        closeDirectPort().catch(() => {});
        if (node.webUrlOpened && typeof releaseWebUrl === 'function') {
            node.webUrlOpened = false;
            try { releaseWebUrl(); } catch (error) { /* already stopped */ }
        }
    }

    return { reachFor, closeDirectPort, closePublicPathsIfUnused };
}

module.exports = { createPublicReach, linkEndpoint, hasHttpsTunnel };
