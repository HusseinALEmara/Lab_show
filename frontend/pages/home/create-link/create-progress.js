// The progress strip shown while a link is being made: which stage is running (code,
// router, tunnel, address, finish), the seconds so far and the usual time, and a stop button.
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el } = H;

    H.CREATE_STAGE_KEYS = {
        code: 'mesh.creatingCode',
        router: 'mesh.creatingRouter',
        tunnel: 'mesh.creatingTunnel',
        address: 'mesh.creatingAddress',
        finish: 'mesh.creatingFinish'
    };

    // One attempt at a time; a stopped attempt's late answer is ignored by its number.
    const progress = { seq: 0, timer: null, stage: 'code', active: false, startedAt: 0, mode: 'local' };
    H.createProgress = progress;

    H.createStillActive = (id) => progress.active && String(progress.seq) === String(id);

    function updateClock() {
        if (!el.meshCreateProgress || el.meshCreateProgress.hidden) return;
        const elapsed = Math.max(0, Math.floor((Date.now() - progress.startedAt) / 1000));
        const eta = H.t(`mesh.eta.${progress.stage}`);
        H.setText(el.meshCreateTime, 'mesh.createTiming', { elapsed, eta });
        el.meshCreateProgress.classList.toggle('delayed', progress.mode === 'global' && elapsed >= 20 && progress.active);
    }

    H.updateCreateStage = (stage) => {
        const key = H.CREATE_STAGE_KEYS[stage];
        if (!key) return;
        progress.stage = stage;
        H.setText(el.meshCreateStage, key);
        updateClock();
    };

    H.showCreateProgress = (mode, id) => {
        progress.mode = mode;
        progress.stage = 'code';
        progress.startedAt = Date.now();
        el.meshCreateProgress.dataset.createId = String(id);
        el.meshCreateProgress.hidden = false;
        el.meshCreateProgress.classList.remove('delayed');
        H.updateCreateStage('code');
        if (progress.timer) clearInterval(progress.timer);
        progress.timer = setInterval(updateClock, 1000);
    };

    function hideCreateProgress() {
        if (progress.timer) clearInterval(progress.timer);
        progress.timer = null;
        el.meshCreateProgress.hidden = true;
        el.meshCreateProgress.classList.remove('delayed');
        delete el.meshCreateProgress.dataset.createId;
    }

    H.resetCreateButton = (key = 'mesh.create') => {
        progress.active = false;
        hideCreateProgress();
        el.meshCreateBtn.disabled = false;
        H.setText(el.meshCreateBtn, key);
    };

    // The stop button: this attempt is made invalid first, so a late answer cannot bring
    // it back; then this device's server is told (when the connection is already there).
    H.bindCreateStop = () => {
        el.meshCreateStop.addEventListener('click', () => {
            if (!progress.active) return;
            const id = String(progress.seq);
            progress.seq += 1;
            H.resetCreateButton();
            H.setStatus(el.meshCreateStatus, 'err.create-cancelled', 'err');
            if (H.state.socket && H.state.socket.connected) H.state.socket.emit('host:create-cancel', { createId: id });
        });
    };
}());
