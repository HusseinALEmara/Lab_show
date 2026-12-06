// Showing the live picture on the presentation display (a projector or second screen),
// and bringing the window back. The window keeps its frame and the taskbar stays visible,
// so the close button never disappears.
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el, state } = H;

    // The two picture buttons stay small icons: no words over the picture (their meaning is
    // for screen readers only). Full screen fills the whole screen with the picture, not
    // only the window; the floating broadcast keeps the picture alone above every window
    // (Picture-in-Picture), and its "back" button brings the app back as it was.
    H.syncPresentationButtons = () => {
        el.btnDrawerFullscreen.textContent = '\u26F6';
        el.btnDrawerFullscreen.setAttribute('aria-label', H.t('video.full'));
        el.btnDrawerCast.textContent = '\u29C9';
        el.btnDrawerCast.setAttribute('aria-label', H.t('video.float'));
    };

    // The whole picture box goes full screen (picture, title and the app's own two buttons),
    // not the video element alone: a bare video in full screen gets the browser's own
    // controls, whose sound button cannot work here (the voices play apart from the picture).
    H.toggleVideoFullscreen = async () => {
        try {
            if (document.fullscreenElement) await document.exitFullscreen();
            else await el.drawerVideoBox.requestFullscreen({ navigationUI: 'hide' });
        } catch (error) {
            console.error('full screen', error);
        }
    };

    // The floating broadcast: the picture alone in a small window above every other one,
    // with soft corners. It is the app's own window, so screen capture never sees it (the
    // system picture-in-picture window could not be hidden). Hovering it shows "Back to the
    // broadcast", which returns to the live page where it was made floating; it can be
    // dragged by its top edge.
    let floating = null;
    // Where the person was when the picture went floating: the broadcast chosen on the live
    // page and how far each scrolled box was scrolled, so "back" returns them right there.
    let origin = null;

    function closeFloating() {
        if (floating && !floating.closed) floating.close();
        floating = null;
    }

    function scrolledBoxes() {
        const boxes = [];
        for (let node = el.drawerVideoBox; node; node = node.parentElement) {
            if (node.scrollTop) boxes.push([node, node.scrollTop]);
        }
        const page = document.scrollingElement;
        if (page && page.scrollTop && !boxes.some(([node]) => node === page)) boxes.push([page, page.scrollTop]);
        return boxes;
    }

    // "Back": the app comes to the front on the live page, on the same broadcast, scrolled
    // as it was, with the picture in its place there.
    function returnToLivePage() {
        const from = origin;
        origin = null;
        closeFloating();
        if (H.api && H.api.showWindow) H.api.showWindow();
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        if (!from) return;
        state.selectedBroadcastId = from.broadcastId;
        H.showPane('live');
        requestAnimationFrame(() => {
            for (const [node, top] of from.scroll) node.scrollTop = top;
        });
    }
    H.returnToLivePage = returnToLivePage;

    H.toggleFloatingVideo = () => {
        if (floating && !floating.closed) return closeFloating();
        const stream = el.drawerVideo.srcObject;
        if (!stream) return;
        const win = window.open('about:blank', 'FloatingPlayer');
        if (!win) return;
        floating = win;
        origin = { broadcastId: state.selectedBroadcastId, scroll: scrolledBoxes() };
        const doc = win.document;
        doc.title = 'Lab show';
        doc.documentElement.lang = document.documentElement.lang;
        doc.documentElement.dir = document.documentElement.dir;
        const css = doc.createElement('link');
        css.rel = 'stylesheet';
        css.href = new URL('../floating/floating.css', location.href).href;
        doc.head.append(css);
        const frame = doc.createElement('div');
        frame.className = 'float-frame';
        const grip = doc.createElement('div');
        grip.className = 'float-grip';
        const video = doc.createElement('video');
        video.autoplay = true;
        video.muted = true;
        video.playsInline = true;
        video.srcObject = stream;
        const back = doc.createElement('button');
        back.type = 'button';
        back.className = 'float-back';
        back.textContent = H.t('video.floatBack');
        back.addEventListener('click', returnToLivePage);
        frame.append(video, grip, back);
        doc.body.append(frame);
        video.play().catch(() => {});
    };

    // The floating picture follows the one on the live page, and closes when it ends.
    H.syncFloatingVideo = () => {
        if (!floating || floating.closed) return;
        const video = floating.document.querySelector('video');
        if (!el.drawerVideo.srcObject) return closeFloating();
        if (video && video.srcObject !== el.drawerVideo.srcObject) video.srcObject = el.drawerVideo.srcObject;
    };
    H.isFloatingOpen = () => Boolean(floating && !floating.closed);
    window.addEventListener('beforeunload', closeFloating);

    H.togglePresentation = async () => {
        if (!H.hasBridge || !H.api.presentOnDisplay) return;
        const result = state.presenting
            ? (H.api.restoreDisplay ? await H.api.restoreDisplay() : { ok: false })
            : await H.api.presentOnDisplay();
        if (!result || !result.ok) return H.setStatus(el.meshCreateStatus, 'err.no-display', 'err');
        state.presenting = Boolean(result.presenting);
        H.syncPresentationButtons();
        H.setStatus(el.meshCreateStatus, state.presenting ? 'pub.opened' : 'video.restored', 'ok');
    };
}());
