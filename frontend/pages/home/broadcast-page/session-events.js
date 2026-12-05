// What the session's server tells this window, bound once per connection: the members
// and who shares, a member's broadcast address (feed) and its end, the session ending,
// the single broadcast's picture for the owner's own preview, voices, and key control.
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el, state } = H;

    function sessionOver(key) {
        H.setStatus(el.broadcastPill, key, 'err');
        H.stopIncoming();
        H.stopMyBroadcast();
        H.stopRoomReceiver();
        if (state.selfPreviewOpen) H.closeSelfPreview();
        H.stopSessionAudio();
        H.syncFloatingMic();
    }

    function onSessionState(session) {
        state.sessionState = session;
        H.renderLivePage();
        if (!session) return;
        state.sessionBroadcasterId = session.broadcasterId || null;
        const viewers = session.students ? session.students.filter((student) => !student.parentId).length : 0;
        H.setText(el.viewerCount, 'mesh.viewers', { n: viewers });
        H.setText(el.viewerCountDisplay, 'mesh.viewers', { n: viewers });
    }

    // The public broadcast's picture reaches this window only for the owner's own preview.
    function onRoomVideo(meta, data) {
        if (state.selfPreviewOpen && state.selfPreviewReceiver) return state.selfPreviewReceiver.push(meta, data);
        if (H.RoomInline && H.RoomInline.active) return;
        if (!state.roomReceiver) {
            if (!H.WsMedia || !H.WsMedia.createVideoReceiver) return;
            state.roomReceiver = H.WsMedia.createVideoReceiver({
                onNeedKeyframe: () => { if (state.socket && state.socket.connected) state.socket.emit('room:keyframe'); }
            });
            state.selectedBroadcastId = 'room';
            H.setText(el.drawerVideoTitle, 'mesh.drawerLive');
        }
        if (state.selectedBroadcastId === 'room') el.drawerVideo.srcObject = state.roomReceiver.stream;
        state.roomReceiver.push(meta, data);
        H.renderLivePage();
    }

    H.bindSessionEvents = () => {
        const socket = state.socket;
        if (!socket || state.boundSockets.has(socket)) return;
        state.boundSockets.add(socket);

        socket.on('session:state', onSessionState);
        socket.on('session:state', (session) => {
            if (!session && state.myRole === 'host' && state.myLink && state.linkClosing) H.endCreatedLink(false);
        });
        // "Ask me first": each request is shown in the side notice above every window (never
        // in the broadcast); the owner's answer comes back through the app.
        socket.on('join:request', (request) => { if (H.api.showJoinRequest) H.api.showJoinRequest(request); });
        socket.on('join:request-gone', ({ requestId } = {}) => { if (H.api.removeJoinRequest) H.api.removeJoinRequest(requestId); });
        socket.on('session:ended', () => sessionOver('recv.ended'));
        socket.on('session:expired', () => sessionOver('recv.expired'));
        socket.on('session:full', () => H.setStatus(el.broadcastPill, 'err.session-full', 'err'));

        // A member serves its own screen: connect there to watch it.
        socket.on('session:feed', (feed) => H.watchFeed(feed));
        socket.on('session:feed-ended', ({ studentId } = {}) => H.stopFeed(studentId));

        socket.on('room:state', (room) => {
            state.roomActive = Boolean(room);
            if (!room) {
                state.roomParticipants = [];
                state.roomComments = [];
                if (state.selfPreviewOpen) H.closeSelfPreview();
                H.stopRoomReceiver();
                H.syncFloatingMic();
            } else {
                state.roomComments = Array.isArray(room.comments) ? room.comments.slice() : state.roomComments;
                H.renderRoomComments();
            }
            H.renderLivePage();
        });
        socket.on('room:participants', (participants) => {
            state.roomParticipants = Array.isArray(participants) ? participants : [];
            H.renderLivePage();
        });
        socket.on('room:comment', (comment) => H.appendRoomComment(comment));
        socket.on('room:video', onRoomVideo);
        socket.on('room:audio', (meta, data) => H.playPreviewAudio(meta, data));
        socket.on('room:ended', () => {
            state.roomActive = false;
            state.roomParticipants = [];
            if (state.selfPreviewOpen) H.closeSelfPreview();
            H.stopRoomReceiver();
            H.syncFloatingMic();
            H.renderLivePage();
        });

        socket.on('session:audio', (meta, data) => H.playSessionAudio(meta, data));

        socket.on('control:permission', ({ enabled } = {}) => {
            state.controlAllowed = Boolean(enabled);
            if (state.myRole === 'host') {
                el.keyPad.hidden = !state.controlAllowed;
                H.setText(el.viewerPill, state.controlAllowed ? 'keys.allowed' : 'keys.waitingApproval');
            }
            H.setText(el.btnControlToggle, state.controlAllowed ? 'control.revoke' : 'control.allow');
        });
    };
    // The owner's answer in the side notice goes to this device's own server.
    if (H.api && H.api.onJoinDecision) {
        H.api.onJoinDecision(({ requestId, accept } = {}) => {
            if (state.socket && state.socket.connected) state.socket.emit('host:join-decide', { requestId, accept: accept === true });
        });
    }
}());
