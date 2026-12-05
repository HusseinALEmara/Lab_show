// The shared ground of the main screen: one object, window.LabShowHome, that every file of
// this screen uses. It holds the page elements (el), what is happening now (state), the
// bridge to the desktop app (api), and a few small helpers. Each other file adds its own
// functions to it, so a function can be found by name across files.
(function () {
    'use strict';

    const $ = (id) => document.getElementById(id);
    const I18n = window.LabShowI18n;
    const bridge = window.electronAPI;

    // Every element the main screen works with, by its id in index.html.
    const ids = [
        // the three pages
        'welcomePane', 'broadcastPane', 'livePage',
        // page 1: create a link, or join one (two tabs)
        'tabCreate', 'tabJoin', 'createCard', 'joinCard',
        'meshTitle', 'meshApproval', 'approvalOnBroadcast', 'approvalOnBroadcastWrap', 'approvalOnLive', 'approvalOnLiveWrap',
        'meshNetworkMode', 'meshBroadcastKind', 'meshKindHint',
        'meshUnlimited', 'meshUnlimitedWrap', 'meshDuration', 'meshCreateBtn', 'meshCreateProgress',
        'meshCreateStage', 'meshCreateTime', 'meshCreateStop', 'meshCreateStatus', 'meshLinkBox',
        'meshLinkText', 'meshCopyLinkBtn', 'meshCancelLinkBtn', 'meshReachNote', 'btnOpenLive',
        'meshJoinLink', 'meshJoinKey', 'meshJoinName', 'meshJoinBtn', 'meshJoinStatus',
        'btnAvailableLinks', 'btnSavedKeys',
        // the two pop-ups of the join tab: available links, saved keys
        'linksModal', 'btnCloseLinks', 'linksTabs', 'localLinksBox', 'btnRefreshLocalLinks', 'localLinksEmpty',
        'localLinksList', 'globalLinksBox', 'globalLinksEmpty', 'globalLinksList',
        'keysModal', 'btnCloseKeys', 'keysSearch', 'newKeyValue', 'newKeyName', 'btnSaveKey', 'keysStatus', 'savedKeysList',
        // page 2: my broadcast, or the broadcast I receive
        'broadcastHeading', 'broadcastMeta', 'broadcasterCard', 'viewerCard', 'waitingCard', 'selfVideo',
        'selfLabel', 'remoteVideo', 'viewerTitle', 'btnStopBroadcast', 'btnControlToggle', 'keyPad',
        'broadcastPill', 'viewerCount', 'relayControl', 'viewerPill', 'viewerCountDisplay',
        'viewerRelayControl', 'btnReceiverPause', 'btnFullscreen', 'waitingText', 'btnBackToWelcome',
        // page 3: the live broadcasts
        'btnBackFromLive', 'liveMeta', 'liveBrowse', 'liveWatch', 'drawerList', 'drawerSuggestions',
        'drawerEmpty', 'drawerVideo', 'drawerVideoTitle', 'btnDrawerFullscreen', 'btnDrawerCast',
        'btnToggleLiveComments', 'liveComments', 'liveCommentList', 'liveNoComments', 'liveCommentForm',
        'liveCommentInput', 'liveOwnerStatus', 'btnEndInlineBroadcast', 'btnPreviewOwnBroadcast',
        'btnCloseSelfPreview',
        // on every page
        'btnFloatingMic'
    ];
    const el = {};
    for (const id of ids) el[id] = $(id);

    // What is happening now. Only these files change it.
    const state = {
        hostInfo: null, // this device's own server (port and secret)
        socket: null, // the connection to the session: my own server, or the server of the link I joined
        myRole: null, // 'host' (I made the link) | 'viewer' (I joined it)
        myStudentId: null,
        sessionCode: null,
        sessionState: null,
        sessionBroadcasterId: null,
        networkMode: 'local',
        broadcastMode: 'many', // 'many' (several screens to me) | 'single' (my screen to everyone)
        publicMaxViewers: 20,
        isBroadcasting: false,
        isPaused: false,
        controlAllowed: false,
        presenting: false,
        selectedBroadcastId: null, // which broadcast the live page shows
        incomingStudentId: null,
        // One receiving path per member who shares: switching never mixes two pictures.
        incomingStreams: new Map(), // studentId -> { viewer, stream }
        roomActive: false,
        roomParticipants: [],
        roomComments: [],
        roomReceiver: null,
        selfPreviewOpen: false,
        selfPreviewReceiver: null,
        sessionMicOn: false,
        sessionMicSender: null,
        sessionMicStream: null,
        sessionAudioCtx: null,
        sessionAudioReceivers: new Map(), // speaker id -> { receiver }
        // Socket listeners are bound once per socket.
        boundSockets: new WeakSet()
    };

    // The desktop app's bridge; in a plain browser preview the actions are disabled.
    const hasBridge = Boolean(bridge && typeof bridge.getHostInfo === 'function');
    const api = bridge || { getHostInfo: async () => null, setOutgoingState() {}, onRoomOwnerState() {} };

    function setStatus(element, key, type = '', vars) {
        if (!element) return;
        I18n.setText(element, key, vars);
        element.className = `status-text ${type}`;
    }

    // The active button of a segmented control (data-mode, data-kind ...).
    function segmentValue(element, attribute = 'mode', fallback = 'local') {
        const active = element && element.querySelector('button.active');
        return active && active.dataset[attribute] ? active.dataset[attribute] : fallback;
    }

    function bindSegmented(element, attribute = 'mode', onChange) {
        element.addEventListener('click', (event) => {
            const button = event.target.closest(`button[data-${attribute}]`);
            if (!button) return;
            element.querySelectorAll(`button[data-${attribute}]`).forEach((item) => {
                item.classList.toggle('active', item === button);
            });
            if (onChange) onChange(button.dataset[attribute]);
        });
    }

    function copyText(text, statusElement) {
        return navigator.clipboard.writeText(text)
            .then(() => setStatus(statusElement, 'recv.copied', 'ok'))
            .catch(() => setStatus(statusElement, 'recv.copyFailed', 'err'));
    }

    function protocolVersion() {
        return window.LabShowProtocol ? window.LabShowProtocol.PROTOCOL_VERSION : undefined;
    }

    window.LabShowHome = {
        el, state, api, hasBridge, I18n,
        t: I18n.t,
        setText: I18n.setText,
        errorKey: I18n.errorKey,
        Links: window.LabShowLinks,
        WsMedia: window.LabShowWsMedia,
        QualityApi: window.AdaptiveQuality,
        RoomInline: window.LabShowRoomInline,
        // The person making a link always types the code; nothing here invents one.
        // A broadcast key as typed or pasted (its checksum is checked by the app).
        KEY_PATTERN: /^LSK1-?[A-Z2-9 -]{50,80}$/i,
        setStatus, segmentValue, bindSegmented, copyText, protocolVersion
    };
}());
