// Showing the live picture on the presentation display (a projector or second screen),
// and bringing the window back. The window keeps its frame and the taskbar stays visible,
// so the close button never disappears.
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el, state } = H;

    H.syncPresentationButtons = () => {
        H.setText(el.btnDrawerCast, state.presenting ? 'video.restore' : 'video.cast');
        H.setText(el.btnDrawerFullscreen, state.presenting ? 'video.restore' : 'video.full');
    };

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
