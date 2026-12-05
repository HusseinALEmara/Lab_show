// The side notice of join requests: shows each waiting person by the name they typed, with
// accept and refuse. Its language follows the app (?lang=en). Names are shown as text only.
(function () {
    'use strict';
    const english = new URLSearchParams(location.search).get('lang') === 'en';
    if (english) {
        document.documentElement.lang = 'en';
        document.documentElement.dir = 'ltr';
    }
    const TEXT = english
        ? { asks: 'asks to join', accept: 'Accept', refuse: 'Refuse' }
        : { asks: 'يطلب الانضمام', accept: 'قبول', refuse: 'رفض' };
    const list = document.getElementById('requests');

    function row(request) {
        const item = document.createElement('li');
        item.className = 'request';
        const who = document.createElement('div');
        who.className = 'who';
        const name = document.createElement('strong');
        name.textContent = request.name;
        const asks = document.createElement('span');
        asks.textContent = TEXT.asks;
        who.append(name, asks);
        const actions = document.createElement('div');
        actions.className = 'actions';
        const accept = document.createElement('button');
        accept.type = 'button';
        accept.className = 'accept';
        accept.textContent = TEXT.accept;
        accept.addEventListener('click', () => window.joinNotice.decide(request.requestId, true));
        const refuse = document.createElement('button');
        refuse.type = 'button';
        refuse.className = 'refuse';
        refuse.textContent = TEXT.refuse;
        refuse.addEventListener('click', () => window.joinNotice.decide(request.requestId, false));
        actions.append(accept, refuse);
        item.append(who, actions);
        return item;
    }

    if (window.joinNotice) {
        window.joinNotice.onList((requests) => list.replaceChildren(...requests.map(row)));
    }
}());
