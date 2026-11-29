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
        openRoom: async () => ({ ok: false }),
        setOutgoingState() {},
        onRoomOwnerState() {}
    };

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
    const meshPassword = $('meshPassword');
    const meshMaxViewers = $('meshMaxViewers');
    const meshNetworkMode = $('meshNetworkMode');
    const meshBroadcastKind = $('meshBroadcastKind');
    const meshKindHint = $('meshKindHint');
    const meshUnlimited = $('meshUnlimited');
    const meshUnlimitedWrap = $('meshUnlimitedWrap');
    const meshDuration = $('meshDuration');
    const meshCreateBtn = $('meshCreateBtn');
    const meshCreateStatus = $('meshCreateStatus');
    const meshLinkBox = $('meshLinkBox');
    const meshLinkText = $('meshLinkText');
    const meshCopyLinkBtn = $('meshCopyLinkBtn');
    const meshCancelLinkBtn = $('meshCancelLinkBtn');
    const meshReachNote = $('meshReachNote');

    // Join form
    const meshJoinLink = $('meshJoinLink');
    const meshJoinPassword = $('meshJoinPassword');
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
    const btnViewIncoming = $('btnViewIncoming');
    const waitingText = $('waitingText');
    // "View live broadcast" on the create-link page opens the same live window
    const btnViewLive = $('btnViewLive');
    const btnBackToWelcome = $('btnBackToWelcome');

    // One merged session: side panel and the current-broadcasts drawer.
    const sessionSidePanel = $('sessionSidePanel');
    const sessionSideHeading = $('sessionSideHeading');
    const sessionSideList = $('sessionSideList');
    const sessionSideEmpty = $('sessionSideEmpty');
    const broadcastsDrawer = $('broadcastsDrawer');
    const liveBrowse = $('liveBrowse');
    const liveWatch = $('liveWatch');
    const drawerList = $('drawerList');
    const drawerSuggestions = $('drawerSuggestions');
    const drawerEmpty = $('drawerEmpty');
    const drawerVideo = $('drawerVideo');
    const drawerVideoTitle = $('drawerVideoTitle');
    const btnCloseDrawer = $('btnCloseDrawer');
    const btnDrawerFullscreen = $('btnDrawerFullscreen');
    const btnDrawerCast = $('btnDrawerCast');

    // ---------- State ----------
    let hostInfo = null;
    let socket = null;
    let myRole = null; // 'host' | 'broadcaster' | 'viewer' | 'relay'
    let myStudentId = null;
    let sessionCode = null;
    let sessionPassword = null;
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
    let roomReceiver = null;
    let sessionBroadcasterId = null;
    let controlAllowed = false;
    let presenting = false;
    let selectedBroadcastId = null;

    const WsMedia = window.LabShowWsMedia;
    const QualityApi = window.AdaptiveQuality;
    // Direct WebRTC on a local network connects in a few hundred milliseconds.
    // Waiting longer only delays the picture on networks that block UDP, where
    // ICE never connects at all.
    const DIRECT_TIMEOUT_MS = 2000;

    // ---------- Helpers ----------
    function showPane(name) {
        welcomePane.hidden = name !== 'welcome';
        broadcastPane.hidden = name !== 'broadcast';
        if (name === 'welcome') showWelcomeTab('create');
        if (name === 'broadcast') I18n.apply(document);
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
        renderDrawer();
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

    // The public broadcast window is opened as soon as the link is created; there is
    // no separate "start broadcasting" step or extra confirmation.
    async function openBroadcastWindow(title) {
        if (!hasBridge || !sessionCode || broadcastMode !== 'single') return false;
        const result = await api.openRoom({
            role: 'owner',
            fromSession: 1,
            title: title || t('mesh.defaultTitle'),
            name: t('mesh.hostName'),
            mode: networkMode === 'global' ? 'global' : 'local',
            duration: Number(meshDuration.value),
            publicMaxViewers
        });
        return Boolean(result && result.ok);
    }

    bindSegmented(meshNetworkMode);
    bindSegmented(meshBroadcastKind, 'kind', (kind) => {
        broadcastMode = kind === 'single' ? 'single' : 'many';
        // The viewer limit is a property of the broadcast, not of the layout:
        // typing a number or ticking the public box works in both layouts.
        meshUnlimited.disabled = false;
        meshMaxViewers.disabled = meshUnlimited.checked;
        setText(meshKindHint, broadcastMode === 'single' ? 'mesh.kindSingleHint' : 'mesh.kindManyHint');
        setText(sessionSideHeading, 'mesh.sideHeading');
        renderSidePanel();
    });
    meshUnlimited.addEventListener('change', () => {
        meshMaxViewers.disabled = meshUnlimited.checked;
    });
    meshCreateBtn.addEventListener('click', async () => {
        if (!hasBridge) return setStatus(meshCreateStatus, 'send.desktopOnly', 'err');
        const title = meshTitle.value.trim() || t('mesh.defaultTitle');
        const password = meshPassword.value.trim();
        broadcastMode = segmentValue(meshBroadcastKind, 'kind', 'many') === 'single' ? 'single' : 'many';
        // Private broadcasts have a bounded direct path; a single public broadcast
        // may be unlimited, exactly as the owner chose.
        const maxViewersVal = Math.min(20, Math.max(1, Number(meshMaxViewers.value) || 20));
        publicMaxViewers = meshUnlimited.checked ? 0 : Math.min(1000, Math.max(1, Number(meshMaxViewers.value) || 20));
        const mode = segmentValue(meshNetworkMode);
        const duration = Number(meshDuration.value);

        meshCreateBtn.disabled = true;
        I18n.setText(meshCreateBtn, 'recv.generating');
        setStatus(meshCreateStatus, 'recv.generating');

        try {
            const info = await api.getHostInfo();
            if (!info) throw new Error('no-host-info');
            hostInfo = info;
            networkMode = mode;
            maxViewers = maxViewersVal;

            // Connect to local host
            await connectToHost(info.port, info.hostSecret);

            // Create session as host
            socket.timeout(15000).emit('host:create', {
                title,
                durationMinutes: duration,
                networkMode: mode,
                username: t('mesh.hostName'),
                password: password || '',
                maxViewers: maxViewersVal,
                broadcastMode,
                publicMaxViewers,
                protocolVersion: window.LabShowProtocol ? window.LabShowProtocol.PROTOCOL_VERSION : undefined
            }, (error, response) => {
                meshCreateBtn.disabled = false;
                I18n.setText(meshCreateBtn, 'mesh.create');
                if (error || !response || !response.ok) {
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
                sessionPassword = password || '';
                const link = response.session.globalUrl;
                if (!link) {
                    setStatus(meshCreateStatus, 'mesh.linkFailed', 'err');
                    return;
                }
                meshLinkText.textContent = link;
                meshLinkBox.hidden = false;
                setStatus(meshCreateStatus, 'mesh.linkCreated', 'ok');
                myRole = 'host';
                broadcastMeta.textContent = `${t('mesh.host')} · ${sessionCode}`;
                btnViewIncoming.hidden = broadcastMode !== 'many';
                btnViewLive.hidden = broadcastMode !== 'single';
                sessionState = response.session;
                selectedBroadcastId = null;
                incomingStudentId = null;
                roomActive = Boolean(response.room);
                roomParticipants = response.room && Array.isArray(response.room.participants)
                    ? response.room.participants : [];
                sessionSidePanel.hidden = false;
                renderSidePanel();
                // Attach signaling listeners now so an early offer is not lost while
                // the host is still on the link page.
                setupBroadcastUI();
                // Show the current picture and the joined names immediately, and start
                // a one-to-many broadcast without a separate start button.
                openBroadcastsDrawer(true);
                if (broadcastMode === 'single') openBroadcastWindow(title);
            });
        } catch (err) {
            meshCreateBtn.disabled = false;
            I18n.setText(meshCreateBtn, 'mesh.create');
            setStatus(meshCreateStatus, 'mesh.linkFailed', 'err');
            console.error('create link', err);
        }
    });

    meshCopyLinkBtn.addEventListener('click', () => copyText(meshLinkText.textContent, meshCreateStatus));

    // Cancel the created link
    meshCancelLinkBtn.addEventListener('click', () => {
        if (!socket || !socket.connected) return;
        if (!window.confirm(t('mesh.cancelLinkConfirm'))) return;
        if (socket) socket.emit('host:delete');
        meshLinkBox.hidden = true;
        meshLinkText.textContent = '';
        btnViewIncoming.hidden = true;
        btnViewLive.hidden = true;
        sessionSidePanel.hidden = true;
        broadcastsDrawer.hidden = true;
        roomActive = false;
        roomParticipants = [];
        sessionState = null;
        selectedBroadcastId = null;
        incomingStudentId = null;
        stopRoomReceiver();
        renderSidePanel();
        myRole = null;
        setStatus(meshCreateStatus, 'mesh.cancelLinkSuccess', 'ok');
        showPane('welcome');
    });

    // Join via link
    meshJoinBtn.addEventListener('click', async () => {
        if (!hasBridge) return setStatus(meshJoinStatus, 'send.desktopOnly', 'err');
        const rawLink = meshJoinLink.value.trim();
        const password = meshJoinPassword.value.trim();
        const name = meshJoinName.value.trim() || t('mesh.viewerName');

        const parsed = Links.parseLink(rawLink);
        if (!parsed) return setStatus(meshJoinStatus, 'mesh.badLink', 'err');

        // A room link opens the separate public-broadcast window.
        if (parsed.kind === 'room') {
            meshJoinBtn.disabled = true;
            const result = await api.openRoom({
                role: 'viewer',
                host: parsed.host, port: parsed.port, web: parsed.webUrl,
                code: parsed.code, token: parsed.token,
                mode: parsed.mode === 'global' ? 'global' : 'local',
                name,
                password
            });
            meshJoinBtn.disabled = false;
            if (!result || !result.ok) return setStatus(meshJoinStatus, 'mesh.roomFailed', 'err');
            return setStatus(meshJoinStatus, 'pub.opened', 'ok');
        }

        meshJoinBtn.disabled = true;
        I18n.setText(meshJoinBtn, 'recv.generating');
        setStatus(meshJoinStatus, 'recv.generating');

        try {
            const urls = Links.connectTargets(parsed);

            let connected = false;
            for (const url of urls) {
                try {
                    await tryConnect(url, parsed, password, name);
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

    async function tryConnect(url, parsed, password, name) {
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
            sessionCode = parsed.code;
            sessionPassword = password;
            networkMode = parsed.mode;
            // The server decides who presents; the link's username is part of the
            // global-session credential and must be forwarded exactly.
            await new Promise((resolve, reject) => {
                socket.timeout(10000).emit('student:join', {
                    code: parsed.code,
                    title: name,
                    username: parsed.username || '',
                    token: parsed.token || '',
                    password,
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
                    sessionCode = parsed.code;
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
            renderSidePanel();
            renderDrawer();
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
        });

        socket.on('session:expired', () => {
            setStatus(broadcastPill, 'recv.expired', 'err');
            stopIncoming();
            stopLocalBroadcast();
            stopRoomReceiver();
        });

        // The single public broadcast is delivered to this same page, so its names
        // and picture appear beside the link form instead of in a separate app.
        socket.on('room:state', (room) => {
            roomActive = Boolean(room);
            if (!room) {
                roomParticipants = [];
                stopRoomReceiver();
            }
            renderSidePanel();
            renderDrawer();
        });
        socket.on('room:participants', (participants) => {
            roomParticipants = Array.isArray(participants) ? participants : [];
            renderSidePanel();
            renderDrawer();
        });
        socket.on('room:video', (meta, data) => {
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
            renderDrawer();
        });
        socket.on('room:ended', () => {
            roomActive = false;
            roomParticipants = [];
            stopRoomReceiver();
            renderSidePanel();
            renderDrawer();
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
        renderDrawer();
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
            showPane('welcome');
        });

        // Every way of watching a broadcast opens the same live window at the end
        // of the page: browse first, then watch with the other broadcasts beside it.
        btnViewLive.addEventListener('click', () => openBroadcastsDrawer(true));

        // Host: the same live window is used for every broadcast sent through the link
        btnViewIncoming.addEventListener('click', () => openBroadcastsDrawer(true));

        btnCloseDrawer.addEventListener('click', () => { broadcastsDrawer.hidden = true; });
        broadcastsDrawer.addEventListener('click', (event) => {
            if (event.target === broadcastsDrawer) broadcastsDrawer.hidden = true;
        });
        btnDrawerFullscreen.addEventListener('click', togglePresentation);
        btnDrawerCast.addEventListener('click', togglePresentation);
    }

    // Only broadcasts that can actually be watched are listed. A live thumbnail
    // is animated instead of pretending to be a captured still of a screen.
    function broadcastEntries() {
        const entries = [];
        if (broadcastMode === 'single') {
            if (roomReceiver) {
                const owner = roomParticipants.find((person) => person.isOwner);
                entries.push({ id: 'room', name: (owner && owner.name) || t('mesh.hostName'), stream: roomReceiver.stream });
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
        renderDrawer();
    }

    function renderDrawer() {
        if (!broadcastsDrawer || broadcastsDrawer.hidden) return;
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
    }

    function openBroadcastsDrawer(browseFirst = false) {
        if (browseFirst) selectedBroadcastId = null;
        broadcastsDrawer.hidden = false;
        renderSidePanel();
        renderDrawer();
    }

    function updateInlineView() { renderDrawer(); }

    function stopRoomReceiver() {
        if (roomReceiver) roomReceiver.stop();
        roomReceiver = null;
        if (selectedBroadcastId === 'room') {
            drawerVideo.srcObject = null;
            selectedBroadcastId = null;
        }
        renderDrawer();
    }

    // One list, two meanings: live sources when several people send to this device,
    // viewer names when this device sends one public broadcast to everybody.
    function sideEntries(includeOwner = false) {
        if (broadcastMode === 'single') {
            const entries = roomParticipants.map((person) => ({
                id: person.id, name: person.name, live: false, owner: Boolean(person.isOwner)
            }));
            if (!includeOwner) return entries.filter((entry) => !entry.owner);
            if (!entries.some((entry) => entry.owner)) {
                entries.unshift({ id: 'owner', name: t('mesh.hostName'), live: false, owner: true });
            }
            return entries;
        }
        const entries = (sessionState && sessionState.students ? sessionState.students : [])
            .filter((student) => student.id !== myStudentId)
            .map((student) => ({ id: student.id, name: student.title, live: Boolean(student.isSharing && !student.isPaused) }));
        if (includeOwner) entries.unshift({ id: 'owner', name: t('mesh.hostName'), live: Boolean(outStream), owner: true });
        return entries;
    }

    function renderSidePanel() {
        if (!sessionSidePanel || !sessionSideList) return;
        sessionSidePanel.hidden = !sessionCode;
        setText(sessionSideHeading, 'mesh.sideHeading');
        const entries = sideEntries();
        sessionSideEmpty.hidden = entries.length > 0;
        sessionSideList.replaceChildren(...entries.map((entry) => {
            const li = document.createElement('li');
            li.className = 'session-item';
            const name = document.createElement('span');
            name.className = 'name';
            name.textContent = entry.name;
            const tag = document.createElement('span');
            tag.className = `tag${entry.live ? ' live' : ''}`;
            setText(tag, entry.live ? 'mesh.sideLive' : 'mesh.sideWaiting');
            li.append(name, tag);
            return li;
        }));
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
        broadcastsDrawer.hidden = true;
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
    showPane('welcome');

    // If running in preview (no Electron bridge), disable host-only actions.
    if (!hasBridge) {
        meshCreateBtn.disabled = true;
        meshJoinBtn.disabled = true;
        setStatus(meshCreateStatus, 'send.desktopOnly', 'err');
        setStatus(meshJoinStatus, 'send.desktopOnly', 'err');
    }

})();