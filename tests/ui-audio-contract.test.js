// Source-level guards for things that are easy to break silently: password fields must
// stay hidden, voice must keep its clean-up filters and a sensible Opus bitrate.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('password fields are type=password, each with a show/hide button', () => {
    const html = read('renderer/index.html');
    for (const id of ['meshPassword', 'meshJoinPassword']) {
        const field = new RegExp(`<input id="${id}"[^>]*type="password"`).exec(html);
        assert.ok(field, `${id} must be type="password"`);
        assert.match(html, new RegExp(`class="[^"]*pw-toggle[^"]*"[^>]*data-pw-for="${id}"`), `${id} has a toggle`);
    }
});

test('the password hint matches the server rule (6 to 32)', () => {
    const { MIN_LENGTH, MAX_LENGTH } = require('../src/security/password-policy');
    const i18n = read('src/ui/i18n.js');
    assert.match(i18n, new RegExp(`'mesh.passwordPh': 'من ${MIN_LENGTH} إلى ${MAX_LENGTH}`));
    assert.match(i18n, new RegExp(`'mesh.passwordPh': '${MIN_LENGTH} to ${MAX_LENGTH}`));
});

test('voice: the microphone keeps echo cancellation, noise suppression and gain control', () => {
    const room = read('renderer/room.js');
    for (const constraint of ['echoCancellation: true', 'noiseSuppression: true', 'autoGainControl: true']) {
        assert.ok(room.includes(constraint), `room.js must request ${constraint}`);
    }
});

test('voice over the WebSocket path is Opus at no less than 48 kbit/s', () => {
    const ws = read('src/media/ws-media.js');
    const match = /const AUDIO_BITRATE = (\d+);/.exec(ws);
    assert.ok(match, 'AUDIO_BITRATE constant');
    assert.ok(Number(match[1]) >= 48000, `bitrate ${match[1]}`);
    assert.match(ws, /codec: 'opus'[^}]*bitrate: AUDIO_BITRATE/);
});
