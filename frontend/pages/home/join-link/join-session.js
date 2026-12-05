// Joining a session (a "send" link): connect to the link owner's server, sign in with the
// link's token and a request sealed to the typed key, then share this screen. This device serves its own
// screen (see broadcast-page/my-broadcast.js); the owner's server only learns where.
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el, state } = H;

    // Connects to whichever of the link's addresses answers first (all are tried at once).
    async function connect(urls) {
        if (state.socket) { try { state.socket.disconnect(); } catch { /* closed */ } }
        state.socket = await window.LabShowBroadcastShared.connectFirst(urls);
        return Boolean(state.socket);
    }

    // The request is sealed to the typed key by the app; with "ask me first" the owner
    // answers within two minutes, so the wait is long and its state is shown.
    async function signIn(parsed, key, name) {
        const sealed = await window.LabShowBroadcastShared.sealJoin(key, parsed.token);
        if (!sealed.ok) {
            H.setStatus(el.meshJoinStatus, 'err.bad-key-format', 'err');
            throw Object.assign(new Error('bad-key-format'), { refused: true });
        }
        state.socket.once('join:waiting', () => H.setStatus(el.meshJoinStatus, 'mesh.waitingApproval'));
        return new Promise((resolve, reject) => {
            state.socket.timeout(130000).emit('student:join', {
                // The hash of the key the person holds (never the key), and the request sealed to
                // it: the owner's device matches the hash with its own keys and opens the request
                // with that key's private half.
                keyHash: sealed.keyHash,
                sealed: sealed.sealed,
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

    // urls: every address of the link; the first that answers is used.
    H.joinSession = async (urls, parsed, key, name) => {
        if (!(await connect(urls)) || !state.socket) throw new Error('connect failed');
        state.sessionCode = key;
        state.networkMode = parsed.mode;
        const response = await signIn(parsed, key, name);
        state.myStudentId = response.studentId;
        state.myRole = response.role || 'viewer';
        state.sessionBroadcasterId = response.broadcasterId || null;
        state.joinedTitle = response.title || '';
        state.sessionCode = key;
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
