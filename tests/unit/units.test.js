// Tests of single parts and of the pages' source: media quality, file layout, page rules.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const fields = require('../../backend/sessions/session-fields');
const { isAllowedControlKey, CONTROL_KEYS } = require('../../backend/security/keyboard-controls');
const lifecycle = require('../../desktop/config/app-lifecycle');
const protocol = require('../../shared/protocol');
const { createQualityController, createBacklogAdapter, MIN_BITRATE, MAX_BITRATE, INITIAL_BITRATE } = require('../../frontend/media/adaptive-quality');
const { safeResolve, ROOT } = require('../../tools/dev/preview-server');


// The main screen's behaviour, split by page into folders beside index.html (and the
// broadcast components it uses), read as one text for the source checks below.
function readHomeScripts() {
    const root = path.join(__dirname, '..', '..', 'frontend');
    const files = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.name.endsWith('.js')) files.push(full);
        }
    };
    walk(path.join(root, 'pages', 'home'));
    walk(path.join(root, 'components', 'broadcast'));
    return files.sort().map((file) => fs.readFileSync(file, 'utf8')).join(String.fromCharCode(10));
}


// Every file of a folder (recursively), read as one text for source checks.
function readTree(...parts) {
    const fsx = require('node:fs');
    const pathx = require('node:path');
    const out = [];
    const walk = (dir) => {
        for (const entry of fsx.readdirSync(dir, { withFileTypes: true })) {
            const full = pathx.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.name.endsWith('.js')) out.push(full);
        }
    };
    walk(pathx.join(__dirname, '..', '..', ...parts));
    return out.sort().map((file) => fsx.readFileSync(file, 'utf8')).join(String.fromCharCode(10));
}


// The look of the pages, split into numbered files applied in order, read as one text.
function readStyles() {
    const dir = path.join(__dirname, '..', '..', 'frontend', 'styles');
    return fs.readdirSync(dir).filter((name) => name.endsWith('.css')).sort()
        .map((name) => fs.readFileSync(path.join(dir, name), 'utf8')).join(String.fromCharCode(10));
}


// The interface texts (arabic.js, english.js) and the engine that shows them, as one text.
function readLanguages() {
    const dir = path.join(__dirname, '..', '..', 'frontend', 'language');
    return ['arabic.js', 'english.js', 'i18n.js'].map((name) => fs.readFileSync(path.join(dir, name), 'utf8')).join(String.fromCharCode(10));
}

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
    const app = readHomeScripts();
    const room = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'pages', 'room', 'room.js'), 'utf8');
    const ws = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'media', 'ws-media.js'), 'utf8');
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
        require('../../frontend/media/ws-media');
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
    assert.equal(safeResolve('/frontend/pages/home/index.html'), path.join(ROOT, 'frontend', 'pages', 'home', 'index.html'));
    assert.equal(safeResolve('/../etc/passwd'), null);
    assert.equal(safeResolve('/../' + path.basename(ROOT) + '-secret/file'), null,
        'a sibling folder sharing the name prefix is outside');
});

test('the interface loads the files the installer ships', () => {
    for (const page of ['home/index.html', 'room/room.html']) {
        const pageFile = path.join(__dirname, '..', '..', 'frontend', 'pages', page);
        const html = fs.readFileSync(pageFile, 'utf8');
        for (const [, src] of html.matchAll(/<script src="([^"]+)"/g)) {
            const target = path.resolve(path.dirname(pageFile), src);
            assert.ok(fs.existsSync(target), `${page}: ${src} exists`);
        }
    }
});

