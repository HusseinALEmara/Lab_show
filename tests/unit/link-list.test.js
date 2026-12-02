// Tests of the local link list for the join page: what a device answers, and what is shown.
const test = require('node:test');
const assert = require('node:assert/strict');
const { localLinkAnswer, readAnswer, LIST_ANSWER } = require('../../backend/discovery/link-list');
const { buildLink } = require('../../shared/links');

const localLink = buildLink({ kind: 'send', mode: 'local', endpoint: '192.168.0.20:45000', token: 'ABCDEFGHJKLM' });

test('a device answers with its local link only, never a global one', () => {
    const session = { networkMode: 'local', globalUrl: localLink, title: 'Lab 3', broadcastMode: 'many', expiresAt: null };
    const answer = localLinkAnswer(session, 'PC-12');
    assert.ok(answer.startsWith(LIST_ANSWER));
    assert.deepEqual(JSON.parse(answer.slice(LIST_ANSWER.length)), { kind: 'send', title: 'Lab 3', device: 'PC-12', link: localLink });
    assert.equal(localLinkAnswer({ ...session, networkMode: 'global' }), null, 'a global link is never told on the LAN');
    assert.equal(localLinkAnswer({ ...session, expiresAt: Date.now() - 1 }), null, 'an expired link is not told');
    assert.equal(localLinkAnswer(null), null);
    assert.ok(localLinkAnswer({ ...session, broadcastMode: 'single' }, 'PC').includes('"kind":"room"'),
        'a single broadcast is told as one broadcast for everyone');
});

test('only a local link that points at the device that answered is shown', () => {
    const answer = `${LIST_ANSWER}${JSON.stringify({ kind: 'send', title: 'Lab 3', device: 'PC-12', link: localLink })}`;
    assert.deepEqual(readAnswer(answer, '192.168.0.20'), {
        kind: 'send', title: 'Lab 3', device: 'PC-12', address: '192.168.0.20', link: localLink
    });
    assert.equal(readAnswer(answer, '192.168.0.99'), null, 'a device cannot advertise another device\'s link');
    assert.equal(readAnswer(`${LIST_ANSWER}{not json`, '192.168.0.20'), null);
    assert.equal(readAnswer(`${LIST_ANSWER}${JSON.stringify({ link: 'https://evil.example/j?t=ABCDEFGHJKLM' })}`, '192.168.0.20'), null);
    const global = buildLink({ kind: 'room', mode: 'global', webUrl: 'https://x.trycloudflare.com', token: 'ABCDEFGHJKLM' });
    assert.equal(readAnswer(`${LIST_ANSWER}${JSON.stringify({ link: global })}`, '192.168.0.20'), null);
});
