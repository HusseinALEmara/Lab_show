const http = require('node:http');
const dgram = require('node:dgram');
const crypto = require('node:crypto');
const express = require('express');
const { Server } = require('socket.io');

const { createSessionStore } = require('../sessions/session-store');
const { createRoomStore, OWNER_ID } = require('../sessions/room-store');
const { USERNAME_PATTERN } = require('../relay/global-relay');
const { PROTOCOL_VERSION, isCompatible } = require('../../shared/protocol');
const { normalizeCode, isValidCode, generateSessionCode } = require('../sessions/session-fields');
const { isAllowedControlKey } = require('../security/keyboard-controls');
const { buildLink } = require('../../shared/links');
const { createTurnServer } = require('../relay/turn-server');
const { MESSAGES } = require('./errors');
const { renderJoinPage } = require('./join-page');
const { UDP_DISCOVERY_PORT, probeCodeOnLan } = require('../discovery/lan-probe');
const { isMediaChunk, safeCallback, fail, safePayload, on } = require('./socket-helpers');
const {
    isLoopbackAddress, stripIpv6Prefix, secretsMatch, isOnLocalSubnet, getLocalIPs, clientAddress, refreshPrimaryIPv4
} = require('../common/net-utils');
const { createTrafficLimiter } = require('../security/traffic-limiter');
const { createAttemptLimiter } = require('../security/attempt-limiter');
const { createConnectionGuard, approxPacketBytes } = require('../security/connection-guard');
const { createUdpLimiter } = require('../security/udp-limiter');
const { loadOrCreateIdentity } = require('./tls-identity');
const tls = require('node:tls');