test('live broadcasts are a page reached by one merged button with a back button', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'pages', 'home', 'index.html'), 'utf8');
    const app = readHomeScripts();
    assert.match(html, /class="pane welcome-pane"/);
    assert.match(html, /class="pane live-pane" id="livePage"/, 'live broadcasts are a real page');
    assert.match(html, /id="btnOpenLive"/, 'the merged home button exists');
    assert.match(html, /id="btnBackFromLive"/, 'the live page has a back button');
    assert.ok(html.indexOf('id="meshCreateBtn"') < html.indexOf('id="btnOpenLive"'),
        'the live button sits under Create');
    assert.match(html, /class="[^"]*\bfull\b[^"]*"[^>]*id="btnOpenLive"/, 'the live button matches Create width');
    assert.ok(!/id="introCopy"[\s\S]{0,400}id="btnOpenLive"/.test(html), 'no second header button');
    assert.doesNotMatch(html, /class="drawer-backdrop"/, 'no pop-up drawer remains');
    assert.doesNotMatch(html, /id="btnView(Incoming|Live)"/, 'no extra hidden viewing buttons');
    assert.match(app, /btnOpenLive\.addEventListener\('click', \(\) => H\.openLivePage\(true\)\)/);
    assert.match(app, /if \(!el\.liveComments\.hidden\) return H\.setLiveComments\(false\);/,
        'Back closes the comments area before leaving');
    assert.match(app, /btnBackFromLive\.addEventListener\('click'/);
    // Each member serves its own screen; the owner watches it on the member's own server.
    assert.match(app, /socket\.on\('session:feed', \(feed\) => H\.watchFeed\(feed\)\)/);
    assert.match(app, /socket\.on\('session:feed-ended'/);
    assert.match(app, /LabShowBroadcastViewer\.create\(\)/, 'one viewer per member');
    assert.doesNotMatch(app, /student:offer|student:media|host:answer/, 'no screen passes through the owner\'s server');
    for (const id of ['liveBrowse', 'drawerEmpty', 'drawerList',
        'liveWatch', 'drawerVideo', 'drawerVideoTitle', 'drawerSuggestions']) {
        assert.match(html, new RegExp(`id="${id}"`), `${id} exists`);
    }
    assert.match(html, /class="live-grid" id="drawerList"/);
    assert.match(app, /className = 'live-badge'/, 'live tiles get a live badge');
    assert.match(readStyles(),
        /@keyframes live-thumb-move/, 'the thumbnails move');
    assert.match(app, /H\.renderLivePage = \(\) =>/);
    assert.match(app, /function selectBroadcast\(entry\)/);
    assert.match(app, /incomingStreams\.get\(String\(student\.id\)\)/, 'each sender keeps its own stream');
    assert.doesNotMatch(html, /id="sessionSide(Panel|List|Heading|Empty)"/,
        'the current-viewers panel is gone from the home page');
    assert.doesNotMatch(app, /renderSidePanel|sessionSidePanel/);
    for (const id of ['btnToggleLiveComments', 'liveComments', 'liveCommentList',
        'liveCommentForm', 'liveCommentInput']) {
        assert.match(html, new RegExp(`id="${id}"`), `${id} exists`);
    }
    const css = readStyles();
    assert.match(css, /\.live-comments \{[^}]*min-height: 0[^}]*max-height:/,
        'comments are bounded and scroll in their own area');
    assert.match(css, /\.live-watch \.video-box \{[^}]*flex: 0 0 auto/, 'the picture never shrinks');
    assert.doesNotMatch(app, /openBroadcastWindow/, 'no owner room window is opened');
    assert.doesNotMatch(app, /api\.openRoom\(/, 'no second window is opened from the app page');
    assert.match(app, /RoomInline\.startOwner\(/, 'the owner broadcasts inside the page');
});

test('the create-link page manages one broadcast with a typed limit and a simple display output', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'pages', 'home', 'index.html'), 'utf8');
    const app = readHomeScripts();
    const main = readTree('desktop');
    const preload = fs.readFileSync(path.join(__dirname, '..', '..', 'desktop', 'preload.js'), 'utf8');
    const roomHtml = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'pages', 'room', 'room.html'), 'utf8');
    const room = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'pages', 'room', 'room.js'), 'utf8');
    for (const id of [
        'meshBroadcastKind', 'meshUnlimited', 'btnOpenLive',
        'btnDrawerFullscreen', 'btnDrawerCast', 'btnRoomCast'
    ]) assert.match(html + roomHtml, new RegExp(`id="${id}"`), `${id} exists`);
    assert.doesNotMatch(html, /id="btnCurrentBroadcasts"/, 'the redundant current-broadcast button is removed');
    assert.doesNotMatch(html, /id="btnInline(Fullscreen|Cast)"/, 'the inline duplicate viewer is removed');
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

