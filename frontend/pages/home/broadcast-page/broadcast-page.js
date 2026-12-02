// Page 2: a member sees its own shared screen (with stop and "allow key control"); the
// link owner sees the screen it receives (with pause, full screen and the key pad).
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el, state } = H;

    H.setupBroadcastUI = () => {
        // The relay tree is not offered (its negotiation is not finished end to end).
        el.relayControl.hidden = true;
        el.viewerRelayControl.hidden = true;
        const isMember = state.myRole !== 'host';
        if (isMember) {
            el.broadcasterCard.hidden = false;
            el.viewerCard.hidden = true;
            el.waitingCard.hidden = true;
            el.btnStopBroadcast.hidden = !state.isBroadcasting;
            el.btnControlToggle.hidden = false;
            el.keyPad.hidden = true;
            H.setText(el.broadcastPill, state.isBroadcasting ? 'mesh.broadcasting' : 'mesh.notStarted');
            H.setText(el.viewerCount, 'mesh.viewers', { n: 0 });
            H.setText(el.broadcastHeading, 'mesh.broadcastTitle');
        } else {
            // The owner watches a member's screen in the viewer card.
            el.broadcasterCard.hidden = true;
            el.viewerCard.hidden = false;
            el.waitingCard.hidden = false;
            el.btnControlToggle.hidden = true;
            el.keyPad.hidden = true;
            el.waitingText.textContent = H.t('recv.placeholder');
            H.setText(el.broadcastHeading, 'mesh.incoming');
        }
        H.bindSessionEvents();
    };

    function toggleFullscreen() {
        if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {});
        else document.exitFullscreen().catch(() => {});
    }

    // Bound once: a second visit to the page never attaches the same handler twice.
    H.bindBroadcastPage = () => {
        el.btnReceiverPause.addEventListener('click', () => {
            state.isPaused = !state.isPaused;
            if (el.remoteVideo) el.remoteVideo.muted = state.isPaused;
            el.btnReceiverPause.textContent = state.isPaused ? '▶' : '⏸';
        });
        el.btnFullscreen.addEventListener('click', toggleFullscreen);
        // A member allows (or stops) key control by the link owner; local networks only.
        el.btnControlToggle.addEventListener('click', () => {
            if (!state.socket || !state.socket.connected) return;
            state.socket.timeout(5000).emit('student:permission', { enabled: !state.controlAllowed }, (error, response) => {
                if (error || !response || !response.ok) {
                    return H.setStatus(el.broadcastPill, H.errorKey(response, 'control.failed'), 'err');
                }
                state.controlAllowed = Boolean(response.enabled);
                H.setText(el.btnControlToggle, state.controlAllowed ? 'control.revoke' : 'control.allow');
            });
        });
        el.keyPad.addEventListener('click', (event) => {
            const button = event.target.closest('button[data-key]');
            if (!button || !state.sessionBroadcasterId || !state.socket || !state.socket.connected) return;
            state.socket.emit('host:key', { studentId: state.sessionBroadcasterId, key: button.dataset.key });
        });
        el.btnStopBroadcast.addEventListener('click', () => H.stopMyBroadcast());
    };
}());
