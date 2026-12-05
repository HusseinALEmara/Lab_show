// The "create a link" form: the broadcast kind (several screens to me, or my screen to
// everyone), local or global, the attendee switch (off: 30 at most; on: the device's own
// load decides), and "ask me first". Keys are not chosen here: any key made on this
// device (Settings > API keys) opens the link.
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

    // "Ask me first": one choice shown in three places (the create form, and for the link
    // owner on the broadcast page and the live page). Switching it while the link is live
    // tells this device's server at once: from then on everyone who joins waits or not.
    const approvalBoxes = () => [el.meshApproval, el.approvalOnBroadcast, el.approvalOnLive];

    H.setApproval = (on) => {
        for (const box of approvalBoxes()) box.checked = Boolean(on);
        if (state.myRole === 'host' && state.socket && state.socket.connected) {
            state.socket.emit('host:set-approval', { on: Boolean(on) });
        }
    };

    // Shown on the broadcast and live pages to the link owner only.
    H.syncApprovalToggles = () => {
        const owner = state.myRole === 'host';
        el.approvalOnBroadcastWrap.hidden = !owner;
        el.approvalOnLiveWrap.hidden = !owner;
    };

    // The switch says what it means in its current state.
    function showAttendees() {
        H.setText(el.meshUnlimitedLabel, el.meshUnlimited.checked ? 'mesh.attendeesDevice' : 'mesh.attendees30');
    }

    H.bindCreateForm = () => {
        el.meshUnlimited.addEventListener('change', showAttendees);
        showAttendees();
        for (const box of approvalBoxes()) box.addEventListener('change', () => H.setApproval(box.checked));
        H.bindSegmented(el.meshNetworkMode);
        H.bindSegmented(el.meshBroadcastKind, 'kind', (kind) => {
            state.broadcastMode = kind === 'single' ? 'single' : 'many';
            H.setText(el.meshKindHint, state.broadcastMode === 'single' ? 'mesh.kindSingleHint' : 'mesh.kindManyHint');
        });
        el.meshUnlimited.disabled = false;
        H.setText(el.meshKindHint, 'mesh.kindManyHint');
    };
}());
