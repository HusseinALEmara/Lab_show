// Moving between the three pages of the main screen: 1) create or join a link (two tabs),
// 2) my broadcast or the one I receive, 3) the live broadcasts. No page is ever a pop-up.
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el, state } = H;

    H.showPane = (name, resetWelcomeTab = false) => {
        if (H.syncApprovalToggles) H.syncApprovalToggles();
        el.welcomePane.hidden = name !== 'welcome';
        el.broadcastPane.hidden = name !== 'broadcast';
        el.livePage.hidden = name !== 'live';
        // The local links are looked for only while their pop-up is open (saved-items.js).
        if (H.watchLocalLinks && el.linksModal.hidden) H.watchLocalLinks(false);
        if (name === 'welcome' && resetWelcomeTab) H.showWelcomeTab('create');
        if (name !== 'welcome') H.I18n.apply(document);
        if (name === 'live') H.renderLivePage();
    };

    H.showWelcomeTab = (tab) => {
        const createActive = tab === 'create';
        el.createCard.hidden = !createActive;
        el.joinCard.hidden = createActive;
        el.tabCreate.classList.toggle('active', createActive);
        el.tabJoin.classList.toggle('active', !createActive);
        el.tabCreate.setAttribute('aria-selected', String(createActive));
        el.tabJoin.setAttribute('aria-selected', String(!createActive));
        // The local links are looked for only while the join tab is open.
        if (H.watchLocalLinks && el.linksModal.hidden) H.watchLocalLinks(false);
    };

    // The live page lists the broadcasts first; a single broadcast of my own starts here
    // if it is not running yet.
    H.openLivePage = async (browseFirst = false) => {
        if (browseFirst) {
            state.selectedBroadcastId = null;
            if (state.broadcastMode === 'single' && state.sessionCode && H.RoomInline && !H.RoomInline.active) {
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
        // Back closes an open preview or comments area first, then returns home without
        // dropping the picture.
        el.btnBackFromLive.addEventListener('click', () => {
            if (state.selfPreviewOpen) return H.closeSelfPreview();
            if (!el.liveComments.hidden) return H.setLiveComments(false);
            H.showPane('welcome');
        });
        el.btnBackToWelcome.addEventListener('click', () => {
            H.stopIncoming();
            H.stopMyBroadcast();
            H.stopSessionAudio();
            H.showPane('welcome', true);
        });
    };
}());
