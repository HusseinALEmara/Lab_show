// The single broadcast to everyone, inside the main page: at most one at a time, either
// this device streaming its screen (owner) or watching someone else's (viewer). The page
// talks to it through these few calls; the work is done by broadcast-owner.js and
// broadcast-viewer.js.
(function () {
    'use strict';

    let current = null;

    function replace(next) {
        if (current && current.active) current.end();
        current = next;
        return next;
    }

    // Streams this device's screen as the single broadcast of the session just created.
    function startOwner({ hostInfo, session, title, ...handlers }) {
        const owner = replace(window.LabShowBroadcastOwner.create());
        return owner.start({
            hostInfo,
            open: {
                fromSession: {
                    title: title || session.title,
                    networkMode: session.networkMode,
                    durationMinutes: session.durationMinutes,
                    ownerName: session.username || 'Host',
                    code: session.code
                }
            },
            ...handlers
        });
    }

    function startViewer(options) {
        return replace(window.LabShowBroadcastViewer.create()).start(options);
    }

    window.LabShowRoomInline = {
        startOwner,
        startViewer,
        sendComment: (text) => (current ? current.sendComment(text) : Promise.resolve({ ok: false, error: 'not-in-room' })),
        setMic: (on) => (current ? current.setMic(on) : Promise.resolve(false)),
        holdAudio: (held) => { if (current && current.holdAudio) current.holdAudio(held); },
        setSelfPreview: (on) => Boolean(current && current.setSelfPreview(on)),
        end: () => { if (current) current.end(); },
        get active() { return Boolean(current && current.active); },
        get role() { return current && current.active ? current.role : null; },
        get micOn() { return Boolean(current && current.micOn); },
        get stream() { return current ? current.stream : null; }
    };
}());
