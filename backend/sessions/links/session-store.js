// The state of one session (one link): its members, who shares, who may be controlled.
const {
    normalizeCode,
    normalizeTitle,
    normalizeDurationMinutes
} = require('./session-fields');
const { createRelayTree } = require('./session-relay-tree');

const CONTROL_RATE_LIMIT = 12;
const MAX_VIEWERS_DEFAULT = 30;
const MAX_VIEWERS_ABSOLUTE = 30;
const JOIN_ATTEMPT_LIMIT = 5; // max failed joins per minute per socket

// Pure session state: no sockets, no timers, no Electron. Every decision the
// signaling layer makes about a session goes through here so it can be tested.
//
// A session is a link made by its owner. Its members join with the link and the
// typed code; each member who shares the screen serves that broadcast from its own
// device (its feed), and the owner watches it there. maxViewers bounds the members
// (0: no fixed bound; the device's load decides).
const memberLimit = (value) => (Number(value) === 0
    ? 0 : Math.min(Math.max(Number(value) || MAX_VIEWERS_DEFAULT, 1), MAX_VIEWERS_ABSOLUTE));
const publicViewerLimit = (value) => (Number(value) === 0
    ? 0 : Math.min(Math.max(Number(value) || MAX_VIEWERS_DEFAULT, 1), 1000));

