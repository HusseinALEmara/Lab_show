const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const fields = require('../src/config/session-fields');
const { isAllowedControlKey, CONTROL_KEYS } = require('../src/security/keyboard-controls');
const lifecycle = require('../src/config/app-lifecycle');
const protocol = require('../src/config/protocol');
const { createQualityController, createBacklogAdapter, MIN_BITRATE, MAX_BITRATE, INITIAL_BITRATE } = require('../src/media/adaptive-quality');
const { safeResolve, ROOT } = require('../tools/preview-server');

test('generated session codes are 12 characters from the unambiguous alphabet', () => {
    const seen = new Set();
    for (let i = 0; i < 500; i++) {
        const code = fields.generateSessionCode();
        assert.match(code, /^[A-HJ-NP-Z2-9]{12}$/);
        assert.equal(fields.isValidCode(code), true);
        seen.add(code);
    }
    assert.equal(seen.size, 500, 'no repeated codes in 500 draws');
});

test('code validation accepts the 12-character and the legacy 6-digit forms only', () => {
    assert.equal(fields.isValidCode(' abcdefghjklm '), true);
    assert.equal(fields.isValidCode('123456'), true);
    assert.equal(fields.isValidCode('12345'), false);
    assert.equal(fields.isValidCode('ABCDEFGHJK10'), false, '0 and 1 are not in the alphabet');
    assert.equal(fields.isValidCode(42), false);
});

test('titles are single-line, bounded, and fall back when empty', () => {
    assert.equal(fields.normalizeTitle('  a\n\tb\u0000c  ', 'x'), 'a b c');
    assert.equal(fields.normalizeTitle('', 'fallback'), 'fallback');
    assert.equal(fields.normalizeTitle(null, 'fallback'), 'fallback');
    assert.equal(fields.normalizeTitle('x'.repeat(200), '').length, fields.MAX_TITLE_LENGTH);
    assert.equal(fields.normalizeTitle('<img src=x onerror=alert(1)>', ''), '<img src=x onerror=alert(1)>',
        'kept as text; the interface shows it through textContent');
});

test('durations are capped at 8 hours and invalid ones mean "no limit"', () => {
    assert.equal(fields.normalizeDurationMinutes(180), 180);
    assert.equal(fields.normalizeDurationMinutes(10_000), fields.MAX_DURATION_MINUTES);
    assert.equal(fields.normalizeDurationMinutes(0), null);
    assert.equal(fields.normalizeDurationMinutes('abc'), null);
});

test('only the 12 navigation keys are allowed', () => {
    assert.equal(Object.keys(CONTROL_KEYS).length, 12);
    for (const key of ['ArrowUp', 'Enter', 'Space', 'Escape', 'Tab', 'PageDown', 'Home', 'End']) {
        assert.equal(isAllowedControlKey(key), true, key);
    }
    for (const key of ['a', 'Meta', 'Delete', 'F4', 'toString', '__proto__', 'constructor', null, 7]) {
        assert.equal(isAllowedControlKey(key), false, String(key));
    }
});

test('installer shutdown argument and window-close rule', () => {
    assert.equal(lifecycle.isInstallerShutdownRequest(['app.exe', '--quit-for-update']), true);
    assert.equal(lifecycle.isInstallerShutdownRequest(['app.exe']), false);
    assert.equal(lifecycle.isInstallerShutdownRequest(null), false);
    assert.equal(lifecycle.shouldQuitOnWindowClose(false), true);
    assert.equal(lifecycle.shouldQuitOnWindowClose(true), false);
});

test('protocol compatibility', () => {
    assert.equal(protocol.isCompatible(3, 3), true);
    assert.equal(protocol.isCompatible(2, 3), true);
    assert.equal(protocol.isCompatible(1, 3), false);
    assert.equal(protocol.isCompatible(undefined, 3), true, 'older clients without a version');
});

test('adaptive quality lowers the bitrate on loss and raises it on spare bandwidth, within bounds', () => {
    let clock = 0;
    const q = createQualityController({ now: () => clock });
    assert.equal(q.state.maxBitrate, INITIAL_BITRATE);
    let result;
    for (let i = 0; i < 40; i++) {
        clock += 1000;
        result = q.update({ lossRatio: 0.2, jitterMs: 100 });
    }
    assert.equal(result.maxBitrate, MIN_BITRATE);
    assert.equal(result.scaleResolutionDownBy, 2);
    for (let i = 0; i < 200; i++) {
        clock += 1000;
        result = q.update({ availableBitrate: 50_000_000 });
    }
    assert.equal(result.maxBitrate, MAX_BITRATE);
    assert.equal(result.scaleResolutionDownBy, 1);
});

