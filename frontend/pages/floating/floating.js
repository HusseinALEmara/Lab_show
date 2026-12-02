// The floating player's two buttons: both ask the main window to come back (or close this one).
(function () {
    'use strict';
    function restoreMain() {
        if (window.opener) {
            window.opener.postMessage({ type: 'labshow:restore' }, '*');
            return;
        }
        window.close();
    }
    document.getElementById('restoreBtn').addEventListener('click', restoreMain);
    document.getElementById('closePipBtn').addEventListener('click', restoreMain);
}());
