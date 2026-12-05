// This device's session server ("node"). Every Lab show device runs one: it is the
// server of its own broadcasts. It puts the parts together:
//   http-app.js           the web page of a link and the socket.io endpoint
//   node-state.js         the shared state every part reads and changes
//   handlers/*.js         what each kind of visitor may ask (one file per kind)
//   sessions/*-lifecycle  starting, timing and ending a session or a public broadcast
//   reach/public-reach.js how a global link reaches this device, and closing it again
//   tls-door.js           the encrypted port; discovery/udp-responder.js the LAN answers
const crypto = require('node:crypto');

const { createSessionStore } = require('../../sessions/links/session-store');
const { createRoomStore } = require('../../sessions/public-broadcast/room-store');
const { installSessionLifecycle } = require('../../sessions/links/session-lifecycle');
const { installRoomLifecycle } = require('../../sessions/public-broadcast/room-lifecycle');
const { createTurnServer } = require('../../relay/turn/turn-server');
const { createRelayAccess } = require('../../relay/turn/relay-access');
const { createPublicReach } = require('../../reach/public-reach');
const { createUdpResponder } = require('../../discovery/answering/udp-responder');
const { UDP_DISCOVERY_PORT } = require('../../discovery/asking/lan-probe');
const { createTrafficLimiter } = require('../../security/limits/traffic-limiter');
const { createAttemptLimiter } = require('../../security/limits/attempt-limiter');
const { createConnectionGuard } = require('../../security/limits/connection-guard');
const { createUdpLimiter } = require('../../security/limits/udp-limiter');
const { isLoopbackAddress, secretsMatch, isOnLocalSubnet, getLocalIPs, refreshPrimaryIPv4 } = require('../../common/net-utils');
const { MESSAGES } = require('../messages/errors');
const { createHttpApp } = require('../web/http-app');
const { createNodeState } = require('./node-state');
const { createJoinApprovals } = require('../../sessions/links/join-approvals');
const { createTlsDoor } = require('../encryption/tls-door');
const { createJoinGuard } = require('../handlers/members/join-guard');
const { createSessionAudio } = require('../handlers/host/session-audio');
const { registerHostHandlers } = require('../handlers/host/host-handlers');
const { registerStudentHandlers } = require('../handlers/members/student-handlers');
const { registerMeshHandlers } = require('../handlers/members/mesh-handlers');
const { registerRoomOwnerHandlers } = require('../handlers/public-broadcast/room-owner-handlers');
const { registerRoomViewerHandlers } = require('../handlers/public-broadcast/room-viewer-handlers');
const { registerDisconnectHandler } = require('../handlers/members/disconnect-handler');

