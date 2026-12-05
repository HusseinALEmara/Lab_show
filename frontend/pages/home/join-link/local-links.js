// Available links: one list of the links live now, from this network (asked every few
// seconds) and from the global links directory (asked on opening, on Refresh and every
// half minute). Each is tagged Local or Global; this device's own link comes first. A link
// that ends leaves the list at the next look: nothing is kept from earlier.
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el } = H;
    const LOCAL_MS = 5000;
    const GLOBAL_MS = 30000;
    let timer = null;
    let local = [];
    let global = [];
    let globalAt = 0;
    let localBusy = false;
    let globalBusy = false;
    let looked = false;

    // Links this device ended: never shown again, even while a relay still has them.
    H.goneLinks = new Set();

    const modeOf = (link) => ((H.Links.parseLink(link) || {}).mode === 'global' ? 'global' : 'local');

    function row(entry) {
        const li = document.createElement('li');
        li.className = 'local-link-item';
        const title = document.createElement('span');
        title.className = 'local-link-title';
        title.textContent = entry.title || H.t('join.unnamed');
        const mode = modeOf(entry.link);
        const tag = document.createElement('span');
        tag.className = `link-tag ${mode}`;
        H.setText(tag, mode === 'global' ? 'join.tagGlobal' : 'join.tagLocal');
        title.append(' ', tag);
        if (entry.link === H.state.myLink) {
            li.classList.add('is-mine');
            const mine = document.createElement('span');
            mine.className = 'mine-badge';
            H.setText(mine, 'mesh.myLink');
            title.append(' ', mine);
        }
        const meta = document.createElement('span');
        meta.className = 'local-link-meta';
        const where = entry.address ? ` · ${entry.device || entry.address} (${entry.address})` : '';
        meta.textContent = `${H.t(entry.kind === 'room' ? 'join.kindRoom' : 'join.kindSend')}${where}`;
        const text = document.createElement('code');
        text.className = 'local-link-text ltr';
        text.textContent = entry.link;
        li.append(title, H.itemButtons(entry.link, () => H.useLink(entry.link)), meta, text);
        return li;
    }

    function draw() {
        const byLink = new Map();
        for (const entry of [...local, ...global]) {
            if (!entry || !entry.link || H.goneLinks.has(entry.link) || byLink.has(entry.link)) continue;
            byLink.set(entry.link, entry);
        }
        const list = Array.from(byLink.values());
        // This device's own link first; then the newest.
        list.sort((a, b) => (Number(b.link === H.state.myLink) - Number(a.link === H.state.myLink)) ||
            ((b.createdAt || 0) - (a.createdAt || 0)));
        el.localLinksList.replaceChildren(...list.map(row));
        el.localLinksEmpty.hidden = list.length > 0;
        H.setText(el.localLinksEmpty, looked ? 'join.noneAvailable' : 'join.searching');
    }

    async function lookLocal() {
        if (localBusy || !H.hasBridge || !H.api.listLocalLinks) return;
        localBusy = true;
        try {
            const links = await H.api.listLocalLinks();
            local = Array.isArray(links) ? links : [];
            looked = true;
            draw();
        } finally {
            localBusy = false;
        }
    }

    async function lookGlobal(force = false) {
        if (globalBusy || !H.hasBridge || !H.api.directoryLinks) return;
        if (!force && Date.now() - globalAt < GLOBAL_MS) return;
        globalBusy = true;
        try {
            const links = await H.api.directoryLinks();
            global = Array.isArray(links) ? links : [];
            globalAt = Date.now();
            draw();
        } finally {
            globalBusy = false;
        }
    }

    function refresh(force = false) {
        lookLocal();
        lookGlobal(force);
    }

    // Looks again while the list is open, and stops when it closes.
    H.watchLocalLinks = (on) => {
        if (on && !timer) {
            looked = false;
            draw();
            refresh(true);
            timer = setInterval(() => refresh(false), LOCAL_MS);
        } else if (!on && timer) {
            clearInterval(timer);
            timer = null;
        }
    };

    H.bindLocalLinks = () => {
        el.btnRefreshLocalLinks.addEventListener('click', () => {
            looked = false;
            draw();
            refresh(true);
        });
    };
}());
