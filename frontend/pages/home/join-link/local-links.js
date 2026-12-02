// The local links made on this network, shown in the join tab: each with its title, its
// kind (one broadcast for everyone, or a link that receives broadcasts), the device that
// made it and that device's address, and a copy button that also puts it in the link
// field. The code is still told by the link owner and typed by each person.
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el } = H;
    const REFRESH_MS = 5000;
    let timer = null;
    let busy = false;

    function row(entry) {
        const li = document.createElement('li');
        li.className = 'local-link-item';
        const title = document.createElement('span');
        title.className = 'local-link-title';
        title.textContent = entry.title || H.t('join.unnamed');
        const meta = document.createElement('span');
        meta.className = 'local-link-meta';
        meta.textContent = `${H.t(entry.kind === 'room' ? 'join.kindRoom' : 'join.kindSend')} · ${entry.device || entry.address} (${entry.address})`;
        const text = document.createElement('code');
        text.className = 'local-link-text';
        text.textContent = entry.link;
        const copy = document.createElement('button');
        copy.type = 'button';
        copy.className = 'btn-secondary small';
        H.setText(copy, 'join.copyLink');
        copy.addEventListener('click', () => {
            el.meshJoinLink.value = entry.link;
            navigator.clipboard.writeText(entry.link).catch(() => {});
            H.setStatus(el.meshJoinStatus, 'join.linkCopied', 'ok');
            el.meshJoinCode.focus();
        });
        li.append(title, copy, meta, text);
        return li;
    }

    async function refresh() {
        if (busy || !H.hasBridge || !H.api.listLocalLinks) return;
        busy = true;
        try {
            const links = await H.api.listLocalLinks();
            const list = Array.isArray(links) ? links : [];
            el.localLinksList.replaceChildren(...list.map(row));
            el.localLinksEmpty.hidden = list.length > 0;
            H.setText(el.localLinksEmpty, 'join.localNone');
        } finally {
            busy = false;
        }
    }

    // Looks again every few seconds while the join tab is open, and stops when it closes.
    H.watchLocalLinks = (on) => {
        if (on && !timer) {
            H.setText(el.localLinksEmpty, 'join.localSearching');
            el.localLinksEmpty.hidden = false;
            refresh();
            timer = setInterval(refresh, REFRESH_MS);
        } else if (!on && timer) {
            clearInterval(timer);
            timer = null;
        }
    };

    H.bindLocalLinks = () => {
        el.btnRefreshLocalLinks.addEventListener('click', refresh);
        el.localLinksBox.hidden = !H.hasBridge;
    };
}());
