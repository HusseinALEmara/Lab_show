// screen-adapter.js — adaptive layout for the current screen and window size.
// The main process sizes each window to the display it is on; this script then
// scales buttons, text, spacing and the top bar from the actual viewport, so
// nothing stays at one hard-coded size on a small or a very large display.

(function () {
    'use strict';

    const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
    let adaptTimer = null;

    function viewportSize() {
        return {
            width: window.innerWidth || document.documentElement.clientWidth || 1280,
            height: window.innerHeight || document.documentElement.clientHeight || 800
        };
    }

    // A continuous scale, not a few fixed steps: 1280x800 is the 1x reference.
    function computeScale() {
        const { width, height } = viewportSize();
        return clamp(Math.min(width / 1280, height / 800), 0.72, 1.35);
    }

    function applyAdaptiveSizes() {
        const scale = computeScale();
        const root = document.documentElement;
        root.style.setProperty('--btn-height', `${Math.round(clamp(38 * scale, 30, 52))}px`);
        root.style.setProperty('--btn-font', `${clamp(0.82 * scale, 0.72, 1.05).toFixed(3)}rem`);
        root.style.setProperty('--pad', `${Math.round(clamp(16 * scale, 10, 26))}px`);
        root.style.setProperty('--gap', `${Math.round(clamp(13 * scale, 8, 22))}px`);
        root.style.setProperty('--bar-h', `${Math.round(clamp(56 * scale, 44, 72))}px`);

        document.body.classList.toggle('is-compact', scale < 0.95);
        document.body.classList.toggle('is-desktop', viewportSize().width >= 768);
        document.body.classList.toggle('is-mobile', viewportSize().width < 768);
    }

    function detectAndAdapt() {
        if (adaptTimer) clearTimeout(adaptTimer);
        adaptTimer = setTimeout(applyAdaptiveSizes, 50);
    }

    window.addEventListener('resize', detectAndAdapt);
    window.addEventListener('orientationchange', detectAndAdapt);

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', applyAdaptiveSizes);
    } else {
        applyAdaptiveSizes();
    }

    window.LabShowScreenAdapter = {
        detectAndAdapt,
        applyAdaptiveSizes,
        viewportSize,
        computeScale
    };
})();
