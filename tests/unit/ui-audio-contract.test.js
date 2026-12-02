// Source-level guards for things that are easy to break silently: password fields must
// stay hidden, voice must keep its clean-up filters and a sensible Opus bitrate.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', '..', file), 'utf8');

test('joining asks for the typed code; no password field is left in the form', () => {
    const html = read('frontend/pages/home/index.html');
    assert.match(html, /<input id="meshJoinCode"[^>]*maxlength="12"/, 'the join form has the code field');
    assert.match(html, /<input id="meshCode"[^>]*maxlength="12"/, 'the create form has the code field');
    assert.doesNotMatch(html, /type="password"/, 'the password design was replaced by the typed code');
});

test('voice: the microphone keeps echo cancellation, noise suppression and gain control', () => {
    const room = read('frontend/pages/room/room.js');
    for (const constraint of ['echoCancellation: true', 'noiseSuppression: true', 'autoGainControl: true']) {
        assert.ok(room.includes(constraint), `room.js must request ${constraint}`);
    }
});

test('voice over the WebSocket path is Opus at no less than 48 kbit/s', () => {
    const ws = read('frontend/media/ws-media.js');
    const match = /const AUDIO_BITRATE = (\d+);/.exec(ws);
    assert.ok(match, 'AUDIO_BITRATE constant');
    assert.ok(Number(match[1]) >= 48000, `bitrate ${match[1]}`);
    assert.match(ws, /codec: 'opus'[^}]*bitrate: AUDIO_BITRATE/);
});
