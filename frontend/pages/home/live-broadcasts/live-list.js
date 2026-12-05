// Page 3, the live broadcasts: a grid of what can actually be watched now, then the chosen
// one large with the others beside it ("up next"). A tile is never a fake still image.
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el, state } = H;

    // Every broadcast that can be watched now: { id, name, stream }.
    function broadcastEntries() {
        const entries = [];
        if (state.selfPreviewOpen && state.selfPreviewReceiver) {
            entries.push({ id: 'self-preview', name: H.t('room.previewMine'), stream: state.selfPreviewReceiver.stream });
        }
        // The owner's own single broadcast stays first on this page, also while stopped.
        // (Same id while live or stopped, so it stays selected with its stop / start button.)
        if (state.broadcastMode === 'single' && state.myRole === 'host' && state.myLink && !(H.RoomInline && H.RoomInline.active)) {
            entries.push({ id: 'room', name: H.t('mesh.myBroadcastStopped'), stream: null });
            return entries;
        }
        if (state.broadcastMode === 'single') {
            const owner = state.roomParticipants.find((person) => person.isOwner);
            const name = (owner && owner.name) || H.t('mesh.hostName');
            if (H.RoomInline && H.RoomInline.stream) entries.push({ id: 'room', name, stream: H.RoomInline.stream });
            else if (state.roomReceiver) entries.push({ id: 'room', name, stream: state.roomReceiver.stream });
            return entries;
        }
        // This device's own broadcast first.
        const mine = H.myBroadcastStream();
        if (mine && mine.getVideoTracks().length) entries.push({ id: 'self', name: H.t('mesh.hostName'), stream: mine });
        const students = (state.sessionState && state.sessionState.students) || [];
        for (const student of students) {
            if (student.id === state.myStudentId || !student.isSharing || student.isPaused) continue;
            const received = state.incomingStreams.get(String(student.id));
            entries.push({ id: student.id, name: student.title || H.t('mesh.hostName'), stream: (received && received.stream) || null });
        }
        return entries;
    }

    function liveBadge() {
        const badge = document.createElement('span');
        badge.className = 'live-badge';
        H.setText(badge, 'mesh.drawerLiveNow');
        return badge;
    }

    function makeBroadcastCard(entry) {
        const li = document.createElement('li');
        li.className = 'drawer-item';
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'live-card-button';
        const thumb = document.createElement('span');
        thumb.className = 'live-thumb';
        const name = document.createElement('span');
        name.className = 'live-card-name';
        name.textContent = entry.name;
        if (entry.stream) thumb.append(liveBadge());
        button.append(thumb, name);
        button.addEventListener('click', () => selectBroadcast(entry));
        li.append(button);
        return li;
    }

    function makeSuggestion(entry) {
        const li = document.createElement('li');
        li.className = 'drawer-item';
        if (String(entry.id) === String(state.selectedBroadcastId)) li.classList.add('is-active');
        const name = document.createElement('span');
        name.className = 'name';
        name.textContent = entry.name;
        li.append(name);
        if (entry.stream) li.append(liveBadge());
        li.addEventListener('click', () => selectBroadcast(entry));
        return li;
    }

    function selectBroadcast(entry) {
        const id = String(entry.id);
        const received = state.incomingStreams.get(id);
        state.selectedBroadcastId = id;
        el.drawerVideoTitle.textContent = entry.name;
        if (received) state.incomingStudentId = id;
        const stream = entry.stream || (received && received.stream);
        if (stream) {
            if (received) {
                el.remoteVideo.srcObject = stream;
                el.viewerTitle.textContent = H.activeTitle();
                H.setText(el.viewerPill, 'recv.viewing');
            }
            el.drawerVideo.srcObject = stream;
        } else {
            el.drawerVideo.srcObject = null;
            // Selecting a member also makes it the one key control goes to.
            if (state.socket && state.socket.connected && received !== undefined) state.socket.emit('host:select', { studentId: id });
        }
        H.renderLivePage();
    }

    H.renderLivePage = () => {
        if (!el.livePage || el.livePage.hidden) return;
        const entries = broadcastEntries();
        const selected = entries.find((entry) => String(entry.id) === String(state.selectedBroadcastId));
        el.liveBrowse.hidden = Boolean(selected);
        el.liveWatch.hidden = !selected;
        el.liveWatch.classList.toggle('single', entries.length < 2);
        if (selected && selected.stream && el.drawerVideo.srcObject !== selected.stream) el.drawerVideo.srcObject = selected.stream;
        if (!selected) el.drawerVideo.srcObject = null;
        el.drawerEmpty.hidden = entries.length > 0;
        el.drawerList.replaceChildren(...entries.map(makeBroadcastCard));
        el.drawerSuggestions.replaceChildren(...entries
            .filter((entry) => String(entry.id) !== String(state.selectedBroadcastId))
            .map(makeSuggestion));
        // The owner's stop / start button: red "Stop broadcast" while live, "Start broadcast"
        // while the stopped link waits its five minutes.
        const owner = state.myRole === 'host' && Boolean(state.myLink);
        el.btnEndInlineBroadcast.hidden = !owner;
        H.setText(el.btnEndInlineBroadcast, state.linkClosing ? 'owner.startBroadcast' : 'owner.stopBroadcast');
        el.btnEndInlineBroadcast.classList.toggle('btn-danger', !state.linkClosing);
        el.btnEndInlineBroadcast.classList.toggle('btn-primary', Boolean(state.linkClosing));
        el.btnCloseSelfPreview.hidden = !state.selfPreviewOpen;
        H.syncFloatingMic();
        H.renderRoomComments();
        if (H.syncFloatingVideo) H.syncFloatingVideo();
    };

    H.bindLivePage = () => {
        el.btnCloseSelfPreview.addEventListener('click', H.closeSelfPreview);
        el.btnEndInlineBroadcast.addEventListener('click', async () => {
            if (state.linkClosing) return H.resumeLink();
            if (await H.confirmDialog('mesh.stopBroadcastConfirm', 'owner.stopBroadcast')) H.windDown();
        });
        el.btnToggleLiveComments.addEventListener('click', () => H.setLiveComments(el.liveComments.hidden));
        el.btnDrawerFullscreen.addEventListener('click', H.toggleVideoFullscreen);
        el.btnDrawerCast.addEventListener('click', H.toggleFloatingVideo);
        H.bindLiveComments();
    };
}());
