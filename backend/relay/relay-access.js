// Access to this device's own TURN relay for one global broadcast: random credentials and
// the relay's UDP port mapped on the router. Viewers whose router blocks a direct path send
// and receive the media through it; it relays to this device only (never an open relay).
const crypto = require('node:crypto');

function createRelayAccess(node) {
    const { resolvePublicEndpoint, extraIceServers = [] } = node.options;

    // Returns { username, iceServers } to hand to viewers who proved they hold the link, or null.
    async function openRelay() {
        if (!node.turnServer || typeof resolvePublicEndpoint !== 'function') return null;
        try {
            const result = await resolvePublicEndpoint(node.turnServer.port, 'UDP');
            if (!result || !result.reachable) return null;
            const username = `ls-${crypto.randomBytes(6).toString('hex')}`;
            const credential = crypto.randomBytes(18).toString('base64url');
            node.turnServer.addUser(username, credential);
            return {
                username,
                iceServers: [{ urls: [`turn:${result.ip}:${result.port}?transport=udp`], username, credential }]
            };
        } catch (error) {
            return null;
        }
    }

    function closeRelay(relay) {
        if (relay && node.turnServer) node.turnServer.removeUser(relay.username);
    }

    // The ICE servers a viewer gets: this device's relay first, then the institution's own.
    function iceFor(relay) {
        return [...(relay ? relay.iceServers : []), ...extraIceServers];
    }

    return { openRelay, closeRelay, iceFor };
}

module.exports = { createRelayAccess };
