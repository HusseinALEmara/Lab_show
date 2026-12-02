// The single broadcast to everyone, as seen from the main screen: starting it from the
// created link (this device streams its screen to every viewer), ending it, and its
// owner's own preview (the processed picture viewers actually receive, decoded here).
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el, state } = H;

    function inlineSession() {
        return state.sessionState || {
            code: state.sessionCode,
            title: el.meshTitle.value.trim() || H.t('mesh.defaultTitle'),
            networkMode: state.networkMode,
            durationMinutes: Number(el.meshDuration.value),
            username: H.t('mesh.hostName')
        };
    }

    H.startInlineBroadcast = () => {
        if (!H.RoomInline || !state.hostInfo || !state.sessionCode || state.broadcastMode !== 'single') return Promise.resolve(false);
        if (H.RoomInline.active) return Promise.resolve(true);
        return H.RoomInline.startOwner({
            hostInfo: state.hostInfo,
            session: inlineSession(),
            title: el.meshTitle.value.trim() || inlineSession().title,
            ...H.inlineHandlers()
        }).then((started) => {
            if (started) {
                state.roomActive = true;
                H.syncFloatingMic();
                H.renderLivePage();
            }
            return Boolean(started);
        });
    };

    H.endInlineBroadcast = () => {
        if (state.selfPreviewOpen) H.closeSelfPreview();
        if (H.RoomInline) H.RoomInline.end();
        state.roomActive = false;
        state.roomParticipants = [];
        state.roomComments = [];
        state.selectedBroadcastId = null;
        H.renderLivePage();
        H.showPane('welcome');
    };

    H.stopRoomReceiver = () => {
        if (state.roomReceiver) state.roomReceiver.stop();
        state.roomReceiver = null;
        if (state.selectedBroadcastId === 'room') {
            el.drawerVideo.srcObject = null;
            state.selectedBroadcastId = null;
        }
        H.renderLivePage();
    };

    H.openSelfPreview = () => {
        if (!H.RoomInline || !H.RoomInline.active || H.RoomInline.role !== 'owner') {
            return H.setStatus(el.liveOwnerStatus, 'err.not-in-room', 'err');
        }
        if (!H.WsMedia || !H.WsMedia.createVideoReceiver) return;
        if (!state.selfPreviewReceiver) {
            state.selfPreviewReceiver = H.WsMedia.createVideoReceiver({
                onNeedKeyframe: () => { if (state.socket && state.socket.connected) state.socket.emit('room:keyframe'); }
            });
        }
        state.selfPreviewOpen = true;
        H.RoomInline.setSelfPreview(true);
        H.ensureAudioContext();
        state.selectedBroadcastId = 'self-preview';
        H.setText(el.drawerVideoTitle, 'room.previewMine');
        H.renderLivePage();
        H.setStatus(el.liveOwnerStatus, 'room.previewing', 'ok');
    };

    H.closeSelfPreview = () => {
        if (H.RoomInline && H.RoomInline.active) H.RoomInline.setSelfPreview(false);
        state.selfPreviewOpen = false;
        if (state.selfPreviewReceiver) {
            state.selfPreviewReceiver.stop();
            state.selfPreviewReceiver = null;
        }
        const previewAudio = state.sessionAudioReceivers.get('owner');
        if (previewAudio) {
            previewAudio.receiver.stop();
            state.sessionAudioReceivers.delete('owner');
        }
        if (state.selectedBroadcastId === 'self-preview') state.selectedBroadcastId = null;
        if (el.liveOwnerStatus) el.liveOwnerStatus.textContent = '';
        H.renderLivePage();
    };
}());