test('the creator types the code; no random code or generated-code display remains', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'pages', 'home', 'index.html'), 'utf8');
    const roomHtml = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'pages', 'room', 'room.html'), 'utf8');
    const room = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'pages', 'room', 'room.js'), 'utf8');
    const app = readHomeScripts();
    const server = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'server', 'handlers', 'host-handlers.js'), 'utf8')
        + fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'sessions', 'session-lifecycle.js'), 'utf8');
    const i18n = readLanguages();
    assert.match(html, /id="meshCode"[^>]*type="text"/, 'the creator enters the code');
    assert.match(app, /MANUAL_CODE_PATTERN: \/\^\(\?:\\d\{6\}\|\[A-Z2-9\]\{12\}\)\$\//);
    assert.match(app, /if \(!H\.MANUAL_CODE_PATTERN\.test\(code\)\)/, 'an empty or bad code stops creation');
    assert.match(app, /^\s+code,$/m, 'the typed code is sent to the server');
    assert.match(server, /reserveChosenCode\(requestedCode\)/, 'the server uses the supplied code');
    assert.doesNotMatch(server, /reserveUniqueCode/, 'no random session code is made');
    assert.doesNotMatch(roomHtml, /id="(roomCode|copyRoomCode|roomLink|shareCard|roomReach)"/,
        'the broadcast page shows no link or code');
    assert.doesNotMatch(room, /roomCode|copyRoomCode|roomLink|shareCard|copyRoomLink/);
    assert.doesNotMatch(app, /liveMeta\.textContent = `\$\{t\('mesh\.host'\)\} · /,
        'the live page does not repeat the code');
    assert.doesNotMatch(i18n, /recv\.generate/, 'the generate-code action is gone');
    assert.match(i18n, /'mesh\.code': 'رمز البث \(تكتبه أنت\)'/);
    assert.match(i18n, /'mesh\.code': 'Broadcast code \(you type it\)'/);
});

test('a link starts the broadcast immediately and keeps the password off the link', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'pages', 'home', 'index.html'), 'utf8');
    const app = readHomeScripts();
    const links = fs.readFileSync(path.join(__dirname, '..', '..', 'shared', 'links.js'), 'utf8');
    const server = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'server', 'handlers', 'host-handlers.js'), 'utf8')
        + fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'sessions', 'session-lifecycle.js'), 'utf8');
    const i18n = readLanguages();
    assert.doesNotMatch(html, /id="btnStartBroadcast"/, 'no start-broadcast button');
    assert.doesNotMatch(html, /id="btnOpenRoom"/, 'no separate public-broadcast start button');
    assert.match(app, /H\.startMyBroadcast\(\{ title: name, networkMode: parsed\.mode \}\)/, 'sharing begins when the person joins');
    assert.doesNotMatch(app, /openBroadcastWindow/, 'creating a link never opens a second window');
    assert.doesNotMatch(app, /api\.openRoom\(/, 'the app page never opens a room window');
    assert.match(app, /H\.startInlineBroadcast = \(\) =>/, 'the owner broadcast stays in the page');
    assert.doesNotMatch(app, /openBroadcastsDrawer\(true\)/, 'creating a link does not pop open a page');
    assert.match(app, /btnOpenLive\.addEventListener/, 'viewing is started from the merged home button');
    assert.match(app, /mode === 'global' \? 180000 : 20000/, 'a global link waits for its tunnel');
    assert.match(app, /publicReach === false/, 'a local-only fallback is never shown as global');
    assert.doesNotMatch(app, /p=\$\{/, 'no password is appended to a link');
    assert.doesNotMatch(links, /params\.set\('p'/, 'links never carry a password');
    assert.doesNotMatch(server, /username: name, password: password \|\| '', webUrl/, 'the server does not put the password in a link');
    assert.doesNotMatch(i18n, /mesh\.currentBroadcasts/, 'the removed window label is gone');
    assert.doesNotMatch(i18n, /send\.titlePh/, 'the title field has no example text');
    assert.doesNotMatch(html, /id="meshTitle"[^>]*placeholder/, 'the title field has no placeholder');
    assert.match(i18n, /'mesh\.drawerBrowse': 'البثوث المباشرة'/, 'the fixed button names the live page');
    assert.match(i18n, /'mesh\.modeLocal': 'محلي'/, 'the local button has no parenthesis');
    assert.match(i18n, /'mesh\.modeLocal': 'Local'/);
    assert.match(i18n, /'mesh\.modeGlobal': 'عالمي'/, 'the global button has no parenthesis');
    assert.match(i18n, /'mesh\.modeGlobal': 'Global'/);
});

test('one typed code gates entry; the live window owns preview and mic controls', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'pages', 'home', 'index.html'), 'utf8');
    const css = readStyles();
    const app = readHomeScripts();
    const links = fs.readFileSync(path.join(__dirname, '..', '..', 'shared', 'links.js'), 'utf8');
    const i18n = readLanguages();

    // Exactly one human-entered secret, in the create form and in the join form.
    assert.equal((html.match(/id="mesh(?:Join)?Code"/g) || []).length, 2);
    assert.doesNotMatch(html, /id="[^"]*password/i, 'there is no password field');
    assert.doesNotMatch(html, /data-i18n="mesh\.password/, 'no password label remains');
    assert.doesNotMatch(links, /params\.set\('c'/, 'the code is never written into a link');
    assert.match(i18n, /'mesh\.codeHint':/);
    assert.match(i18n, /'mesh\.joinCodeHint':/);

    // Progress is visible while a link is being made, including the two parts of
    // a global link that can wait: the router port and the HTTPS tunnel.
    for (const key of [
        'mesh.creating', 'mesh.creatingCode', 'mesh.creatingRouter', 'mesh.creatingTunnel',
        'mesh.creatingAddress', 'mesh.creatingFinish', 'mesh.createTiming',
        'mesh.eta.code', 'mesh.eta.router', 'mesh.eta.tunnel', 'mesh.eta.address',
        'mesh.eta.finish', 'mesh.stopCreating', 'err.create-cancelled'
    ]) {
        assert.match(i18n, new RegExp(`'${key}':`), `${key} is translated`);
    }
    for (const key of ['mesh.creatingCode', 'mesh.creatingRouter', 'mesh.creatingTunnel',
        'mesh.creatingAddress', 'mesh.creatingFinish']) {
        assert.match(app, new RegExp(`'${key}'`), `${key} is shown`);
    }
    assert.match(html, /id="meshCreateBtn"[\s\S]{0,200}id="meshCreateProgress"[^>]*hidden/);
    assert.match(html, /id="meshCreateStage"[\s\S]{0,80}id="meshCreateTime"[\s\S]{0,80}id="meshCreateStop"/);
    assert.match(css, /\.create-progress \{[\s\S]*?width: min\(100%, 360px\)[\s\S]*?font-size: 0\.68rem/);
    assert.match(app, /meshCreateStop\.addEventListener\('click'/);
    assert.match(app, /socket\.emit\('host:create-cancel', \{ createId: id \}\)/);
    assert.match(app, /progress\.seq \+= 1;[\s\S]{0,200}resetCreateButton\(\)/, 'a stopped create ignores its late reply');
    assert.match(app, /H\.createStillActive = \(id\) => progress\.active/, 'stop works before the socket is ready');
    assert.match(app, /await connectToOwnServer\(info\.port, info\.hostSecret\);[\s\S]{0,160}createStillActive\(seq\)/,
        'a stopped create is never sent to the node');

    // Preview lives inside the live window, with its own close control.
    assert.match(html, /id="btnPreviewOwnBroadcast"[^>]*hidden[\s\S]{0,120}room\.previewMine/);
    assert.match(html, /id="btnCloseSelfPreview"[^>]*hidden[\s\S]{0,120}room\.closePreview/);
    assert.match(app, /btnPreviewOwnBroadcast\.addEventListener\('click', H\.openSelfPreview\)/);
    assert.match(app, /btnCloseSelfPreview\.addEventListener\('click', H\.closeSelfPreview\)/);
    assert.match(app, /if \(state\.selfPreviewOpen\) return H\.closeSelfPreview\(\)/, 'Back closes the preview first');

    // One floating mic, hidden at first and available in both broadcast layouts.
    assert.match(html, /class="floating-mic" id="btnFloatingMic"[^>]*hidden aria-pressed="false"/);
    assert.match(css, /\.floating-mic \{[\s\S]*?position: fixed[\s\S]*?z-index: 60/);
    assert.match(app, /btnFloatingMic\.hidden = !sessionIsActive\(\)/);
    assert.match(app, /if \(H\.RoomInline && H\.RoomInline\.active\) return true/, 'a joined viewer also gets the mic');
    assert.match(app, /onLive: \(\) => \{[\s\S]*?syncFloatingMic\(\);[\s\S]*?\}/, 'ending the inline room hides the mic');
    assert.match(app, /RoomInline\.setMic\(!H\.RoomInline\.micOn\)/);
    assert.match(app, /myRole === 'host' \? 'host:audio' : 'student:audio'/, 'the creator can talk too');
});

test('the broadcast page toggles bounded comments without covering the picture', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'pages', 'room', 'room.html'), 'utf8');
    const js = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'pages', 'room', 'room.js'), 'utf8');
    const css = readStyles();
    assert.match(html, /id="btnToggleComments"/, 'the comments icon is under the picture');
    assert.match(html, /id="btnRoomBack"/, 'Back is available in the broadcast page');
    assert.match(html, /id="commentsCard"[^>]*hidden/, 'comments start closed');
    assert.match(js, /dom\.btnToggleComments\.addEventListener\('click', \(\) => setCommentsOpen\(dom\.commentsCard\.hidden\)\)/);
    assert.match(js, /if \(!dom\.commentsCard\.hidden\) return setCommentsOpen\(false\);/,
        'Back closes comments before leaving');
    assert.match(css, /\.room-video \{[^}]*flex: 0 0 auto[^}]*height:/, 'the picture keeps its own height');
    assert.match(css, /\.comment-list \{[^}]*min-height: 0;[^}]*overflow-y: auto/,
        'comments scroll inside their own bounded box');
    assert.doesNotMatch(html, /id="(roomLink|shareCard|roomReach|copyRoomLink)"/,
        'no link or code is shown in the broadcast page');
});

test('the Windows shortcut and installer use the exact in-app logo', () => {
    const root = path.join(__dirname, '..', '..');
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const main = readTree('desktop');
    assert.equal(pkg.build.win.icon, 'installer/icon.ico');
    assert.equal(pkg.scripts.prebuild, 'node tools/build/build-icon.js', 'the icon is regenerated on build');
    for (const file of ['installer/icon.ico', 'installer/icon.png', 'frontend/assets/app-icon.png', 'frontend/assets/logo.png']) {
        assert.ok(fs.existsSync(path.join(root, file)), `${file} exists`);
    }
    const ico = fs.readFileSync(path.join(root, 'installer', 'icon.ico'));
    assert.equal(ico.readUInt16LE(0), 0, 'ICO reserved field');
    assert.equal(ico.readUInt16LE(2), 1, 'ICO type');
    assert.equal(ico.readUInt16LE(4), 1, 'one icon image');
    const size = ico.readUInt32LE(14);
    const offset = ico.readUInt32LE(18);
    assert.deepEqual(ico.subarray(offset, offset + size), fs.readFileSync(path.join(root, 'frontend', 'assets', 'logo.png')),
        'the desktop/installer icon is the exact image shown in the app');
    assert.match(main, /'frontend', 'assets', 'app-icon\.png'/);
});

test('the screen adapter scales buttons and spacing from the actual viewport', () => {
    const vm = require('node:vm');
    const vars = {};
    const classes = new Set();
    const listeners = {};
    const context = {
        window: {
            innerWidth: 800, innerHeight: 600,
            addEventListener: (name, fn) => { listeners[name] = fn; }
        },
        document: {
            readyState: 'complete',
            documentElement: {
                clientWidth: 800, clientHeight: 600,
                style: { setProperty: (name, value) => { vars[name] = value; } }
            },
            body: {
                classList: {
                    toggle: (name, force) => { if (force) classes.add(name); else classes.delete(name); }
                }
            }
        },
        setTimeout: (fn) => { fn(); return 1; },
        clearTimeout: () => {}
    };
    vm.runInNewContext(
        fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'components', 'screen-adapter.js'), 'utf8'),
        context
    );
    assert.ok(parseFloat(vars['--btn-height']) >= 30, 'small screens keep buttons reachable');
    assert.ok(classes.has('is-compact'), 'a small viewport is marked compact');

    context.window.innerWidth = 1920;
    context.window.innerHeight = 1080;
    listeners.resize();
    assert.ok(parseFloat(vars['--btn-height']) > 38, 'large screens get larger buttons');
    assert.ok(!classes.has('is-compact'), 'a large viewport is not compact');
    assert.ok(classes.has('is-desktop'), 'the desktop class follows the viewport');
});

test('the back end opens the public tunnel only for a global link, and closes it after', () => {
    const backend = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'backend.js'), 'utf8');
    // No public address may stay open while nothing is shared: no warm-up at start-up.
    assert.doesNotMatch(backend, /warmTunnel/);
    // The server itself always starts (3.0.13 returned before starting it when the tunnel was on).
    assert.doesNotMatch(backend, /skipping UPnP port mapper/);
    assert.match(backend, /releaseWebUrl: \(\) => stopTunnel\(\)/);
    assert.match(backend, /if \(!tunnelStart \|\| tunnelStart\.active !== active\) \{[\s\S]{0,160}const starting = active\.start\(\)/);
    assert.match(backend, /resolveWebUrl: async \(localPort\) => \{[\s\S]{0,400}await ensureTunnel\(localPort\)/);
    // A tunnel that died after succeeding must be replaced, not replay its old URL.
    assert.match(backend, /if \(tunnel && tunnelStart && tunnelStart\.done && !tunnel\.url\) stopTunnel\(\)/);
});
