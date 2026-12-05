// Starting the main screen: translate the page, bind every button once, and open on the
// first page. In a plain browser preview (no desktop app) the actions stay disabled.
(function () {
    'use strict';

    const H = window.LabShowHome;
    const { el } = H;

    H.I18n.apply(document);
    H.syncPresentationButtons();
    H.bindCreateForm();
    H.bindCreateLink();
    H.bindJoinLink();
    H.bindLocalLinks();
    H.bindSavedItems();
    H.bindBroadcastPage();
    H.bindLivePage();
    H.bindSessionTools();
    H.bindNavigation();
    H.showPane('welcome', true);

    if (!H.hasBridge) {
        el.meshCreateBtn.disabled = true;
        el.meshJoinBtn.disabled = true;
        H.setStatus(el.meshCreateStatus, 'send.desktopOnly', 'err');
        H.setStatus(el.meshJoinStatus, 'send.desktopOnly', 'err');
    }
}());
