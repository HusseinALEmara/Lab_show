// The "create a link" form: the broadcast kind (several screens to me, or my screen to
// everyone), local or global, and the join switch. Keys are not chosen here: any key made
// on this device (Settings > API keys) opens the link.
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el, state } = H;

    // The join switch (founder's order, 2026-12-06): off, everyone who joins sends a request
    // the owner accepts or refuses; on, they join without a request, so the owner is not
    // disturbed. Either way there is no fixed number: this device's own load decides how
    // many it can carry (backend/security/device-load.js), so 0 is sent as the limit.
    H.readJoinRules = () => ({ requireApproval: !el.meshOpenJoin.checked, maxViewers: 0, publicMaxViewers: 0 });

    // The switch says what it means in its current state.
    function showJoinMode() {
        H.setText(el.meshOpenJoinLabel, el.meshOpenJoin.checked ? 'mesh.joinFree' : 'mesh.joinByRequest');
    }

    // Switched while the link is live: the owner's server applies it to everyone who joins
    // from now on; nobody already in is removed.
    function applyJoinMode() {
        showJoinMode();
        if (state.myRole !== 'host' || !state.myLink || !state.socket || !state.socket.connected) return;
        const free = el.meshOpenJoin.checked;
        state.socket.timeout(5000).emit('host:set-approval', { on: !free }, (error, reply) => {
            if (error || !reply || !reply.ok) return H.setStatus(el.meshCreateStatus, H.errorKey(reply, 'mesh.joinModeFailed'), 'err');
            H.setStatus(el.meshCreateStatus, free ? 'mesh.joinFreeNow' : 'mesh.joinByRequestNow', 'ok');
        });
    }

    H.bindCreateForm = () => {
        el.meshOpenJoin.addEventListener('change', applyJoinMode);
        showJoinMode();
        H.bindSegmented(el.meshNetworkMode);
        H.bindSegmented(el.meshBroadcastKind, 'kind', (kind) => {
            state.broadcastMode = kind === 'single' ? 'single' : 'many';
            H.setText(el.meshKindHint, state.broadcastMode === 'single' ? 'mesh.kindSingleHint' : 'mesh.kindManyHint');
        });
        el.meshOpenJoin.disabled = false;
        H.setText(el.meshKindHint, 'mesh.kindManyHint');
    };
}());
