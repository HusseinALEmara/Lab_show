// A styled confirmation inside the page (never the system's plain confirm box): a short
// question with a coloured yes and a cancel. Resolves true when the person confirms.
(function () {
    'use strict';

    const H = window.LabShowHome;

    H.confirmDialog = (questionKey, yesKey = 'mesh.confirmYes', danger = true) => new Promise((resolve) => {
        const backdrop = document.createElement('div');
        backdrop.className = 'modal-backdrop confirm-backdrop';
        const box = document.createElement('div');
        box.className = 'modal card confirm-box';
        box.setAttribute('role', 'alertdialog');
        const question = document.createElement('p');
        question.className = 'confirm-question';
        question.textContent = H.t(questionKey);
        const yes = document.createElement('button');
        yes.type = 'button';
        yes.className = danger ? 'btn-danger' : 'btn-primary';
        yes.textContent = H.t(yesKey);
        const no = document.createElement('button');
        no.type = 'button';
        no.className = 'btn-ghost';
        no.textContent = H.t('mesh.confirmNo');
        const actions = document.createElement('div');
        actions.className = 'confirm-actions';
        actions.append(yes, no);
        box.append(question, actions);
        backdrop.append(box);
        const done = (answer) => {
            backdrop.remove();
            document.removeEventListener('keydown', onKey);
            resolve(answer);
        };
        const onKey = (event) => { if (event.key === 'Escape') done(false); };
        yes.addEventListener('click', () => done(true));
        no.addEventListener('click', () => done(false));
        backdrop.addEventListener('click', (event) => { if (event.target === backdrop) done(false); });
        document.addEventListener('keydown', onKey);
        document.body.append(backdrop);
        no.focus();
    });
}());
