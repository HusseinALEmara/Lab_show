// The "create a link" form: the broadcast kind (several screens to me, or my screen to
// everyone), local or global, the attendee switch (off: 30 at most; on: the device's own
// load decides), and the password, always typed in capitals.
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el, state } = H;

    // The limits the form sends: { maxViewers, publicMaxViewers }. The switch on: 0, no
    // fixed limit (the device's processor and memory decide); off: 30 attendees.
    const FIXED_ATTENDEES = 30;
    H.readViewerLimits = () => (el.meshUnlimited.checked
        ? { maxViewers: 0, publicMaxViewers: 0 }
        : { maxViewers: FIXED_ATTENDEES, publicMaxViewers: FIXED_ATTENDEES });

    H.bindCreateForm = () => {
        H.bindSegmented(el.meshNetworkMode);
        H.bindSegmented(el.meshBroadcastKind, 'kind', (kind) => {
            state.broadcastMode = kind === 'single' ? 'single' : 'many';
            H.setText(el.meshKindHint, state.broadcastMode === 'single' ? 'mesh.kindSingleHint' : 'mesh.kindManyHint');
        });
        el.meshCode.addEventListener('input', () => {
            el.meshCode.value = el.meshCode.value.trim().toUpperCase();
        });
        el.meshUnlimited.disabled = false;
        H.setText(el.meshKindHint, 'mesh.kindManyHint');
    };
}());
