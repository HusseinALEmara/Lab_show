// Tests of the link format and of the interface languages (same keys in Arabic and English).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { buildLink, parseLink, connectTargets } = require('../../shared/links');
const { generateSessionCode } = require('../../backend/sessions/session-fields');

const ROOT = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');


// Every script of the main screen (one folder per page) and its broadcast components.
function homeScriptFiles() {
    const fsx = require('node:fs');
    const pathx = require('node:path');
    const root = pathx.join(__dirname, '..', '..');
    const out = [];
    const walk = (dir) => {
        for (const entry of fsx.readdirSync(pathx.join(root, dir), { withFileTypes: true })) {
            const rel = `${dir}/${entry.name}`;
            if (entry.isDirectory()) walk(rel);
            else if (entry.name.endsWith('.js')) out.push(rel);
        }
    };
    walk('frontend/pages/home');
    walk('frontend/components/broadcast');
    return out;
}
test('links: what a device builds, another device parses back exactly', () => {
    const code = generateSessionCode();
    const token = generateSessionCode(12);
    for (const kind of ['send', 'room']) {
        for (const mode of ['local', 'global']) {
            const link = buildLink({ kind, mode, code, endpoint: '203.0.113.7:51234', token });
            const url = new URL(link);
            assert.equal(url.searchParams.has('c'), false, 'the code is never inside the link');
            assert.equal(url.searchParams.get('t'), token);
            assert.deepEqual(parseLink(link), {
                kind, mode, host: '203.0.113.7', port: 51234, fingerprint: '',
                webUrl: '', token, username: ''
            }, `${kind}/${mode}`);
        }
    }
    const local = buildLink({ code, endpoint: '1.2.3.4:5000', token });
    assert.ok(local.startsWith('http://1.2.3.4:5000/j?'),
        'without a tunnel the link is the device\'s own public address');
    assert.equal(new URL(local).searchParams.has('c'), false);
});

test('links: a direct global address is TLS, pinned by the certificate fingerprint; nothing plain is tried', () => {
    const token = generateSessionCode(12);
    const fingerprint = 'a'.repeat(20) + '-_' + 'B'.repeat(21);
    const link = buildLink({ kind: 'send', mode: 'global', endpoint: '203.0.113.7:51234', token, fingerprint });
    assert.ok(link.startsWith('https://203.0.113.7:51234/j?'), link);
    const parsed = parseLink(link);
    assert.equal(parsed.fingerprint, fingerprint);
    assert.deepEqual(connectTargets(parsed), ['https://203.0.113.7:51234']);

    const both = buildLink({
        kind: 'send', mode: 'global', endpoint: '203.0.113.7:51234', token, fingerprint,
        webUrl: 'https://quiet-river.trycloudflare.com'
    });
    assert.deepEqual(connectTargets(parseLink(both)),
        ['https://203.0.113.7:51234', 'https://quiet-river.trycloudflare.com'], 'direct first, then the tunnel');

    // A global link with only a plain address (an old or forged one) offers nothing to try.
    const plain = buildLink({ kind: 'send', mode: 'global', endpoint: '203.0.113.7:51234', token });
    assert.deepEqual(connectTargets(parseLink(plain)), [], 'the token never goes over plain http');
    // A malformed fingerprint makes the whole link invalid.
    assert.equal(parseLink(`${link.split('&f=')[0]}&f=short`), null);
});

test('links: neither the code nor a password is carried by a link', () => {
    const code = 'ABCDEFGHJKLM';
    const token = 'ABCDEFGHJKLM';
    const link = buildLink({
        kind: 'send', mode: 'global', code, endpoint: '203.0.113.7:51234', token, password: 'abc-123_XY'
    });
    const params = new URL(link).searchParams;
    assert.equal(params.has('c'), false, 'buildLink never writes the join code');
    assert.equal(params.has('p'), false, 'buildLink never writes a password');
    // Even an old link that still contains both cannot supply either gate.
    const oldLink = `${link}&c=${code}&p=abc-123_XY`;
    assert.equal(new URL(oldLink).searchParams.get('c'), code);
    assert.equal(parseLink(oldLink).code, undefined, 'a link never returns a code to the joiner');
    assert.equal(parseLink(oldLink).password, undefined);
});

test('links: global joins use only HTTPS when a tunnel is available', () => {
    const code = generateSessionCode();
    const token = generateSessionCode(12);
    const link = buildLink({
        kind: 'send', mode: 'global', code, endpoint: '203.0.113.7:51234', token,
        webUrl: 'https://brave-blue-river.trycloudflare.com/'
    });
    assert.ok(link.startsWith('https://brave-blue-river.trycloudflare.com/j?'), link);
    const parsed = parseLink(link);
    assert.equal(parsed.webUrl, 'https://brave-blue-river.trycloudflare.com');
    assert.deepEqual(connectTargets(parsed), ['https://brave-blue-river.trycloudflare.com'],
        'a plaintext address must not receive the global token');
    // A tunnel-only link (no direct address) still works.
    const tunnelOnly = parseLink(`https://live.university.edu/j?k=r&m=g&c=${code}&t=${token}`);
    assert.deepEqual(connectTargets(tunnelOnly), ['https://live.university.edu']);
    assert.equal(parseLink(`https://live.university.edu/other?c=${code}&t=${token}`), null, 'only /j links');
    assert.equal(parseLink(`ftp://x/j?c=${code}&e=1.2.3.4:5000`), null);
});

test('links: older global links (no kind or mode, with a token) still work', () => {
    const parsed = parseLink('https://labshow.link/j?c=ABCDEFGHJKLM&u=host_1&e=192.168.1.4:5000&t=ABCDEFGHJKLM');
    assert.equal(parsed.kind, 'send');
    assert.equal(parsed.mode, 'global');
    assert.equal(parsed.username, 'host_1');
});

