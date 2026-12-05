// Settings button and panel, shared by every window. The panel is a short list: Language,
// Appearance and API keys each open their own page inside the panel (same size, with a back
// button); "Block notifications" is a switch in the list. Every change applies and is saved
// at once; there is no save button. Institution settings (its own domain and tunnel token)
// are not here: they belong in the .env file of the app's data folder.
(function () {
    'use strict';

    const I18n = window.LabShowI18n;
    const api = window.electronAPI;
    const THEME_KEY = 'labshow.theme';
    const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;

    function storedTheme() {
        try {
            const value = localStorage.getItem(THEME_KEY);
            return ['system', 'dark', 'light'].includes(value) ? value : 'system';
        } catch (error) {
            return 'system';
        }
    }

    let theme = storedTheme();

    function applyTheme() {
        const resolved = theme === 'system' ? (media && media.matches ? 'light' : 'dark') : theme;
        document.documentElement.dataset.theme = resolved;
    }
    applyTheme();
    if (media && media.addEventListener) media.addEventListener('change', applyTheme);

    function element(tag, props = {}, children = []) {
        const node = document.createElement(tag);
        Object.entries(props).forEach(([key, value]) => {
            if (key === 'dataset') Object.assign(node.dataset, value);
            else if (key in node) node[key] = value;
            else node.setAttribute(key, value);
        });
        node.append(...children);
        return node;
    }

    // A list of choices where one is picked; the pick applies at once.
    function choices(options, current, onPick) {
        const list = element('div', { className: 'settings-choices', role: 'radiogroup' });
        options.forEach(([value, key]) => {
            const button = element('button', { type: 'button', className: 'settings-choice', dataset: { value, i18n: key }, role: 'radio' });
            button.addEventListener('click', () => {
                onPick(value);
                list.querySelectorAll('button').forEach((other) => {
                    other.classList.toggle('active', other === button);
                    other.setAttribute('aria-checked', String(other === button));
                });
            });
            button.classList.toggle('active', value === current);
            button.setAttribute('aria-checked', String(value === current));
            list.append(button);
        });
        return list;
    }

    // API keys: the keys made on this device. People who join send one of them; this device
    // matches it and opens their request with its private half, which never leaves the app.
    function apiKeysPage() {
        const name = element('input', {
            type: 'text', id: 'settingsApiName', className: 'title-input', maxLength: 60,
            autocomplete: 'off', dataset: { i18nPlaceholder: 'settings.apiNamePh' }
        });
        const create = element('button', { type: 'button', id: 'settingsApiCreate', className: 'btn-secondary small', dataset: { i18n: 'settings.apiCreate' } });
        const status = element('p', { className: 'hint', id: 'settingsApiStatus', role: 'status' });
        const list = element('ul', { className: 'api-key-list', id: 'settingsApiList' });

        async function load() {
            const keys = (await api.myKeys()) || [];
            list.replaceChildren(...keys.map((key) => {
                const keyName = element('input', {
                    type: 'text', className: 'title-input api-key-name', value: key.name, maxLength: 60,
                    'aria-label': I18n.t('settings.apiName')
                });
                // A new name is saved as soon as the person leaves the field.
                keyName.addEventListener('change', async () => {
                    await api.renameMyKey(key.id, keyName.value);
                    status.textContent = I18n.t('settings.apiRenamed');
                });
                const text = element('code', { className: 'ltr api-key-text' }, [key.publicText]);
                const copy = element('button', { type: 'button', className: 'btn-secondary small' }, [I18n.t('mesh.copyKey')]);
                copy.addEventListener('click', () => {
                    navigator.clipboard.writeText(key.publicText).catch(() => {});
                    status.textContent = I18n.t('mesh.keyCopied');
                });
                const remove = element('button', { type: 'button', className: 'btn-ghost small' }, [I18n.t('join.remove')]);
                remove.addEventListener('click', async () => {
                    await api.removeMyKey(key.id);
                    status.textContent = I18n.t('settings.apiRemoved');
                    load();
                });
                return element('li', { className: 'api-key' }, [keyName, text, element('div', { className: 'settings-actions' }, [copy, remove])]);
            }));
            if (!keys.length) status.textContent = I18n.t('settings.apiNone');
        }

        create.addEventListener('click', async () => {
            const made = await api.generateKey(name.value.trim() || I18n.t('settings.apiDefaultName'));
            if (!made || !made.ok) {
                status.textContent = I18n.t('err.no-key');
                return;
            }
            name.value = '';
            await load();
            status.textContent = I18n.t('mesh.keyMade');
        });
        return {
            body: [element('div', { className: 'settings-actions settings-api-new' }, [name, create]), status, list],
            open: () => { status.textContent = ''; load().catch(() => {}); }
        };
    }

    function build() {
        const button = element('button', {
            type: 'button', id: 'settingsButton', className: 'settings-fab',
            dataset: { i18nTitle: 'settings.open' }, 'aria-haspopup': 'dialog', 'aria-expanded': 'false'
        });
        button.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">' +
            '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>';

        // The pages opened from the list, each with its own content.
        const pages = {
            language: { title: 'settings.language', body: [choices([['ar', 'lang.ar'], ['en', 'lang.en']], I18n.lang, (value) => I18n.setLang(value))] },
            theme: {
                title: 'settings.theme',
                body: [choices([['system', 'theme.system'], ['light', 'theme.light'], ['dark', 'theme.dark']], theme, (value) => {
                    theme = value;
                    try { localStorage.setItem(THEME_KEY, theme); } catch { /* storage unavailable */ }
                    applyTheme();
                })]
            }
        };
        if (api && api.myKeys) {
            const apiKeys = apiKeysPage();
            pages.apiKeys = { title: 'settings.apiKeys', body: apiKeys.body, open: apiKeys.open };
        }

        const close = element('button', { type: 'button', className: 'btn-ghost small', dataset: { i18n: 'settings.close' } });
        const back = element('button', { type: 'button', className: 'btn-ghost small settings-back', hidden: true, dataset: { i18n: 'settings.back' } });
        const title = element('h3', { id: 'settingsTitle', dataset: { i18n: 'settings.title' } });

        // The list: a button per page, and the notifications switch.
        const menu = element('div', { className: 'settings-menu', id: 'settingsMenu' });
        for (const [id, page] of Object.entries(pages)) {
            const item = element('button', { type: 'button', className: 'settings-item', id: `settingsOpen-${id}` }, [
                element('span', { dataset: { i18n: page.title } }),
                element('span', { className: 'settings-chevron', 'aria-hidden': 'true' }, ['›'])
            ]);
            item.addEventListener('click', () => openPage(id));
            menu.append(item);
        }
        const notifyBox = element('input', { type: 'checkbox', id: 'settingsNotifications' });
        const notifyRow = element('label', { className: 'settings-item settings-switch', htmlFor: 'settingsNotifications' }, [
            element('span', { dataset: { i18n: 'settings.notifications' } }), notifyBox
        ]);
        menu.append(notifyRow);

        const pageBox = element('div', { className: 'settings-page', id: 'settingsPage', hidden: true });
        const panel = element('div', {
            className: 'settings-panel card', id: 'settingsPanel', role: 'dialog', hidden: true,
            'aria-labelledby': 'settingsTitle'
        }, [element('div', { className: 'settings-head' }, [back, title, close]), menu, pageBox]);

        function openPage(id) {
            const page = pages[id];
            pageBox.replaceChildren(...page.body);
            menu.hidden = true;
            pageBox.hidden = false;
            back.hidden = false;
            title.dataset.i18n = page.title;
            title.textContent = I18n.t(page.title);
            I18n.apply(pageBox);
            if (page.open) page.open();
        }

        function showMenu() {
            pageBox.hidden = true;
            menu.hidden = false;
            back.hidden = true;
            title.dataset.i18n = 'settings.title';
            title.textContent = I18n.t('settings.title');
        }

        function setOpen(open) {
            panel.hidden = !open;
            button.setAttribute('aria-expanded', String(open));
            if (open) {
                showMenu();
                panel.querySelector('.settings-item')?.focus();
            }
        }
        button.addEventListener('click', (event) => {
            event.stopPropagation();
            setOpen(panel.hidden);
        });
        back.addEventListener('click', showMenu);
        close.addEventListener('click', () => setOpen(false));
        document.addEventListener('click', (event) => {
            if (!panel.hidden && !panel.contains(event.target) && event.target !== button) setOpen(false);
        });
        document.addEventListener('keydown', (event) => {
            if (event.key !== 'Escape' || panel.hidden) return;
            if (!pageBox.hidden) return showMenu();
            setOpen(false);
            button.focus();
        });

        if (api && api.getSettings) {
            api.getSettings().then((settings) => {
                notifyBox.checked = Boolean(settings && settings.blockNotifications);
                notifyRow.hidden = Boolean(settings && !settings.notificationsSupported);
            }).catch(() => {});
            notifyBox.addEventListener('change', () => api.setSettings({ blockNotifications: notifyBox.checked }));
        } else {
            notifyRow.hidden = true;
        }

        // The button lives in the top bar, next to the live status; the panel drops below it.
        const bar = document.querySelector('.app-bar');
        (bar || document.body).append(button);
        document.body.append(panel);
        I18n.apply(document);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build);
    else build();
}());
