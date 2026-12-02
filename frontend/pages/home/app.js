(() => {
    'use strict';

    const $ = (id) => document.getElementById(id);
    const I18n = window.LabShowI18n;
    const Links = window.LabShowLinks;
    const { t, setText, errorKey } = I18n;
    const bridge = window.electronAPI;
    const hasBridge = Boolean(bridge && typeof bridge.getHostInfo === 'function');
    const api = bridge || {
        getHostInfo: async () => null,
        setOutgoingState() {},
        onRoomOwnerState() {}
    };
    const RoomInline = window.LabShowRoomInline;
    // The person creating the link always types the code. No interface path may
    // invent one; this is the same shape the server accepts from other devices.
    const MANUAL_CODE_PATTERN = /^(?:\d{6}|[A-Z2-9]{12})$/;

    // ---------- DOM elements ----------
    const welcomePane = $('welcomePane');
    const broadcastPane = $('broadcastPane');

    // The two ways in, as two tabs of one page
    const tabCreate = $('tabCreate');
    const tabJoin = $('tabJoin');
    const createCard = $('createCard');
    const joinCard = $('joinCard');

    // Create link form
    const meshTitle = $('meshTitle');
    const meshCode = $('meshCode');
    const meshMaxViewers = $('meshMaxViewers');
    const meshNetworkMode = $('meshNetworkMode');
    const meshBroadcastKind = $('meshBroadcastKind');
    const meshKindHint = $('meshKindHint');
    const meshUnlimited = $('meshUnlimited');
    const meshUnlimitedWrap = $('meshUnlimitedWrap');
    const meshDuration = $('meshDuration');
    const meshCreateBtn = $('meshCreateBtn');
    const meshCreateProgress = $('meshCreateProgress');
    const meshCreateStage = $('meshCreateStage');
    const meshCreateTime = $('meshCreateTime');
    const meshCreateStop = $('meshCreateStop');
    const meshCreateStatus = $('meshCreateStatus');
    const meshLinkBox = $('meshLinkBox');
    const meshLinkText = $('meshLinkText');
    const meshCopyLinkBtn = $('meshCopyLinkBtn');
    const meshCancelLinkBtn = $('meshCancelLinkBtn');
    const meshReachNote = $('meshReachNote');

    // Join form
    const meshJoinLink = $('meshJoinLink');
    const meshJoinCode = $('meshJoinCode');
    const meshJoinName = $('meshJoinName');
    const meshJoinBtn = $('meshJoinBtn');
    const meshJoinStatus = $('meshJoinStatus');

    // Broadcast UI (exists on both welcome and broadcast pages)
    const broadcastHeading = $('broadcastHeading');
    const broadcastMeta = $('broadcastMeta');
    const broadcasterCard = $('broadcasterCard');
    const viewerCard = $('viewerCard');
    const waitingCard = $('waitingCard');
    const selfVideo = $('selfVideo');
    const selfLabel = $('selfLabel');
    const remoteVideo = $('remoteVideo');
    const viewerTitle = $('viewerTitle');
    const btnStopBroadcast = $('btnStopBroadcast');
    const btnControlToggle = $('btnControlToggle');
    const keyPad = $('keyPad');
    const broadcastPill = $('broadcastPill');
    const viewerCount = $('viewerCount');
    const btnToggleRelay = $('btnToggleRelay');
    const relayControl = $('relayControl');
    const relayStatus = $('relayStatus');
    const viewerPill = $('viewerPill');
    const viewerCountDisplay = $('viewerCountDisplay');
    const btnViewerRelay = $('btnViewerRelay');
    const viewerRelayControl = $('viewerRelayControl');
    const viewerRelayStatus = $('viewerRelayStatus');
    const btnReceiverPause = $('btnReceiverPause');
    const btnFullscreen = $('btnFullscreen');
    const waitingText = $('waitingText');
    const btnBackToWelcome = $('btnBackToWelcome');

    // One fixed home button opens the live page; its own back button returns here.
    const btnOpenLive = $('btnOpenLive');
    const btnBackFromLive = $('btnBackFromLive');
    const livePage = $('livePage');
    const liveMeta = $('liveMeta');
    const liveBrowse = $('liveBrowse');
    const liveWatch = $('liveWatch');
    const drawerList = $('drawerList');
    const drawerSuggestions = $('drawerSuggestions');
    const drawerEmpty = $('drawerEmpty');
    const drawerVideo = $('drawerVideo');
    const drawerVideoTitle = $('drawerVideoTitle');
    const btnDrawerFullscreen = $('btnDrawerFullscreen');
    const btnDrawerCast = $('btnDrawerCast');
    const btnToggleLiveComments = $('btnToggleLiveComments');
    const liveComments = $('liveComments');
    const liveCommentList = $('liveCommentList');
    const liveNoComments = $('liveNoComments');
    const liveCommentForm = $('liveCommentForm');
    const liveCommentInput = $('liveCommentInput');
    const liveOwnerStatus = $('liveOwnerStatus');
    const btnEndInlineBroadcast = $('btnEndInlineBroadcast');
    const btnPreviewOwnBroadcast = $('btnPreviewOwnBroadcast');
    const btnCloseSelfPreview = $('btnCloseSelfPreview');
    const btnFloatingMic = $('btnFloatingMic');

    // ---------- State ----------
    let hostInfo = null;
    let socket = null;
    // Show / hide a password field (the text of the button follows the state).
    document.querySelectorAll('.pw-toggle').forEach((button) => {
        const field = $(button.dataset.pwFor);
        if (!field) return;
        button.addEventListener('click', () => {
            const reveal = field.type === 'password';
            field.type = reveal ? 'text' : 'password';
            button.dataset.i18n = reveal ? 'pw.hide' : 'pw.show';
            setText(button, button.dataset.i18n);
        });
    });

    let myRole = null; // 'host' | 'broadcaster' | 'viewer' | 'relay'
    let myStudentId = null;
    let sessionCode = null;
    let isBroadcasting = false;
    let isPaused = false;
    let isRelay = false;
    let outStream = null;
    let outPC = null;
    let outWsSender = null;
    let wsQuality = null;
    // One receiving path per person who is sharing. A YouTube-style list is only
    // honest if switching broadcasts does not mix frames from two senders.
    const incomingStreams = new Map(); // studentId -> { pc, stream, ws }
    let incomingStudentId = null;
    // Socket.IO listeners are bound once per socket; revisiting a page must not
    // register the same handler again.
    const boundSockets = new WeakSet();
    const relayButtonsBound = new WeakSet();
    let viewerCountNum = 0;
    let networkMode = 'local';
    let broadcastMode = 'many';
    let maxViewers = 20;
    let publicMaxViewers = 20;
    let sessionState = null;
    let roomActive = false;
    let roomParticipants = [];
    let roomComments = [];
    let roomReceiver = null;
    let sessionBroadcasterId = null;
    let controlAllowed = false;
    let presenting = false;
    let selectedBroadcastId = null;
    let createSeq = 0;
    let createTimer = null;
    let createStage = 'code';
    let creatingLink = false;
    let createStartedAt = 0;
    let createMode = 'local';
    let selfPreviewOpen = false;
    let selfPreviewReceiver = null;
    let sessionMicOn = false;
    let sessionMicSender = null;
    let sessionMicStream = null;
    let sessionAudioCtx = null;
    const sessionAudioReceivers = new Map(); // studentId -> { receiver, element }

    const WsMedia = window.LabShowWsMedia;
    const QualityApi = window.AdaptiveQuality;
    // Direct WebRTC on a local network connects in a few hundred milliseconds.
    // Waiting longer only delays the picture on networks that block UDP, where
    // ICE never connects at all.
    const DIRECT_TIMEOUT_MS = 2000;

    // ---------- Helpers ----------
    function showPane(name, resetWelcomeTab = false) {
        welcomePane.hidden = name !== 'welcome';
        broadcastPane.hidden = name !== 'broadcast';
        livePage.hidden = name !== 'live';
        if (name === 'welcome' && resetWelcomeTab) showWelcomeTab('create');
        if (name !== 'welcome') I18n.apply(document);
        if (name === 'live') renderLivePage();
    }

    function setStatus(el, key, type = '', vars) {
        if (!el) return;
        setText(el, key, vars);
        el.className = `status-text ${type}`;
    }

    function segmentValue(el, attribute = 'mode', fallback = 'local') {
        const active = el && el.querySelector('button.active');
        return active && active.dataset[attribute] ? active.dataset[attribute] : fallback;
    }

    function bindSegmented(el, attribute = 'mode', onChange) {
        el.addEventListener('click', (ev) => {
            const btn = ev.target.closest(`button[data-${attribute}]`);
            if (!btn) return;
            el.querySelectorAll(`button[data-${attribute}]`).forEach((b) => {
                b.classList.toggle('active', b === btn);
            });
            if (onChange) onChange(btn.dataset[attribute]);
        });
    }

    function copyText(text, statusEl) {
        return navigator.clipboard.writeText(text).then(() => {
            setStatus(statusEl, 'recv.copied', 'ok');
        }).catch(() => {
            setStatus(statusEl, 'recv.copyFailed', 'err');
        });
    }

    function incomingFor(id) {
        const key = String(id || '');
        if (!key) return null;
        let entry = incomingStreams.get(key);
        if (!entry) {
            entry = { pc: null, stream: null, ws: null };
            incomingStreams.set(key, entry);
        }
        return entry;
    }

    function studentTitle(id) {
        const students = (sessionState && sessionState.students) || [];
        const student = students.find((person) => String(person.id) === String(id));
        return (student && student.title) || t('mesh.hostName');
    }

    function activeTitle() {
        return incomingStudentId ? studentTitle(incomingStudentId) : 'Lab show';
    }

    function isWatchedBroadcast(id) {
        return selectedBroadcastId === null || String(selectedBroadcastId) === String(id);
    }

    function showIncomingStream(id, stream) {
        if (!stream) return;
        incomingStudentId = String(id);
        if (isWatchedBroadcast(id)) {
            selectedBroadcastId = String(id);
            remoteVideo.srcObject = stream;
            waitingCard.hidden = true;
            viewerCard.hidden = false;
            viewerTitle.textContent = activeTitle();
            setText(viewerPill, 'recv.viewing');
            drawerVideo.srcObject = stream;
            drawerVideoTitle.textContent = activeTitle();
        }
        renderLivePage();
    }

    // ---------- Navigation ----------
    function showWelcomeTab(tab) {
        const createActive = tab === 'create';
        createCard.hidden = !createActive;
        joinCard.hidden = createActive;
        tabCreate.classList.toggle('active', createActive);
        tabJoin.classList.toggle('active', !createActive);
        tabCreate.setAttribute('aria-selected', String(createActive));
        tabJoin.setAttribute('aria-selected', String(!createActive));
    }
    tabCreate.addEventListener('click', () => showWelcomeTab('create'));
    tabJoin.addEventListener('click', () => showWelcomeTab('join'));

    // A single public broadcast runs inside this page. The merged Live button starts
    // the capture and navigates to the live page; no second window is ever opened.
    function inlineSession() {
        return sessionState || {
            code: sessionCode,
            title: meshTitle.value.trim() || t('mesh.defaultTitle'),
            networkMode,
            durationMinutes: Number(meshDuration.value),
            username: t('mesh.hostName')
        };
    }

    function inlineHandlers() {
        return {
            onStatus: (key, type) => {
                setStatus(liveOwnerStatus, key, type);
                if (!welcomePane.hidden && !createCard.hidden) setStatus(meshCreateStatus, key, type);
                if (!welcomePane.hidden && !joinCard.hidden) setStatus(meshJoinStatus, key, type);
            },
            onLive: () => {
                renderLivePage();
                syncFloatingMic();
            },
            onParticipants: (list) => {
                roomParticipants = Array.isArray(list) ? list : [];
                roomActive = true;
                renderLivePage();
            },
            onComments: (list) => {
                roomComments = Array.isArray(list) ? list.slice() : [];
                renderRoomComments();
            },
            onComment: (comment) => appendRoomComment(comment)
        };
    }

    function startInlineBroadcast() {
        if (!RoomInline || !hostInfo || !sessionCode || broadcastMode !== 'single') return Promise.resolve(false);
        if (RoomInline.active) return Promise.resolve(true);
        return RoomInline.startOwner({
            hostInfo,
            session: inlineSession(),
            title: meshTitle.value.trim() || inlineSession().title,
            ...inlineHandlers()
        }).then((started) => {
            if (started) {
                roomActive = true;
                syncFloatingMic();
                renderLivePage();
            }
            return Boolean(started);
        });
    }

    bindSegmented(meshNetworkMode);
    bindSegmented(meshBroadcastKind, 'kind', (kind) => {
        broadcastMode = kind === 'single' ? 'single' : 'many';
        // The viewer limit is a property of the broadcast, not of the layout:
        // typing a number or ticking the public box works in both layouts.
        meshUnlimited.disabled = false;
        meshMaxViewers.disabled = meshUnlimited.checked;
        setText(meshKindHint, broadcastMode === 'single' ? 'mesh.kindSingleHint' : 'mesh.kindManyHint');
    });
    meshUnlimited.addEventListener('change', () => {
        meshMaxViewers.disabled = meshUnlimited.checked;
    });
    meshCode.addEventListener('input', () => {
        meshCode.value = meshCode.value.trim().toUpperCase();
    });
    meshJoinCode.addEventListener('input', () => {
        meshJoinCode.value = meshJoinCode.value.trim().toUpperCase();
    });

    const CREATE_STAGE_KEYS = {
        code: 'mesh.creatingCode',
        router: 'mesh.creatingRouter',
        tunnel: 'mesh.creatingTunnel',
        address: 'mesh.creatingAddress',
        finish: 'mesh.creatingFinish'
    };

    function createStillActive(id) {
        return creatingLink && String(createSeq) === String(id);
    }

    function updateCreateClock() {
        if (!meshCreateProgress || meshCreateProgress.hidden) return;
        const elapsed = Math.max(0, Math.floor((Date.now() - createStartedAt) / 1000));
        const eta = I18n.t(`mesh.eta.${createStage}`);
        I18n.setText(meshCreateTime, 'mesh.createTiming', { elapsed, eta });
        meshCreateProgress.classList.toggle('delayed', createMode === 'global' && elapsed >= 20 && creatingLink);
    }

    function updateCreateStage(stage) {
        const key = CREATE_STAGE_KEYS[stage];
        if (!key) return;
        createStage = stage;
        I18n.setText(meshCreateStage, key);
        updateCreateClock();
    }

    function showCreateProgress(mode, id) {
        if (!meshCreateProgress) return;
        createMode = mode;
        createStage = 'code';
        createStartedAt = Date.now();
        meshCreateProgress.dataset.createId = String(id);
        meshCreateProgress.hidden = false;
        meshCreateProgress.classList.remove('delayed');
        updateCreateStage('code');
        if (createTimer) clearInterval(createTimer);
        createTimer = setInterval(updateCreateClock, 1000);
    }

    function hideCreateProgress() {
        if (createTimer) {
            clearInterval(createTimer);
            createTimer = null;
        }
        if (!meshCreateProgress) return;
        meshCreateProgress.hidden = true;
        meshCreateProgress.classList.remove('delayed');
        delete meshCreateProgress.dataset.createId;
    }

    function resetCreateButton(key = 'mesh.create') {
        creatingLink = false;
        hideCreateProgress();
        meshCreateBtn.disabled = false;
        I18n.setText(meshCreateBtn, key);
    }

    meshCreateStop.addEventListener('click', () => {
        if (!creatingLink) return;
        const id = String(createSeq);
        // Invalidate this attempt before notifying the node: a late acknowledgement
        // from the cancelled create must not overwrite the stopped state. This also
        // works before the socket is ready, when no server create exists to cancel.
        createSeq += 1;
        resetCreateButton();
        setStatus(meshCreateStatus, 'err.create-cancelled', 'err');
        if (socket && socket.connected) socket.emit('host:create-cancel', { createId: id });
    });

    meshCreateBtn.addEventListener('click', async () => {
        if (!hasBridge) return setStatus(meshCreateStatus, 'send.desktopOnly', 'err');
        const code = meshCode.value.trim().toUpperCase();
        if (!MANUAL_CODE_PATTERN.test(code)) {
            return setStatus(meshCreateStatus, 'mesh.badCode', 'err');
        }
        // This click is the consent: the broadcast starts by itself, no pop-up to wait on.
        if (window.electronAPI.armCapture) await window.electronAPI.armCapture();
        const title = meshTitle.value.trim() || t('mesh.defaultTitle');
        broadcastMode = segmentValue(meshBroadcastKind, 'kind', 'many') === 'single' ? 'single' : 'many';
        // Private broadcasts have a bounded direct path; a single public broadcast
        // may be unlimited, exactly as the owner chose.
        const maxViewersVal = Math.min(20, Math.max(1, Number(meshMaxViewers.value) || 20));
        publicMaxViewers = meshUnlimited.checked ? 0 : Math.min(1000, Math.max(1, Number(meshMaxViewers.value) || 20));
        const mode = segmentValue(meshNetworkMode);
        const duration = Number(meshDuration.value);
        const seq = ++createSeq;
        creatingLink = true;

        meshCreateBtn.disabled = true;
        I18n.setText(meshCreateBtn, 'mesh.creating');
        setStatus(meshCreateStatus, 'mesh.creating');
        showCreateProgress(mode, seq);

        try {
            const info = await api.getHostInfo();
            if (!createStillActive(seq)) return;
            if (!info) throw new Error('no-host-info');
            hostInfo = info;
            networkMode = mode;
            maxViewers = maxViewersVal;

            // Connect to local host
            await connectToHost(info.port, info.hostSecret);
            // The stop control may have been pressed while the bridge was connecting.
            if (!createStillActive(seq)) return;

            // Create session as host
            // A global session waits for an HTTPS tunnel and DNS to settle. The old
            // 15-second ack timeout gave up before the tunnel could finish, so no
            // link ever appeared; give creation the full bounded time it needs.
            socket.timeout(mode === 'global' ? 180000 : 20000).emit('host:create', {
                code,
                title,
                durationMinutes: duration,
                networkMode: mode,
                username: t('mesh.hostName'),
                maxViewers: maxViewersVal,
                broadcastMode,
                publicMaxViewers,
                createId: String(seq),
                protocolVersion: window.LabShowProtocol ? window.LabShowProtocol.PROTOCOL_VERSION : undefined
            }, (error, response) => {
                if (seq !== createSeq || !creatingLink) return;
                resetCreateButton();
                if (error || !response || !response.ok) {
                    // The server may still finish creating the session after a client
                    // timeout; remove it so a retry cannot inherit a stale code.
                    if (error === 'operation timed out' && mode === 'global') {
                        socket.emit('host:delete');
                    }
                    setStatus(meshCreateStatus, errorKey(response, 'mesh.linkFailed'), 'err');
                    return;
                }
                // A global session with no public HTTPS address and no router port is
                // local only. Never present such a link as a global one.
                if (mode === 'global' && response.session && response.session.publicReach === false) {
                    if (socket && socket.connected) socket.emit('host:delete');
                    setStatus(meshCreateStatus, 'err.no-public-address', 'err');
                    return;
                }
                sessionCode = response.session.code;
                const link = response.session.globalUrl;
                if (!link) {
                    setStatus(meshCreateStatus, 'mesh.linkFailed', 'err');
                    return;
                }
                meshLinkText.textContent = link;
                meshLinkBox.hidden = false;
                setStatus(meshCreateStatus, 'mesh.linkCreated', 'ok');
                myRole = 'host';
                broadcastMeta.textContent = t('mesh.host');
                liveMeta.textContent = t('mesh.host');
                sessionState = response.session;
                selectedBroadcastId = null;
                incomingStudentId = null;
                roomActive = Boolean(response.room);
                roomParticipants = response.room && Array.isArray(response.room.participants)
                    ? response.room.participants : [];
                // Attach signaling listeners now so an early offer is not lost while
                // the host is still on the link page. The broadcasts page is reached
                // only when the fixed home button is pressed, never as a pop-up.
                setupBroadcastUI();
                syncFloatingMic();
                // A single broadcast starts with the link itself: the create click armed the
                // capture, so the screen is shared now, with no second click and no pop-up;
                // the "your screen is being broadcast" bar shows it and can stop it.
                if (broadcastMode === 'single') {
                    startInlineBroadcast().then((started) => {
                        if (started) selectedBroadcastId = 'room';
                        else setStatus(meshCreateStatus, 'mesh.roomFailed', 'err');
                    });
                }
            });
        } catch (err) {
            resetCreateButton();
            setStatus(meshCreateStatus, 'mesh.linkFailed', 'err');
            console.error('create link', err);
        }
    });

    meshCopyLinkBtn.addEventListener('click', () => copyText(meshLinkText.textContent, meshCreateStatus));

    // The "your screen is being broadcast" bar's stop button: the captured tracks are already
    // stopped (capture-indicator.js); end the link the same way the cancel button does, or
    // tell the receiver that this device stopped sending.
    window.addEventListener('labshow:stop-broadcast', () => {
        if (myRole === 'host' || !meshLinkBox.hidden) return endCreatedLink();
        if (socket && socket.connected) socket.emit('student:stop');
        outStream = null;
        isBroadcasting = false;
    });

    // Cancel the created link
    meshCancelLinkBtn.addEventListener('click', () => {
        if (!socket || !socket.connected) return;
        if (!window.confirm(t('mesh.cancelLinkConfirm'))) return;
        endCreatedLink();
    });

    function endCreatedLink() {
        if (socket) socket.emit('host:delete');
        meshLinkBox.hidden = true;
        meshLinkText.textContent = '';
        liveMeta.textContent = '';
        roomActive = false;
        roomParticipants = [];
        sessionState = null;
        selectedBroadcastId = null;
        incomingStudentId = null;
        roomComments = [];
        if (selfPreviewOpen) closeSelfPreview();
        if (RoomInline) RoomInline.end();
        stopRoomReceiver();
        stopSessionAudio();
        myRole = null;
        syncFloatingMic();
        setStatus(meshCreateStatus, 'mesh.cancelLinkSuccess', 'ok');
        showPane('welcome', true);
    }

    // Join via link
    meshJoinBtn.addEventListener('click', async () => {
        if (!hasBridge) return setStatus(meshJoinStatus, 'send.desktopOnly', 'err');
        const rawLink = meshJoinLink.value.trim();
        const code = meshJoinCode.value.trim().toUpperCase();
        const name = meshJoinName.value.trim() || t('mesh.viewerName');

        const parsed = Links.parseLink(rawLink);
        if (!parsed) return setStatus(meshJoinStatus, 'mesh.badLink', 'err');
        // A direct global address is the broadcaster's own TLS port: its certificate is
        // accepted only when it matches the fingerprint carried by this link.
        if (parsed.host && parsed.fingerprint && window.electronAPI.pinCertificate) {
            await window.electronAPI.pinCertificate(parsed.host, parsed.fingerprint);
        }
        // The link only names the broadcast. The separately supplied code is the gate.
        if (!MANUAL_CODE_PATTERN.test(code)) return setStatus(meshJoinStatus, 'mesh.badCode', 'err');
        // Joining shares this screen at once when the joiner becomes the presenter: the
        // click is the consent, and the "being broadcast" bar shows while it lasts.
        if (window.electronAPI.armCapture) await window.electronAPI.armCapture();

        // A room link joins the public broadcast inside this same app page.
        if (parsed.kind === 'room') {
            if (!RoomInline) return setStatus(meshJoinStatus, 'mesh.roomFailed', 'err');
            meshJoinBtn.disabled = true;
            const started = await RoomInline.startViewer({
                urls: Links.connectTargets(parsed),
                code,
                token: parsed.token,
                name,
                ...inlineHandlers()
            });
            meshJoinBtn.disabled = false;
            if (!started) {
                syncFloatingMic();
                return setStatus(meshJoinStatus, 'mesh.roomFailed', 'err');
            }
            broadcastMode = 'single';
            roomActive = true;
            sessionCode = code;
            syncFloatingMic();
            setStatus(meshJoinStatus, 'pub.opened', 'ok');
            selectedBroadcastId = 'room';
            return openLivePage(false);
        }

        meshJoinBtn.disabled = true;
        I18n.setText(meshJoinBtn, 'mesh.joining');
        setStatus(meshJoinStatus, 'mesh.joining');

        try {
            const urls = Links.connectTargets(parsed);

            let connected = false;
            for (const url of urls) {
                try {
                    await tryConnect(url, parsed, code, name);
                    connected = true;
                    break;
                } catch (e) {
                    console.error('join url failed', url, e);
                }
            }
            if (!connected) {
                meshJoinBtn.disabled = false;
                I18n.setText(meshJoinBtn, 'mesh.join');
                setStatus(meshJoinStatus, 'mesh.joinFailed', 'err');
            }
        } catch (err) {
            meshJoinBtn.disabled = false;
            I18n.setText(meshJoinBtn, 'mesh.join');
            setStatus(meshJoinStatus, 'mesh.joinFailed', 'err');
            console.error('join', err);
        }
    });

    async function tryConnect(url, parsed, code, name) {
        return new Promise((resolve) => {
            if (socket) { try { socket.disconnect(); } catch { /* ignore */ } }
            socket = io(url, { timeout: 8000, reconnection: false, forceNew: true });
            let settled = false;
            const timer = setTimeout(() => finish(false), 8000);
            const finish = (ok) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (!ok) {
                    try { socket.disconnect(); } catch { /* ignore */ }
                    socket = null;
                }
                resolve(ok);
            };
            // The socket is already connected here; do not wait for a second
            // "connect" event (reconnection is disabled, so it never arrives).
            socket.once('connect', () => finish(true));
            socket.once('connect_error', () => finish(false));
        }).then(async (ok) => {
            if (!ok || !socket) throw new Error('connect failed');
            sessionCode = code;
            networkMode = parsed.mode;
            // The server decides who presents; the link's username is part of the
            // global-session credential and must be forwarded exactly.
            await new Promise((resolve, reject) => {
                socket.timeout(10000).emit('student:join', {
                    code,
                    title: name,
                    username: parsed.username || '',
                    token: parsed.token,
                    protocolVersion: window.LabShowProtocol ? window.LabShowProtocol.PROTOCOL_VERSION : undefined
                }, (error, response) => {
                    if (error || !response || !response.ok) {
                        setStatus(meshJoinStatus, errorKey(response, 'mesh.joinFailed'), 'err');
                        try { socket.disconnect(); } catch { /* ignore */ }
                        socket = null;
                        return reject(new Error((response && response.error) || 'join failed'));
                    }
                    myStudentId = response.studentId;
                    myRole = response.role || 'viewer';
                    sessionBroadcasterId = response.broadcasterId || null;
                    sessionCode = code;
                    syncFloatingMic();
                    showPane('broadcast');
                    setupBroadcastUI();
                    setStatus(meshJoinStatus, 'mesh.linkCreated', 'ok');
                    // The screen starts streaming as soon as the person joins; no
                    // separate "start broadcast" button is needed.
                    if (myRole === 'broadcaster' || (myRole === 'viewer' && !sessionBroadcasterId)) {
                        startScreenBroadcast();
                    }
                    resolve();
                });
            });
        });
    }

    async function connectToHost(port, secret) {
        return new Promise((resolve, reject) => {
            socket = io(`http://127.0.0.1:${port}`, { timeout: 8000, reconnection: false, forceNew: true });
            socket.on('host:create-progress', ({ stage, createId } = {}) => {
                if (!creatingLink || (createId && String(createId) !== String(createSeq))) return;
                updateCreateStage(stage);
                setStatus(meshCreateStatus, CREATE_STAGE_KEYS[stage] || 'mesh.creating');
            });
            socket.once('connect', () => {
                socket.timeout(5000).emit('host:register', { secret }, (err, res) => {
                    if (err || !res || !res.ok) {
                        reject(new Error('register failed'));
                    } else {
                        resolve();
                    }
                });
            });
            socket.once('connect_error', reject);
        });
    }

    // ---------- Broadcast UI setup ----------
    function setupBroadcastUI() {
        // A viewer may start if nobody has claimed the presenter slot yet; the
        // server promotes the first device that actually starts sharing.
        const isPresenter = myRole === 'broadcaster' || (myRole === 'viewer' && !sessionBroadcasterId);
        if (isPresenter) {
            broadcasterCard.hidden = false;
            viewerCard.hidden = true;
            waitingCard.hidden = true;
            btnStopBroadcast.hidden = !isBroadcasting;
            btnControlToggle.hidden = false;
            keyPad.hidden = true;
            isBroadcasting = false;
            setText(broadcastPill, 'mesh.notStarted');
            setText(viewerCount, 'mesh.viewers', { n: 0 });
            setText(broadcastHeading, 'mesh.broadcastTitle');
            setupRelayUI(true);
        } else {
            // The host watches the participant's screen in this same viewer card.
            broadcasterCard.hidden = true;
            viewerCard.hidden = false;
            waitingCard.hidden = false;
            btnControlToggle.hidden = true;
            keyPad.hidden = true;
            waitingText.textContent = t('recv.placeholder');
            setText(broadcastHeading, myRole === 'host' ? 'mesh.incoming' : 'mesh.broadcastTitle');
            setupRelayUI(false);
            if (myRole === 'host') {
                relayControl.hidden = true;
                viewerRelayControl.hidden = true;
            }
        }

        if (!socket || boundSockets.has(socket)) return;
        boundSockets.add(socket);

        socket.on('session:state', (state) => {
            sessionState = state;
            renderLivePage();
            if (!state) return;
            const previousBroadcaster = sessionBroadcasterId;
            sessionBroadcasterId = state.broadcasterId || null;
            if (myRole === 'viewer' && Boolean(previousBroadcaster) !== Boolean(sessionBroadcasterId)) {
                setupBroadcastUI();
            }
            viewerCountNum = state.students ? state.students.filter(s => s.role === 'viewer' && !s.parentId).length : 0;
            setText(viewerCount, 'mesh.viewers', { n: viewerCountNum });
            setText(viewerCountDisplay, 'mesh.viewers', { n: viewerCountNum });
        });

        socket.on('session:ended', () => {
            setStatus(broadcastPill, 'recv.ended', 'err');
            stopIncoming();
            stopLocalBroadcast();
            stopRoomReceiver();
            if (selfPreviewOpen) closeSelfPreview();
            stopSessionAudio();
            syncFloatingMic();
        });

        socket.on('session:expired', () => {
            setStatus(broadcastPill, 'recv.expired', 'err');
            stopIncoming();
            stopLocalBroadcast();
            stopRoomReceiver();
            if (selfPreviewOpen) closeSelfPreview();
            stopSessionAudio();
            syncFloatingMic();
        });

        // The public broadcast is delivered to this app, so its picture and the
        // other live sources appear on the live page instead of in a separate app.
        socket.on('room:state', (room) => {
            roomActive = Boolean(room);
            if (!room) {
                roomParticipants = [];
                roomComments = [];
                if (selfPreviewOpen) closeSelfPreview();
                stopRoomReceiver();
                syncFloatingMic();
            } else {
                roomComments = Array.isArray(room.comments) ? room.comments.slice() : roomComments;
                renderRoomComments();
            }
            renderLivePage();
        });
        socket.on('room:participants', (participants) => {
            roomParticipants = Array.isArray(participants) ? participants : [];
            renderLivePage();
        });
        socket.on('room:comment', (comment) => appendRoomComment(comment));
        socket.on('room:video', (meta, data) => {
            // The owner's viewer-style preview decodes the same processed frames the
            // remote viewers see; it never replaces the raw local capture tile.
            if (selfPreviewOpen && selfPreviewReceiver) {
                selfPreviewReceiver.push(meta, data);
                return;
            }
            // The inline owner already holds the local screen; a second decoder is
            // only created when the person explicitly asks for the viewer preview.
            if (RoomInline && RoomInline.active) return;
            if (!roomReceiver) {
                if (!WsMedia || !WsMedia.createVideoReceiver) return;
                roomReceiver = WsMedia.createVideoReceiver({
                    onNeedKeyframe: () => { if (socket && socket.connected) socket.emit('room:keyframe'); }
                });
                selectedBroadcastId = 'room';
                setText(drawerVideoTitle, 'mesh.drawerLive');
            }
            if (selectedBroadcastId === 'room') drawerVideo.srcObject = roomReceiver.stream;
            roomReceiver.push(meta, data);
            renderLivePage();
        });
        socket.on('room:audio', (meta, data) => {
            // Audio from the owner's viewer-style preview is sent to this main window
            // by the server; remote viewers receive it through their inline room.
            if (!selfPreviewOpen || !sessionAudioCtx) return;
            let entry = sessionAudioReceivers.get('owner');
            if (!entry) {
                if (!WsMedia || !WsMedia.createAudioReceiver) return;
                const receiver = WsMedia.createAudioReceiver({ ctx: sessionAudioCtx });
                receiver.output.connect(sessionAudioCtx.destination);
                entry = { receiver, element: null };
                sessionAudioReceivers.set('owner', entry);
            }
            entry.receiver.push(meta, data);
        });
        socket.on('room:ended', () => {
            roomActive = false;
            roomParticipants = [];
            if (selfPreviewOpen) closeSelfPreview();
            stopRoomReceiver();
            syncFloatingMic();
            renderLivePage();
        });

        socket.on('webrtc:offer', (payload) => {
            // The participant who joined our link is sending their screen.
            if (payload && payload.studentId) {
                incomingStudentId = payload.studentId;
                handleIncomingOffer(payload.studentId, payload.offer);
            }
        });

        socket.on('webrtc:answer', (payload) => {
            if (outPC && !outPC.remoteDescription) {
                outPC.setRemoteDescription(new RTCSessionDescription(payload.answer)).catch(console.error);
            }
        });

        socket.on('webrtc:ice', (payload) => {
            if (outPC && outPC.remoteDescription && !payload?.studentId) {
                outPC.addIceCandidate(new RTCIceCandidate(payload.candidate)).catch(console.error);
                return;
            }
            const entry = incomingFor(payload && payload.studentId);
            if (entry && entry.pc && entry.pc.remoteDescription) {
                entry.pc.addIceCandidate(new RTCIceCandidate(payload.candidate)).catch(console.error);
            }
        });

        // WebSocket fallback: each sender gets its own decoder so frames from a
        // second person can never be drawn into the broadcast being watched.
        socket.on('media:video', (meta, data) => {
            if (myRole !== 'host' && myRole !== 'viewer') return;
            const id = meta && meta.studentId;
            const entry = incomingFor(id);
            if (!entry) return;
            if (!entry.ws) {
                if (!WsMedia || !WsMedia.createVideoReceiver) return;
                entry.ws = WsMedia.createVideoReceiver({
                    onNeedKeyframe: () => {
                        if (socket && socket.connected) socket.emit('host:keyframe', { studentId: id });
                    }
                });
                entry.stream = entry.ws.stream;
                if (isWatchedBroadcast(id)) showIncomingStream(id, entry.stream);
            }
            entry.ws.push(meta, data);
        });

        // Microphone audio travels separately from the screen in both layouts.
        socket.on('session:audio', (meta, data) => {
            const from = meta && meta.from;
            if (!from || from === myStudentId) return;
            if (!WsMedia || !WsMedia.createAudioReceiver) return;
            if (!sessionAudioCtx) {
                sessionAudioCtx = new AudioContext();
                sessionAudioCtx.resume().catch(() => {});
            }
            let entry = sessionAudioReceivers.get(from);
            if (!entry) {
                const receiver = WsMedia.createAudioReceiver({ ctx: sessionAudioCtx });
                receiver.output.connect(sessionAudioCtx.destination);
                entry = { receiver, element: null };
                sessionAudioReceivers.set(from, entry);
            }
            entry.receiver.push(meta, data);
        });

        socket.on('mesh:relay-offer', ({ from, to, offer }) => {
            if (myRole !== 'host' && myRole !== 'broadcaster') return;
            handleMeshRelayOffer(from, to, offer);
        });

        socket.on('mesh:relay-answer', ({ from, to, answer }) => {
            // Answer to our relay offer
        });

        socket.on('mesh:relay-ice', ({ from, to, candidate }) => {
            // ICE candidate for mesh
        });

        socket.on('session:full', () => {
            setStatus(broadcastPill, 'err.session-full', 'err');
        });

        socket.on('control:permission', ({ enabled } = {}) => {
            controlAllowed = Boolean(enabled);
            if (myRole !== 'broadcaster') {
                keyPad.hidden = !controlAllowed;
                setText(viewerPill, controlAllowed ? 'keys.allowed' : 'keys.waitingApproval');
            }
            setText(btnControlToggle, controlAllowed ? 'control.revoke' : 'control.allow');
        });
    }

    function stopIncoming() {
        for (const entry of incomingStreams.values()) {
            if (entry.pc) { try { entry.pc.close(); } catch { /* ignore */ } }
            if (entry.ws) { try { entry.ws.stop(); } catch { /* ignore */ } }
        }
        incomingStreams.clear();
        incomingStudentId = null;
        if (selectedBroadcastId && !['self', 'room'].includes(String(selectedBroadcastId))) {
            selectedBroadcastId = null;
        }
        if (remoteVideo) remoteVideo.srcObject = null;
        renderLivePage();
    }

    // Buttons that never change their behaviour, bound once so a second visit to
    // the broadcast page cannot attach the same handler twice.
    function bindPageControls() {
        btnReceiverPause.addEventListener('click', () => {
            isPaused = !isPaused;
            if (remoteVideo) remoteVideo.muted = isPaused;
            btnReceiverPause.textContent = isPaused ? '▶' : '⏸';
        });

        btnFullscreen.addEventListener('click', toggleFullscreen);

        btnControlToggle.addEventListener('click', () => {
            if (!socket || !socket.connected) return;
            socket.timeout(5000).emit('student:permission', { enabled: !controlAllowed }, (error, response) => {
                if (error || !response || !response.ok) {
                    setStatus(broadcastPill, errorKey(response, 'control.failed'), 'err');
                    return;
                }
                controlAllowed = Boolean(response.enabled);
                setText(btnControlToggle, controlAllowed ? 'control.revoke' : 'control.allow');
            });
        });

        keyPad.addEventListener('click', (event) => {
            const button = event.target.closest('button[data-key]');
            if (!button || !sessionBroadcasterId || !socket || !socket.connected) return;
            socket.emit('host:key', { studentId: sessionBroadcasterId, key: button.dataset.key });
        });

        btnBackToWelcome.addEventListener('click', () => {
            stopIncoming();
            stopLocalBroadcast();
            stopSessionAudio();
            showPane('welcome', true);
        });

        // The one merged button under Create opens the live page. Back closes an
        // open comments area first, then returns without discarding the picture.
        btnOpenLive.addEventListener('click', () => openLivePage(true));
        btnBackFromLive.addEventListener('click', () => {
            if (selfPreviewOpen) return closeSelfPreview();
            if (!liveComments.hidden) return setLiveComments(false);
            showPane('welcome');
        });
        btnToggleLiveComments.addEventListener('click', () => setLiveComments(liveComments.hidden));
        btnPreviewOwnBroadcast.addEventListener('click', openSelfPreview);
        btnCloseSelfPreview.addEventListener('click', closeSelfPreview);
        btnFloatingMic.addEventListener('click', toggleFloatingMic);
        btnEndInlineBroadcast.addEventListener('click', () => {
            if (selfPreviewOpen) closeSelfPreview();
            if (RoomInline) RoomInline.end();
            roomActive = false;
            roomParticipants = [];
            roomComments = [];
            selectedBroadcastId = null;
            renderLivePage();
            showPane('welcome');
        });

        liveCommentForm.addEventListener('submit', async (event) => {
            event.preventDefault();
            const text = liveCommentInput.value.trim();
            if (!text || !RoomInline || !RoomInline.active) {
                return setStatus(liveOwnerStatus, 'err.not-in-room', 'err');
            }
            const result = await RoomInline.sendComment(text);
            if (!result.ok) return setStatus(liveOwnerStatus, `err.${result.error}`, 'err');
            liveCommentInput.value = '';
        });
        liveCommentInput.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                liveCommentForm.requestSubmit();
            }
        });

        btnDrawerFullscreen.addEventListener('click', togglePresentation);
        btnDrawerCast.addEventListener('click', togglePresentation);
    }

    // ---------- Comments: a bounded sibling of the picture ----------
    function makeRoomComment(comment) {
        const item = document.createElement('div');
        item.className = `comment ${comment.isOwner ? 'owner' : ''}`;
        const head = document.createElement('div');
        head.className = 'comment-head';
        const name = document.createElement('strong');
        name.textContent = comment.name;
        const time = document.createElement('small');
        time.textContent = new Date(comment.at).toLocaleTimeString(I18n.lang === 'ar' ? 'ar' : 'en', {
            hour: '2-digit', minute: '2-digit'
        });
        head.append(name, time);
        const text = document.createElement('p');
        text.textContent = comment.text;
        item.append(head, text);
        return item;
    }

    function renderRoomComments() {
        if (!liveCommentList) return;
        liveCommentList.replaceChildren(...roomComments.map(makeRoomComment));
        liveNoComments.hidden = roomComments.length > 0;
        liveCommentList.scrollTop = liveCommentList.scrollHeight;
    }

    function appendRoomComment(comment) {
        if (!comment || roomComments.some((item) => item.id === comment.id)) return;
        roomComments.push(comment);
        if (roomComments.length > 200) roomComments.shift();
        renderRoomComments();
    }

    function setLiveComments(open) {
        if (!liveComments) return;
        liveComments.hidden = !open;
        btnToggleLiveComments.setAttribute('aria-expanded', String(Boolean(open)));
        btnToggleLiveComments.classList.toggle('active', Boolean(open));
        if (open) renderRoomComments();
    }

    // Only broadcasts that can actually be watched are listed. A live thumbnail
    // is animated instead of pretending to be a captured still of a screen.
    function broadcastEntries() {
        const entries = [];
        if (selfPreviewOpen && selfPreviewReceiver) {
            entries.push({ id: 'self-preview', name: t('room.previewMine'), stream: selfPreviewReceiver.stream });
        }
        if (broadcastMode === 'single') {
            const owner = roomParticipants.find((person) => person.isOwner);
            const name = (owner && owner.name) || t('mesh.hostName');
            if (RoomInline && RoomInline.stream) {
                entries.push({ id: 'room', name, stream: RoomInline.stream });
            } else if (roomReceiver) {
                entries.push({ id: 'room', name, stream: roomReceiver.stream });
            } else if (selfVideo.srcObject && selfVideo.srcObject.getVideoTracks().length) {
                entries.push({ id: 'self', name: t('mesh.hostName'), stream: selfVideo.srcObject });
            } else if (remoteVideo.srcObject && remoteVideo.srcObject.getVideoTracks().length) {
                entries.push({ id: 'incoming', name: activeTitle(), stream: remoteVideo.srcObject });
            }
            return entries;
        }
        const students = (sessionState && sessionState.students) || [];
        for (const student of students) {
            if (student.id === myStudentId || !student.isSharing || student.isPaused) continue;
            const received = incomingStreams.get(String(student.id));
            entries.push({
                id: student.id,
                name: student.title || t('mesh.hostName'),
                stream: (received && received.stream) || null
            });
        }
        if (outStream && outStream.getVideoTracks().length) {
            entries.push({ id: 'self', name: t('mesh.hostName'), stream: outStream });
        }
        return entries;
    }

    function makeBroadcastCard(entry) {
        const li = document.createElement('li');
        li.className = 'drawer-item';
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'live-card-button';
        const thumb = document.createElement('span');
        thumb.className = 'live-thumb';
        const badge = document.createElement('span');
        badge.className = 'live-badge';
        setText(badge, 'mesh.drawerLiveNow');
        const name = document.createElement('span');
        name.className = 'live-card-name';
        name.textContent = entry.name;
        thumb.append(badge);
        button.append(thumb, name);
        button.addEventListener('click', () => selectBroadcast(entry));
        li.append(button);
        return li;
    }

    function makeSuggestion(entry) {
        const li = document.createElement('li');
        li.className = 'drawer-item';
        if (String(entry.id) === String(selectedBroadcastId)) li.classList.add('is-active');
        const name = document.createElement('span');
        name.className = 'name';
        name.textContent = entry.name;
        const badge = document.createElement('span');
        badge.className = 'live-badge';
        setText(badge, 'mesh.drawerLiveNow');
        li.append(name, badge);
        li.addEventListener('click', () => selectBroadcast(entry));
        return li;
    }

    function selectBroadcast(entry) {
        const id = String(entry.id);
        const received = incomingStreams.get(id);
        selectedBroadcastId = id;
        drawerVideoTitle.textContent = entry.name;
        if (received) incomingStudentId = id;
        const stream = entry.stream || (received && received.stream);
        if (stream) {
            if (received) remoteVideo.srcObject = stream;
            drawerVideo.srcObject = stream;
            if (received) {
                viewerTitle.textContent = activeTitle();
                setText(viewerPill, 'recv.viewing');
            }
        } else {
            drawerVideo.srcObject = null;
            if (socket && socket.connected && received !== undefined) {
                // Ask the hosting device to send this broadcast's picture to us.
                socket.emit('host:select', { studentId: id });
            }
        }
        renderLivePage();
    }

    function renderLivePage() {
        if (!livePage || livePage.hidden) return;
        const entries = broadcastEntries();
        const selected = entries.find((entry) => String(entry.id) === String(selectedBroadcastId));
        liveBrowse.hidden = Boolean(selected);
        liveWatch.hidden = !selected;
        liveWatch.classList.toggle('single', entries.length < 2);
        if (selected && selected.stream && drawerVideo.srcObject !== selected.stream) {
            drawerVideo.srcObject = selected.stream;
        }
        if (!selected) drawerVideo.srcObject = null;
        drawerEmpty.hidden = entries.length > 0;
        drawerList.replaceChildren(...entries.map(makeBroadcastCard));
        drawerSuggestions.replaceChildren(...entries
            .filter((entry) => String(entry.id) !== String(selectedBroadcastId))
            .map(makeSuggestion));
        btnEndInlineBroadcast.hidden = !(RoomInline && RoomInline.active);
        btnCloseSelfPreview.hidden = !selfPreviewOpen;
        btnPreviewOwnBroadcast.hidden = !(broadcastMode === 'single' && RoomInline && RoomInline.active
            && RoomInline.role === 'owner' && !selfPreviewOpen);
        syncFloatingMic();
        renderRoomComments();
    }

    async function openLivePage(browseFirst = false) {
        if (browseFirst) {
            selectedBroadcastId = null;
            if (broadcastMode === 'single' && sessionCode && RoomInline && !RoomInline.active) {
                const started = await startInlineBroadcast();
                if (!started) return;
                selectedBroadcastId = 'room';
            }
        }
        showPane('live');
    }

    function stopRoomReceiver() {
        if (roomReceiver) roomReceiver.stop();
        roomReceiver = null;
        if (selectedBroadcastId === 'room') {
            drawerVideo.srcObject = null;
            selectedBroadcastId = null;
        }
        renderLivePage();
    }

    // ----- host self-preview: the processed picture viewers actually receive -----
    function openSelfPreview() {
        if (!RoomInline || !RoomInline.active || RoomInline.role !== 'owner') {
            return setStatus(liveOwnerStatus, 'err.not-in-room', 'err');
        }
        if (!WsMedia || !WsMedia.createVideoReceiver) return;
        if (!selfPreviewReceiver) {
            selfPreviewReceiver = WsMedia.createVideoReceiver({
                onNeedKeyframe: () => { if (socket && socket.connected) socket.emit('room:keyframe'); }
            });
        }
        selfPreviewOpen = true;
        RoomInline.setSelfPreview(true);
        if (!sessionAudioCtx) {
            sessionAudioCtx = new AudioContext();
            sessionAudioCtx.resume().catch(() => {});
        }
        selectedBroadcastId = 'self-preview';
        setText(drawerVideoTitle, 'room.previewMine');
        renderLivePage();
        setStatus(liveOwnerStatus, 'room.previewing', 'ok');
    }

    function closeSelfPreview() {
        if (RoomInline && RoomInline.active) RoomInline.setSelfPreview(false);
        selfPreviewOpen = false;
        if (selfPreviewReceiver) {
            selfPreviewReceiver.stop();
            selfPreviewReceiver = null;
        }
        const previewAudio = sessionAudioReceivers.get('owner');
        if (previewAudio) {
            previewAudio.receiver.stop();
            sessionAudioReceivers.delete('owner');
        }
        if (selectedBroadcastId === 'self-preview') selectedBroadcastId = null;
        if (liveOwnerStatus) liveOwnerStatus.textContent = '';
        renderLivePage();
    }

    // ----- floating microphone: independent of who is sharing the screen -----
    function sessionIsActive() {
        // Link creation and joining both run inside the page through RoomInline;
        // a viewer has no main-window session socket, so its own room is the gate.
        if (RoomInline && RoomInline.active) return true;
        return Boolean(sessionCode && socket && socket.connected && (myRole || roomActive || isBroadcasting));
    }

    function syncFloatingMic() {
        if (!btnFloatingMic) return;
        btnFloatingMic.hidden = !sessionIsActive();
        const inlineMic = Boolean(RoomInline && RoomInline.active && RoomInline.micOn);
        const on = inlineMic || sessionMicOn;
        btnFloatingMic.setAttribute('aria-pressed', String(on));
        btnFloatingMic.classList.toggle('active', on);
        const label = t(on ? 'room.micOff' : 'room.micOn');
        btnFloatingMic.title = label;
        btnFloatingMic.setAttribute('aria-label', label);
    }

    // Muting your own microphone must not stop hearing everybody else.
    function stopSessionMic() {
        if (sessionMicSender) {
            sessionMicSender.stop();
            sessionMicSender = null;
        }
        if (sessionMicStream) {
            sessionMicStream.getTracks().forEach((track) => track.stop());
            sessionMicStream = null;
        }
        sessionMicOn = false;
    }

    function stopSessionAudio() {
        stopSessionMic();
        for (const entry of sessionAudioReceivers.values()) entry.receiver.stop();
        sessionAudioReceivers.clear();
        if (sessionAudioCtx && sessionAudioCtx.state !== 'closed') {
            sessionAudioCtx.close().catch(() => {});
        }
        sessionAudioCtx = null;
    }

    async function toggleSessionMic() {
        if (sessionMicOn) {
            stopSessionMic();
            syncFloatingMic();
            return;
        }
        if (!WsMedia || !WsMedia.createAudioSender || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            return setStatus(liveOwnerStatus, 'room.micDenied', 'err');
        }
        try {
            sessionMicStream = await navigator.mediaDevices.getUserMedia({
                audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
                video: false
            });
            if (!sessionAudioCtx) {
                sessionAudioCtx = new AudioContext();
                sessionAudioCtx.resume().catch(() => {});
            }
            // The link creator is the host window, not a session student, but their
            // voice still reaches every viewer of the link they created.
            const audioEvent = myRole === 'host' ? 'host:audio' : 'student:audio';
            sessionMicSender = WsMedia.createAudioSender({
                track: sessionMicStream.getAudioTracks()[0],
                send: (meta, data) => { if (socket && socket.connected) socket.emit(audioEvent, meta, data); },
                isBacklogged: WsMedia.backlogOf(socket, 40)
            });
            sessionMicOn = true;
            setStatus(liveOwnerStatus, 'room.micOn', 'ok');
        } catch (error) {
            console.error('session mic', error);
            stopSessionAudio();
            setStatus(liveOwnerStatus, 'room.micDenied', 'err');
        }
        syncFloatingMic();
    }

    async function toggleFloatingMic() {
        if (RoomInline && RoomInline.active) {
            await RoomInline.setMic(!RoomInline.micOn);
        } else {
            await toggleSessionMic();
        }
        syncFloatingMic();
    }

    function syncPresentationButtons() {
        const castKey = presenting ? 'video.restore' : 'video.cast';
        const fullKey = presenting ? 'video.restore' : 'video.full';
        setText(btnDrawerCast, castKey);
        setText(btnDrawerFullscreen, fullKey);
    }

    // One action for both buttons: show the live picture on the presentation
    // display, or bring the window back. The main process keeps the taskbar and
    // the window frame visible, so the close button never disappears.
    async function togglePresentation() {
        if (!hasBridge || !api.presentOnDisplay) return;
        const result = presenting
            ? (api.restoreDisplay ? await api.restoreDisplay() : { ok: false })
            : await api.presentOnDisplay();
        if (!result || !result.ok) return setStatus(meshCreateStatus, 'err.no-display', 'err');
        presenting = Boolean(result.presenting);
        syncPresentationButtons();
        setStatus(meshCreateStatus, presenting ? 'pub.opened' : 'video.restored', 'ok');
    }

    function setupRelayUI() {
        // The relay negotiation is not implemented end-to-end; do not offer a
        // control that would fail. Viewers still watch through the host.
        relayControl.hidden = true;
        viewerRelayControl.hidden = true;
    }

    // ---------- Broadcaster: sharing starts with the join itself ----------
    async function startScreenBroadcast() {
        if (!socket || !socket.connected) return;
        if (myRole === 'host') return;
        if (myRole === 'viewer' && sessionBroadcasterId) return;
        if (isBroadcasting || outStream) return;

        try {
            outStream = await navigator.mediaDevices.getDisplayMedia({
                video: { frameRate: { ideal: 60, max: 60 }, width: { ideal: 1920, max: 1920 }, height: { ideal: 1080, max: 1080 } },
                audio: false
            });
            selfVideo.srcObject = outStream;
            selfLabel.textContent = t('mesh.broadcaster');

            socket.emit('student:start');
            isBroadcasting = true;
            btnStopBroadcast.hidden = false;
            setText(broadcastPill, 'mesh.broadcasting');
            startOutgoingWebRTC();

            outStream.getVideoTracks()[0].addEventListener('ended', () => {
                stopLocalBroadcast();
            });
        } catch (err) {
            console.error('capture', err);
            setStatus(broadcastPill, 'send.captureFailed', 'err');
        }
    }

    btnStopBroadcast.addEventListener('click', () => {
        stopLocalBroadcast();
    });

    function stopLocalBroadcast() {
        isBroadcasting = false;
        if (controlAllowed && socket && socket.connected) {
            socket.emit('student:permission', { enabled: false }, () => {});
            controlAllowed = false;
            keyPad.hidden = true;
            setText(btnControlToggle, 'control.allow');
        }
        if (outStream) {
            outStream.getTracks().forEach(t => t.stop());
            outStream = null;
        }
        if (outPC) {
            outPC.close();
            outPC = null;
        }
        if (wsQuality) {
            wsQuality.stop();
            wsQuality = null;
        }
        if (outWsSender) {
            outWsSender.stop();
            outWsSender = null;
        }
        selfVideo.srcObject = null;
        btnStopBroadcast.hidden = true;
        setText(broadcastPill, 'mesh.paused');
        if (socket && socket.connected) {
            socket.emit('student:stop');
        }
    }

    async function startOutgoingWebRTC() {
        const pc = new RTCPeerConnection({ iceServers: iceServersFor(networkMode === 'global') });
        outPC = pc;
        outStream.getTracks().forEach(track => pc.addTrack(track, outStream));
        // A generous ceiling gives congestion control room for 1080p at 60 fps;
        // WebRTC still steps down on its own when the path gets busy.
        const videoSender = pc.getSenders().find((s) => s.track && s.track.kind === 'video');
        if (videoSender) {
            const params = videoSender.getParameters();
            if (!params.encodings || !params.encodings.length) params.encodings = [{}];
            params.encodings[0].maxBitrate = networkMode === 'global' ? 6000000 : 8000000;
            videoSender.setParameters(params).catch(() => {});
        }

        pc.onicecandidate = (ev) => {
            if (ev.candidate && socket && socket.connected) {
                socket.emit('student:ice', { studentId: myStudentId, candidate: ev.candidate });
            }
        };

        try {
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            socket.emit('student:offer', { studentId: myStudentId, offer });
            // UDP can be blocked without ever producing a "failed" state. If no
            // direct path is up shortly, start the WebSocket fallback.
            const fallbackTimer = setTimeout(() => {
                if (outPC === pc && pc.connectionState !== 'connected') switchToWebSocket();
            }, DIRECT_TIMEOUT_MS);
            pc.onconnectionstatechange = () => {
                if (pc.connectionState === 'connected') clearTimeout(fallbackTimer);
                if (pc.connectionState === 'failed') {
                    clearTimeout(fallbackTimer);
                    switchToWebSocket();
                }
            };
        } catch (err) {
            console.error('outgoing offer', err);
        }
    }

    function switchToWebSocket() {
        if (outWsSender || !outStream || !WsMedia) return;
        // Keep a single transport: a direct path that connects late would send a
        // second copy of the video and fight the received stream for the tile.
        if (outPC) { outPC.close(); outPC = null; }
        // Start at the best quality on a LAN and at the safer default globally.
        // From there the socket's send queue drives the bitrate and resolution.
        const controller = QualityApi && QualityApi.createQualityController
            ? QualityApi.createQualityController({
                mode: networkMode,
                initialBitrate: networkMode === 'global' ? QualityApi.INITIAL_BITRATE : QualityApi.MAX_BITRATE
            })
            : null;
        const backlog = WsMedia.backlogOf(socket);
        outWsSender = WsMedia.createVideoSender({
            track: outStream.getVideoTracks()[0],
            send: (meta, data) => socket && socket.emit('student:media', meta, data),
            isBacklogged: backlog,
            bitrate: controller ? controller.state.maxBitrate : undefined
        });
        if (controller && QualityApi.createBacklogAdapter) {
            wsQuality = QualityApi.createBacklogAdapter({
                controller,
                backlog,
                apply: (decision) => { if (outWsSender) outWsSender.setQuality(decision); }
            });
            wsQuality.start();
        }
        // The host must be told on both fallback paths (timeout and failed ICE).
        if (socket && socket.connected) socket.emit('student:transport', { mode: 'ws' });
    }

    // ---------- Viewer: receive broadcast ----------
    function handleIncomingOffer(studentId, offer) {
        const id = String(studentId || '');
        const entry = incomingFor(id);
        if (!entry) return;
        if (entry.pc) entry.pc.close();
        const pc = new RTCPeerConnection({ iceServers: iceServersFor(networkMode === 'global') });
        entry.pc = pc;

        pc.ontrack = (ev) => {
            if (ev.streams && ev.streams[0]) {
                entry.stream = ev.streams[0];
                showIncomingStream(id, entry.stream);
            }
        };

        pc.onicecandidate = (ev) => {
            if (ev.candidate && socket && socket.connected) {
                socket.emit('host:ice', { studentId: id, candidate: ev.candidate });
            }
        };

        pc.setRemoteDescription(new RTCSessionDescription(offer)).then(() => {
            return pc.createAnswer();
        }).then(answer => {
            return pc.setLocalDescription(answer);
        }).then(() => {
            socket.emit('host:answer', { studentId: id, answer });
        }).catch(console.error);
    }

    // ---------- Mesh relay ----------
    async function handleMeshRelayOffer(from, to, offer) {
        // We act as relay: create PC to forward to the child viewer
        const relayPc = new RTCPeerConnection({ iceServers: iceServersFor(networkMode === 'global') });
        // We need our own screen stream to forward. For simplicity, if we are the broadcaster,
        // we forward our outStream. If we are a viewer in relay mode, we would need to re-encode.
        // Here we only support broadcaster-as-relay for MVP.
        if (outStream) {
            outStream.getTracks().forEach(track => relayPc.addTrack(track, outStream));
        }
        relayPc.onicecandidate = (ev) => {
            if (ev.candidate && socket && socket.connected) {
                socket.emit('mesh:relay-ice', { from: myStudentId, to, candidate: ev.candidate });
            }
        };
        try {
            const answer = await relayPc.createAnswer();
            await relayPc.setLocalDescription(answer);
            socket.emit('mesh:relay-answer', { from: myStudentId, to, answer });
            // Tell server to attach child
            socket.emit('mesh:attach-child', { parentId: myStudentId, childId: to });
        } catch (err) {
            console.error('relay answer', err);
        }
    }

    // ---------- ICE servers ----------
    function iceServersFor(global) {
        return global && hostInfo && Array.isArray(hostInfo.iceServers) ? hostInfo.iceServers : [];
    }

    // ---------- Fullscreen / Floating ----------
    function toggleFullscreen() {
        if (!document.fullscreenElement) {
            document.documentElement.requestFullscreen().catch(() => {});
        } else {
            document.exitFullscreen().catch(() => {});
        }
    }

    // ---------- Socket.io-client global for HTML ----------
    window.io = window.io || (typeof require !== 'undefined' ? require('socket.io-client') : null);

    // ---------- Boot ----------
    I18n.apply(document);
    syncPresentationButtons();
    meshUnlimited.disabled = false;
    meshMaxViewers.disabled = meshUnlimited.checked;
    setText(meshKindHint, 'mesh.kindManyHint');
    bindPageControls();
    showPane('welcome', true);

    // If running in preview (no Electron bridge), disable host-only actions.
    if (!hasBridge) {
        meshCreateBtn.disabled = true;
        meshJoinBtn.disabled = true;
        setStatus(meshCreateStatus, 'send.desktopOnly', 'err');
        setStatus(meshJoinStatus, 'send.desktopOnly', 'err');
    }

})();