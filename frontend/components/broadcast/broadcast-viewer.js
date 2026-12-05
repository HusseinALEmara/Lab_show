// The watching side: joins a broadcast on the broadcasting device's own server with the
// link and the typed code, then receives its picture and voices over a direct WebRTC
// connection, or over the WebSocket when no direct path exists. The viewer's own
// microphone can be switched on later without reconnecting.
// create() makes one viewer; a link owner watching several members runs one per member.
(function () {
    'use strict';

    const Shared = window.LabShowBroadcastShared;
    const WsMedia = window.LabShowWsMedia;
    const { DIRECT_TIMEOUT_MS } = Shared;

    function create() {
        let socket = null;
        let ended = false;
        let notify = () => {};
        let currentStream = null;
        let micStream = null;
        let micOn = false;
        let relayIce = []; // the broadcaster's own relay, handed out after joining
        let pc = null;
        let ws = null; // { video, audio, ctx, mic } on the WebSocket path
        let audioEl = null;
        let pending = [];
        let fallbackTimer = null;

        function setLive(stream) {
            currentStream = stream || null;
            notify('onLive', currentStream);
        }

        function audioSender() {
            if (!pc) return null;
            const transceiver = pc.getTransceivers().find((item) => item.receiver.track && item.receiver.track.kind === 'audio');
            return transceiver ? transceiver.sender : null;
        }

        function startMic(track) {
            if (!track) return;
            if (ws) {
                if (!ws.mic && WsMedia) {
                    ws.mic = WsMedia.createAudioSender({
                        track,
                        send: (meta, data) => socket.emit('room:audio', meta, data),
                        isBacklogged: WsMedia.backlogOf(socket, 40)
                    });
                }
                return;
            }
            const sender = audioSender();
            if (sender) sender.replaceTrack(track).catch(() => {});
        }

        function stopMic() {
            if (ws && ws.mic) {
                ws.mic.stop();
                ws.mic = null;
            } else {
                const sender = audioSender();
                if (sender) sender.replaceTrack(null).catch(() => {});
            }
        }

        // No direct path: the picture and the voice mix come over this WebSocket.
        function useWebSocket() {
            if (ws || !WsMedia || ended) return;
            if (pc) pc.close();
            pc = null;
            const ctx = new AudioContext();
            ctx.resume().catch(() => {});
            const video = WsMedia.createVideoReceiver({ onNeedKeyframe: () => socket.emit('room:keyframe') });
            const audio = WsMedia.createAudioReceiver({ ctx });
            audio.output.connect(ctx.destination);
            ws = { video, audio, ctx, mic: null };
            setLive(video.stream);
            notify('onStatus', 'room.fallback', 'ok');
            socket.emit('room:transport', { mode: 'ws' });
            if (micOn && micStream) startMic(micStream.getAudioTracks()[0]);
        }

        function armFallback(ms) {
            if (fallbackTimer) clearTimeout(fallbackTimer);
            fallbackTimer = setTimeout(() => {
                if (!pc || pc.connectionState !== 'connected') useWebSocket();
            }, ms);
        }

        async function answerOffer(sdp) {
            armFallback(DIRECT_TIMEOUT_MS);
            if (pc) pc.close();
            pc = new RTCPeerConnection({ iceServers: [...relayIce] });
            pending = [];
            pc.ontrack = (event) => {
                const stream = event.streams[0] || new MediaStream([event.track]);
                if (event.track.kind === 'video') {
                    setLive(stream);
                    notify('onStatus', 'room.live', 'ok');
                } else if (event.track.kind === 'audio') {
                    if (!audioEl) audioEl = new Audio();
                    audioEl.srcObject = stream;
                    audioEl.play().catch(() => {});
                }
            };
            pc.onicecandidate = (event) => {
                if (event.candidate) socket.emit('room:signal', { data: { candidate: event.candidate } });
            };
            const current = pc;
            pc.onconnectionstatechange = () => {
                if (pc !== current) return;
                if (current.connectionState === 'failed') useWebSocket();
                else if (current.connectionState === 'disconnected') {
                    setTimeout(() => {
                        if (pc === current && current.connectionState !== 'connected') useWebSocket();
                    }, 3000);
                }
            };
            await pc.setRemoteDescription(sdp);
            // The audio line stays send/receive so the microphone can be switched on later.
            pc.getTransceivers().forEach((item) => {
                if (item.receiver.track && item.receiver.track.kind === 'audio') item.direction = 'sendrecv';
            });
            if (micOn && micStream) {
                const sender = audioSender();
                if (sender) await sender.replaceTrack(micStream.getAudioTracks()[0]);
            }
            for (const candidate of pending) await pc.addIceCandidate(candidate);
            pending = [];
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            socket.emit('room:signal', { data: { sdp: pc.localDescription } });
        }

        async function onSignal(data) {
            if (ws || ended) return;
            try {
                if (data.sdp && data.sdp.type === 'offer') await answerOffer(data.sdp);
                else if (data.candidate) {
                    if (pc && pc.remoteDescription) await pc.addIceCandidate(data.candidate);
                    else pending.push(data.candidate);
                }
            } catch (error) {
                console.error('broadcast signal', error);
            }
        }

        // urls: the link's addresses; key: typed by the person (the broadcast's public key);
        // token: from the link. The request is sealed to the key by the app (never by this page
        // with any secret). Resolves true once joined; the refusal reaches onStatus / onRefused.
        async function start({ urls, key, token, name, ...handlers }) {
            notify = Shared.notifier(handlers);
            ended = false;
            notify('onStatus', 'room.connecting');
            socket = await Shared.connectFirst(urls);
            if (!socket) {
                notify('onStatus', 'room.connectFailed', 'err');
                return false;
            }
            socket.on('room:participants', (list) => notify('onParticipants', list));
            socket.on('room:comment', (comment) => notify('onComment', comment));
            socket.on('disconnect', () => { if (!ended) notify('onStatus', 'room.disconnected', 'err'); });
            const sealed = await Shared.sealJoin(key, token);
            if (!sealed.ok) {
                notify('onStatus', 'err.bad-key-format', 'err');
                notify('onRefused', { error: 'bad-key-format' });
                end();
                return false;
            }
            // With "ask me first" the owner decides; the answer may take up to two minutes.
            socket.once('join:waiting', () => notify('onStatus', 'mesh.waitingApproval'));
            const joined = await new Promise((resolve) => {
                socket.timeout(130000).emit('room:join', { keyHash: sealed.keyHash, sealed: sealed.sealed, token, name, protocolVersion: Shared.protocolVersion() },
                    (error, response) => resolve({ error, response }));
            });
            if (joined.error || !joined.response || !joined.response.ok) {
                notify('onStatus', Shared.failureKey(joined.response, 'room.joinFailed'), 'err', { n: joined.response && joined.response.limit });
                notify('onRefused', joined.response || {});
                end();
                return false;
            }
            relayIce = Array.isArray(joined.response.iceServers) ? joined.response.iceServers : [];
            notify('onStatus', 'room.waiting');
            notify('onParticipants', joined.response.room.participants);
            notify('onComments', joined.response.room.comments);
            armFallback(DIRECT_TIMEOUT_MS * 2);
            socket.on('room:signal', ({ data }) => onSignal(data || {}));
            socket.on('room:video', (meta, data) => { if (ws) ws.video.push(meta, data); });
            socket.on('room:audio', (meta, data) => { if (ws) ws.audio.push(meta, data); });
            socket.on('room:ended', ({ reason } = {}) => {
                notify('onStatus', reason === 'removed' ? 'room.removed' : reason === 'owner-left' ? 'room.ownerLeft' : 'room.ended', 'err');
                setLive(null);
                notify('onEnded', reason);
            });
            return true;
        }

        async function setMic(on) {
            try {
                if (on && !micStream) micStream = await Shared.openMicStream();
                if (on) startMic(micStream && micStream.getAudioTracks()[0]);
                else if (micStream) stopMic();
                if (micStream) micStream.getAudioTracks().forEach((track) => { track.enabled = Boolean(on); });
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
            if (fallbackTimer) clearTimeout(fallbackTimer);
            fallbackTimer = null;
            if (socket) {
                socket.emit('room:leave');
                socket.disconnect();
            }
            socket = null;
            if (pc) pc.close();
            pc = null;
            if (ws) {
                ws.video.stop();
                ws.audio.stop();
                if (ws.mic) ws.mic.stop();
                if (ws.ctx && ws.ctx.state !== 'closed') ws.ctx.close().catch(() => {});
            }
            ws = null;
            if (audioEl) {
                audioEl.srcObject = null;
                audioEl = null;
            }
            if (micStream) micStream.getTracks().forEach((track) => track.stop());
            micStream = null;
            micOn = false;
            setLive(null);
        }

        return {
            start, setMic, sendComment, end,
            setSelfPreview: () => false,
            role: 'viewer',
            get active() { return Boolean(socket) && !ended; },
            get micOn() { return micOn; },
            get stream() { return currentStream; }
        };
    }

    window.LabShowBroadcastViewer = { create };
}());