test('adaptive quality never changes more than once per 3-second window', () => {
    let clock = 0;
    const q = createQualityController({ now: () => clock });
    let changes = 0;
    for (let i = 0; i < 10; i++) {
        clock += 500;
        if (q.update({ lossRatio: 0.5 }).changed) changes++;
    }
    assert.ok(changes <= 1, `changed ${changes} times in 5 seconds`);
});

test('backlog adapter lowers quality under congestion and restores it when clear', () => {
    let clock = 0;
    const q = createQualityController({ now: () => clock });
    const applied = [];
    let backlogged = false;
    const adapter = createBacklogAdapter({
        controller: q,
        backlog: () => backlogged,
        apply: (decision) => applied.push(decision)
    });
    const tick = (count) => {
        for (let i = 0; i < count; i++) {
            clock += 1000;
            adapter.sample(backlogged);
        }
    };
    assert.equal(adapter.running, false, 'manual sampling must not leave a timer');

    backlogged = true;
    tick(5);
    const degraded = q.state.maxBitrate;
    assert.ok(degraded < INITIAL_BITRATE, `degraded to ${degraded}`);
    assert.ok(applied.length > 0, 'a change was applied to the encoder');

    backlogged = false;
    tick(12);
    assert.ok(q.state.maxBitrate > degraded, 'quality climbed back when the queue cleared');
    assert.ok(applied.every((d) => d.maxBitrate >= MIN_BITRATE && d.maxBitrate <= MAX_BITRATE));
    adapter.stop();
});

test('the screen is captured at 1080p/60 and WebSocket fallback starts within two seconds', () => {
    const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'app.js'), 'utf8');
    const room = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'room.js'), 'utf8');
    const ws = fs.readFileSync(path.join(__dirname, '..', 'src', 'media', 'ws-media.js'), 'utf8');
    for (const source of [app, room]) {
        assert.match(source, /frameRate: \{ ideal: 60, max: 60 \}/);
        assert.match(source, /DIRECT_TIMEOUT_MS = 2000/);
    }
    assert.match(ws, /maxWidth = 1920, fps = 60/);
    assert.match(ws, /captureStream\(60\)/);
});

test('the WebSocket encoder applies an adaptive decision by reconfiguring once, or rebuilding when the size changes', async () => {
    const previousWindow = global.window;
    const previousPerformance = global.performance;
    global.window = {};
    let announceConfigure = () => {};
    const firstConfigure = new Promise((resolve) => { announceConfigure = resolve; });
    const configs = [];
    const encoders = [];
    let delivered = false;
    global.performance = { now: () => 1000000 };
    global.MediaStreamTrackProcessor = class {
        constructor() {
            this.readable = {
                getReader: () => ({
                    read: async () => {
                        if (delivered) return { done: true };
                        delivered = true;
                        return { value: { displayWidth: 1920, displayHeight: 1080, timestamp: 0, close() {} }, done: false };
                    },
                    cancel: async () => {}
                })
            };
        }
    };
    global.VideoEncoder = class {
        constructor() { this.state = 'unconfigured'; encoders.push(this); }
        configure(config) { configs.push(config); this.state = 'configured'; announceConfigure(); }
        encode() {}
        close() { this.state = 'closed'; }
    };
    global.OffscreenCanvas = class {
        constructor(width, height) { this.width = width; this.height = height; }
        getContext() { return { drawImage() {} }; }
    };
    global.VideoFrame = class { close() {} };
    try {
        require('../src/media/ws-media');
        const sender = global.window.LabShowWsMedia.createVideoSender({ track: {}, send: () => {} });
        await firstConfigure;
        assert.equal(configs[0].width, 1920);
        assert.equal(configs[0].height, 1080);
        assert.equal(configs[0].framerate, 60);

        sender.setQuality({ maxBitrate: 2000000, scaleResolutionDownBy: 2 });
        assert.equal(configs[1].width, 960, 'resolution scales down');
        assert.equal(configs[1].bitrate, 2000000);
        assert.equal(encoders[0].state, 'closed', 'the old encoder is released');

        sender.setQuality({ maxBitrate: 3000000, scaleResolutionDownBy: 2 });
        assert.equal(configs[2].bitrate, 3000000, 'bitrate-only changes reconfigure');
        assert.equal(configs[2].width, 960);
        assert.equal(encoders.length, 2, 'no needless encoder rebuild');
        sender.stop();
    } finally {
        global.window = previousWindow;
        global.performance = previousPerformance;
        delete global.MediaStreamTrackProcessor;
        delete global.VideoEncoder;
        delete global.OffscreenCanvas;
        delete global.VideoFrame;
    }
});

test('preview server only serves files inside the project folder', () => {
    assert.equal(safeResolve('/renderer/index.html'), path.join(ROOT, 'renderer', 'index.html'));
    assert.equal(safeResolve('/../etc/passwd'), null);
    assert.equal(safeResolve('/../' + path.basename(ROOT) + '-secret/file'), null,
        'a sibling folder sharing the name prefix is outside');
});

