// Joining a session (a "send" link): connect to the link owner's server, sign in with the
// link's token and the typed code, then share this screen. This device serves its own
// screen (see broadcast-page/my-broadcast.js); the owner's server only learns where.
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el, state } = H;

    function connect(url) {
        return new Promise((resolve) => {
            if (state.socket) { try { state.socket.disconnect(); } catch { /* closed */ } }
            const socket = io(url, { timeout: 8000, reconnection: false, forceNew: true });
            state.socket = socket;
            let settled = false;
            const finish = (ok) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (!ok) {
                    try { socket.disconnect(); } catch { /* closed */ }
                    if (state.socket === socket) state.socket = null;
                }
                resolve(ok);
            };
            const timer = setTimeout(() => finish(false), 8000);
            socket.once('connect', () => finish(true));
            socket.once('connect_error', () => finish(false));
        });
    }

    function signIn(parsed, code, name) {
        return new Promise((resolve, reject) => {
            state.socket.timeout(10000).emit('student:join', {
                code,
                title: name,
                // The link's name is part of a global session's credential: sent exactly.
                username: parsed.username || '',
                token: parsed.token,
                protocolVersion: H.protocolVersion()
            }, (error, response) => {
                if (error || !response || !response.ok) {
                    H.setStatus(el.meshJoinStatus, H.errorKey(response, 'mesh.joinFailed'), 'err', { n: response && response.limit });
                    try { state.socket.disconnect(); } catch { /* closed */ }
                    state.socket = null;
                    const failure = new Error((response && response.error) || 'join failed');
                    failure.refused = Boolean(response && response.error);
                    return reject(failure);
                }
                resolve(response);
            });
        });
    }

    H.joinSession = async (url, parsed, code, name) => {
        if (!(await connect(url)) || !state.socket) throw new Error('connect failed');
        state.sessionCode = code;
        state.networkMode = parsed.mode;
        const response = await signIn(parsed, code, name);
        state.myStudentId = response.studentId;
        state.myRole = response.role || 'viewer';
        state.sessionBroadcasterId = response.broadcasterId || null;
        state.sessionCode = code;
        H.syncFloatingMic();
        H.showPane('broadcast');
        H.setupBroadcastUI();
        H.setStatus(el.meshJoinStatus, 'mesh.linkCreated', 'ok');
        // The button is ready again for the next link (it stayed disabled after a join before).
        el.meshJoinBtn.disabled = false;
        H.setText(el.meshJoinBtn, 'mesh.join');
        // Several screens to one: every member shares at once, with no separate start button.
        H.startMyBroadcast({ title: name, networkMode: parsed.mode });
    };
}());
