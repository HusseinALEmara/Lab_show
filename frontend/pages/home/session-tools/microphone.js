// The floating microphone button and the voices of a session. The microphone is
// independent of who shares a screen: it starts off, opens only on the button, and
// muting it never stops hearing everybody else. In a single broadcast the voice goes
// through that broadcast; in a session it goes through the session's server.
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el, state } = H;

    H.ensureAudioContext = () => {
        if (!state.sessionAudioCtx) {
            state.sessionAudioCtx = new AudioContext();
            state.sessionAudioCtx.resume().catch(() => {});
        }
        return state.sessionAudioCtx;
    };

    function receiverFor(id) {
        let entry = state.sessionAudioReceivers.get(id);
        if (!entry) {
            if (!H.WsMedia || !H.WsMedia.createAudioReceiver) return null;
            const ctx = H.ensureAudioContext();
            const receiver = H.WsMedia.createAudioReceiver({ ctx });
            receiver.output.connect(ctx.destination);
            entry = { receiver };
            state.sessionAudioReceivers.set(id, entry);
        }
        return entry;
    }

    // Another member's (or the owner's) voice in a session.
    H.playSessionAudio = (meta, data) => {
        const from = meta && meta.from;
        if (!from || from === state.myStudentId) return;
        const entry = receiverFor(from);
        if (entry) entry.receiver.push(meta, data);
    };

    // The voice mix of the owner's own preview of its single broadcast.
    H.playPreviewAudio = (meta, data) => {
        if (!state.selfPreviewOpen || !state.sessionAudioCtx) return;
        const entry = receiverFor('owner');
        if (entry) entry.receiver.push(meta, data);
    };

    function sessionIsActive() {
        if (H.RoomInline && H.RoomInline.active) return true;
        return Boolean(state.sessionCode && state.socket && state.socket.connected && (state.myRole || state.roomActive || state.isBroadcasting));
    }

    H.sessionIsActive = sessionIsActive;

    H.syncFloatingMic = () => {
        // Called on every start and end of a link, a join or a broadcast: the live tab follows.
        if (H.syncLiveTab) H.syncLiveTab();
        if (!el.btnFloatingMic) return;
        el.btnFloatingMic.hidden = !sessionIsActive();
        const on = Boolean(H.RoomInline && H.RoomInline.active && H.RoomInline.micOn) || state.sessionMicOn;
        el.btnFloatingMic.setAttribute('aria-pressed', String(on));
        el.btnFloatingMic.classList.toggle('active', on);
        const label = H.t(on ? 'room.micOff' : 'room.micOn');
        el.btnFloatingMic.title = label;
        el.btnFloatingMic.setAttribute('aria-label', label);
        // The floating toolbar shows the same microphone.
        if (H.api && H.api.setMicState) H.api.setMicState({ available: sessionIsActive(), on, lang: H.I18n.lang });
    };

    function stopSessionMic() {
        if (state.sessionMicSender) {
            state.sessionMicSender.stop();
            state.sessionMicSender = null;
        }
        if (state.sessionMicStream) {
            state.sessionMicStream.getTracks().forEach((track) => track.stop());
            state.sessionMicStream = null;
        }
        state.sessionMicOn = false;
    }

    H.stopSessionAudio = () => {
        stopSessionMic();
        for (const entry of state.sessionAudioReceivers.values()) entry.receiver.stop();
        state.sessionAudioReceivers.clear();
        if (state.sessionAudioCtx && state.sessionAudioCtx.state !== 'closed') state.sessionAudioCtx.close().catch(() => {});
        state.sessionAudioCtx = null;
    };

    async function toggleSessionMic() {
        if (state.sessionMicOn) {
            stopSessionMic();
            return H.syncFloatingMic();
        }
        if (!H.WsMedia || !H.WsMedia.createAudioSender || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            return H.setStatus(el.liveOwnerStatus, 'room.micDenied', 'err');
        }
        try {
            state.sessionMicStream = await window.LabShowBroadcastShared.openMicStream();
            H.ensureAudioContext();
            // The link's owner is not a member, but its voice still reaches every member.
            const audioEvent = state.myRole === 'host' ? 'host:audio' : 'student:audio';
            const socket = state.socket;
            state.sessionMicSender = H.WsMedia.createAudioSender({
                track: state.sessionMicStream.getAudioTracks()[0],
                send: (meta, data) => { if (socket && socket.connected && !state.audioHeld) socket.emit(audioEvent, meta, data); },
                isBacklogged: H.WsMedia.backlogOf(socket, 40)
            });
            state.sessionMicOn = true;
            H.setStatus(el.liveOwnerStatus, 'room.micOn', 'ok');
        } catch (error) {
            console.error('session mic', error);
            H.stopSessionAudio();
            H.setStatus(el.liveOwnerStatus, 'room.micDenied', 'err');
        }
        H.syncFloatingMic();
    }

    async function toggleFloatingMic() {
        if (H.RoomInline && H.RoomInline.active) await H.RoomInline.setMic(!H.RoomInline.micOn);
        else await toggleSessionMic();
        H.syncFloatingMic();
    }

    H.bindSessionTools = () => {
        el.btnFloatingMic.addEventListener('click', toggleFloatingMic);
        // The toolbar's pause holds every voice this device sends, without closing the microphone.
        window.addEventListener('labshow:hold-audio', (event) => {
            const held = Boolean(event.detail && event.detail.held);
            state.audioHeld = held;
            if (H.RoomInline) H.RoomInline.holdAudio(held);
            if (H.holdMyBroadcastAudio) H.holdMyBroadcastAudio(held);
        });
        if (H.api && H.api.onToolbarAction) {
            H.api.onToolbarAction((action) => { if (action === 'mic' && sessionIsActive()) toggleFloatingMic(); });
        }
    };
}());
