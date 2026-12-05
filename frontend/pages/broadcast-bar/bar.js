// The floating toolbar: draws what the main process tells it (its screen edge, the
// microphone, pause, the stop question and the join requests) and reports clicks. Its
// language follows the app (?lang=en). Names of people are shown as text only.
(function () {
    'use strict';
    const TEXTS = {
        en: {
            micOn: 'Turn the microphone on', micOff: 'Turn the microphone off', pause: 'Pause the broadcast',
            resume: 'Resume the broadcast', stop: 'Stop the broadcast', ask: 'Do you really want to stop the broadcast?',
            yes: 'Stop', no: 'Cancel', asks: 'asks to join', accept: 'Accept', refuse: 'Refuse', hide: 'Hide'
        },
        ar: {
            micOn: 'تشغيل الميكروفون', micOff: 'إيقاف الميكروفون', pause: 'إيقاف البث مؤقتاً',
            resume: 'استئناف البث', stop: 'إيقاف البث', ask: 'هل تريد إيقاف البث فعلاً؟',
            yes: 'موافق', no: 'إلغاء', asks: 'يطلب الانضمام', accept: 'قبول', refuse: 'رفض', hide: 'إخفاء'
        }
    };
    // The language chosen in the app (sent with each state); the page address gives the first one.
    let TEXT = TEXTS[new URLSearchParams(location.search).get('lang') === 'en' ? 'en' : 'ar'];
    function setLanguage(lang) {
        const code = lang === 'en' ? 'en' : 'ar';
        TEXT = TEXTS[code];
        document.documentElement.lang = code;
        document.documentElement.dir = code === 'en' ? 'ltr' : 'rtl';
        document.getElementById('confirmText').textContent = TEXT.ask;
        document.getElementById('confirmYes').textContent = TEXT.yes;
        document.getElementById('confirmNo').textContent = TEXT.no;
    }
    const $ = (id) => document.getElementById(id);
    const api = window.broadcastBar;

    function label(button, text) {
        button.title = text;
        button.setAttribute('aria-label', text);
    }

    setLanguage(document.documentElement.lang === 'en' || TEXT === TEXTS.en ? 'en' : 'ar');

    function button(className, text, onClick) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = className;
        item.textContent = text;
        item.addEventListener('click', onClick);
        return item;
    }

    function requestRow(request) {
        const item = document.createElement('li');
        item.className = 'request card';
        const who = document.createElement('div');
        who.className = 'who';
        const name = document.createElement('strong');
        name.textContent = request.name;
        const asks = document.createElement('span');
        asks.textContent = TEXT.asks;
        who.append(name, asks);
        const actions = document.createElement('div');
        actions.className = 'actions';
        actions.append(
            button('ok', TEXT.accept, () => api.decide(request.requestId, true)),
            button('no', TEXT.refuse, () => api.decide(request.requestId, false))
        );
        // Hiding does not answer: the request still waits, then ends by itself.
        const hide = button('close', '✕', () => api.hide(request.requestId));
        label(hide, TEXT.hide);
        item.append(hide, who, actions);
        return item;
    }

    function draw(state) {
        if (state.lang) setLanguage(state.lang);
        label($('stop'), TEXT.stop);
        document.body.className = `side-${state.side || 'right'}`;
        const mic = $('mic');
        const micOn = Boolean(state.mic && state.mic.on);
        mic.disabled = !(state.mic && state.mic.available);
        mic.classList.toggle('on', micOn);
        label(mic, micOn ? TEXT.micOff : TEXT.micOn);
        const pause = $('pause');
        pause.disabled = !state.capturing;
        pause.classList.toggle('on', Boolean(state.paused));
        label(pause, state.paused ? TEXT.resume : TEXT.pause);
        $('stop').disabled = !state.capturing;
        $('confirm').hidden = !state.confirming;
        $('requests').replaceChildren(...(state.requests || []).map(requestRow));
    }

    // Dragged with the pointer (not the system's drag region, which did not move the window
    // on every Windows setup): the main process follows the pointer, then snaps to an edge.
    function bindDrag() {
        const strip = $('toolbar');
        let dragging = false;
        strip.addEventListener('pointerdown', (event) => {
            if (event.button !== 0 || event.target.closest('button')) return;
            dragging = true;
            strip.setPointerCapture(event.pointerId);
            strip.classList.add('dragging');
            api.drag('start', event.screenX, event.screenY);
        });
        strip.addEventListener('pointermove', (event) => {
            if (dragging) api.drag('move', event.screenX, event.screenY);
        });
        const stop = (event) => {
            if (!dragging) return;
            dragging = false;
            strip.classList.remove('dragging');
            api.drag('end', event.screenX, event.screenY);
        };
        strip.addEventListener('pointerup', stop);
        strip.addEventListener('pointercancel', stop);
    }

    if (api) {
        bindDrag();
        api.onState(draw);
        $('mic').addEventListener('click', () => api.mic());
        $('pause').addEventListener('click', () => api.pause());
        $('stop').addEventListener('click', () => api.askStop(true));
        $('confirmNo').addEventListener('click', () => api.askStop(false));
        $('confirmYes').addEventListener('click', () => {
            api.askStop(false);
            api.stop();
        });
    }
}());
