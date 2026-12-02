// The "your screen is being broadcast" bar: its language follows the app (?lang=en), and its
// one button asks the main process to stop every capture at once.
(function () {
    'use strict';
    const english = new URLSearchParams(location.search).get('lang') === 'en';
    if (english) {
        document.documentElement.lang = 'en';
        document.documentElement.dir = 'ltr';
        document.getElementById('label').textContent = 'Your screen is being broadcast';
        document.getElementById('stop').textContent = 'Stop';
    }
    document.getElementById('stop').addEventListener('click', () => {
        if (window.broadcastBar) window.broadcastBar.stop();
    });
}());
