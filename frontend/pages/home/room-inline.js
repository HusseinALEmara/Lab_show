// Public broadcast inside the main application page. This is the owner/viewer media
// path from pages/room/room.html without a second browser window: one socket registers as the
// room owner (or joins as a viewer), and the picture is handed to the live page.
(() => {
    'use strict';

    const WsMedia = window.LabShowWsMedia;
    const QualityApi = window.AdaptiveQuality;
    const OWNER_ID = 'owner';
    const DIRECT_TIMEOUT_MS = 2000;

    let socket = null;
    let role = null;
    let roomMode = 'local';
    let ended = false;
    let currentStream = null;
    let callbacks = {};
    let micStream = null;
    let micOn = false;

    // owner state
    let screenStream = null;
    let audioCtx = null;
    let ownerMicGain = null;
    let ownerVideoSender = null;
    let ownerQuality = null;
    let peers = new Map(); // viewerId -> { pc, dest, source, audioReceiver, audioSender, pending }

    // viewer state
    let viewerRelayIce = [];
    let viewerPc = null;
    let viewerWs = null;
    let viewerAudioEl = null;
    let viewerPending = [];
    let viewerFallbackTimer = null;

    function notifyStatus(key, type = '') {
        if (typeof callbacks.onStatus === 'function') callbacks.onStatus(key, type);
    }

    function notifyLive(stream) {
        currentStream = stream || null;
        if (typeof callbacks.onLive === 'function') callbacks.onLive(currentStream);
    }

    function notifyParticipants(list) {
        if (typeof callbacks.onParticipants === 'function') callbacks.onParticipants(list);
    }

    function notifyComments(list) {
        if (typeof callbacks.onComments === 'function') callbacks.onComments(list);
    }

    function notifyComment(comment) {
        if (typeof callbacks.onComment === 'function') callbacks.onComment(comment);
    }

    function failureKey(reply, fallback) {
        const error = reply && typeof reply.error === 'string' ? reply.error : '';
        return /^[a-z][a-z-]*$/.test(error) ? `err.${error}` : fallback;
    }

    function protocolVersion() {
        return window.LabShowProtocol ? window.LabShowProtocol.PROTOCOL_VERSION : undefined;
    }

    // The microphone is independent of the screen: it starts off and is only opened
    // when the person presses the floating button. In a room, the owner mixes every
    // voice into each viewer's audio line; a viewer sends its voice to the owner.
    async function openMic() {
        if (!micStream) {
            micStream = await navigator.mediaDevices.getUserMedia({
                audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
                video: false
            });
        }
        return micStream;
    }

    function viewerStartMic(track) {
        if (!track) return;
        if (viewerWs) {
            if (!viewerWs.mic && WsMedia) {
                viewerWs.mic = WsMedia.createAudioSender({
                    track,
                    send: (meta, data) => socket.emit('room:audio', meta, data),
                    isBacklogged: WsMedia.backlogOf(socket, 40)
                });
            }
            return;
        }
        const sender = viewerAudioSender();
        if (sender) sender.replaceTrack(track).catch(() => {});
    }

    function viewerStopMic() {
        if (viewerWs && viewerWs.mic) {
            viewerWs.mic.stop();
            viewerWs.mic = null;
        } else {
            const sender = viewerAudioSender();
            if (sender) sender.replaceTrack(null).catch(() => {});
        }
    }

    async function setMic(on) {
        try {
            const stream = on ? await openMic() : micStream;
            if (stream && role === 'owner' && audioCtx && ownerMicGain) {
                const track = stream.getAudioTracks()[0];
                if (!ownerMicGain.__source && track) {
                    ownerMicGain.__source = audioCtx.createMediaStreamSource(stream);
                    ownerMicGain.__source.connect(ownerMicGain);
                }
                ownerMicGain.gain.value = on ? 1 : 0;
            } else if (on && role === 'viewer') {
                viewerStartMic(stream && stream.getAudioTracks()[0]);
            } else if (!on && role === 'viewer' && stream) {
                viewerStopMic();
            }
            if (stream) stream.getAudioTracks().forEach((track) => { track.enabled = Boolean(on); });
            micOn = Boolean(on);
            if (socket && !ended) socket.emit('room:mic', { on: micOn });
            return micOn;
        } catch (error) {
            console.error('room mic', error);
            micOn = false;
            notifyStatus('room.micDenied', 'err');
            return false;
        }
    }

    function bindCommon() {
        socket.on('room:participants', notifyParticipants);
        socket.on('room:comment', notifyComment);
        socket.on('disconnect', () => {
            if (!ended) notifyStatus('room.disconnected', 'err');
        });
    }

    // ---------- owner ----------

    function connectVoice(source, dest) {
        try { source.connect(dest); } catch { /* already connected */ }
    }

    function applyOwnerBitrates() {
        const each = Math.max(300000, Math.min(8000000, Math.floor(24000000 / Math.max(1, peers.size))));
        for (const peer of peers.values()) {
            if (!peer.pc) continue;
            const sender = peer.pc.getSenders().find((item) => item.track && item.track.kind === 'video');
            if (!sender) continue;
            const parameters = sender.getParameters();
            if (!parameters.encodings || !parameters.encodings.length) parameters.encodings = [{}];
            parameters.encodings[0].maxBitrate = each;
            sender.setParameters(parameters).catch(() => {});
        }
    }

    function ownerRemoveViewer(viewerId) {
        const peer = peers.get(viewerId);
        if (!peer) return;
        peers.delete(viewerId);
        if (peer.pc) try { peer.pc.close(); } catch { /* closed */ }
        if (peer.source) try { peer.source.disconnect(); } catch { /* done */ }
        if (peer.sink) peer.sink.srcObject = null;
        if (peer.audioSender) peer.audioSender.stop();
        if (peer.audioReceiver) peer.audioReceiver.stop();
        try { ownerMicGain.disconnect(peer.dest); } catch { /* done */ }
        if (ownerVideoSender && !Array.from(peers.values()).some((item) => item.ws)) {
            ownerVideoSender.stop();
            ownerVideoSender = null;
            if (ownerQuality) { ownerQuality.stop(); ownerQuality = null; }
        }
        applyOwnerBitrates();
    }

    async function ownerAddViewer(viewerId) {
        if (!screenStream || !audioCtx || ended) return;
        ownerRemoveViewer(viewerId);
        const pc = new RTCPeerConnection({ iceServers: viewerRelayIce });
        const dest = audioCtx.createMediaStreamDestination();
        ownerMicGain.connect(dest);
        for (const other of peers.values()) if (other.source) connectVoice(other.source, dest);
        const peer = { pc, dest, source: null, sink: null, pending: [] };
        peers.set(viewerId, peer);

        const outStream = new MediaStream([
            screenStream.getVideoTracks()[0],
            dest.stream.getAudioTracks()[0]
        ]);
        outStream.getTracks().forEach((track) => pc.addTrack(track, outStream));

        pc.ontrack = (event) => {
            if (event.track.kind !== 'audio' || peers.get(viewerId) !== peer) return;
            const stream = event.streams[0] || new MediaStream([event.track]);
            peer.sink = new Audio();
            peer.sink.muted = true;
            peer.sink.srcObject = stream;
            peer.source = audioCtx.createMediaStreamSource(stream);
            peer.source.connect(audioCtx.destination);
            for (const [otherId, other] of peers) {
                if (otherId !== viewerId) connectVoice(peer.source, other.dest);
            }
        };
        pc.onicecandidate = (event) => {
            if (event.candidate) socket.emit('room:signal', { to: viewerId, data: { candidate: event.candidate } });
        };
        pc.onconnectionstatechange = () => {
            if (pc.connectionState === 'connected') applyOwnerBitrates();
        };
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        socket.emit('room:signal', { to: viewerId, data: { sdp: pc.localDescription } });
    }

    function ownerUseWebSocket(viewerId) {
        if (!WsMedia || !audioCtx || !screenStream || ended) return;
        ownerRemoveViewer(viewerId);
        const dest = audioCtx.createMediaStreamDestination();
        ownerMicGain.connect(dest);
        for (const other of peers.values()) if (other.source) connectVoice(other.source, dest);
        const audioReceiver = WsMedia.createAudioReceiver({ ctx: audioCtx });
        const peer = {
            ws: true, pc: null, dest, source: audioReceiver.output, sink: null,
            audioReceiver, audioSender: null
        };
        peers.set(viewerId, peer);
        audioReceiver.output.connect(audioCtx.destination);
        for (const [otherId, other] of peers) {
            if (otherId !== viewerId) connectVoice(audioReceiver.output, other.dest);
        }
        peer.audioSender = WsMedia.createAudioSender({
            track: dest.stream.getAudioTracks()[0],
            send: (meta, data) => socket.emit('room:audio-to', { ...meta, to: viewerId }, data),
            isBacklogged: WsMedia.backlogOf(socket, 60)
        });
        if (!ownerVideoSender) {
            const controller = QualityApi && QualityApi.createQualityController
                ? QualityApi.createQualityController({
                    mode: roomMode,
                    initialBitrate: roomMode === 'global' ? QualityApi.INITIAL_BITRATE : QualityApi.MAX_BITRATE
                })
                : null;
            const backlog = WsMedia.backlogOf(socket, 60);
            ownerVideoSender = WsMedia.createVideoSender({
                track: screenStream.getVideoTracks()[0],
                send: (meta, data) => socket.emit('room:video', meta, data),
                isBacklogged: backlog,
                bitrate: controller ? controller.state.maxBitrate : undefined
            });
            if (controller && QualityApi.createBacklogAdapter) {
                ownerQuality = QualityApi.createBacklogAdapter({
                    controller,
                    backlog,
                    apply: (decision) => { if (ownerVideoSender) ownerVideoSender.setQuality(decision); }
                });
                ownerQuality.start();
            }
        }
        ownerVideoSender.requestKeyframe();
    }

    async function ownerSignal(from, data) {
        const peer = peers.get(from);
        if (!peer || !peer.pc) return;
        try {
            if (data.sdp) {
                await peer.pc.setRemoteDescription(data.sdp);
                for (const candidate of peer.pending) await peer.pc.addIceCandidate(candidate);
                peer.pending = [];
            } else if (data.candidate) {
                if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(data.candidate);
                else peer.pending.push(data.candidate);
            }
        } catch (error) {
            console.error('room signal', error);
        }
    }

    async function startOwner({ hostInfo, session, title, ...handlers }) {
        callbacks = handlers;
        role = 'owner';
        roomMode = session.networkMode === 'global' ? 'global' : 'local';
        ended = false;
        notifyStatus('room.creating');
        try {
            screenStream = await navigator.mediaDevices.getDisplayMedia({
                video: { frameRate: { ideal: 60, max: 60 }, width: { ideal: 1920, max: 1920 }, height: { ideal: 1080, max: 1080 } },
                audio: false
            });
        } catch {
            notifyStatus('room.captureFailed', 'err');
            return false;
        }
        notifyLive(screenStream);
        screenStream.getVideoTracks()[0].addEventListener('ended', () => end(), { once: true });
        audioCtx = new AudioContext();
        ownerMicGain = audioCtx.createGain();
        ownerMicGain.gain.value = 0;
        audioCtx.resume().catch(() => {});

        socket = io(`http://127.0.0.1:${hostInfo.port}`, { timeout: 5000, reconnectionDelay: 500 });
        bindCommon();
        socket.on('connect', () => {
            socket.timeout(5000).emit('room:owner', { secret: hostInfo.hostSecret }, (error, response) => {
                if (error || !response || !response.ok) {
                    notifyStatus(failureKey(response, 'room.joinFailed'), 'err');
                    return;
                }
                socket.timeout(15000).emit('room:create-from-session', {
                    title: title || session.title,
                    networkMode: session.networkMode,
                    durationMinutes: session.durationMinutes,
                    ownerName: session.username || 'Host',
                    code: session.code
                }, (createError, reply) => {
                    if (createError || !reply || !reply.ok) {
                        notifyStatus(failureKey(reply, 'room.joinFailed'), 'err');
                        return;
                    }
                    notifyStatus('mesh.linkCreated', 'ok');
                    notifyParticipants(reply.room.participants);
                    notifyComments(reply.room.comments);
                });
            });
        });
        socket.on('room:state', (room) => {
            if (room) {
                notifyParticipants(room.participants);
                notifyComments(room.comments);
            } else if (!ended) {
                notifyStatus('room.ended', 'err');
                notifyLive(null);
            }
        });
        socket.on('room:viewer-joined', ({ viewerId } = {}) => {
            ownerAddViewer(viewerId).catch((error) => console.error('room viewer', error));
        });
        socket.on('room:viewer-left', ({ viewerId } = {}) => ownerRemoveViewer(viewerId));
        socket.on('room:viewer-transport', ({ viewerId, mode }) => {
            if (!viewerId || viewerId === OWNER_ID) {
                // The main window's preview is an explicit viewer of the same stream.
                if (mode === 'ws') ownerUseWebSocket(OWNER_ID);
                else ownerRemoveViewer(OWNER_ID);
                return;
            }
            if (mode === 'ws') ownerUseWebSocket(viewerId);
        });
        socket.on('room:keyframe-request', () => {
            if (ownerVideoSender) ownerVideoSender.requestKeyframe();
        });
        socket.on('room:audio', (meta, data) => {
            const peer = peers.get(meta && meta.from);
            if (peer && peer.audioReceiver) peer.audioReceiver.push(meta, data);
        });
        socket.on('room:signal', ({ from, data }) => ownerSignal(from, data || {}));
        return true;
    }

    // ---------- viewer ----------

    function viewerAudioSender() {
        if (!viewerPc) return null;
        const transceiver = viewerPc.getTransceivers().find((item) => (
            item.receiver.track && item.receiver.track.kind === 'audio'
        ));
        return transceiver ? transceiver.sender : null;
    }

    function viewerUseWebSocket() {
        if (viewerWs || !WsMedia || ended) return;
        if (viewerPc) viewerPc.close();
        viewerPc = null;
        const ctx = new AudioContext();
        ctx.resume().catch(() => {});
        const video = WsMedia.createVideoReceiver({ onNeedKeyframe: () => socket.emit('room:keyframe') });
        const audio = WsMedia.createAudioReceiver({ ctx });
        audio.output.connect(ctx.destination);
        viewerWs = { video, audio, ctx, mic: null };
        notifyLive(video.stream);
        notifyStatus('room.fallback', 'ok');
        socket.emit('room:transport', { mode: 'ws' });
        if (micOn && micStream) viewerStartMic(micStream.getAudioTracks()[0]);
    }

    async function viewerSignal(data) {
        if (viewerWs || ended) return;
        try {
            if (data.sdp && data.sdp.type === 'offer') {
                if (viewerFallbackTimer) clearTimeout(viewerFallbackTimer);
                viewerFallbackTimer = setTimeout(() => {
                    if (!viewerPc || viewerPc.connectionState !== 'connected') viewerUseWebSocket();
                }, DIRECT_TIMEOUT_MS);
                if (viewerPc) viewerPc.close();
                viewerPc = new RTCPeerConnection({ iceServers: [...viewerRelayIce] });
                viewerPending = [];
                viewerPc.ontrack = (event) => {
                    const stream = event.streams[0] || new MediaStream([event.track]);
                    if (event.track.kind === 'video') {
                        notifyLive(stream);
                        notifyStatus('room.live', 'ok');
                    } else if (event.track.kind === 'audio') {
                        // Chromium needs a media element to feed the remote audio track.
                        if (!viewerAudioEl) viewerAudioEl = new Audio();
                        viewerAudioEl.srcObject = stream;
                        viewerAudioEl.play().catch(() => {});
                    }
                };
                viewerPc.onicecandidate = (event) => {
                    if (event.candidate) socket.emit('room:signal', { data: { candidate: event.candidate } });
                };
                const pc = viewerPc;
                viewerPc.onconnectionstatechange = () => {
                    if (viewerPc !== pc) return;
                    if (pc.connectionState === 'failed') viewerUseWebSocket();
                    else if (pc.connectionState === 'disconnected') {
                        setTimeout(() => {
                            if (viewerPc === pc && pc.connectionState !== 'connected') viewerUseWebSocket();
                        }, 3000);
                    }
                };
                await viewerPc.setRemoteDescription(data.sdp);
                // Keep the audio line send/receive so the mic can be switched on later
                // with replaceTrack without renegotiating the whole connection.
                viewerPc.getTransceivers().forEach((item) => {
                    if (item.receiver.track && item.receiver.track.kind === 'audio') item.direction = 'sendrecv';
                });
                if (micOn && micStream) {
                    const sender = viewerAudioSender();
                    if (sender) await sender.replaceTrack(micStream.getAudioTracks()[0]);
                }
                for (const candidate of viewerPending) await viewerPc.addIceCandidate(candidate);
                viewerPending = [];
                const answer = await viewerPc.createAnswer();
                await viewerPc.setLocalDescription(answer);
                socket.emit('room:signal', { data: { sdp: viewerPc.localDescription } });
            } else if (data.candidate) {
                if (viewerPc && viewerPc.remoteDescription) await viewerPc.addIceCandidate(data.candidate);
                else viewerPending.push(data.candidate);
            }
        } catch (error) {
            console.error('room signal', error);
        }
    }

    async function connectFirst(urls) {
        for (const url of urls) {
            const candidate = io(url, { timeout: 6000, reconnection: false, forceNew: true });
            const ok = await new Promise((resolve) => {
                candidate.once('connect', () => resolve(true));
                candidate.once('connect_error', () => resolve(false));
            });
            if (ok) return candidate;
            candidate.close();
        }
        return null;
    }

    async function startViewer({ urls, code, token, name, ...handlers }) {
        callbacks = handlers;
        role = 'viewer';
        ended = false;
        notifyStatus('room.connecting');
        socket = await connectFirst(urls);
        if (!socket) {
            notifyStatus('room.connectFailed', 'err');
            return false;
        }
        bindCommon();
        const joined = await new Promise((resolve) => {
            socket.timeout(8000).emit('room:join', {
                code, token, name, protocolVersion: protocolVersion()
            }, (error, response) => resolve({ error, response }));
        });
        if (joined.error || !joined.response || !joined.response.ok) {
            notifyStatus(failureKey(joined.response, 'room.joinFailed'), 'err');
            end();
            return false;
        }
        viewerRelayIce = Array.isArray(joined.response.iceServers) ? joined.response.iceServers : [];
        notifyStatus('room.waiting');
        notifyParticipants(joined.response.room.participants);
        notifyComments(joined.response.room.comments);
        viewerFallbackTimer = setTimeout(() => {
            if (!viewerPc || viewerPc.connectionState !== 'connected') viewerUseWebSocket();
        }, DIRECT_TIMEOUT_MS * 2);
        socket.on('room:signal', ({ data }) => viewerSignal(data || {}));
        socket.on('room:video', (meta, data) => { if (viewerWs) viewerWs.video.push(meta, data); });
        socket.on('room:audio', (meta, data) => { if (viewerWs) viewerWs.audio.push(meta, data); });
        socket.on('room:ended', ({ reason } = {}) => {
            notifyStatus(reason === 'removed' ? 'room.removed'
                : reason === 'owner-left' ? 'room.ownerLeft' : 'room.ended', 'err');
            notifyLive(null);
        });
        return true;
    }

    // Ask the server to start or stop the owner's viewer-style preview. The encoded
    // frames are identical to what remote viewers get; this never captures again.
    function setSelfPreview(on) {
        if (!socket || !isOwner() || ended) return false;
        socket.emit('room:preview', { on: Boolean(on) });
        return true;
    }

    function isOwner() {
        return role === 'owner';
    }

    function sendComment(text) {
        return new Promise((resolve) => {
            if (!socket || ended) return resolve({ ok: false, error: 'not-in-room' });
            socket.timeout(3000).emit('room:comment', { text }, (error, response) => {
                if (error || !response || !response.ok) {
                    return resolve({ ok: false, error: (response && response.error) || 'not-in-room' });
                }
                resolve({ ok: true, comment: response.comment });
            });
        });
    }

    function end() {
        if (ended) return;
        ended = true;
        if (viewerFallbackTimer) clearTimeout(viewerFallbackTimer);
        viewerFallbackTimer = null;
        if (socket) {
            socket.emit(role === 'owner' ? 'room:end' : 'room:leave');
            socket.disconnect();
        }
        socket = null;
        for (const id of Array.from(peers.keys())) ownerRemoveViewer(id);
        if (ownerQuality) { ownerQuality.stop(); ownerQuality = null; }
        if (ownerVideoSender) { ownerVideoSender.stop(); ownerVideoSender = null; }
        if (screenStream) screenStream.getTracks().forEach((track) => track.stop());
        screenStream = null;
        if (viewerPc) viewerPc.close();
        viewerPc = null;
        if (viewerWs) {
            viewerWs.video.stop();
            viewerWs.audio.stop();
            if (viewerWs.mic) viewerWs.mic.stop();
        }
        viewerWs = null;
        if (viewerAudioEl) {
            viewerAudioEl.srcObject = null;
            viewerAudioEl = null;
        }
        if (micStream) micStream.getTracks().forEach((track) => track.stop());
        micStream = null;
        micOn = false;
        audioCtx = null;
        ownerMicGain = null;
        role = null;
        notifyLive(null);
    }

    window.LabShowRoomInline = {
        startOwner,
        startViewer,
        sendComment,
        setMic,
        setSelfPreview,
        end,
        get active() { return Boolean(socket) && !ended; },
        get role() { return role; },
        get micOn() { return micOn; },
        get stream() { return currentStream; }
    };
})();
