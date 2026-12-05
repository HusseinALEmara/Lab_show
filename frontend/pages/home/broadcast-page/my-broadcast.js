// A member's own broadcast: this device captures its screen and serves it from its own
// server (local address, or its own encrypted direct port and tunnel on the internet).
// The link owner's server is only told where it is (student:feed); the owner then
// connects here to watch. Nothing of this screen passes through the owner's server.
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el, state } = H;
    let feed = null; // the broadcast owner serving this screen


    // The owner is told where this broadcast is and which key (of this device) opens it.
    function tellOwner(room, key) {
        if (!state.socket || !state.socket.connected) return;
        state.socket.timeout(10000).emit('student:feed', { link: room.link, key }, (error, reply) => {
            if (error || !reply || !reply.ok) H.setStatus(el.broadcastPill, H.errorKey(reply, 'err.bad-feed'), 'err');
            else H.setText(el.broadcastPill, 'mesh.broadcasting');
        });
    }

    H.startMyBroadcast = async ({ title, networkMode }) => {
        if (feed || !state.socket || !state.socket.connected || state.myRole === 'host') return;
        const hostInfo = await H.api.getHostInfo();
        if (!hostInfo) return H.setStatus(el.broadcastPill, 'send.captureFailed', 'err');
        // This device's own key opens its broadcast; only the link owner is told it.
        const mine = H.api.myKeys ? await H.api.myKeys() : [];
        const key = mine && mine[0] ? mine[0].publicText : '';
        if (!key) return H.setStatus(el.broadcastPill, 'err.no-key', 'err');
        feed = window.LabShowBroadcastOwner.create();
        const started = await feed.start({
            hostInfo,
            open: {
                own: {
                    key, title, networkMode, ownerName: title, durationMinutes: 480,
                    // Only the link owner watches this broadcast.
                    maxViewers: 1
                }
            },
            onLive: (stream) => {
                el.selfVideo.srcObject = stream;
                if (stream) {
                    el.selfLabel.textContent = H.t('mesh.broadcaster');
                    // The owner's server learns that this member shares before it learns where.
                    if (!state.isBroadcasting && state.socket && state.socket.connected) state.socket.emit('student:start');
                    state.isBroadcasting = true;
                    el.btnStopBroadcast.hidden = false;
                    H.setText(el.broadcastPill, networkMode === 'global' ? 'mesh.creatingTunnel' : 'mesh.creating');
                }
            },
            onStatus: (key, type) => { if (type === 'err') H.setStatus(el.broadcastPill, key, 'err'); },
            onCreated: (room) => tellOwner(room, key),
            onCreateFailed: (reply) => {
                H.stopMyBroadcast();
                H.setStatus(el.broadcastPill, H.errorKey(reply, 'room.joinFailed'), 'err');
            },
            onEnded: () => { if (state.isBroadcasting) H.stopMyBroadcast(); }
        });
        if (!started) {
            feed = null;
            H.setStatus(el.broadcastPill, 'send.captureFailed', 'err');
        }
    };

    // The picture this device is sharing now (for the live page), or null.
    H.myBroadcastStream = () => (feed ? feed.stream : null);
    H.holdMyBroadcastAudio = (held) => { if (feed && feed.holdAudio) feed.holdAudio(held); };

    // Stops sharing: the broadcast on this device ends and the owner is told.
    H.stopMyBroadcast = () => {
        const wasBroadcasting = state.isBroadcasting;
        state.isBroadcasting = false;
        if (state.controlAllowed && state.socket && state.socket.connected) {
            state.socket.emit('student:permission', { enabled: false }, () => {});
            state.controlAllowed = false;
            el.keyPad.hidden = true;
            H.setText(el.btnControlToggle, 'control.allow');
        }
        const current = feed;
        feed = null;
        if (current) current.end();
        el.selfVideo.srcObject = null;
        el.btnStopBroadcast.hidden = true;
        H.setText(el.broadcastPill, 'mesh.paused');
        if (wasBroadcasting && state.socket && state.socket.connected) state.socket.emit('student:stop');
    };
}());
