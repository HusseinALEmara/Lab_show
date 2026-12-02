// Showing the live picture on the presentation display (a projector or second screen),
// and bringing the window back. The window keeps its frame and the taskbar stays visible,
// so the close button never disappears.
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el, state } = H;

    // The two picture buttons stay small icons: no words appear over the picture. Their
    // meaning is given to screen readers only (aria-label).
    H.syncPresentationButtons = () => {
        const icon = (button, normal, key) => {
            button.textContent = state.presenting ? '\u21A9' : normal;
            button.setAttribute('aria-label', H.t(state.presenting ? 'video.restore' : key));
        };
        icon(el.btnDrawerCast, '\u25A3', 'video.cast');
        icon(el.btnDrawerFullscreen, '\u26F6', 'video.full');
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