test('the interface loads the files the installer ships', () => {
    for (const page of ['index.html', 'room.html']) {
        const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', page), 'utf8');
        for (const [, src] of html.matchAll(/<script src="([^"]+)"/g)) {
            const target = path.resolve(__dirname, '..', 'renderer', src);
            assert.ok(fs.existsSync(target), `${page}: ${src} exists`);
        }
    }
});

test('the host has a way to watch the broadcasts sent through their link', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
    const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'app.js'), 'utf8');
    assert.match(html, /id="btnViewIncoming"/);
    assert.match(app, /btnViewIncoming\.addEventListener/);
    assert.match(app, /socket\.on\('media:video'/);
    assert.match(app, /socket\.on\('webrtc:offer'/);
    assert.match(app, /host:answer', \{ studentId: incomingStudentId/);
});

test('the create-link page manages one broadcast with a typed limit and a simple display output', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
    const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'app.js'), 'utf8');
    const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
    const roomHtml = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'room.html'), 'utf8');
    const room = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'room.js'), 'utf8');
    for (const id of [
        'meshBroadcastKind', 'meshUnlimited', 'btnCurrentBroadcasts', 'sessionSideList',
        'btnInlineFullscreen', 'btnInlineCast', 'btnDrawerFullscreen', 'btnDrawerCast',
        'btnRoomCast'
    ]) assert.match(html + roomHtml, new RegExp(`id="${id}"`), `${id} exists`);
    assert.ok(html.indexOf('id="meshBroadcastKind"') < html.indexOf('id="meshNetworkMode"'),
        'broadcast layout is chosen before the network type');
    assert.match(html, /id="meshMaxViewers"[^>]*type="number"|type="number"[^>]*id="meshMaxViewers"/);
    assert.doesNotMatch(html, /id="meshUnlimited"[^>]*disabled/);
    assert.match(app, /broadcastMode,/);
    assert.match(app, /publicMaxViewers/);
    assert.match(app, /room:participants/);
    assert.match(app, /togglePresentation/);
    assert.match(app, /api\.presentOnDisplay/);
    assert.doesNotMatch(app, /openPresentationSettings/);
    assert.match(main, /display:present/);
    assert.match(main, /display:restore/);
    assert.doesNotMatch(main, /display:present-settings/);
    assert.doesNotMatch(main, /setFullScreen\(true\)/);
    assert.match(preload, /presentOnDisplay/);
    assert.match(preload, /restoreDisplay/);
    assert.match(room, /name: params\.get\('name'\)/); // the join name reaches the room
    assert.match(room, /btnRoomCast\.addEventListener/);
});

test('a link starts the broadcast immediately and keeps the password off the link', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
    const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'app.js'), 'utf8');
    const links = fs.readFileSync(path.join(__dirname, '..', 'src', 'network', 'links.js'), 'utf8');
    const server = fs.readFileSync(path.join(__dirname, '..', 'src', 'network', 'server.js'), 'utf8');
    const i18n = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'i18n.js'), 'utf8');
    assert.doesNotMatch(html, /id="btnStartBroadcast"/, 'no start-broadcast button');
    assert.doesNotMatch(html, /id="btnOpenRoom"/, 'no separate public-broadcast start button');
    assert.match(app, /startScreenBroadcast\(\)/, 'sharing begins when the person joins');
    assert.match(app, /openBroadcastWindow\(title\)/, 'the single broadcast opens with the link');
    assert.match(app, /openBroadcastsDrawer\(\)/);
    assert.match(app, /publicReach === false/, 'a local-only fallback is never shown as global');
    assert.doesNotMatch(app, /p=\$\{/, 'no password is appended to a link');
    assert.doesNotMatch(links, /params\.set\('p'/, 'links never carry a password');
    assert.doesNotMatch(server, /username: name, password: password \|\| '', webUrl/, 'the server does not put the password in a link');
    assert.match(i18n, /'mesh\.currentBroadcasts': 'نافذة البث الحالي'/);
    assert.match(i18n, /'mesh\.currentBroadcasts': 'Current broadcast window'/);
    assert.match(i18n, /'mesh\.viewIncoming': 'استقبال بثوث'/);
    assert.match(i18n, /'mesh\.modeGlobal': 'عالمي'/, 'the global button has no parenthesis');
    assert.match(i18n, /'mesh\.modeGlobal': 'Global'/);
});

test('the Windows shortcut and installer use the generated application icon', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    assert.equal(pkg.build.win.icon, 'build/icon.ico');
    for (const file of ['build/icon.ico', 'build/icon.png', 'renderer/app-icon.png']) {
        assert.ok(fs.existsSync(path.join(__dirname, '..', file)), `${file} exists`);
    }
    assert.match(main, /renderer', 'app-icon\.png'/);
});
