// Comments beside a single broadcast: shown in order (at most the last 200), sent with
// Enter, and kept as plain text only (never as HTML).
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el, state } = H;

    function makeComment(comment) {
        const item = document.createElement('div');
        item.className = `comment ${comment.isOwner ? 'owner' : ''}`;
        const head = document.createElement('div');
        head.className = 'comment-head';
        const name = document.createElement('strong');
        name.textContent = comment.name;
        const time = document.createElement('small');
        time.textContent = new Date(comment.at).toLocaleTimeString(H.I18n.lang === 'ar' ? 'ar' : 'en', { hour: '2-digit', minute: '2-digit' });
        head.append(name, time);
        const text = document.createElement('p');
        text.textContent = comment.text;
        item.append(head, text);
        return item;
    }

    H.renderRoomComments = () => {
        if (!el.liveCommentList) return;
        el.liveCommentList.replaceChildren(...state.roomComments.map(makeComment));
        el.liveNoComments.hidden = state.roomComments.length > 0;
        el.liveCommentList.scrollTop = el.liveCommentList.scrollHeight;
    };

    H.appendRoomComment = (comment) => {
        if (!comment || state.roomComments.some((item) => item.id === comment.id)) return;
        state.roomComments.push(comment);
        if (state.roomComments.length > 200) state.roomComments.shift();
        H.renderRoomComments();
    };

    H.setLiveComments = (open) => {
        if (!el.liveComments) return;
        el.liveComments.hidden = !open;
        el.btnToggleLiveComments.setAttribute('aria-expanded', String(Boolean(open)));
        el.btnToggleLiveComments.classList.toggle('active', Boolean(open));
        if (open) H.renderRoomComments();
    };

    H.bindLiveComments = () => {
        el.liveCommentForm.addEventListener('submit', async (event) => {
            event.preventDefault();
            const text = el.liveCommentInput.value.trim();
            if (!text || !H.RoomInline || !H.RoomInline.active) return H.setStatus(el.liveOwnerStatus, 'err.not-in-room', 'err');
            const result = await H.RoomInline.sendComment(text);
            if (!result.ok) return H.setStatus(el.liveOwnerStatus, `err.${result.error}`, 'err');
            el.liveCommentInput.value = '';
        });
        el.liveCommentInput.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                el.liveCommentForm.requestSubmit();
            }
        });
    };
}());
