// The link owner's side of "several screens to me": each member serves its own screen,
// and this window connects to each member's broadcast as its one viewer (the address and
// code arrive from this device's server as session:feed). One receiving path per member,
// so switching between them never mixes two pictures.
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el, state } = H;

    H.incomingFor = (id) => {
        const key = String(id || '');
        if (!key) return null;
        let entry = state.incomingStreams.get(key);
        if (!entry) {
            entry = { viewer: null, stream: null };
            state.incomingStreams.set(key, entry);
        }
        return entry;
    };

    H.studentTitle = (id) => {
        const students = (state.sessionState && state.sessionState.students) || [];
        const student = students.find((person) => String(person.id) === String(id));
        return (student && student.title) || H.t('mesh.hostName');
    };

    H.activeTitle = () => (state.incomingStudentId ? H.studentTitle(state.incomingStudentId) : 'Lab show');

    H.isWatchedBroadcast = (id) => state.selectedBroadcastId === null || String(state.selectedBroadcastId) === String(id);

    H.showIncomingStream = (id, stream) => {
        if (!stream) return;
        state.incomingStudentId = String(id);
        if (H.isWatchedBroadcast(id)) {
            state.selectedBroadcastId = String(id);
            el.remoteVideo.srcObject = stream;
            el.waitingCard.hidden = true;
            el.viewerCard.hidden = false;
            el.viewerTitle.textContent = H.activeTitle();
            H.setText(el.viewerPill, 'recv.viewing');
            el.drawerVideo.srcObject = stream;
            el.drawerVideoTitle.textContent = H.activeTitle();
        }
        H.renderLivePage();
    };

    // Connects to one member's own broadcast (its address, pinned certificate and code).
    H.watchFeed = async ({ studentId, link, code } = {}) => {
        if (state.myRole !== 'host') return;
        const parsed = H.Links.parseLink(link);
        if (!parsed || parsed.kind !== 'room') return;
        H.stopFeed(studentId);
        if (parsed.host && parsed.fingerprint && H.api.pinCertificate) {
            await H.api.pinCertificate(parsed.host, parsed.fingerprint);
        }
        const entry = H.incomingFor(studentId);
        const viewer = window.LabShowBroadcastViewer.create();
        entry.viewer = viewer;
        await viewer.start({
            urls: H.Links.connectTargets(parsed),
            code,
            token: parsed.token,
            name: H.t('mesh.hostName'),
            onLive: (stream) => {
                if (entry.viewer !== viewer) return;
                entry.stream = stream;
                if (stream) H.showIncomingStream(studentId, stream);
                else H.renderLivePage();
            }
        });
    };

    H.stopFeed = (studentId) => {
        const entry = state.incomingStreams.get(String(studentId || ''));
        if (!entry) return;
        state.incomingStreams.delete(String(studentId));
        if (entry.viewer) entry.viewer.end();
        if (String(state.incomingStudentId) === String(studentId)) {
            state.incomingStudentId = null;
            el.remoteVideo.srcObject = null;
        }
        if (String(state.selectedBroadcastId) === String(studentId)) state.selectedBroadcastId = null;
        H.renderLivePage();
    };

    H.stopIncoming = () => {
        for (const id of Array.from(state.incomingStreams.keys())) H.stopFeed(id);
        state.incomingStudentId = null;
        if (state.selectedBroadcastId && !['self', 'room'].includes(String(state.selectedBroadcastId))) {
            state.selectedBroadcastId = null;
        }
        if (el.remoteVideo) el.remoteVideo.srcObject = null;
        H.renderLivePage();
    };
}());
