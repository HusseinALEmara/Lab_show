// Every button answers a press like water: a ring of colour spreads from the point pressed
// to the button's edges and fades. Neutral buttons (close, refresh, tabs, icons) take the
// app's accent colour; buttons that already have a colour (red, green, blue) keep it and
// only grow lighter. Nothing happens for disabled buttons. It stays on with the system's
// "reduce motion" too (asked for explicitly): it moves nothing, only colours the button.
(function () {
    'use strict';

    document.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        const target = event.target instanceof Element ? event.target.closest('button, [role="button"]') : null;
        if (!target || target.disabled) return;
        const rect = target.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        if (getComputedStyle(target).position === 'static') target.style.position = 'relative';
        const box = document.createElement('span');
        box.className = 'ripple-box';
        box.setAttribute('aria-hidden', 'true');
        const wave = document.createElement('span');
        wave.className = 'ripple-wave';
        const size = Math.hypot(rect.width, rect.height) * 2;
        wave.style.width = `${size}px`;
        wave.style.height = `${size}px`;
        wave.style.left = `${event.clientX - rect.left - size / 2}px`;
        wave.style.top = `${event.clientY - rect.top - size / 2}px`;
        box.append(wave);
        target.append(box);
        const done = () => box.remove();
        wave.addEventListener('animationend', done, { once: true });
        setTimeout(done, 1500);
    }, { passive: true, capture: true });
}());