function createLocalHostNode({
    // Proves a socket belongs to this computer's own Lab show windows.
    hostSecret = crypto.randomBytes(32).toString('hex'),
    // (port, 'TCP' | 'UDP') => { ip, port, reachable, reason }: a router port (UPnP). Optional.
    resolvePublicEndpoint = null,
    // (port, 'TCP' | 'UDP') => Promise: closes that router port again. Optional.
    releasePublicEndpoint = null,
    // (localPort) => https address of a tunnel to this device. Optional.
    resolveWebUrl = null,
    // Stops the tunnel once no global session or broadcast needs it. Optional.
    releaseWebUrl = null,
    // An institution's own domain is configured: it is the only public address.
    preferWebUrl = false,
    extraIceServers = [],
    port = 0,
    udpPort = UDP_DISCOVERY_PORT,
    turn = true,
    // The direct global path is TLS with this device's own certificate, kept in tlsDir
    // (memory only when null). tlsEnabled: false turns it off (tests).
    tlsEnabled = true,
    tlsDir = null,
    // Overrides for the join brute-force lock and the connection bounds (tests use tiny values).
    joinLimits = {},
    connectionLimits = {},
    // This device's load (backend/security/device-load.js): when busy, nobody new joins.
    deviceLoad = null,
    // This device's own broadcast keys: { find(keyHash) -> { keyText, privateKey } or null }.
    keyring = null,
    // The links directory (backend/directory/directory-client.js); null: links are not listed.
    directory = null,
    // How long a stopped broadcast's link stays open for leaving (default five minutes).
    closeGraceMs = 0
} = {}) {
    const options = {
        hostSecret, resolvePublicEndpoint, releasePublicEndpoint, resolveWebUrl, releaseWebUrl,
        preferWebUrl, extraIceServers, keyring, directory, closeGraceMs
    };
    const connections = createConnectionGuard(connectionLimits);
    let liveToken = () => false;
    const { httpServer, io } = createHttpApp({ connections, isLive: (token) => liveToken(token) });
    const node = createNodeState({ io, store: createSessionStore(), rooms: createRoomStore(), options });
    // A link is live while it is the current one, not stopped and not past its time.
    liveToken = (token) => {
        const session = node.store.serialize();
        return Boolean(token && session && !session.closingUntil &&
            (!session.expiresAt || Date.now() < session.expiresAt) && secretsMatch(session.relayToken, token));
    };
    // Join requests waiting for the link owner ("ask me first"): shown in its main window.
    node.approvals = createJoinApprovals({
        notify: (event, payload) => { if (node.hostSocketId) io.to(node.hostSocketId).emit(event, payload); }
    });

    const trafficLimiter = createTrafficLimiter();
    const allowTraffic = trafficLimiter.allow;
    const reach = createPublicReach(node);
    const relay = createRelayAccess(node);
    const guard = createJoinGuard(node, { connections, joinAttempts: createAttemptLimiter(joinLimits), deviceLoad });
    installSessionLifecycle(node, reach);
    installRoomLifecycle(node, { closeRelay: relay.closeRelay, closePublicPathsIfUnused: reach.closePublicPathsIfUnused });
    const forwardSessionAudio = createSessionAudio(node, allowTraffic);
    const udp = createUdpResponder(node, { udpPort, udpLimiter: createUdpLimiter() });
    const tlsDoor = createTlsDoor(node, { httpServer, enabled: tlsEnabled, dir: tlsDir });

    io.on('connection', (socket) => {
        guard.guardConnection(socket);
        registerHostHandlers(node, socket, { reach, relay, forwardSessionAudio });
        registerStudentHandlers(node, socket, { guard, forwardSessionAudio });
        registerMeshHandlers(node, socket);
        registerRoomOwnerHandlers(node, socket, { reach, relay, allowTraffic });
        registerRoomViewerHandlers(node, socket, { guard, relay, allowTraffic });
        registerDisconnectHandler(node, socket, { trafficLimiter });
    });

    // The TURN relay for global broadcasts relays to this device only: never an open relay,
    // and never to loopback (a viewer could otherwise reach this device's own services).
    async function startTurn() {
        if (!turn) return;
        node.turnServer = createTurnServer({
            relayAddress: getLocalIPs()[0] || '127.0.0.1',
            isAllowedPeer: (ip) => getLocalIPs().includes(ip)
        });
        try {
            await node.turnServer.start();
        } catch (error) {
            node.turnServer = null;
        }
    }

    function clearTimers() {
        for (const name of ['expirationTimer', 'warningTimer', 'roomTimer', 'closingTimer', 'listingTimer']) {
            if (node[name]) clearTimeout(node[name]);
            node[name] = null;
        }
    }

    return {
        // Before the app closes: its global link is taken off the directory (at most 2 s).
        unlist: () => Promise.race([node.unlistLink(node.store.serialize()), new Promise((resolve) => setTimeout(resolve, 2000))]),
        start: () => new Promise((resolve, reject) => {
            httpServer.once('error', reject);
            httpServer.listen(port, '0.0.0.0', async () => {
                node.listeningPort = httpServer.address().port;
                await refreshPrimaryIPv4().catch(() => null);
                await tlsDoor.start();
                const udpBoundPort = await udp.start();
                await startTurn();
                if (deviceLoad) deviceLoad.start();
                resolve({
                    port: node.listeningPort, udpPort: udpBoundPort, ips: getLocalIPs(), hostSecret,
                    turnPort: node.turnServer ? node.turnServer.port : 0,
                    tlsPort: node.tlsPort, tlsFingerprint: node.tlsFingerprint
                });
            });
        }),
        stop: () => new Promise((resolve) => {
            clearTimers();
            udp.stop();
            if (node.turnServer) {
                node.turnServer.stop();
                node.turnServer = null;
            }
            tlsDoor.stop();
            if (deviceLoad) deviceLoad.stop();
            io.close();
            if (httpServer.listening) httpServer.close(() => resolve());
            else resolve();
        }),
        getInfo: () => ({ port: node.listeningPort, ips: getLocalIPs(), tlsPort: node.tlsPort, tlsFingerprint: node.tlsFingerprint })
    };
}

module.exports = {
    createLocalHostNode,
    UDP_DISCOVERY_PORT,
    MESSAGES,
    isOnLocalSubnet,
    isLoopbackAddress,
    secretsMatch
};
