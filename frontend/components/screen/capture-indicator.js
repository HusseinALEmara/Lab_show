// Keeps the "your screen is being broadcast" bar truthful. Every screen capture of this
// window goes through navigator.mediaDevices.getDisplayMedia; this wraps it once, so the
// main process always knows whether this window is capturing right now (any track live),
// and the bar's stop button really stops the capture: every captured track is stopped here,
// then the page is asked to end its broadcast the normal way (event 'labshow:stop-broadcast').
(function () {
    'use strict';
    const api = window.electronAPI;
    const media = navigator.mediaDevices;
    if (!api || !media || typeof media.getDisplayMedia !== 'function' || media.__labshowWrapped) return;

    const live = new Set(); // captured tracks not yet stopped
    let reported = false;

    function report() {
        const active = live.size > 0;
        if (active === reported) return;
        reported = active;
        if (typeof api.setCaptureActive === 'function') api.setCaptureActive(active);
    }

    function watch(track) {
        live.add(track);
        const stop = track.stop.bind(track);
        track.stop = () => {
            stop();
            live.delete(track);
            report();
        };
        track.addEventListener('ended', () => {
            live.delete(track);
            report();
        });
    }

    const original = media.getDisplayMedia.bind(media);
    media.getDisplayMedia = async (...args) => {
        const stream = await original(...args);
        stream.getTracks().forEach(watch);
        report();
        return stream;
    };
    Object.defineProperty(media, '__labshowWrapped', { value: true });

    // The toolbar's pause: the captured picture is held (its tracks disabled) until resumed.
    if (typeof api.onCapturePause === 'function') {
        api.onCapturePause((paused) => {
            live.forEach((track) => { if (track.kind === 'video') track.enabled = !paused; });
            // The voice is held too (the microphone stays open; see the page's listeners).
            window.dispatchEvent(new CustomEvent('labshow:hold-audio', { detail: { held: paused } }));
        });
    }

    if (typeof api.onCaptureStop === 'function') {
        api.onCaptureStop(() => {
            Array.from(live).forEach((track) => track.stop());
            report();
            window.dispatchEvent(new CustomEvent('labshow:stop-broadcast'));
        });
    }
}());
