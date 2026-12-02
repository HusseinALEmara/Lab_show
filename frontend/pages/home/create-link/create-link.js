// Making a link: the click is also the consent to share the screen (no pop-up). This
// device signs in to its own server with the secret, asks it for the link (the server
// checks the code, opens the reach and makes the token), shows the link, and for a single
// broadcast starts streaming at once. Cancelling the link ends everything it started.
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el, state } = H;
    const progress = () => H.createProgress;

    // Signs this window in to this device's own server (loopback, with the secret).
    function connectToOwnServer(port, secret) {
        return new Promise((resolve, reject) => {
            state.socket = io(`http://127.0.0.1:${port}`, { timeout: 8000, reconnection: false, forceNew: true });
            state.socket.on('host:create-progress', ({ stage, createId } = {}) => {
                if (!progress().active || (createId && String(createId) !== String(progress().seq))) return;
                H.updateCreateStage(stage);
                H.setStatus(el.meshCreateStatus, H.CREATE_STAGE_KEYS[stage] || 'mesh.creating');
            });
            state.socket.once('connect', () => {
                state.socket.timeout(5000).emit('host:register', { secret }, (error, reply) => {
                    if (error || !reply || !reply.ok) reject(new Error('register failed'));
                    else resolve();
                });
            });
            state.socket.once('connect_error', reject);
        });
    }

    function showCreatedLink(response) {
        state.sessionCode = response.session.code;
        el.meshLinkText.textContent = response.session.globalUrl;
        el.meshLinkBox.hidden = false;
        H.setStatus(el.meshCreateStatus, 'mesh.linkCreated', 'ok');
        state.myRole = 'host';
        el.broadcastMeta.textContent = H.t('mesh.host');
        el.liveMeta.textContent = H.t('mesh.host');
        state.sessionState = response.session;
        state.selectedBroadcastId = null;
        state.incomingStudentId = null;
        state.roomActive = Boolean(response.room);
        state.roomParticipants = response.room && Array.isArray(response.room.participants) ? response.room.participants : [];
        // Listen now, so a member's broadcast is not missed while this page is still open.
        H.setupBroadcastUI();
        H.syncFloatingMic();
        // A single broadcast starts with the link itself: the click armed the capture, so
        // the screen is shared now; the "being broadcast" bar shows it and can stop it.
        if (state.broadcastMode === 'single') {
            H.startInlineBroadcast().then((started) => {
                if (started) state.selectedBroadcastId = 'room';
                else H.setStatus(el.meshCreateStatus, 'mesh.roomFailed', 'err');
            });
        }
    }

    async function createLink() {
        if (!H.hasBridge) return H.setStatus(el.meshCreateStatus, 'send.desktopOnly', 'err');
        const code = el.meshCode.value.trim().toUpperCase();
        if (!H.MANUAL_CODE_PATTERN.test(code)) return H.setStatus(el.meshCreateStatus, 'mesh.badCode', 'err');
        // This click is the consent: the broadcast starts by itself, no pop-up to wait on.
        if (H.api.armCapture) await H.api.armCapture();
        const title = el.meshTitle.value.trim() || H.t('mesh.defaultTitle');
        state.broadcastMode = H.segmentValue(el.meshBroadcastKind, 'kind', 'many') === 'single' ? 'single' : 'many';
        const { maxViewers, publicMaxViewers } = H.readViewerLimits();
        state.publicMaxViewers = publicMaxViewers;
        const mode = H.segmentValue(el.meshNetworkMode);
        const duration = Number(el.meshDuration.value);
        const seq = ++progress().seq;
        progress().active = true;
        el.meshCreateBtn.disabled = true;
        H.setText(el.meshCreateBtn, 'mesh.creating');
        H.setStatus(el.meshCreateStatus, 'mesh.creating');
        H.showCreateProgress(mode, seq);

        try {
            const info = await H.api.getHostInfo();
            if (!H.createStillActive(seq)) return;
            if (!info) throw new Error('no-host-info');
            state.hostInfo = info;
            state.networkMode = mode;
            await connectToOwnServer(info.port, info.hostSecret);
            // The stop button may have been pressed while connecting.
            if (!H.createStillActive(seq)) return;
            // A global link waits for the router and the HTTPS tunnel: give it the full time.
            state.socket.timeout(mode === 'global' ? 180000 : 20000).emit('host:create', {
                code,
                title,
                durationMinutes: duration,
                networkMode: mode,
                username: H.t('mesh.hostName'),
                maxViewers,
                broadcastMode: state.broadcastMode,
                publicMaxViewers,
                createId: String(seq),
                protocolVersion: H.protocolVersion()
            }, (error, response) => {
                if (seq !== progress().seq || !progress().active) return;
                H.resetCreateButton();
                if (error || !response || !response.ok) {
                    // The server may still finish after a client timeout: remove it so a retry
                    // cannot inherit a stale code.
                    if (error === 'operation timed out' && mode === 'global') state.socket.emit('host:delete');
                    return H.setStatus(el.meshCreateStatus, H.errorKey(response, 'mesh.linkFailed'), 'err');
                }
                // A global link with no public address is local only: never shown as global.
                if (mode === 'global' && response.session && response.session.publicReach === false) {
                    if (state.socket && state.socket.connected) state.socket.emit('host:delete');
                    const reason = response.session.reachability === 'tunnel-rate-limited'
                        ? 'err.tunnel-rate-limited' : 'err.no-public-address';
                    return H.setStatus(el.meshCreateStatus, reason, 'err');
                }
                if (!response.session.globalUrl) return H.setStatus(el.meshCreateStatus, 'mesh.linkFailed', 'err');
                showCreatedLink(response);
            });
        } catch (error) {
            H.resetCreateButton();
            H.setStatus(el.meshCreateStatus, 'mesh.linkFailed', 'err');
            console.error('create link', error);
        }
    }

    // Ends the link and everything it started (single broadcast, received broadcasts, voices).
    H.endCreatedLink = () => {
        if (state.socket) state.socket.emit('host:delete');
        el.meshLinkBox.hidden = true;
        el.meshLinkText.textContent = '';
        el.liveMeta.textContent = '';
        state.roomActive = false;
        state.roomParticipants = [];
        state.sessionState = null;
        state.selectedBroadcastId = null;
        state.roomComments = [];
        if (state.selfPreviewOpen) H.closeSelfPreview();
        if (H.RoomInline) H.RoomInline.end();
        H.stopIncoming();
        H.stopRoomReceiver();
        H.stopSessionAudio();
        state.myRole = null;
        H.syncFloatingMic();
        H.setStatus(el.meshCreateStatus, 'mesh.cancelLinkSuccess', 'ok');
        H.showPane('welcome', true);
    };

    H.bindCreateLink = () => {
        H.bindCreateStop();
        el.meshCreateBtn.addEventListener('click', createLink);
        el.meshCopyLinkBtn.addEventListener('click', () => H.copyText(el.meshLinkText.textContent, el.meshCreateStatus));
        el.meshCancelLinkBtn.addEventListener('click', () => {
            if (!state.socket || !state.socket.connected) return;
            if (!window.confirm(H.t('mesh.cancelLinkConfirm'))) return;
            H.endCreatedLink();
        });
        // The "your screen is being broadcast" bar's stop button: the captured tracks are
        // already stopped (capture-indicator.js); end the link, or my own broadcast.
        window.addEventListener('labshow:stop-broadcast', () => {
            if (state.myRole === 'host' || !el.meshLinkBox.hidden) return H.endCreatedLink();
            H.stopMyBroadcast();
        });
    };
}());