test('links: malformed or incomplete links are refused', () => {
    const token = 'ABCDEFGHJKLM';
    const bad = [
        '',
        'not a url',
        `https://labshow.link/j?t=${token}`,
        `https://labshow.link/j?c=bad&e=1.2.3.4:5000&t=${token}`,
        `https://labshow.link/j?e=1.2.3.4:99999&t=${token}`,
        `https://labshow.link/j?e=evil.com/x:5000&t=${token}`,
        `https://labshow.link/j?t=short`,
        `https://labshow.link/j?c=ABCDEFGHJKLM&e=1.2.3.4:5000`
    ];
    for (const link of bad) assert.equal(parseLink(link), null, link);
    const local = parseLink(`https://labshow.link/j?m=l&e=10.0.0.2:5000&t=${token}`);
    assert.equal(local.mode, 'local', 'a local link is identified explicitly');
    assert.equal(local.code, undefined, 'the code must be typed separately');
});

function loadI18n() {
    const storage = new Map();
    const context = {
        window: {},
        localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
        location: { search: '' },
        URLSearchParams,
        document: { documentElement: { setAttribute() {} }, querySelectorAll: () => [] },
        JSON
    };
    // The two dictionaries load first, then the engine, exactly as in the pages.
    vm.createContext(context);
    for (const file of ['arabic.js', 'english.js', 'i18n.js']) vm.runInContext(read(`frontend/language/${file}`), context);
    return context.window.LabShowI18n;
}

test('i18n: Arabic and English have the same keys, and no text is empty by mistake', () => {
    const { dictionaries } = loadI18n();
    const arKeys = Object.keys(dictionaries.ar).sort();
    const enKeys = Object.keys(dictionaries.en).sort();
    assert.deepEqual(arKeys, enKeys);
    for (const key of arKeys) {
        if (key === 'reach.lan') continue;
        assert.ok(dictionaries.ar[key].trim(), `ar ${key}`);
        assert.ok(dictionaries.en[key].trim(), `en ${key}`);
    }
});

test('i18n: every key used by the pages and scripts exists', () => {
    const { dictionaries } = loadI18n();
    const used = new Set();
    for (const file of ['frontend/pages/home/index.html', 'frontend/pages/room/room.html']) {
        for (const [, key] of read(file).matchAll(/data-i18n(?:-placeholder|-title)?="([^"]+)"/g)) used.add(key);
    }
    const keyLiteral = /'((?:send|control|recv|reach|card|keys|key|video|pub|join|room|err|net|dur|lang|app|settings|theme|mesh)\.[\w.-]+)'/g;
    for (const file of [...homeScriptFiles(), 'frontend/pages/room/room.js', 'frontend/components/settings.js']) {
        for (const [, key] of read(file).matchAll(keyLiteral)) used.add(key);
    }
    for (const key of used) assert.ok(key in dictionaries.ar, `missing key ${key}`);
    assert.ok(used.size > 50, `checked ${used.size} keys`);
});

test('i18n: every server error has a translation in both languages', () => {
    const { MESSAGES } = require('../../backend/server/errors');
    const { dictionaries } = loadI18n();
    for (const key of Object.keys(MESSAGES)) {
        assert.ok(dictionaries.ar[`err.${key}`], `ar err.${key}`);
        assert.ok(dictionaries.en[`err.${key}`], `en err.${key}`);
    }
});

test('the interface no longer names roles: no teacher or student wording is shown', () => {
    const { dictionaries } = loadI18n();
    const shown = [...Object.values(dictionaries.ar), ...Object.values(dictionaries.en)].join('\n');
    for (const word of ['أستاذ', 'الأستاذ', 'طالب', 'الطالب', 'طلاب', 'teacher', 'Teacher', 'student', 'Student']) {
        assert.ok(!shown.includes(word), `"${word}" appears in the interface text`);
    }
    for (const file of ['frontend/pages/home/index.html', 'frontend/pages/room/room.html']) {
        const visible = read(file).replace(/<[^>]+>/g, ' ');
        for (const word of ['أستاذ', 'طالب', 'teacher', 'student']) {
            assert.ok(!visible.includes(word), `"${word}" in ${file}`);
        }
    }
});

test('the welcome, broadcast and live panes are all on the main screen', () => {
    const html = read('frontend/pages/home/index.html');
    assert.match(html, /class="pane welcome-pane"/);
    assert.match(html, /class="pane broadcast-pane"/);
    assert.match(html, /class="pane live-pane" id="livePage"/);
    assert.match(html, /id="btnOpenLive"/);
    assert.match(html, /id="btnBackFromLive"/);
    assert.doesNotMatch(html, /id="sessionSide(Panel|List|Heading|Empty)"/, 'no viewers panel on the home page');
    assert.doesNotMatch(html, /drawer-backdrop/, 'no modal pop-up for broadcasts');
    assert.match(html, /id="meshCode"/, 'the creator types the code');
    assert.doesNotMatch(read('frontend/pages/room/room.html'), /id="(roomCode|copyRoomCode|roomLink|shareCard|roomReach)"/,
        'the broadcast page shows no link or code');
    assert.doesNotMatch(html, /roleScreen/, 'no role-choice screen any more');
    const { dictionaries } = loadI18n();
    const shown = [...Object.values(dictionaries.ar), ...Object.values(dictionaries.en)].join('\n');
    assert.ok(!shown.includes('اللوحة الجانبية'), 'Arabic text no longer mentions the removed side panel');
    assert.ok(!shown.toLowerCase().includes('side panel'), 'English text no longer mentions the removed side panel');
});
