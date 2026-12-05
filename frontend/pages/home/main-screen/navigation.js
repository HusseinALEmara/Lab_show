// Moving on the main screen: three tabs that stay in place (create a link, join one, the
// live broadcasts) with their content below, and the page of my broadcast or the one I
// receive. No page is ever a pop-up.
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el, state } = H;

    function markTabs(tab) {
        for (const [button, name] of [[el.tabCreate, 'create'], [el.tabJoin, 'join'], [el.btnOpenLive, 'live']]) {
            button.classList.toggle('active', name === tab);
            button.setAttribute('aria-selected', String(name === tab));
        }
    }

    H.showPane = (name, resetWelcomeTab = false) => {
        if (H.syncApprovalToggles) H.syncApprovalToggles();
        el.welcomePane.hidden = name !== 'welcome' && name !== 'live';
        el.broadcastPane.hidden = name !== 'broadcast';
        // The local links are looked for only while their pop-up is open (saved-items.js).
        if (H.watchLocalLinks && el.linksModal.hidden) H.watchLocalLinks(false);
        if (name === 'live') {
            el.createCard.hidden = true;
            el.joinCard.hidden = true;
            el.livePage.hidden = false;
            markTabs('live');
        } else {
            el.livePage.hidden = true;
            if (name === 'welcome') H.showWelcomeTab(resetWelcomeTab ? 'create' : (state.welcomeTab || 'create'));
        }
        if (name !== 'welcome') H.I18n.apply(document);
        if (name === 'live') H.renderLivePage();
    };

    H.showWelcomeTab = (tab) => {
        const createActive = tab === 'create';
        state.welcomeTab = createActive ? 'create' : 'join';
        el.livePage.hidden = true;
        el.createCard.hidden = !createActive;
        el.joinCard.hidden = createActive;
        markTabs(state.welcomeTab);
        // The local links are looked for only while their pop-up is open.
        if (H.watchLocalLinks && el.linksModal.hidden) H.watchLocalLinks(false);
    };

    // The live tab lists the broadcasts first; a single broadcast of my own starts here
    // if it is not running yet (and was not stopped on purpose).
    H.openLivePage = async (browseFirst = false) => {
        if (browseFirst) {
            state.selectedBroadcastId = null;
            if (state.broadcastMode === 'single' && state.sessionCode && H.RoomInline && !H.RoomInline.active && !state.linkClosing) {
                const started = await H.startInlineBroadcast();
                if (!started) return;
                state.selectedBroadcastId = 'room';
            }
        }
        H.showPane('live');
    };

    H.bindNavigation = () => {
        el.tabCreate.addEventListener('click', () => H.showWelcomeTab('create'));
        el.tabJoin.addEventListener('click', () => H.showWelcomeTab('join'));
        el.btnOpenLive.addEventListener('click', () => H.openLivePage(true));
        el.btnBackToWelcome.addEventListener('click', () => {
            H.stopIncoming();
            H.stopMyBroadcast();
            H.stopSessionAudio();
            H.showPane('welcome', true);
        });
    };
}());