// This device is the server of its own broadcasts and receptions. Two independent
// parts share it:
//  - a receiving session: other devices send their screens here (one each);
//  - a public broadcast ("room"): this device streams its screen to many viewers.
//
// hostSecret proves that a socket belongs to this computer's own Lab show windows.
// A loopback address alone is not enough: any web page open in a browser on the
// same computer can also reach 127.0.0.1.
//
// resolvePublicEndpoint(port, protocol) is asked for an internet-reachable address
// when a global code is made (the desktop app maps a router port through UPnP). It
// returns { ip, port, reachable, reason } or null.
//
// For global sessions the node also runs a TURN relay (src/turn-server.js) on a UDP
// port mapped the same way: remote devices whose router blocks a direct path send
// their media to it, and it hands the media to this device only.
function createLocalHostNode({
    hostSecret = crypto.randomBytes(32).toString('hex'),
    resolvePublicEndpoint = null,
    resolveWebUrl = null,
    extraIceServers = [],
    port = 0,
    udpPort = UDP_DISCOVERY_PORT,
    turn = true,
    // Closes one router port mapping again: (port, 'TCP' | 'UDP') => Promise. Optional.
    releasePublicEndpoint = null,
    // Overrides for the join brute-force guard (tests use tiny values).
    joinLimits = {},
    // Stops the public tunnel once no global session or broadcast needs it. Optional.
    releaseWebUrl = null,
    // An institution's own domain (named tunnel) is configured: it is the only public
    // address, and no router port is opened.
    preferWebUrl = false,
    // The direct global path is TLS with this device's own certificate, kept in tlsDir
    // (memory only when null). tls: false turns the direct path off (tests).
    tlsEnabled = true,
    tlsDir = null,
    // Overrides for the connection bounds (tests use tiny values).
    connectionLimits = {}
} = {}) {
    const app = express();
    // The page a session link opens in a browser (see join-page.js).
    app.get('/j', (request, response) => {
        const page = renderJoinPage(request.query.c);
        response.set(page.headers);
        response.send(page.html);
    });
    app.get('/health', (request, response) => response.json({ ok: true }));
    const httpServer = http.createServer(app);
    // 4 MB: a key frame of the WebSocket fallback video fits in one message.
    // CORS restricted to same-origin and localhost during development only.
    const corsOrigin = process.env.NODE_ENV === 'development' ? '*' : (process.env.LABSHOW_CORS_ORIGIN || 'none');
    // Bounds on visitors that have not signed in yet (see backend/security/connection-guard.js).
    const connections = createConnectionGuard(connectionLimits);
    const requestAddress = (request) => clientAddress({ address: request.socket && request.socket.remoteAddress, headers: request.headers });
    const io = new Server(httpServer, {
        cors: { origin: corsOrigin },
        maxHttpBufferSize: 4 * 1024 * 1024,
        // Refused before any message is read: too many open connections from one address or in all.
        allowRequest: (request, callback) => {
            const address = requestAddress(request);
            if (!connections.admit(address)) return callback('too many connections', false);
            // The engine opens a connection only after this answer; give the slot back when it closes.
            request.labshowAddress = address;
            callback(null, true);
        }
    });
    io.engine.on('connection', (conn) => {
        const address = conn.request && conn.request.labshowAddress;
        if (address) conn.once('close', () => connections.release(address));
    });
    // A rejected or failed handshake never becomes a connection: release its slot too.
    io.engine.on('connection_error', (error) => {
        const address = error && error.req && error.req.labshowAddress;
        if (address) connections.release(address);
    });
    const udpLimiter = createUdpLimiter();
    let tlsServer = null;
    let tlsPort = 0;
    let tlsFingerprint = '';
    // What a global link actually opened, so only that is closed again.
    let directMapped = false;
    let webUrlOpened = false;
    const store = createSessionStore();
    const rooms = createRoomStore();

    let hostSocketId = null;
    let roomOwnerSocketId = null;
    let hostPreviewOn = false;
    let reservingCode = null;
    let activeCreate = null;
    let udpSocket = null;
    let expirationTimer = null;
    let warningTimer = null;
    let roomTimer = null;
    let listeningPort = 0;
    let ownProbePort = null;
    let turnServer = null;
    let sessionRelay = null; // { username, iceServers } for the global receiving session
    let roomRelay = null; // same for the global public broadcast

    // Per-socket ingress budget (see backend/security/traffic-limiter.js).
    const trafficLimiter = createTrafficLimiter();
    const allowTraffic = trafficLimiter.allow;

    // Brute-force guard for the two join events (the typed code and the link token can
    // both be guessed otherwise). Keyed by the visitor's real address, also through the tunnel.
    const joinAttempts = createAttemptLimiter(joinLimits);
    // Only a wrong secret counts; a full session or an old app version is not an attack.
    const GUESSABLE = new Set(['bad-code', 'bad-token', 'global-auth']);
    // Runs `attempt()` (which returns { ok } or { ok: false, error }) behind the guard.
    function guardedJoin(socket, callback, attempt) {
        const key = clientAddress(socket.handshake);
        if (joinAttempts.isLocked(key)) return fail(callback, 'too-many-attempts');
        const outcome = attempt();
        if (outcome.ok) joinAttempts.reset(key);
        else if (GUESSABLE.has(outcome.error) && joinAttempts.fail(key)) {
            return fail(callback, 'too-many-attempts');
        }
        return outcome;
    }

    function isOwnProbe(rinfo) {
        if (!ownProbePort || rinfo.port !== ownProbePort) return false;
        const address = stripIpv6Prefix(rinfo.address);
        return isLoopbackAddress(address) || getLocalIPs().includes(address);
    }

    function isTrustedLocal(socket, secret) {
        return isLoopbackAddress(socket.handshake.address) && secretsMatch(hostSecret, secret);
    }

    function isHost(socket) {
        return Boolean(hostSocketId && socket.id === hostSocketId && isLoopbackAddress(socket.handshake.address));
    }

    function isRoomOwner(socket) {
        return Boolean(roomOwnerSocketId && socket.id === roomOwnerSocketId &&
            isLoopbackAddress(socket.handshake.address));
    }

    // Opens this device's relay for one global session or room: random credentials, and
    // the relay's UDP port mapped on the router. Returns the ICE servers to hand to
    // remote devices once they have proved they hold the link, or null.
    async function openRelay() {
        if (!turnServer || typeof resolvePublicEndpoint !== 'function') return null;
        try {
            const result = await resolvePublicEndpoint(turnServer.port, 'UDP');
            if (!result || !result.reachable) return null;
            const username = `ls-${crypto.randomBytes(6).toString('hex')}`;
            const credential = crypto.randomBytes(18).toString('base64url');
            turnServer.addUser(username, credential);
            return {
                username,
                iceServers: [{ urls: [`turn:${result.ip}:${result.port}?transport=udp`], username, credential }]
            };
        } catch (error) {
            return null;
        }
    }

    function closeRelay(relay) {
        if (relay && turnServer) turnServer.removeUser(relay.username);
    }

    // How a global session can be reached, in this order of preference:
    //  1. the institution's own domain (named tunnel in .env): the only address when set;
    //  2. directly, with no provider at all: the router opens a port (UPnP) to this device's
    //     TLS port, and the link pins this device's certificate (encrypted and verified);
    //  3. the free Cloudflare quick tunnel (https on port 443), which also works where the
    //     router refuses UPnP or the provider shares one address among many (CGNAT).
    // 2 and 3 are tried at once and both go into the link; the joiner tries them in order.
    // The plain-http port is never opened on the router.
    async function reachFor(networkMode, progress = () => {}) {
        // The link must carry the address of the real connection, not a virtual adapter's.
        await refreshPrimaryIPv4().catch(() => null);
        const lanEndpoint = `${getLocalIPs()[0] || '127.0.0.1'}:${listeningPort}`;
        if (networkMode !== 'global') {
            return { endpoint: lanEndpoint, reachability: 'lan', webUrl: '', direct: false, fingerprint: '' };
        }
        // Both paths run at once. Naming each one lets the create strip show which
        // part is still waiting instead of a single unexplained "address" spinner.
        progress('router');
        let routerDone = false;
        let tunnelDone = false;
        const direct = (async () => {
            if (preferWebUrl) return { reachable: false, reason: 'institution-domain' };
            if (!tlsPort) return { reachable: false, reason: 'tls-unavailable' };
            if (typeof resolvePublicEndpoint !== 'function') return { reachable: false, reason: 'upnp-unavailable' };
            try {
                const mapped = (await resolvePublicEndpoint(tlsPort, 'TCP')) || { reachable: false, reason: 'upnp-unavailable' };
                if (mapped.reachable) directMapped = true;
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
        const web = (async () => {
            if (typeof resolveWebUrl !== 'function') return '';
            webUrlOpened = true;
            try {
                return (await resolveWebUrl(listeningPort)) || '';
            } catch (error) {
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
        const directOk = Boolean(upnp.reachable && upnp.ip && upnp.port && tlsFingerprint);
        return {
            endpoint: directOk ? `${upnp.ip}:${upnp.port}` : '',
            fingerprint: directOk ? tlsFingerprint : '',
            webUrl,
            direct: directOk,
            reachability: directOk ? 'internet' : webUrl ? 'tunnel' : (upnp.reason || 'upnp-unavailable')
        };
    }

    function iceFor(relay) {
        return [...(relay ? relay.iceServers : []), ...extraIceServers];
    }

    function hasHttpsTunnel(webUrl) {
        return typeof webUrl === 'string' && /^https:\/\//i.test(webUrl);
    }

    // The direct address a link may carry: on a LAN the plain local address; on the
    // internet only the router-mapped TLS address (pinned by its fingerprint), never plain.
    function linkEndpoint(endpoint, fingerprint, global) {
        if (!global) return endpoint;
        return fingerprint ? endpoint : '';
    }

    // Closes the router's TCP mapping of the TLS port (never throws).
    async function closeDirectPort() {
        if (typeof releasePublicEndpoint !== 'function' || !tlsPort || !directMapped) return;
        directMapped = false;
        try {
            await releasePublicEndpoint(tlsPort, 'TCP');
        } catch (error) { /* the router may already have dropped it */ }
    }

    // When no global session and no global broadcast remain, nothing public stays open:
    // the router port is closed and the tunnel is stopped (before this the tunnel lived
    // until the app was closed, so an old link kept reaching this device).
    function closePublicPathsIfUnused() {
        const session = store.serialize();
        const room = rooms.room;
        const globalLeft = (session && session.networkMode === 'global') || (room && room.networkMode === 'global');
        if (globalLeft) return;
        closeDirectPort().catch(() => {});
        if (webUrlOpened && typeof releaseWebUrl === 'function') {
            webUrlOpened = false;
            try { releaseWebUrl(); } catch (error) { /* already stopped */ }
        }
    }

    // ---------- receiving session ----------

    function emitState() {
        if (hostSocketId) io.to(hostSocketId).emit('session:state', store.serialize());
    }

    function sendToStudent(studentId, event, payload) {
        const student = store.get(studentId);
        if (student && student.socketId) io.to(student.socketId).emit(event, payload);
    }

    function emitStudentEvent(studentId, type) {
        if (hostSocketId) io.to(hostSocketId).emit('student:event', { studentId, type });
    }

    function endSession(reason, message) {
        hostPreviewOn = false;
        const current = store.serialize();
        if (!current) return;
        if (expirationTimer) clearTimeout(expirationTimer);
        expirationTimer = null;
        if (warningTimer) clearTimeout(warningTimer);
        warningTimer = null;

        for (const student of current.students) {
            sendToStudent(student.id, 'session:ended', { reason, message });
        }
        store.clear();
        closeRelay(sessionRelay);
        sessionRelay = null;
        // The public broadcast is the same session viewed another way: ending one
        // ends the other, so no stale broadcast survives its code.
        if (rooms.room && rooms.room.code === current.code) endRoom('session-ended');
        // A global session may have opened the router port and the tunnel; neither may
        // outlive it (before this they stayed open until the whole app was closed).
        closePublicPathsIfUnused();

        if (hostSocketId) {
            io.to(hostSocketId).emit('session:state', null);
            io.to(hostSocketId).emit('session:ended', { reason, message });
            if (reason === 'expired') io.to(hostSocketId).emit('session:expired');
        }
    }

    // Stops the promise chain for a link that is still being made. The underlying
    // router/tunnel work cannot be unstarted, but no session or room is allowed to
    // appear after the stop, and its waiting acknowledgement is answered at once.
    function cancelActiveCreate() {
        const active = activeCreate;
        if (!active) return;
        active.cancelled = true;
        if (activeCreate === active) activeCreate = null;
        endSession('deleted', MESSAGES['create-cancelled']);
        // endSession is a no-op before the session exists; still clear the UI state.
        if (hostSocketId) io.to(hostSocketId).emit('session:state', null);
        safeCallback(active.callback, {
            ok: false, error: 'create-cancelled', message: MESSAGES['create-cancelled']
        });
    }

    // The link creator supplies the code; the device never invents one. It is still
    // checked against other devices on the network so two live sessions cannot
    // silently share the same code.
    async function reserveChosenCode(rawCode) {
        const code = normalizeCode(rawCode);
        if (!isValidCode(code)) return { ok: false, error: 'bad-code' };
        reservingCode = code;
        const taken = await probeCodeOnLan(code, (port) => { ownProbePort = port; });
        ownProbePort = null;
        reservingCode = null;
        return taken ? { ok: false, error: 'code-taken' } : { ok: true, code };
    }

    // ---------- public broadcast (room) ----------

    function emitRoom(event, payload) {
        io.to('room').emit(event, payload);
        if (roomOwnerSocketId) io.to(roomOwnerSocketId).emit(event, payload);
        // The session owner watches the same public broadcast on the main page.
        if (hostSocketId) io.to(hostSocketId).emit(event, payload);
    }

    function emitParticipants() {
        emitRoom('room:participants', rooms.participants());
    }

    // The main window watches the public broadcast inline only while that preview is
    // open. The owner's room window gets the same "ws viewer" instruction a remote
    // viewer gives it, so one encoded picture serves both without a second capture.
    function notifyRoomPreview(on) {
        hostPreviewOn = Boolean(on);
        if (!roomOwnerSocketId || !rooms.room || !store.session) return;
        if (store.session.broadcastMode !== 'single' || rooms.room.code !== store.session.code) return;
        io.to(roomOwnerSocketId).emit('room:viewer-transport', {
            viewerId: OWNER_ID,
            mode: hostPreviewOn ? 'ws' : 'off'
        });
    }

    function endRoom(reason) {
        hostPreviewOn = false;
        if (!rooms.room) return;
        if (roomTimer) clearTimeout(roomTimer);
        roomTimer = null;
        for (const viewer of rooms.viewers()) {
            const socket = io.sockets.sockets.get(viewer.socketId);
            if (socket) {
                socket.emit('room:ended', { reason });
                socket.leave('room');
            }
        }
        rooms.clear();
        closeRelay(roomRelay);
        roomRelay = null;
        // Same rule as endSession: nothing public stays open unless a global session needs it.
        closePublicPathsIfUnused();
        if (roomOwnerSocketId) io.to(roomOwnerSocketId).emit('room:state', null);
        if (hostSocketId) {
            io.to(hostSocketId).emit('room:state', null);
            io.to(hostSocketId).emit('room:ended', { reason });
        }
    }

    // A socket is a member once it is this device's own window or has joined something.
    function isMember(socket) {
        return socket.id === hostSocketId || socket.id === roomOwnerSocketId ||
            Boolean(store.findBySocket(socket.id)) || Boolean(rooms.viewerBySocket(socket.id));
    }

    io.on('connection', (socket) => {
        // Before it signs in, a visitor may only send a small sign-in message, and it must
        // sign in within the deadline; otherwise it is dropped (no 4 MB messages, no idle
        // sockets held open by anyone who found the address).
        socket.use((packet, next) => {
            if (isMember(socket)) return next();
            const [event, ...args] = Array.isArray(packet) ? packet : [];
            if (connections.allowsBeforeJoin(event, approxPacketBytes(args))) return next();
            socket.disconnect(true);
        });
        const joinDeadline = setTimeout(() => {
            if (socket.connected && !isMember(socket)) socket.disconnect(true);
        }, connections.limits.joinDeadlineMs);
        joinDeadline.unref?.();
        socket.once('disconnect', () => clearTimeout(joinDeadline));

        // ----- receiving session: this computer's main window -----

        on(socket, 'host:register', (payload, callback) => {
            if (typeof payload === 'function') {
                callback = payload;
                payload = {};
            }
            if (!isTrustedLocal(socket, payload && payload.secret)) return fail(callback, 'host-only');
            hostSocketId = socket.id;
            const current = store.serialize();
            emitState();
            for (const student of current?.students || []) {
                if (student.isSharing && !student.isPaused) {
                    sendToStudent(student.id, 'preview:start', { studentId: student.id });
                }
            }
            safeCallback(callback, { ok: true });
        });

        on(socket, 'host:create', async (payload, callback) => {
            if (!isHost(socket)) return fail(callback, 'host-only');
            const {
                code: requestedCode, title, durationMinutes, networkMode, username, maxViewers,
                broadcastMode, publicMaxViewers, protocolVersion, createId
            } = payload || {};
            const global = networkMode === 'global';
            const single = broadcastMode === 'single';
            const name = String(username || '').trim();
            if (global && name && !USERNAME_PATTERN.test(name)) return fail(callback, 'bad-name');

            // A new request supersedes any earlier one that is still waiting.
            cancelActiveCreate();
            // A create can wait on the router and the HTTPS tunnel. Keep its callback
            // so the stop button can answer immediately and no half-made session survives.
            const active = { id: String(createId || ''), socketId: socket.id, cancelled: false, callback };
            activeCreate = active;
            const cancelled = () => active.cancelled || activeCreate !== active;
            const respond = (result) => {
                if (activeCreate === active) activeCreate = null;
                safeCallback(callback, result);
            };
            const failCreate = (error) => respond({ ok: false, error, message: MESSAGES[error] || error });
            const progress = (stage) => {
                if (!cancelled() && socket.connected) {
                    socket.emit('host:create-progress', { stage, createId: active.id });
                }
            };

            try {
                progress('code');
                const reserved = await reserveChosenCode(requestedCode);
                if (cancelled()) return;
                if (!reserved.ok) return failCreate(reserved.error);
                const code = reserved.code;
                if (store.session) endSession('replaced', 'تم استبدال الرمز برمز جديد.');
                if (!global) progress('address');
                const { endpoint, reachability, webUrl, direct, fingerprint } = await reachFor(global ? 'global' : 'local', progress);
                if (cancelled()) return;

                // Every link carries its own token. It identifies the broadcast; the code is
                // typed by the joiner and is never present in the link itself.
                const relayToken = generateSessionCode(12);
                if (global && direct) {
                    sessionRelay = await openRelay();
                    if (cancelled()) {
                        closeRelay(sessionRelay);
                        sessionRelay = null;
                        return;
                    }
                }
                const globalUrl = buildLink({
                    kind: single ? 'room' : 'send', mode: global ? 'global' : 'local',
                    endpoint: linkEndpoint(endpoint, fingerprint, global), token: relayToken,
                    username: name, webUrl, fingerprint
                });

                const session = store.create({
                    code, title, durationMinutes, networkMode,
                    username: global ? name : '', relayToken, globalUrl, reachability,
                    publicReach: Boolean(webUrl || direct),
                    protocolVersion: protocolVersion || PROTOCOL_VERSION,
                    maxViewers: maxViewers || 20,
                    broadcastMode: single ? 'single' : 'many',
                    publicMaxViewers: single ? (publicMaxViewers === 0 ? 0 : (Number(publicMaxViewers) || 20)) : 20
                });
                if (cancelled()) {
                    endSession('deleted', MESSAGES['create-cancelled']);
                    return;
                }

                if (session.expiresAt) {
                    expirationTimer = setTimeout(() => {
                        endSession('expired', 'انتهت مدة صلاحية الرمز.');
                    }, session.expiresAt - Date.now());
                    expirationTimer.unref?.();
                    const warningDelay = session.expiresAt - Date.now() - 5 * 60 * 1000;
                    if (warningDelay > 0) {
                        warningTimer = setTimeout(() => {
                            if (hostSocketId) {
                                io.to(hostSocketId).emit('session:expiring', { expiresAt: session.expiresAt });
                            }
                            for (const student of store.serialize()?.students || []) {
                                sendToStudent(student.id, 'session:expiring', { expiresAt: session.expiresAt });
                            }
                        }, warningDelay);
                        warningTimer.unref?.();
                    }
                }

                // A single public broadcast is the same session viewed another way: create
                // its room now so a shared link works before the owner opens the streaming
                // window. The room reuses this code, token and viewer limit.
                let publicRoom = null;
                if (single) {
                    publicRoom = rooms.create({
                        code, title, networkMode, token: relayToken, link: globalUrl, reachability,
                        durationMinutes: session.durationMinutes, ownerName: name || 'Host',
                        maxViewers: session.publicMaxViewers
                    });
                    if (publicRoom.expiresAt) {
                        roomTimer = setTimeout(() => endRoom('expired'), publicRoom.expiresAt - Date.now());
                        roomTimer.unref?.();
                    }
                }
                if (cancelled()) {
                    endSession('deleted', MESSAGES['create-cancelled']);
                    return;
                }

                emitState();
                progress('finish');
                respond({ ok: true, session: store.serialize(), room: publicRoom, createId: active.id });
            } catch (error) {
                if (!cancelled()) {
                    if (store.session) endSession('deleted', MESSAGES['create-cancelled']);
                    failCreate('bad-request');
                }
            }
        });

        on(socket, 'host:create-cancel', (payload, callback) => {
            if (typeof payload === 'function') {
                callback = payload;
                payload = {};
            }
            if (!isHost(socket)) return fail(callback, 'host-only');
            const active = activeCreate;
            const requestedId = payload && payload.createId != null ? String(payload.createId) : '';
            if (!active || active.socketId !== socket.id || (requestedId && requestedId !== active.id)) {
                return safeCallback(callback, { ok: true });
            }
            cancelActiveCreate();
            safeCallback(callback, { ok: true });
        });

        on(socket, 'host:delete', () => {
            if (!isHost(socket)) return;
            // A client that timed out also deletes. Stop any create whose ack arrived
            // too late so it cannot publish a session after the user gave up.
            cancelActiveCreate();
            endSession('deleted', 'تم إيقاف البث وحذف الرمز.');
        });

        on(socket, 'host:select', ({ studentId } = {}, callback) => {
            if (!isHost(socket)) return fail(callback, 'host-only');
            const result = store.select(studentId);
            if (!result.ok) return fail(callback, 'not-broadcasting');
            sendToStudent(studentId, 'student:selected', { studentId });
            emitState();
            safeCallback(callback, { ok: true, studentId });
        });

        on(socket, 'host:stop-student', ({ studentId } = {}, callback) => {
            if (!isHost(socket)) return fail(callback, 'host-only');
            if (!store.get(studentId)) return fail(callback, 'peer-gone');
            sendToStudent(studentId, 'host:stop', { studentId });
            safeCallback(callback, { ok: true });
        });

        on(socket, 'host:pause-student', ({ studentId, paused } = {}, callback) => {
            if (!isHost(socket)) return fail(callback, 'host-only');
            if (!store.get(studentId)) return fail(callback, 'peer-gone');
            sendToStudent(studentId, 'host:pause', { studentId, paused: Boolean(paused) });
            safeCallback(callback, { ok: true });
        });

        on(socket, 'host:key', ({ studentId, key } = {}, callback) => {
            if (!isHost(socket)) return fail(callback, 'host-only');
            if (store.isGlobal()) return fail(callback, 'control-local-only');
            if (!isAllowedControlKey(key)) return fail(callback, 'key-not-allowed');
            if (!store.canSendKey(studentId)) return fail(callback, 'control-not-allowed');
            sendToStudent(studentId, 'control:key', { studentId, key });
            safeCallback(callback, { ok: true });
        });

        on(socket, 'host:answer', ({ studentId, answer } = {}) => {
            if (!isHost(socket) || !store.get(studentId)) return;
            sendToStudent(studentId, 'webrtc:answer', { studentId, answer });
        });

        on(socket, 'host:ice', ({ studentId, candidate } = {}) => {
            if (!isHost(socket) || !store.get(studentId)) return;
            sendToStudent(studentId, 'webrtc:ice', { studentId, candidate });
        });

        // ----- receiving session: a device sending its screen here -----

        on(socket, 'student:join', ({ code, title, username, token, protocolVersion } = {}, callback) => {
            const attempt = guardedJoin(socket, callback, () => {
                const current = store.serialize();
                if (current && !isCompatible(protocolVersion, current.protocolVersion)) {
                    return { ok: false, error: 'incompatible' };
                }
                // Every session link carries a random token (local ones too); the code is
                // typed by the joiner and never travels in the link. Both are required.
                if (current) {
                    const nameOk = current.networkMode !== 'global'
                        || !current.username || String(username || '').trim() === current.username;
                    if (!nameOk || !secretsMatch(current.relayToken, token)) {
                        return { ok: false, error: current.networkMode === 'global' ? 'global-auth' : 'bad-token' };
                    }
                }
                // Joining always creates a viewer. The client's `role` is ignored: a
                // participant must never be able to claim the presenter slot by itself.
                const joined = store.join({ code: normalizeCode(code), title, socketId: socket.id, role: 'viewer' });
                if (!joined.ok) return { ok: false, error: joined.reason === 'session-full' ? 'session-full' : 'bad-code' };
                return { ok: true, result: joined };
            });
            // guardedJoin already answered a locked client or the attempt that locked it.
            if (!attempt || attempt.ok === undefined) return;
            if (!attempt.ok) return fail(callback, attempt.error);
            const result = attempt.result;
            emitState();
            safeCallback(callback, {
                ok: true,
                studentId: result.student.id,
                role: result.student.role,
                broadcasterId: store.serialize().broadcasterId,
                networkMode: store.serialize().networkMode,
                expiresAt: store.serialize().expiresAt,
                maxViewers: store.serialize().maxViewers,
                directViewers: store.countDirectViewers(),
                relayCount: store.countRelays(),
                // Only after the link token was checked (global sessions).
                iceServers: store.isGlobal() ? iceFor(sessionRelay) : []
            });
        });

        on(socket, 'student:start', () => {
            const student = store.findBySocket(socket.id);
            if (!student) return;
            // The first device that actually starts sharing owns the presenter slot.
            if (!store.serialize().broadcasterId) store.setBroadcaster(student.id);
            store.markSharing(student.id, true);
            // Key control is only useful on the selected presenter, so select it.
            const current = store.serialize();
            if (current.broadcasterId === student.id && current.selectedStudentId !== student.id) {
                store.select(student.id);
            }
            emitState();
            socket.emit('preview:start', { studentId: student.id });
        });

        on(socket, 'student:update-title', ({ title } = {}, callback) => {
            const student = store.findBySocket(socket.id);
            if (!student) return fail(callback, 'no-active-share');
            store.updateTitle(student.id, title);
            const updatedTitle = store.get(student.id).title;
            if (hostSocketId) {
                io.to(hostSocketId).emit('student:event', {
                    studentId: student.id,
                    type: 'title-updated',
                    title: updatedTitle
                });
            }
            emitState();
            safeCallback(callback, { ok: true, title: updatedTitle });
        });

        on(socket, 'student:pause', () => {
            const student = store.findBySocket(socket.id);
            if (!student || !store.markPaused(student.id, true)) return;
            emitState();
            emitStudentEvent(student.id, 'paused');
        });

        on(socket, 'student:resume', () => {
            const student = store.findBySocket(socket.id);
            if (!student || !store.markPaused(student.id, false)) return;
            emitState();
            emitStudentEvent(student.id, 'resumed');
        });

        on(socket, 'student:stop', () => {
            const student = store.findBySocket(socket.id);
            if (!student) return;
            store.markSharing(student.id, false);
            socket.emit('preview:stop', { studentId: student.id });
            emitState();
            emitStudentEvent(student.id, 'stopped');
        });

        on(socket, 'student:permission', ({ enabled } = {}, callback) => {
            const student = store.findBySocket(socket.id);
            if (!student || typeof enabled !== 'boolean') return fail(callback, 'no-active-share');
            if (enabled && store.isGlobal()) return fail(callback, 'control-local-only');
            if (enabled && (!student.isSharing || student.isPaused)) return fail(callback, 'start-sharing-first');
            if (enabled && !isOnLocalSubnet(socket.handshake.address)) return fail(callback, 'control-local-only');
            store.setControl(student.id, enabled);
            if (hostSocketId) {
                io.to(hostSocketId).emit('control:permission', { studentId: student.id, enabled });
            }
            socket.emit('control:permission', { studentId: student.id, enabled });
            emitState();
            safeCallback(callback, { ok: true, enabled });
        });

        on(socket, 'student:offer', ({ studentId, offer } = {}) => {
            const student = store.findBySocket(socket.id);
            if (
                !student ||
                studentId !== student.id ||
                !student.isSharing ||
                student.isPaused ||
                !hostSocketId
            ) return;
            io.to(hostSocketId).emit('webrtc:offer', { studentId, offer });
        });

        // ----- media over WebSocket: used when no direct WebRTC path exists (networks that
        // block UDP, such as many organizations). The sender encodes its screen; this
        // node passes the encoded chunks to its own receiving window.

        on(socket, 'student:transport', ({ mode } = {}) => {
            const student = store.findBySocket(socket.id);
            if (!student || !hostSocketId) return;
            student.transport = mode === 'ws' ? 'ws' : 'rtc';
            io.to(hostSocketId).emit('student:transport', { studentId: student.id, mode: student.transport });
        });

        on(socket, 'student:media', (meta, data) => {
            const student = store.findBySocket(socket.id);
            if (!student || !student.isSharing || student.isPaused || !hostSocketId || !isMediaChunk(meta, data)) return;
            if (!allowTraffic(socket.id, data.byteLength, 0, meta.type === 'audio' ? 'audio' : 'video')) return;
            io.to(hostSocketId).emit('media:video', { studentId: student.id, type: meta.type, ts: meta.ts, codec: meta.codec }, data);
        });

        // A microphone is independent of who is sharing the screen. Encoded voice is
        // mixed by the receiver and sent to everyone else in the session (mix-minus:
        // the speaker never hears their own voice back through this path). The host
        // window is a voice participant too, even though it is not a session student.
        function forwardSessionAudio(senderSocketId, from, meta, data) {
            if (!meta || meta.type !== 'audio' || !isMediaChunk(meta, data)) return;
            if (!allowTraffic(senderSocketId, data.byteLength, 0, 'audio')) return;
            const forwarded = { from, ts: meta.ts, sr: meta.sr, ch: meta.ch };
            for (const other of store.serialize()?.students || []) {
                if (other.id === from || !other.socketId) continue;
                io.to(other.socketId).emit('session:audio', forwarded, data);
            }
            if (hostSocketId && hostSocketId !== senderSocketId) {
                io.to(hostSocketId).emit('session:audio', forwarded, data);
            }
        }

        on(socket, 'student:audio', (meta, data) => {
            const student = store.findBySocket(socket.id);
            if (!student) return;
            forwardSessionAudio(socket.id, student.id, meta, data);
        });

        on(socket, 'host:audio', (meta, data) => {
            if (!isHost(socket)) return;
            forwardSessionAudio(socket.id, 'host', meta, data);
        });

        on(socket, 'host:keyframe', ({ studentId } = {}) => {
            if (!isHost(socket)) return;
            sendToStudent(studentId, 'media:keyframe', { studentId });
        });

        on(socket, 'student:ice', ({ studentId, candidate } = {}) => {
            const student = store.findBySocket(socket.id);
            if (!student || student.id !== studentId || !hostSocketId) return;
            io.to(hostSocketId).emit('webrtc:ice', { studentId, candidate });
        });

        // ----- mesh relay: viewers can become sub-servers for other viewers -----

        on(socket, 'mesh:offer-relay', ({ from, to, offer } = {}, callback) => {
            const viewer = store.findBySocket(socket.id);
            if (!viewer || viewer.id !== from) return fail(callback, 'not-in-session');
            const target = store.get(to);
            if (!target) return fail(callback, 'peer-gone');
            // Forward the offer to the target viewer via the host.
            if (hostSocketId) {
                io.to(hostSocketId).emit('mesh:relay-offer', { from, to, offer });
            }
            safeCallback(callback, { ok: true });
        });

        on(socket, 'mesh:relay-answer', ({ from, to, answer } = {}, callback) => {
            const viewer = store.findBySocket(socket.id);
            if (!viewer || viewer.id !== to) return fail(callback, 'not-in-session');
            const target = store.get(from);
            if (!target) return fail(callback, 'peer-gone');
            if (hostSocketId) {
                io.to(hostSocketId).emit('mesh:relay-answer', { from, to, answer });
            }
            safeCallback(callback, { ok: true });
        });

        on(socket, 'mesh:relay-ice', ({ from, to, candidate } = {}) => {
            const viewer = store.findBySocket(socket.id);
            if (!viewer || (viewer.id !== from && viewer.id !== to)) return;
            if (hostSocketId) {
                io.to(hostSocketId).emit('mesh:relay-ice', { from, to, candidate });
            }
        });

        // Only a member of this session (or the trusted local host) may change its
        // relay tree. Otherwise any socket could attach every viewer as a child and
        // bypass the direct-viewer limit.
        function mayChangeRelay(parentId, childId) {
            if (isHost(socket)) return true;
            const caller = store.findBySocket(socket.id);
            return Boolean(caller && (caller.id === parentId || caller.id === childId));
        }

        on(socket, 'mesh:attach-child', ({ parentId, childId } = {}, callback) => {
            if (!mayChangeRelay(parentId, childId)) return fail(callback, 'not-in-session');
            if (!store.addRelayChild(parentId, childId)) {
                return fail(callback, 'relay-attach-failed');
            }
            emitState();
            safeCallback(callback, { ok: true });
        });

        on(socket, 'mesh:detach-child', ({ parentId, childId } = {}, callback) => {
            if (!mayChangeRelay(parentId, childId)) return fail(callback, 'not-in-session');
            store.removeRelayChild(parentId, childId);
            emitState();
            safeCallback(callback, { ok: true });
        });

        // ----- public broadcast: this computer's room window -----

        on(socket, 'room:owner', (payload, callback) => {
            if (!isTrustedLocal(socket, payload && payload.secret)) return fail(callback, 'host-only');
            roomOwnerSocketId = socket.id;
            socket.emit('room:state', rooms.serialize());
            safeCallback(callback, { ok: true });
        });

        on(socket, 'room:create', async (payload, callback) => {
            if (!isRoomOwner(socket)) return fail(callback, 'host-only');
            const { code: requestedCode, title, networkMode, durationMinutes, ownerName } = payload || {};
            const global = networkMode === 'global';
            const reserved = await reserveChosenCode(requestedCode);
            if (!reserved.ok) return fail(callback, reserved.error);
            endRoom('replaced');
            const code = reserved.code;
            const { endpoint, reachability, webUrl, direct, fingerprint } = await reachFor(global ? 'global' : 'local');
            const token = generateSessionCode(12);
            if (global && direct) roomRelay = await openRelay();
            const link = buildLink({
                kind: 'room', mode: global ? 'global' : 'local', code,
                endpoint: linkEndpoint(endpoint, fingerprint, global), token, webUrl, fingerprint
            });
            const room = rooms.create({
                code, title, networkMode: global ? 'global' : 'local',
                token, link, reachability, durationMinutes, ownerName
            });
            if (room.expiresAt) {
                roomTimer = setTimeout(() => endRoom('expired'), room.expiresAt - Date.now());
                roomTimer.unref?.();
            }
            socket.emit('room:state', room);
            safeCallback(callback, { ok: true, room });
        });

        // The public broadcast of a session is created from that session, not as a
        // second independent code. One typed code, one token, one owner-controlled limit.
        on(socket, 'room:create-from-session', (payload, callback) => {
            if (!isRoomOwner(socket)) return fail(callback, 'host-only');
            const session = store.session;
            if (!session || session.broadcastMode !== 'single') return fail(callback, 'no-session');
            let room = rooms.serialize();
            if (!room || room.code !== session.code) {
                endRoom('replaced');
                let endpoint = '';
                let webUrl = '';
                let fingerprint = '';
                try {
                    const parsed = new URL(session.globalUrl);
                    endpoint = parsed.searchParams.get('e') || '';
                    fingerprint = parsed.searchParams.get('f') || '';
                    webUrl = /^https?:\/\//i.test(parsed.origin) ? parsed.origin : '';
                } catch (error) { /* the session link is generated by this server */ }
                const link = buildLink({
                    kind: 'room', mode: session.networkMode,
                    endpoint, token: session.relayToken, username: session.username, webUrl, fingerprint
                });
                room = rooms.create({
                    code: session.code, title: session.title, networkMode: session.networkMode,
                    token: session.relayToken, link, reachability: session.reachability,
                    durationMinutes: session.durationMinutes,
                    ownerName: session.username || 'Host',
                    maxViewers: session.publicMaxViewers
                });
                if (room.expiresAt) {
                    roomTimer = setTimeout(() => endRoom('expired'), room.expiresAt - Date.now());
                    roomTimer.unref?.();
                }
            }
            socket.emit('room:state', room);
            if (hostSocketId) io.to(hostSocketId).emit('room:state', room);
            emitParticipants();
            safeCallback(callback, { ok: true, room });
        });

        // The main window asks for the viewer-style preview from inside its live page.
        // This is deliberately a separate, explicit action: no second capture and no
        // decoder work happens until the person asks to see it.
        on(socket, 'room:preview', ({ on } = {}) => {
            if (socket.id !== hostSocketId && !isRoomOwner(socket)) return fail(null, 'host-only');
            notifyRoomPreview(on);
        });

        on(socket, 'room:end', () => {
            if (isRoomOwner(socket)) endRoom('ended');
        });

        on(socket, 'room:kick', ({ viewerId } = {}) => {
            if (!isRoomOwner(socket)) return;
            const viewer = rooms.remove(viewerId);
            if (!viewer) return;
            const target = io.sockets.sockets.get(viewer.socketId);
            if (target) {
                target.emit('room:ended', { reason: 'removed' });
                target.leave('room');
            }
            if (roomOwnerSocketId) io.to(roomOwnerSocketId).emit('room:viewer-left', { viewerId });
            emitParticipants();
        });

        // ----- public broadcast: a viewer -----

        on(socket, 'room:join', ({ code, token, name, protocolVersion } = {}, callback) => {
            const attempt = guardedJoin(socket, callback, () => {
                if (!isCompatible(protocolVersion, PROTOCOL_VERSION)) return { ok: false, error: 'incompatible' };
                const joined = rooms.join({ code, token, name, socketId: socket.id });
                return joined.ok ? { ok: true, result: joined } : { ok: false, error: joined.error };
            });
            if (!attempt || attempt.ok === undefined) return;
            if (!attempt.ok) return fail(callback, attempt.error);
            const result = attempt.result;
            socket.join('room');
            const room = rooms.serialize();
            safeCallback(callback, {
                ok: true,
                viewerId: result.viewer.id,
                room: {
                    code: room.code,
                    title: room.title,
                    networkMode: room.networkMode,
                    participants: room.participants,
                    comments: room.comments
                },
                iceServers: room.networkMode === 'global' ? iceFor(roomRelay) : []
            });
            if (roomOwnerSocketId) {
                io.to(roomOwnerSocketId).emit('room:viewer-joined', {
                    viewerId: result.viewer.id, name: result.viewer.name
                });
            }
            emitParticipants();
        });

        on(socket, 'room:leave', () => {
            const viewer = rooms.leaveBySocket(socket.id);
            if (!viewer) return;
            socket.leave('room');
            if (roomOwnerSocketId) io.to(roomOwnerSocketId).emit('room:viewer-left', { viewerId: viewer.id });
            emitParticipants();
        });

        on(socket, 'room:comment', ({ text } = {}, callback) => {
            const senderId = isRoomOwner(socket) ? OWNER_ID : (rooms.viewerBySocket(socket.id) || {}).id;
            if (!senderId) return fail(callback, 'not-in-room');
            const result = rooms.addComment(senderId, text);
            if (!result.ok) return fail(callback, result.error);
            emitRoom('room:comment', result.comment);
            safeCallback(callback, { ok: true, comment: result.comment });
        });

        // Viewers that have no direct WebRTC path receive the owner's encoded screen and a
        // per-viewer voice mix over this WebSocket, and send their microphone the same way.
        on(socket, 'room:transport', ({ mode } = {}) => {
            const viewer = rooms.viewerBySocket(socket.id);
            if (!viewer) return;
            viewer.transport = mode === 'ws' ? 'ws' : 'rtc';
            if (viewer.transport === 'ws') socket.join('room-ws');
            else socket.leave('room-ws');
            if (roomOwnerSocketId) io.to(roomOwnerSocketId).emit('room:viewer-transport', { viewerId: viewer.id, mode: viewer.transport });
        });

        on(socket, 'room:video', (meta, data) => {
            if (!isRoomOwner(socket) || !isMediaChunk(meta, data) || !allowTraffic(socket.id, data.byteLength)) return;
            for (const viewer of rooms.viewers()) {
                if (viewer.transport !== 'ws') continue;
                const target = io.sockets.sockets.get(viewer.socketId);
                if (!target) continue;
                // Per-viewer congestion control: a viewer whose connection is backed up
                // skips frames until the next key frame instead of falling further behind.
                const backlog = target.conn && target.conn.writeBuffer ? target.conn.writeBuffer.length : 0;
                if (meta.type !== 'key' && (viewer.needsKey || backlog > 30)) {
                    viewer.needsKey = true;
                    continue;
                }
                viewer.needsKey = false;
                target.emit('room:video', { type: meta.type, ts: meta.ts, codec: meta.codec }, data);
            }
            // The session owner watches the same broadcast inline only while the
            // viewer-style preview is open on the main page.
            if (hostPreviewOn && hostSocketId && rooms.room && store.session &&
                store.session.code === rooms.room.code && store.session.broadcastMode === 'single') {
                io.to(hostSocketId).emit('room:video', { type: meta.type, ts: meta.ts, codec: meta.codec }, data);
            }
        });

        on(socket, 'room:keyframe', () => {
            if (!allowTraffic(socket.id, 0, 1)) return;
            const viewer = rooms.viewerBySocket(socket.id);
            if (viewer && roomOwnerSocketId) io.to(roomOwnerSocketId).emit('room:keyframe-request', { viewerId: viewer.id });
            else if (socket.id === hostSocketId && rooms.room && store.session && store.session.code === rooms.room.code) {
                if (roomOwnerSocketId) io.to(roomOwnerSocketId).emit('room:keyframe-request', { viewerId: OWNER_ID });
            }
        });

        on(socket, 'room:audio', (meta, data) => {
            const viewer = rooms.viewerBySocket(socket.id);
            if (!viewer || !roomOwnerSocketId || !isMediaChunk(meta, data) || !allowTraffic(socket.id, data.byteLength, 0, 'audio')) return;
            io.to(roomOwnerSocketId).emit('room:audio', { from: viewer.id, ts: meta.ts, sr: meta.sr, ch: meta.ch }, data);
        });

        on(socket, 'room:audio-to', (meta, data) => {
            if (!isRoomOwner(socket) || !meta || !isMediaChunk(meta, data) || !allowTraffic(socket.id, data.byteLength, 0, 'audio')) return;
            // OWNER_ID means the main window's viewer-style preview, not a second capture.
            const targetSocketId = meta.to === OWNER_ID
                ? (hostPreviewOn ? hostSocketId : null)
                : (rooms.get(meta.to) || {}).socketId;
            if (targetSocketId) {
                io.to(targetSocketId).emit('room:audio', { from: OWNER_ID, ts: meta.ts, sr: meta.sr, ch: meta.ch }, data);
            }
        });

        on(socket, 'room:mic', ({ on } = {}) => {
            const senderId = isRoomOwner(socket) ? OWNER_ID : (rooms.viewerBySocket(socket.id) || {}).id;
            if (!senderId || !rooms.setMic(senderId, on)) return;
            emitParticipants();
        });

        // WebRTC signaling: the owner talks to one viewer at a time; a viewer only to the owner.
        on(socket, 'room:signal', ({ to, data } = {}) => {
            if (!allowTraffic(socket.id, 0, 1)) return;
            try { if (JSON.stringify(data || {}).length > 4096) return; } catch { return; }
            if (isRoomOwner(socket)) {
                const viewer = rooms.get(to);
                if (viewer) io.to(viewer.socketId).emit('room:signal', { from: OWNER_ID, data });
                return;
            }
            const viewer = rooms.viewerBySocket(socket.id);
            if (viewer && roomOwnerSocketId) {
                io.to(roomOwnerSocketId).emit('room:signal', { from: viewer.id, data });
            }
        });

        on(socket, 'disconnect', () => {
            trafficLimiter.forget(socket.id);
            if (socket.id === hostSocketId) {
                hostSocketId = null;
                // A session whose host is gone cannot be joined or managed: end it
                // instead of leaving a live code/token with nobody watching it.
                if (store.session) endSession('host-left', 'انقطع اتصال المضيف؛ انتهت الجلسة.');
            }
            if (socket.id === roomOwnerSocketId) {
                endRoom('owner-left');
                roomOwnerSocketId = null;
            }
            const viewer = rooms.leaveBySocket(socket.id);
            if (viewer) {
                if (roomOwnerSocketId) io.to(roomOwnerSocketId).emit('room:viewer-left', { viewerId: viewer.id });
                emitParticipants();
            }
            const student = store.removeBySocket(socket.id);
            if (!student) return;
            emitState();
            emitStudentEvent(student.id, 'left');
        });
    });

    function startUdpResponder() {
        return new Promise((resolve) => {
            udpSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
            udpSocket.on('message', (msg, rinfo) => {
                // A few questions per address only: the codes cannot be enumerated.
                if (msg.length > 64 || !udpLimiter.allow(rinfo.address)) return;
                const text = msg.toString();
                if (text.startsWith('LAB_SHOW_CHECK_CODE:')) {
                    const candidate = text.slice('LAB_SHOW_CHECK_CODE:'.length).trim();
                    if (isOwnProbe(rinfo)) return;
                    const current = store.serialize();
                    const room = rooms.room;
                    if ((current && current.code === candidate) || (room && room.code === candidate) ||
                        reservingCode === candidate) {
                        udpSocket.send(Buffer.from(`LAB_SHOW_CODE_TAKEN:${candidate}`), rinfo.port, rinfo.address);
                    }
                    return;
                }
                if (text.startsWith('LAB_SHOW_FIND:')) {
                    const code = text.slice('LAB_SHOW_FIND:'.length).trim();
                    const current = store.serialize();
                    if (current && current.code === code && (!current.expiresAt || Date.now() < current.expiresAt)) {
                        udpSocket.send(
                            Buffer.from(`LAB_SHOW_MATCH:${code}:${listeningPort}`),
                            rinfo.port,
                            rinfo.address
                        );
                    }
                }
            });
            udpSocket.on('error', () => { /* discovery is best-effort */ resolve(0); });
            udpSocket.bind(udpPort, '0.0.0.0', () => {
                try { resolve(udpSocket.address().port); } catch { resolve(0); }
            });
        });
    }

    // The TLS door to the same server: TLS is ended here and the clear stream is handed to
    // the HTTP server, so socket.io, the join page and every rule behave exactly as on the
    // plain port. Only this port is ever opened on the router.
    async function startTlsServer() {
        if (!tlsEnabled) return;
        try {
            const identity = await loadOrCreateIdentity({ dir: tlsDir });
            tlsFingerprint = identity.fingerprint;
            tlsServer = tls.createServer({ key: identity.key, cert: identity.cert, minVersion: 'TLSv1.2' }, (socket) => {
                httpServer.emit('connection', socket);
            });
            // A failed handshake (scanner, wrong client) must not take the server down.
            tlsServer.on('tlsClientError', () => {});
            await new Promise((resolve, reject) => {
                tlsServer.once('error', reject);
                tlsServer.listen(0, '0.0.0.0', () => {
                    tlsServer.removeListener('error', reject);
                    tlsServer.on('error', () => {});
                    resolve();
                });
            });
            tlsPort = tlsServer.address().port;
        } catch (error) {
            // Without TLS the direct path is simply not offered; the tunnel still works.
            tlsServer = null;
            tlsPort = 0;
            tlsFingerprint = '';
        }
    }

    return {
        start: () => new Promise((resolve, reject) => {
            httpServer.once('error', reject);
            httpServer.listen(port, '0.0.0.0', async () => {
                listeningPort = httpServer.address().port;
                await refreshPrimaryIPv4().catch(() => null);
                await startTlsServer();
                const udpBoundPort = await startUdpResponder();
                if (turn) {
                    const relayAddress = getLocalIPs()[0] || '127.0.0.1';
                    turnServer = createTurnServer({
                        relayAddress,
                        // Relay to this device only: never an open relay.
                        // Never relay to loopback: a session participant could otherwise
                        // inject UDP packets into this device's own services.
                        isAllowedPeer: (ip) => getLocalIPs().includes(ip)
                    });
                    try {
                        await turnServer.start();
                    } catch (error) {
                        turnServer = null;
                    }
                }
                resolve({
                    port: listeningPort, udpPort: udpBoundPort, ips: getLocalIPs(), hostSecret,
                    turnPort: turnServer ? turnServer.port : 0,
                    tlsPort, tlsFingerprint
                });
            });
        }),
        stop: () => new Promise((resolve) => {
            if (expirationTimer) clearTimeout(expirationTimer);
            expirationTimer = null;
            if (warningTimer) clearTimeout(warningTimer);
            warningTimer = null;
            if (roomTimer) clearTimeout(roomTimer);
            roomTimer = null;
            if (udpSocket) {
                try { udpSocket.close(); } catch { /* already closed */ }
                udpSocket = null;
            }
            if (turnServer) {
                turnServer.stop();
                turnServer = null;
            }
            if (tlsServer) {
                try { tlsServer.close(); } catch { /* already closed */ }
                tlsServer = null;
            }
            io.close();
            if (httpServer.listening) httpServer.close(() => resolve());
            else resolve();
        }),
        getInfo: () => ({ port: listeningPort, ips: getLocalIPs(), tlsPort, tlsFingerprint })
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
