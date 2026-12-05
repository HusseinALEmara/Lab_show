// Joining with a received link and the typed code. The link only names the broadcast;
// the code typed here is the gate. A direct global address is trusted only with the
// certificate fingerprint the link carries. A "room" link watches someone's single
// broadcast; a "send" link joins a session and shares this screen to its owner.
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el, state } = H;

    function inlineHandlers() {
        return {
            onStatus: (key, type, vars) => {
                H.setStatus(el.liveOwnerStatus, key, type, vars);
                if (!el.welcomePane.hidden && !el.createCard.hidden && (type === 'err' || state.myRole !== 'host')) H.setStatus(el.meshCreateStatus, key, type, vars);
                if (!el.welcomePane.hidden && !el.joinCard.hidden) H.setStatus(el.meshJoinStatus, key, type, vars);
            },
            onLive: () => {
                H.renderLivePage();
                H.syncFloatingMic();
            },
            onParticipants: (list) => {
                state.roomParticipants = Array.isArray(list) ? list : [];
                state.roomActive = true;
                H.renderLivePage();
            },
            onComments: (list) => {
                state.roomComments = Array.isArray(list) ? list.slice() : [];
                H.renderRoomComments();
            },
            onComment: (comment) => H.appendRoomComment(comment)
        };
    }
    H.inlineHandlers = inlineHandlers;

    function resetJoinButton() {
        el.meshJoinBtn.disabled = false;
        H.setText(el.meshJoinBtn, 'mesh.join');
    }

    // Watches someone's single broadcast inside this page.
    async function watchSingleBroadcast(parsed, key, name) {
        if (!H.RoomInline) return H.setStatus(el.meshJoinStatus, 'mesh.roomFailed', 'err');
        el.meshJoinBtn.disabled = true;
        const started = await H.RoomInline.startViewer({
            urls: H.Links.connectTargets(parsed), key, token: parsed.token, name, ...inlineHandlers()
        });
        el.meshJoinBtn.disabled = false;
        if (!started) {
            H.syncFloatingMic();
            // The refusal itself (wrong code, busy device ...) is already shown.
            if (!el.meshJoinStatus.classList.contains('err')) H.setStatus(el.meshJoinStatus, 'mesh.roomFailed', 'err');
            return;
        }
        state.broadcastMode = 'single';
        state.roomActive = true;
        state.sessionCode = key;
        H.syncFloatingMic();
        H.setStatus(el.meshJoinStatus, 'pub.opened', 'ok');
        state.selectedBroadcastId = 'room';
        H.openLivePage(false);
    }

    async function joinLink() {
        if (!H.hasBridge) return H.setStatus(el.meshJoinStatus, 'send.desktopOnly', 'err');
        const key = el.meshJoinKey.value.trim();
        const name = el.meshJoinName.value.trim() || H.t('mesh.viewerName');
        const parsed = H.Links.parseLink(el.meshJoinLink.value.trim());
        if (!parsed) return H.setStatus(el.meshJoinStatus, 'mesh.badLink', 'err');
        if (parsed.host && parsed.fingerprint && H.api.pinCertificate) {
            await H.api.pinCertificate(parsed.host, parsed.fingerprint);
        }
        if (!H.KEY_PATTERN.test(key)) return H.setStatus(el.meshJoinStatus, 'err.bad-key-format', 'err');
        // Joining a session shares this screen at once: the click is the consent, and the
        // "being broadcast" bar shows while it lasts.
        if (H.api.armCapture) await H.api.armCapture();
        if (parsed.kind === 'room') return watchSingleBroadcast(parsed, key, name);

        el.meshJoinBtn.disabled = true;
        H.setText(el.meshJoinBtn, 'mesh.joining');
        H.setStatus(el.meshJoinStatus, 'mesh.joining');
        // All the link's addresses are tried at once. A refusal (wrong code, busy device) is
        // already shown by joinSession; any other failure means no address answered.
        try {
            await H.joinSession(H.Links.connectTargets(parsed), parsed, key, name);
        } catch (error) {
            resetJoinButton();
            if (!el.meshJoinStatus.classList.contains('err')) H.setStatus(el.meshJoinStatus, 'mesh.joinFailed', 'err');
            console.error('join', error);
        }
    }

    H.bindJoinLink = () => {
        el.meshJoinBtn.addEventListener('click', joinLink);
        el.meshJoinKey.addEventListener('input', () => {
            el.meshJoinKey.value = el.meshJoinKey.value.trim().toUpperCase();
        });
    };
}());
