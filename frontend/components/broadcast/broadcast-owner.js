// The broadcasting side: this device captures its screen once and serves it from its own
// server to every viewer. Each viewer gets a direct WebRTC connection when the network
// allows it, or the encoded picture over the WebSocket otherwise, plus its own voice mix
// (everyone's microphone but its own).
// create() makes one owner; the page may run one for a single broadcast to everyone, or
// one as a member's own broadcast inside a session (its "feed").
(function () {
    'use strict';

    const Shared = window.LabShowBroadcastShared;
    const WsMedia = window.LabShowWsMedia;
    const QualityApi = window.AdaptiveQuality;
    const { OWNER_ID } = Shared;

    function create() {
        let socket = null;
        let ended = false;
        let created = false; // the server has made this broadcast
        let notify = () => {};
        let currentStream = null;
        let micStream = null;
        let micOn = false;
        let screenStream = null;
        let audioCtx = null;
        let micGain = null;
        let videoSender = null; // the WebSocket picture, shared by every WebSocket viewer
        let quality = null;
        const peers = new Map(); // viewerId -> { pc, dest, source, sink, audioReceiver, audioSender, pending, ws }

        function setLive(stream) {
            currentStream = stream || null;
            notify('onLive', currentStream);
        }

        function connectVoice(source, dest) {
            try { source.connect(dest); } catch { /* already connected */ }
        }

        // The upload is shared: each direct viewer gets an equal part of about 24 Mbit/s.
        function applyBitrates() {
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

        function removeViewer(viewerId) {
            const peer = peers.get(viewerId);
            if (!peer) return;
            peers.delete(viewerId);
            if (peer.pc) try { peer.pc.close(); } catch { /* closed */ }
            if (peer.source) try { peer.source.disconnect(); } catch { /* done */ }
            if (peer.sink) peer.sink.srcObject = null;
            if (peer.audioSender) peer.audioSender.stop();
            if (peer.audioReceiver) peer.audioReceiver.stop();
            try { micGain.disconnect(peer.dest); } catch { /* done */ }
            if (videoSender && !Array.from(peers.values()).some((item) => item.ws)) {
                videoSender.stop();
                videoSender = null;
                if (quality) { quality.stop(); quality = null; }
            }
            applyBitrates();
        }

        // A direct WebRTC viewer: the screen plus its voice mix, offered by this side.
        async function addViewer(viewerId) {
            if (!screenStream || !audioCtx || ended) return;
            removeViewer(viewerId);
            const pc = new RTCPeerConnection({ iceServers: [] });
            const dest = audioCtx.createMediaStreamDestination();
            micGain.connect(dest);
            for (const other of peers.values()) if (other.source) connectVoice(other.source, dest);
            const peer = { pc, dest, source: null, sink: null, pending: [] };
            peers.set(viewerId, peer);

            const outStream = new MediaStream([screenStream.getVideoTracks()[0], dest.stream.getAudioTracks()[0]]);
            outStream.getTracks().forEach((track) => pc.addTrack(track, outStream));

            pc.ontrack = (event) => {
                if (event.track.kind !== 'audio' || peers.get(viewerId) !== peer) return;
                const stream = event.streams[0] || new MediaStream([event.track]);
                // Chromium needs a media element to feed a remote audio track.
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
                if (pc.connectionState === 'connected') applyBitrates();
            };
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            socket.emit('room:signal', { to: viewerId, data: { sdp: pc.localDescription } });
        }

        // A viewer with no direct path: one shared encoded picture, and its own voice mix.
        function useWebSocket(viewerId) {
            if (!WsMedia || !audioCtx || !screenStream || ended) return;
            removeViewer(viewerId);
            const dest = audioCtx.createMediaStreamDestination();
            micGain.connect(dest);
            for (const other of peers.values()) if (other.source) connectVoice(other.source, dest);
            const audioReceiver = WsMedia.createAudioReceiver({ ctx: audioCtx });
            const peer = { ws: true, pc: null, dest, source: audioReceiver.output, sink: null, audioReceiver, audioSender: null };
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
            if (!videoSender) startWebSocketPicture();
            videoSender.requestKeyframe();
        }

        // The socket's send queue drives the bitrate and resolution (best on a LAN, safer globally).
        function startWebSocketPicture() {
            const mode = socket.__labshowMode;
            const controller = QualityApi && QualityApi.createQualityController
                ? QualityApi.createQualityController({
                    mode,
                    initialBitrate: mode === 'global' ? QualityApi.INITIAL_BITRATE : QualityApi.MAX_BITRATE
                })
                : null;
            const backlog = WsMedia.backlogOf(socket, 60);
            videoSender = WsMedia.createVideoSender({
                track: screenStream.getVideoTracks()[0],
                send: (meta, data) => socket.emit('room:video', meta, data),
                isBacklogged: backlog,
                bitrate: controller ? controller.state.maxBitrate : undefined
            });
            if (controller && QualityApi.createBacklogAdapter) {
                quality = QualityApi.createBacklogAdapter({
                    controller,
                    backlog,
                    apply: (decision) => { if (videoSender) videoSender.setQuality(decision); }
                });
                quality.start();
            }
        }

        async function onSignal(from, data) {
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
                console.error('broadcast signal', error);
            }
        }

        // Asks this device's own server to open the broadcast: from a session (the single
        // broadcast of a link) or as a broadcast of its own (a member's feed).
        function openBroadcast(open) {
            const fromSession = Boolean(open.fromSession);
            const event = fromSession ? 'room:create-from-session' : 'room:create';
            const payload = fromSession ? open.fromSession : open.own;
            socket.timeout(fromSession ? 15000 : 180000).emit(event, payload, (error, reply) => {
                if (error || !reply || !reply.ok) {
                    notify('onStatus', Shared.failureKey(reply, 'room.joinFailed'), 'err');
                    notify('onCreateFailed', reply || { error: 'timeout' });
                    return;
                }
                created = true;
                if (fromSession) notify('onStatus', 'room.live', 'ok');
                notify('onParticipants', reply.room.participants);
                notify('onComments', reply.room.comments);
                notify('onCreated', reply.room);
            });
        }

        // hostInfo: this device's own server (port and secret). open: see openBroadcast.
        async function start({ hostInfo, open, ...handlers }) {
            notify = Shared.notifier(handlers);
            ended = false;
            notify('onStatus', 'room.creating');
            try {
                screenStream = await Shared.captureScreen();
            } catch {
                notify('onStatus', 'room.captureFailed', 'err');
                return false;
            }
            setLive(screenStream);
            screenStream.getVideoTracks()[0].addEventListener('ended', () => end(), { once: true });
            audioCtx = new AudioContext();
            micGain = audioCtx.createGain();
            micGain.gain.value = 0;
            audioCtx.resume().catch(() => {});

            socket = io(`http://127.0.0.1:${hostInfo.port}`, { timeout: 5000, reconnectionDelay: 500 });
            socket.__labshowMode = (open.fromSession || open.own).networkMode === 'global' ? 'global' : 'local';
            socket.on('room:participants', (list) => notify('onParticipants', list));
            socket.on('room:comment', (comment) => notify('onComment', comment));
            socket.on('disconnect', () => { if (!ended) notify('onStatus', 'room.disconnected', 'err'); });
            socket.on('connect', () => {
                socket.timeout(5000).emit('room:owner', { secret: hostInfo.hostSecret }, (error, response) => {
                    if (error || !response || !response.ok) {
                        notify('onStatus', Shared.failureKey(response, 'room.joinFailed'), 'err');
                        return;
                    }
                    openBroadcast(open);
                });
            });
            socket.on('room:state', (room) => {
                if (room) {
                    notify('onParticipants', room.participants);
                    notify('onComments', room.comments);
                } else if (!ended && created) {
                    // "No broadcast" before this one is made is only the server's first answer.
                    notify('onStatus', 'room.ended', 'err');
                    setLive(null);
                }
            });
            socket.on('room:viewer-joined', ({ viewerId } = {}) => {
                addViewer(viewerId).catch((error) => console.error('broadcast viewer', error));
            });
            socket.on('room:viewer-left', ({ viewerId } = {}) => removeViewer(viewerId));
            socket.on('room:viewer-transport', ({ viewerId, mode }) => {
                if (!viewerId || viewerId === OWNER_ID) {
                    // The main window's preview is an explicit viewer of the same picture.
                    if (mode === 'ws') useWebSocket(OWNER_ID);
                    else removeViewer(OWNER_ID);
                    return;
                }
                if (mode === 'ws') useWebSocket(viewerId);
            });
            socket.on('room:keyframe-request', () => { if (videoSender) videoSender.requestKeyframe(); });
            socket.on('room:audio', (meta, data) => {
                const peer = peers.get(meta && meta.from);
                if (peer && peer.audioReceiver) peer.audioReceiver.push(meta, data);
            });
            socket.on('room:signal', ({ from, data }) => onSignal(from, data || {}));
            return true;
        }

        // The owner's voice goes into every viewer's mix; it starts muted.
        async function setMic(on) {
            try {
                if (on && !micStream) micStream = await Shared.openMicStream();
                if (micStream && audioCtx && micGain) {
                    if (!micGain.__source && micStream.getAudioTracks()[0]) {
                        micGain.__source = audioCtx.createMediaStreamSource(micStream);
                        micGain.__source.connect(micGain);
                    }
                    micGain.gain.value = on ? 1 : 0;
                    micStream.getAudioTracks().forEach((track) => { track.enabled = Boolean(on); });
                }
                micOn = Boolean(on);
                if (socket && !ended) socket.emit('room:mic', { on: micOn });
                return micOn;
            } catch (error) {
                console.error('broadcast mic', error);
                micOn = false;
                notify('onStatus', 'room.micDenied', 'err');
                return false;
            }
        }

        // The toolbar's pause also holds the voice: the microphone stays open, nothing is sent.
        function holdAudio(held) {
            if (micGain) micGain.gain.value = held ? 0 : (micOn ? 1 : 0);
        }

        // The main window's own preview: the same encoded picture viewers get, no second capture.
        function setSelfPreview(on) {
            if (!socket || ended) return false;
            socket.emit('room:preview', { on: Boolean(on) });
            return true;
        }

        function sendComment(text) {
            return new Promise((resolve) => {
                if (!socket || ended) return resolve({ ok: false, error: 'not-in-room' });
                socket.timeout(3000).emit('room:comment', { text }, (error, response) => {
                    if (error || !response || !response.ok) return resolve({ ok: false, error: (response && response.error) || 'not-in-room' });
                    resolve({ ok: true, comment: response.comment });
                });
            });
        }

        function end() {
            if (ended) return;
            ended = true;
            if (socket) {
                socket.emit('room:end');
                socket.disconnect();
            }
            socket = null;
            for (const id of Array.from(peers.keys())) removeViewer(id);
            if (quality) { quality.stop(); quality = null; }
            if (videoSender) { videoSender.stop(); videoSender = null; }
            if (screenStream) screenStream.getTracks().forEach((track) => track.stop());
            screenStream = null;
            if (micStream) micStream.getTracks().forEach((track) => track.stop());
            micStream = null;
            micOn = false;
            audioCtx = null;
            micGain = null;
            setLive(null);
            notify('onEnded');
        }

        return {
            start, setMic, holdAudio, setSelfPreview, sendComment, end,
            role: 'owner',
            get active() { return Boolean(socket) && !ended; },
            get micOn() { return micOn; },
            get stream() { return currentStream; }
        };
    }

    window.LabShowBroadcastOwner = { create };
}());