function createSessionStore({ now = Date.now } = {}) {
    let session = null;
    // Lazily bound: get() is defined below.
    const relayTree = createRelayTree({ current: () => session, get: (id) => get(id) });

    function get(studentId) {
        return session ? session.students.get(studentId) || null : null;
    }

    function findBySocket(socketId) {
        if (!session || !socketId) return null;
        for (const student of session.students.values()) {
            if (student.socketId === socketId) return student;
        }
        return null;
    }

    function serialize() {
        if (!session) return null;
        return {
            code: session.code,
            requireApproval: session.requireApproval,
            closingUntil: session.closingUntil || 0,
            title: session.title,
            networkMode: session.networkMode,
            username: session.username,
            relayToken: session.relayToken,
            globalUrl: session.globalUrl,
            reachability: session.reachability,
            // A global link is only shared when a public HTTPS address or a router
            // port exists; a LAN-only fallback is never shown as a global link.
            publicReach: session.publicReach,
            protocolVersion: session.protocolVersion,
            durationMinutes: session.durationMinutes,
            expiresAt: session.expiresAt,
            selectedStudentId: session.selectedStudentId,
            broadcasterId: session.broadcasterId,
            maxViewers: session.maxViewers,
            // A single public broadcast and many private broadcasts are two views of
            // the same session: the same code, token and owner decide both.
            broadcastMode: session.broadcastMode,
            publicMaxViewers: session.publicMaxViewers,
            students: Array.from(session.students.values(), (student) => ({
                id: student.id,
                title: student.title,
                role: student.role,
                isSharing: student.isSharing,
                isPaused: student.isPaused,
                controlEnabled: student.controlEnabled,
                socketId: student.socketId,
                parentId: student.parentId,
                children: Array.from(student.children || [])
            }))
        };
    }

    function isExpired() {
        return Boolean(session && session.expiresAt && now() >= session.expiresAt);
    }

    function create({
        code, title, durationMinutes, networkMode, username, relayToken, globalUrl, protocolVersion, reachability = 'lan',
        publicReach = false, maxViewers = MAX_VIEWERS_DEFAULT, broadcastMode = 'many', publicMaxViewers = 0,
        requireApproval = false
    }) {
        const duration = normalizeDurationMinutes(durationMinutes);
        // 0 means no fixed limit: only this device's own load decides (backend/security/device-load.js).
        const viewersLimit = memberLimit(maxViewers);
        // 0 means no limit for the single public broadcast; private members still
        // use the bounded direct-viewer count above.
        const publicLimit = publicViewerLimit(publicMaxViewers);
        session = {
            code: normalizeCode(code),
            // The owner accepts or refuses each person who joins (joining "by request").
            requireApproval: requireApproval === true,
            title: normalizeTitle(title, 'جلسة البث'),
            networkMode: networkMode === 'global' ? 'global' : 'local',
            username: typeof username === 'string' ? username.trim() : '',
            relayToken: typeof relayToken === 'string' ? relayToken : '',
            globalUrl: typeof globalUrl === 'string' ? globalUrl : '',
            reachability,
            publicReach: Boolean(publicReach),
            protocolVersion: protocolVersion || null,
            durationMinutes: duration,
            expiresAt: duration ? now() + duration * 60 * 1000 : null,
            broadcasterId: null,
            maxViewers: viewersLimit,
            broadcastMode: broadcastMode === 'single' ? 'single' : 'many',
            publicMaxViewers: publicLimit,
            students: new Map(),
            nextNumber: 1,
            selectedStudentId: null
        };
        return serialize();
    }

    function clear() {
        session = null;
    }

    // The broadcast was stopped: the link takes nobody new and ends at `until` (0 clears it).
    function setClosing(until) {
        if (!session) return false;
        session.closingUntil = Number(until) || 0;
        return true;
    }

    // "Ask me first" switched while the link is live.
    function setRequireApproval(enabled) {
        if (!session) return false;
        session.requireApproval = enabled === true;
        return true;
    }

    // join: the device joining with the session link becomes the presenter when no
    // presenter exists yet; everyone after that is a viewer. The role is decided
    // here, never taken from the client, so nobody can claim the broadcast slot.
    function join({ code, title, socketId = null }) {
        if (!session || isExpired()) return { ok: false, reason: 'no-session' };
        if (normalizeCode(code) !== session.code) return { ok: false, reason: 'bad-code' };

        const existing = findBySocket(socketId);
        if (existing) return { ok: true, student: existing };

        // Everyone joins as a viewer. The presenter is promoted only when they
        // actually start sharing, so an early viewer cannot block the real source.
        const role = 'viewer';
        {
            const directViewers = Array.from(session.students.values()).filter(
                (s) => s.role === 'viewer' && !s.parentId
            ).length;
            if (session.maxViewers && directViewers >= session.maxViewers) {
                return { ok: false, reason: 'session-full', maxViewers: session.maxViewers };
            }
        }

        // Track join attempts per socket for potential rate limiting.
        // The counter is incremented by the server handlers; here we just ensure
        // the map structure exists so the server can record attempts.
        const now = Date.now();
        let attempts = session.joinAttempts || new Map();
        let socketAttempts = attempts.get(socketId);
        if (!socketAttempts) {
            socketAttempts = { count: 0, first: now };
            attempts.set(socketId, socketAttempts);
        }
        session.joinAttempts = attempts;

        const id = String(session.nextNumber++).padStart(3, '0');
        const student = {
            id,
            socketId,
            title: normalizeTitle(title, `المشاهد ${id}`),
            role,
            isSharing: false,
            isPaused: false,
            controlEnabled: false,
            parentId: null,
            children: new Set(),
            // The address of this member's own broadcast server (see setFeed).
            feed: null,
            rateStart: 0,
            rateCount: 0
        };
        session.students.set(id, student);

        return { ok: true, student };
    }

    function setBroadcaster(id) {
        if (!session) return false;
        const student = get(id);
        if (!student) return false;
        session.broadcasterId = id;
        student.isSharing = true;
        student.role = 'broadcaster';
        return true;
    }

    function updateTitle(studentId, title) {
        const student = get(studentId);
        if (!student) return false;
        student.title = normalizeTitle(title, `المشاهد ${student.id}`);
        return true;
    }

    function markSharing(studentId, isSharing) {
        const student = get(studentId);
        if (!student) return false;
        student.isSharing = Boolean(isSharing);
        if (!isSharing) {
            student.isPaused = false;
            student.controlEnabled = false;
            student.feed = null;
            if (session.selectedStudentId === studentId) session.selectedStudentId = null;
        }
        return true;
    }

    // A member who shares the screen serves that broadcast from its own device. Its
    // feed is the link and key of that device's broadcast; only the session's owner
    // receives it, and connects there to watch.
    function setFeed(studentId, feed) {
        const student = get(studentId);
        if (!student) return false;
        student.feed = feed && typeof feed.link === 'string' && typeof feed.key === 'string'
            ? { link: feed.link, key: feed.key } : null;
        return true;
    }

    function feeds() {
        if (!session) return [];
        return Array.from(session.students.values())
            .filter((student) => student.feed)
            .map((student) => ({ studentId: student.id, link: student.feed.link, key: student.feed.key }));
    }

    function markPaused(studentId, isPaused) {
        const student = get(studentId);
        if (!student || !student.isSharing) return false;
        student.isPaused = Boolean(isPaused);
        if (isPaused) student.controlEnabled = false;
        return true;
    }

    function setControl(studentId, enabled) {
        const student = get(studentId);
        if (!student) return false;
        if (enabled && (!student.isSharing || student.isPaused)) return false;
        student.controlEnabled = Boolean(enabled);
        return true;
    }

    function select(studentId) {
        if (!session) return { ok: false, reason: 'no-session' };
        const student = get(studentId);
        if (!student || !student.isSharing || student.isPaused) {
            return { ok: false, reason: 'student-not-broadcasting' };
        }
        const previousStudentId = session.selectedStudentId;
        session.selectedStudentId = studentId;
        return { ok: true, previousStudentId };
    }

    function clearSelection() {
        if (!session) return null;
        const previousStudentId = session.selectedStudentId;
        session.selectedStudentId = null;
        return previousStudentId;
    }

    function canSendKey(studentId) {
        const student = get(studentId);
        if (
            !session ||
            !student ||
            session.selectedStudentId !== studentId ||
            !student.isSharing ||
            student.isPaused ||
            !student.controlEnabled
        ) return false;

        const current = now();
        if (current - student.rateStart >= 1000) {
            student.rateStart = current;
            student.rateCount = 0;
        }
        if (student.rateCount >= CONTROL_RATE_LIMIT) return false;
        student.rateCount += 1;
        return true;
    }

    function removeBySocket(socketId) {
        const student = findBySocket(socketId);
        if (!student || !session) return null;

        // Its relay children (if any) move to the presenter (see session-relay-tree.js).
        relayTree.detachAll(student);

        session.students.delete(student.id);
        if (session.selectedStudentId === student.id) session.selectedStudentId = null;
        if (session.broadcasterId === student.id) session.broadcasterId = null;
        return student;
    }

    function countDirectViewers() {
        if (!session) return 0;
        return Array.from(session.students.values()).filter(
            (s) => s.role === 'viewer' && !s.parentId
        ).length;
    }

    return {
        setClosing,
        setRequireApproval,
        create,
        clear,
        isExpired,
        isGlobal: () => Boolean(session && session.networkMode === 'global'),
        join,
        setBroadcaster,
        get,
        findBySocket,
        updateTitle,
        markSharing,
        setFeed,
        feeds,
        markPaused,
        setControl,
        select,
        clearSelection,
        canSendKey,
        removeBySocket,
        addRelayChild: relayTree.addChild,
        removeRelayChild: relayTree.removeChild,
        getRelayTree: relayTree.tree,
        serialize,
        countDirectViewers,
        countRelays: relayTree.countRelays,
        get session() { return session; }
    };
}

module.exports = { createSessionStore, CONTROL_RATE_LIMIT, MAX_VIEWERS_DEFAULT, MAX_VIEWERS_ABSOLUTE };