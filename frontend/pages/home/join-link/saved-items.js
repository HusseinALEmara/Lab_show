// The two pop-ups of the join tab, so nobody has to type a long link or key:
//   available links - every link live now, local or global (see local-links.js);
//   saved keys      - keys other people gave, each with a name; searchable; a key is added
//                     by pasting it with a name (also from Settings > Key wallet).
// Every item has a copy button and an arrow that puts it straight into its field.
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el } = H;

    // Copy and "put it in its field" buttons for one item.
    H.itemButtons = (text, use, remove = null) => {
        const box = document.createElement('span');
        box.className = 'item-buttons';
        const copy = document.createElement('button');
        copy.type = 'button';
        copy.className = 'btn-secondary small';
        H.setText(copy, 'join.copyLink');
        copy.addEventListener('click', () => {
            navigator.clipboard.writeText(text).catch(() => {});
            H.setStatus(el.meshJoinStatus, 'join.copied', 'ok');
        });
        const arrow = document.createElement('button');
        arrow.type = 'button';
        arrow.className = 'btn-primary small use';
        arrow.textContent = '➜';
        arrow.setAttribute('aria-label', H.t('join.useItem'));
        arrow.title = H.t('join.useItem');
        arrow.addEventListener('click', use);
        box.append(copy, arrow);
        if (remove) {
            const del = document.createElement('button');
            del.type = 'button';
            del.className = 'btn-ghost small';
            H.setText(del, 'join.remove');
            del.addEventListener('click', remove);
            box.append(del);
        }
        return box;
    };

    function openModal(modal, onOpen) {
        modal.hidden = false;
        if (onOpen) onOpen();
    }

    function closeModal(modal, onClose) {
        modal.hidden = true;
        if (onClose) onClose();
    }

    // ---- available links
    H.useLink = (link) => {
        el.meshJoinLink.value = link;
        closeLinks();
        H.setStatus(el.meshJoinStatus, 'join.linkCopied', 'ok');
        el.meshJoinKey.focus();
    };

    function closeLinks() {
        closeModal(el.linksModal, () => { if (H.watchLocalLinks) H.watchLocalLinks(false); });
    }

    // ---- saved keys
    let allKeys = [];

    function showKeys() {
        const query = el.keysSearch.value.trim().toLowerCase();
        const shown = allKeys.filter((entry) => !query || entry.name.toLowerCase().includes(query));
        el.savedKeysList.replaceChildren(...shown.map((entry) => {
            const li = document.createElement('li');
            li.className = 'local-link-item';
            const name = document.createElement('span');
            name.className = 'local-link-title';
            name.textContent = entry.name;
            const text = document.createElement('code');
            text.className = 'local-link-text ltr';
            text.textContent = entry.key;
            li.append(name, H.itemButtons(entry.key, () => {
                el.meshJoinKey.value = entry.key;
                closeModal(el.keysModal);
                el.meshJoinName.focus();
            }, async () => {
                await H.api.removeSavedKey(entry.id);
                loadKeys();
            }), text);
            return li;
        }));
        if (!shown.length) el.keysStatus.textContent = H.t('keys.none');
    }

    async function loadKeys() {
        allKeys = (H.api.savedKeys ? await H.api.savedKeys() : []) || [];
        el.keysStatus.textContent = '';
        showKeys();
    }

    async function saveKey() {
        const result = await H.api.saveKey(el.newKeyName.value, el.newKeyValue.value);
        if (!result || !result.ok) {
            el.keysStatus.textContent = H.t(`err.${(result && result.error) || 'bad-key-format'}`);
            return;
        }
        el.newKeyValue.value = '';
        el.newKeyName.value = '';
        await loadKeys();
        el.keysStatus.textContent = H.t('keys.saved');
    }

    function openKeys() {
        if (!H.hasBridge) return;
        openModal(el.keysModal, loadKeys);
        el.keysSearch.focus();
    }

    H.bindSavedItems = () => {
        el.btnAvailableLinks.addEventListener('click', () => {
            if (!H.hasBridge) return;
            openModal(el.linksModal);
            H.watchLocalLinks(true);
        });
        el.btnCloseLinks.addEventListener('click', closeLinks);
        el.btnSavedKeys.addEventListener('click', openKeys);
        el.btnCloseKeys.addEventListener('click', () => closeModal(el.keysModal));
        el.keysSearch.addEventListener('input', showKeys);
        el.btnSaveKey.addEventListener('click', saveKey);
        window.addEventListener('labshow:open-keys', openKeys);
        // A click outside a pop-up, or Escape, closes it.
        for (const modal of [el.linksModal, el.keysModal]) {
            modal.addEventListener('click', (event) => { if (event.target === modal) (modal === el.linksModal ? closeLinks() : closeModal(modal)); });
        }
        document.addEventListener('keydown', (event) => {
            if (event.key !== 'Escape') return;
            if (!el.linksModal.hidden) closeLinks();
            if (!el.keysModal.hidden) closeModal(el.keysModal);
        });
    };
}());
