// The "create a link" form: the broadcast kind (several screens to me, or my screen to
// everyone), local or global, the viewer limit or "no fixed limit" (then the device's own
// load decides), and the code, always typed in capitals.
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el, state } = H;

    // The limits the form sends: { maxViewers, publicMaxViewers }; 0 means no fixed limit.
    H.readViewerLimits = () => {
        const typed = Number(el.meshMaxViewers.value) || 20;
        if (el.meshUnlimited.checked) return { maxViewers: 0, publicMaxViewers: 0 };
        // Several screens to one device: each is decoded here, so at most 20 by number.
        return { maxViewers: Math.min(20, Math.max(1, typed)), publicMaxViewers: Math.min(1000, Math.max(1, typed)) };
    };

    H.bindCreateForm = () => {
        H.bindSegmented(el.meshNetworkMode);
        H.bindSegmented(el.meshBroadcastKind, 'kind', (kind) => {
            state.broadcastMode = kind === 'single' ? 'single' : 'many';
            H.setText(el.meshKindHint, state.broadcastMode === 'single' ? 'mesh.kindSingleHint' : 'mesh.kindManyHint');
        });
        el.meshUnlimited.addEventListener('change', () => {
            el.meshMaxViewers.disabled = el.meshUnlimited.checked;
        });
        el.meshCode.addEventListener('input', () => {
            el.meshCode.value = el.meshCode.value.trim().toUpperCase();
        });
        el.meshUnlimited.disabled = false;
        el.meshMaxViewers.disabled = el.meshUnlimited.checked;
        H.setText(el.meshKindHint, 'mesh.kindManyHint');
    };
}());
