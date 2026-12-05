// The life of a session (one link) on this device: telling the main window and the
// members what changed, the expiry timers, and ending it cleanly (its public broadcast,
// relay, router port and tunnel go with it).
const { MESSAGES } = require('../../server/messages/errors');
const { safeCallback } = require('../../server/messages/socket-helpers');
const { generateSessionCode } = require('./session-fields');

function installSessionLifecycle(node, { closePublicPathsIfUnused }) {
    const { io, store } = node;

    node.emitState = () => {
        if (node.hostSocketId) io.to(node.hostSocketId).emit('session:state', store.serialize());
    };

    node.sendToStudent = (studentId, event, payload) => {
        const student = store.get(studentId);
        if (student && student.socketId) io.to(student.socketId).emit(event, payload);
    };

    node.emitStudentEvent = (studentId, type) => {
        if (node.hostSocketId) io.to(node.hostSocketId).emit('student:event', { studentId, type });
    };

    // The main window learns where a member's own broadcast is served (or that it ended).
    node.emitFeed = (studentId) => {
        if (!node.hostSocketId) return;
        const feed = store.feeds().find((item) => item.studentId === studentId);
        io.to(node.hostSocketId).emit(feed ? 'session:feed' : 'session:feed-ended', feed || { studentId });
    };

    // A global link is told to the links directory for ten minutes at a time and told again
    // every five while it lives: a device that is switched off or crashes leaves no link
    // behind for longer than that. Stopping, deleting or closing the app takes it off at once.
    const LISTING_MS = 10 * 60_000;
    const RELIST_MS = 5 * 60_000;

    node.listLink = (session) => {
        if (node.listingTimer) clearInterval(node.listingTimer);
        node.listingTimer = null;
        const { directory } = node.options;
        if (!session || session.networkMode !== 'global' || !session.publicReach || !directory) return;
        const code = session.code;
        const tell = () => {
            const current = store.serialize();
            if (!current || current.code !== code || current.closingUntil) return;
            directory.publish({
                link: current.globalUrl, title: current.title, kind: current.broadcastMode === 'single' ? 'room' : 'send',
                expiresAt: Math.min(current.expiresAt || Infinity, Date.now() + LISTING_MS)
            }).catch(() => {});
        };
        tell();
        node.listingTimer = setInterval(tell, RELIST_MS);
        node.listingTimer.unref?.();
    };

    node.unlistLink = (session) => {
        if (node.listingTimer) clearInterval(node.listingTimer);
        node.listingTimer = null;
        const { directory } = node.options;
        if (!session || session.networkMode !== 'global' || !directory) return Promise.resolve();
        return directory.remove(session.globalUrl).catch(() => {});
    };

    node.endSession = (reason, message) => {
        node.hostPreviewOn = false;
        const current = store.serialize();
        if (!current) return;
        if (node.expirationTimer) clearTimeout(node.expirationTimer);
        node.expirationTimer = null;
        if (node.warningTimer) clearTimeout(node.warningTimer);
        node.warningTimer = null;

        for (const student of current.students) {
            node.sendToStudent(student.id, 'session:ended', { reason, message });
        }
        if (node.approvals) node.approvals.clear();
        if (node.closingTimer) clearTimeout(node.closingTimer);
        node.closingTimer = null;
        node.unlistLink(current);
        store.clear();
        // The public broadcast is the same session viewed another way: ending one
        // ends the other, so no stale broadcast survives its code.
        if (node.rooms.room && node.rooms.room.code === current.code) node.endRoom('session-ended');
        // A global session may have opened the router port and the tunnel; neither may outlive it.
        closePublicPathsIfUnused();

        if (node.hostSocketId) {
            io.to(node.hostSocketId).emit('session:state', null);
            io.to(node.hostSocketId).emit('session:ended', { reason, message });
            if (reason === 'expired') io.to(node.hostSocketId).emit('session:expired');
        }
    };

    // The session ends by itself when its time is over; five minutes before, everyone is told.
    node.scheduleSessionTimers = (session) => {
        if (!session.expiresAt) return;
        node.expirationTimer = setTimeout(() => {
            node.endSession('expired', 'انتهت مدة صلاحية الرمز.');
        }, session.expiresAt - Date.now());
        node.expirationTimer.unref?.();
        const warningDelay = session.expiresAt - Date.now() - 5 * 60 * 1000;
        if (warningDelay <= 0) return;
        node.warningTimer = setTimeout(() => {
            if (node.hostSocketId) io.to(node.hostSocketId).emit('session:expiring', { expiresAt: session.expiresAt });
            for (const student of store.serialize()?.students || []) {
                node.sendToStudent(student.id, 'session:expiring', { expiresAt: session.expiresAt });
            }
        }, warningDelay);
        node.warningTimer.unref?.();
    };

    // Stops a link that is still being made. The router/tunnel work cannot be unstarted,
    // but no session or broadcast may appear after the stop, and its waiting answer is sent now.
    node.cancelActiveCreate = () => {
        const active = node.activeCreate;
        if (!active) return;
        active.cancelled = true;
        if (node.activeCreate === active) node.activeCreate = null;
        node.endSession('deleted', MESSAGES['create-cancelled']);
        // endSession does nothing before the session exists; still clear the window's state.
        if (node.hostSocketId) io.to(node.hostSocketId).emit('session:state', null);
        safeCallback(active.callback, {
            ok: false, error: 'create-cancelled', message: MESSAGES['create-cancelled']
        });
    };

    // A link is made without naming a key: whoever joins sends a key, and it must be one of
    // the keys made on this device (Settings > API keys). The link's internal name is only
    // an identifier, never typed and never a password.
    node.reserveLink = async () => ({ ok: true, code: generateSessionCode(12) });
}

module.exports = { installSessionLifecycle };
