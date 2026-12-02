// The life of a session (one link) on this device: telling the main window and the
// members what changed, the expiry timers, and ending it cleanly (its public broadcast,
// relay, router port and tunnel go with it).
const { MESSAGES } = require('../../server/messages/errors');
const { safeCallback } = require('../../server/messages/socket-helpers');
const { normalizeCode, isValidCode } = require('./session-fields');
const { probeCodeOnLan } = require('../../discovery/asking/lan-probe');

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

    // The person making the link types the code; the device never invents one. It is
    // still checked against other devices on the LAN so two live links never share it.
    node.reserveChosenCode = async (rawCode) => {
        const code = normalizeCode(rawCode);
        if (!isValidCode(code)) return { ok: false, error: 'bad-code' };
        node.reservingCode = code;
        const taken = await probeCodeOnLan(code, (port) => { node.ownProbePort = port; });
        node.ownProbePort = null;
        node.reservingCode = null;
        return taken ? { ok: false, error: 'code-taken' } : { ok: true, code };
    };
}

module.exports = { installSessionLifecycle };
