// Integration tests of the signaling node: a real Express + Socket.IO + UDP server
// on this machine, driven by real Socket.IO clients playing the teacher window,
// students, and an outside web page.
const test = require('node:test');
const assert = require('node:assert/strict');
const dgram = require('node:dgram');

const { createLocalHostNode, isOnLocalSubnet, secretsMatch } = require('../../backend/server/server');
const { findHostByCodeOnLan } = require('../../backend/discovery/discovery');
const { connect, ask, nextEvent, receivesWithin } = require('../helpers/helpers');
const { buildLink } = require('../../shared/links');
const { getLocalIPs } = require('../../backend/common/net-utils');

const RENDERER_LINK_CODE = /^(?:\d{6}|[A-Z2-9]{12})$/;
const CHOSEN_CODE = 'ABCDEFGHJKLM';

async function startNode(options = {}) {
    const node = createLocalHostNode(options);
    const info = await node.start();
    const sockets = [];
    const open = async () => {
        const socket = await connect(info.port);
        sockets.push(socket);
        return socket;
    };
    const close = async () => {
        sockets.forEach((socket) => socket.disconnect());
        await node.stop();
    };
    return { node, info, open, close };
}

async function teacherWithSession(ctx, payload = { durationMinutes: 60 }) {
    const teacher = await ctx.open();
    assert.deepEqual(await ask(teacher, 'host:register', { secret: ctx.info.hostSecret }), { ok: true });
    const created = await ask(teacher, 'host:create', { code: CHOSEN_CODE, ...payload }, 10000);
    assert.equal(created.ok, true, created.message);
    return { teacher, session: created.session };
}

async function sharingStudent(ctx, session, title, extra = {}) {
    const student = await ctx.open();
    const joined = await ask(student, 'student:join', {
        code: session.code, token: session.relayToken, title, protocolVersion: 5, ...extra
    });
    assert.equal(joined.ok, true, joined.message);
    const preview = nextEvent(student, 'preview:start');
    student.emit('student:start');
    await preview;
    return { student, id: joined.studentId };
}

test('the link creator must type a valid code; the device never invents one', async () => {
    const ctx = await startNode();
    try {
        const teacher = await ctx.open();
        assert.deepEqual(await ask(teacher, 'host:register', { secret: ctx.info.hostSecret }), { ok: true });
        const missing = await ask(teacher, 'host:create', { durationMinutes: 20 });
        assert.equal(missing.ok, false);
        assert.equal(missing.error, 'bad-code', 'no link without a code the creator typed');
        const invalid = await ask(teacher, 'host:create', { code: 'ABC', durationMinutes: 20 });
        assert.equal(invalid.error, 'bad-code');
        const created = await ask(teacher, 'host:create', { code: 'z2y2x2w2v2u2', durationMinutes: 20 });
        assert.equal(created.ok, true, created.message);
        assert.equal(created.session.code, 'Z2Y2X2W2V2U2', 'the typed code is used exactly');
        assert.match(created.session.code, RENDERER_LINK_CODE);
    } finally {
        await ctx.close();
    }
});

test('creating a link shows clear progress stages before it finishes', async () => {
    const ctx = await startNode();
    try {
        const teacher = await ctx.open();
        assert.deepEqual(await ask(teacher, 'host:register', { secret: ctx.info.hostSecret }), { ok: true });
        const stages = [];
        teacher.on('host:create-progress', ({ stage }) => stages.push(stage));
        const created = await ask(teacher, 'host:create', { code: CHOSEN_CODE, durationMinutes: 20 }, 10000);
        assert.equal(created.ok, true, created.message);
        assert.deepEqual(stages, ['code', 'address', 'finish'], 'each visible step is reported in order');
    } finally {
        await ctx.close();
    }
});

test('a slow global link can be stopped before it finishes and leaves no session', async () => {
    let releaseWeb = null;
    const ctx = await startNode({
        resolvePublicEndpoint: async () => ({ reachable: false }),
        resolveWebUrl: () => new Promise((resolve) => { releaseWeb = () => resolve(''); })
    });
    try {
        const teacher = await ctx.open();
        assert.deepEqual(await ask(teacher, 'host:register', { secret: ctx.info.hostSecret }), { ok: true });
        const stages = [];
        teacher.on('host:create-progress', ({ stage }) => stages.push(stage));
        const noSession = nextEvent(teacher, 'session:state', 5000);
        const creating = ask(teacher, 'host:create', {
            code: CHOSEN_CODE, networkMode: 'global', username: 'Host',
            durationMinutes: 20, createId: 'stop-me'
        }, 10000);
        for (let i = 0; i < 100 && !stages.includes('tunnel'); i += 1) {
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.ok(stages.includes('router'), 'the router step is named');
        assert.ok(stages.includes('tunnel'), 'the waiting HTTPS step is named');
        assert.equal((await ask(teacher, 'host:create-cancel', { createId: 'stop-me' })).ok, true);
        assert.equal((await creating).error, 'create-cancelled', 'the waiting create answers immediately');
        assert.equal(await noSession, null, 'no session remains after stopping');
        assert.equal(stages.includes('finish'), false, 'a stopped create never reports success');
    } finally {
        if (releaseWeb) releaseWeb();
        await ctx.close();
    }
});

test('a timed-out global create is stopped by the cleanup delete', async () => {
    let releaseWeb = null;
    const ctx = await startNode({
        resolvePublicEndpoint: async () => ({ reachable: false }),
        resolveWebUrl: () => new Promise((resolve) => { releaseWeb = () => resolve(''); })
    });
    try {
        const teacher = await ctx.open();
        assert.deepEqual(await ask(teacher, 'host:register', { secret: ctx.info.hostSecret }), { ok: true });
        const stages = [];
        teacher.on('host:create-progress', ({ stage }) => stages.push(stage));
        const noSession = nextEvent(teacher, 'session:state', 5000);
        const creating = ask(teacher, 'host:create', {
            code: CHOSEN_CODE, networkMode: 'global', username: 'Host',
            durationMinutes: 20, createId: 'timed-out'
        }, 10000);
        for (let i = 0; i < 100 && !stages.includes('tunnel'); i += 1) {
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        teacher.emit('host:delete');
        assert.equal((await creating).error, 'create-cancelled', 'cleanup answers the late create');
        assert.equal(await noSession, null, 'the timed-out create never publishes a session');
        assert.equal(stages.includes('finish'), false);
    } finally {
        if (releaseWeb) releaseWeb();
        await ctx.close();
    }
});

test('the node starts with a port, its addresses and a fresh 64-character host secret', async () => {
    const a = createLocalHostNode();
    const b = createLocalHostNode();
    const infoA = await a.start();
    const infoB = await b.start();
    try {
        assert.ok(infoA.port > 0);
        assert.ok(Array.isArray(infoA.ips));
        assert.match(infoA.hostSecret, /^[0-9a-f]{64}$/);
        assert.notEqual(infoA.hostSecret, infoB.hostSecret);
    } finally {
        await a.stop();
        await b.stop();
    }
});

test('a web page on the same computer cannot take the teacher role without the secret', async () => {
    const ctx = await startNode();
    try {
        const { teacher, session } = await teacherWithSession(ctx);
        const { student, id } = await sharingStudent(ctx, session, 'Student');
        await ask(teacher, 'host:select', { studentId: id });
        await ask(student, 'student:permission', { enabled: true });

        // The outside page connects from 127.0.0.1 with a browser origin, as a real page would.
        const intruder = await connect(ctx.info.port, { extraHeaders: { origin: 'https://evil.example' } });
        try {
            assert.equal((await ask(intruder, 'host:register')).ok, false, 'no secret');
            assert.equal((await ask(intruder, 'host:register', { secret: 'guess' })).ok, false, 'wrong secret');
            assert.equal((await ask(intruder, 'host:register', { secret: ctx.info.hostSecret.slice(0, 63) + 'x' })).ok,
                false, 'almost-right secret');
            assert.equal((await ask(intruder, 'host:create', { durationMinutes: 20 })).ok, false, 'cannot replace the code');

            const keySeen = receivesWithin(student, 'control:key');
            const sent = await ask(intruder, 'host:key', { studentId: id, key: 'Enter' });
            assert.equal(sent.ok, false);
            assert.equal(await keySeen, false, 'the student received no key from the intruder');
        } finally {
            intruder.disconnect();
        }

        // The real teacher window still works after the attempt.
        const keySeen = nextEvent(student, 'control:key');
        assert.equal((await ask(teacher, 'host:key', { studentId: id, key: 'ArrowDown' })).ok, true);
        assert.deepEqual(await keySeen, { studentId: id, key: 'ArrowDown' });
    } finally {
        await ctx.close();
    }
});

test('local session: code, join with a title, select, permission, and keys to the selected student only', async () => {
    const ctx = await startNode();
    try {
        const { teacher, session } = await teacherWithSession(ctx);
        assert.match(session.code, /^[A-HJ-NP-Z2-9]{12}$/);
        assert.equal(session.networkMode, 'local');

        const states = [];
        teacher.on('session:state', (state) => states.push(state));
        const a = await sharingStudent(ctx, { ...session, code: session.code.toLowerCase() }, 'Ahmed Ali - Graduation Project');
        const b = await sharingStudent(ctx, session, 'Sara');
        assert.deepEqual([a.id, b.id], ['001', '002']);
        const last = states[states.length - 1];
        assert.deepEqual(last.students.map((s) => s.title), ['Ahmed Ali - Graduation Project', 'Sara']);

        // Keys before permission are refused.
        const selected = nextEvent(a.student, 'student:selected');
        assert.equal((await ask(teacher, 'host:select', { studentId: a.id })).ok, true);
        await selected;
        assert.equal((await ask(teacher, 'host:key', { studentId: a.id, key: 'Enter' })).ok, false);

        // Both students allow control; only the selected one receives keys.
        const permissionSeen = nextEvent(teacher, 'control:permission');
        assert.equal((await ask(a.student, 'student:permission', { enabled: true })).ok, true);
        assert.deepEqual(await permissionSeen, { studentId: a.id, enabled: true });
        assert.equal((await ask(b.student, 'student:permission', { enabled: true })).ok, true);

        const bSeen = receivesWithin(b.student, 'control:key');
        const aSeen = nextEvent(a.student, 'control:key');
        assert.equal((await ask(teacher, 'host:key', { studentId: a.id, key: 'Space' })).ok, true);
        assert.deepEqual(await aSeen, { studentId: a.id, key: 'Space' });
        assert.equal(await bSeen, false, 'the unselected student got nothing');
        assert.equal((await ask(teacher, 'host:key', { studentId: b.id, key: 'Space' })).ok, false);

        // Disallowed keys are refused even for the selected student.
        assert.equal((await ask(teacher, 'host:key', { studentId: a.id, key: 'Delete' })).ok, false);

        // The student revokes; keys stop.
        assert.equal((await ask(a.student, 'student:permission', { enabled: false })).ok, true);
        assert.equal((await ask(teacher, 'host:key', { studentId: a.id, key: 'Space' })).ok, false);

        // Title change reaches the teacher.
        const titleEvent = nextEvent(teacher, 'student:event');
        const updated = await ask(a.student, 'student:update-title', { title: 'Ahmed - Final' });
        assert.equal(updated.title, 'Ahmed - Final');
        assert.deepEqual(await titleEvent, { studentId: a.id, type: 'title-updated', title: 'Ahmed - Final' });
    } finally {
        await ctx.close();
    }
});

test('pausing revokes control and the teacher is told', async () => {
    const ctx = await startNode();
    try {
        const { teacher, session } = await teacherWithSession(ctx);
        const a = await sharingStudent(ctx, session, 'A');
        await ask(teacher, 'host:select', { studentId: a.id });
        await ask(a.student, 'student:permission', { enabled: true });
        const paused = nextEvent(teacher, 'student:event');
        a.student.emit('student:pause');
        assert.deepEqual(await paused, { studentId: a.id, type: 'paused' });
        assert.equal((await ask(teacher, 'host:key', { studentId: a.id, key: 'Enter' })).ok, false);
        assert.equal((await ask(a.student, 'student:permission', { enabled: true })).ok, false,
            'permission cannot be re-enabled while paused');
    } finally {
        await ctx.close();
    }
});

test('wrong code, ended session, and student leaving', async () => {
    const ctx = await startNode();
    try {
        const { teacher, session } = await teacherWithSession(ctx);
        const stranger = await ctx.open();
        assert.equal((await ask(stranger, 'student:join', { code: 'ZZZZZZZZZZZZ', title: 'x' })).ok, false);

        const a = await sharingStudent(ctx, session, 'A');
        const left = nextEvent(teacher, 'student:event');
        a.student.disconnect();
        assert.deepEqual(await left, { studentId: a.id, type: 'left' });

        const b = await sharingStudent(ctx, session, 'B');
        const ended = nextEvent(b.student, 'session:ended');
        teacher.emit('host:delete');
        assert.equal((await ended).reason, 'deleted');
        const late = await ctx.open();
        assert.equal((await ask(late, 'student:join', { code: session.code, title: 'late' })).ok, false,
            'the code is removed when the session ends');
    } finally {
        await ctx.close();
    }
});

// A member who shares its screen is the server of that broadcast: its own device serves
// the picture, and only the link's owner is told where (the feed).
function feedLinkFor(address, port = 45000) {
    return buildLink({ kind: 'room', mode: 'local', endpoint: `${address}:${port}`, token: 'FEEDTOKEN234' });
}

test('a member\'s screen is served by its own device: only the owner learns where, and only its own address', async () => {
    const ctx = await startNode();
    try {
        const { teacher, session } = await teacherWithSession(ctx);
        const a = await sharingStudent(ctx, session, 'A');
        const b = await sharingStudent(ctx, session, 'B');

        // The members here connect over loopback, so their own address is this computer's.
        const own = feedLinkFor(getLocalIPs()[0] || '127.0.0.1');
        const feedSeen = nextEvent(teacher, 'session:feed');
        const bSees = receivesWithin(b.student, 'session:feed');
        assert.deepEqual(await ask(a.student, 'student:feed', { link: own, code: 'FEEDCODE2345' }), { ok: true });
        assert.deepEqual(await feedSeen, { studentId: a.id, link: own, code: 'FEEDCODE2345' });
        assert.equal(await bSees, false, 'another member never learns the feed');

        // A feed must point at the member's own device and be a broadcast link with a code.
        const elsewhere = feedLinkFor('10.9.8.7');
        assert.equal((await ask(b.student, 'student:feed', { link: elsewhere, code: 'FEEDCODE2345' })).error, 'bad-feed');
        assert.equal((await ask(b.student, 'student:feed', { link: own, code: 'no' })).error, 'bad-feed');
        assert.equal((await ask(b.student, 'student:feed', { link: session.globalUrl, code: 'FEEDCODE2345' })).error, 'bad-feed',
            'a session link is not a broadcast');
        const outsider = await ctx.open();
        assert.equal((await ask(outsider, 'student:feed', { link: own, code: 'FEEDCODE2345' })).ok, false);

        // A window that signs in again learns every feed again.
        const again = await ctx.open();
        const replay = nextEvent(again, 'session:feed');
        assert.deepEqual(await ask(again, 'host:register', { secret: ctx.info.hostSecret }), { ok: true });
        assert.equal((await replay).studentId, a.id);
    } finally {
        await ctx.close();
    }
});

test('a feed ends when its member stops sharing or leaves', async () => {
    const ctx = await startNode();
    try {
        const { teacher, session } = await teacherWithSession(ctx);
        const a = await sharingStudent(ctx, session, 'A');
        const b = await sharingStudent(ctx, session, 'B');
        const own = feedLinkFor(getLocalIPs()[0] || '127.0.0.1');
        assert.equal((await ask(a.student, 'student:feed', { link: own, code: 'FEEDCODE2345' })).ok, true);
        assert.equal((await ask(b.student, 'student:feed', { link: own, code: 'FEEDCODE2346' })).ok, true);

        const stopped = nextEvent(teacher, 'session:feed-ended');
        a.student.emit('student:stop');
        assert.deepEqual(await stopped, { studentId: a.id });

        const left = nextEvent(teacher, 'session:feed-ended');
        b.student.disconnect();
        assert.deepEqual(await left, { studentId: b.id });
    } finally {
        await ctx.close();
    }
});

test('global session: the link carries only a token, and joining needs its username, token and typed code', async () => {
    const ctx = await startNode();
    try {
        const { session } = await teacherWithSession(ctx, {
            durationMinutes: 60, networkMode: 'global', username: 'teacher_1'
        });
        assert.equal(session.networkMode, 'global');
        const link = new URL(session.globalUrl);
        const code = session.code;
        const token = link.searchParams.get('t');
        assert.equal(link.searchParams.has('c'), false, 'the code is never placed in a link');
        assert.ok(RENDERER_LINK_CODE.test(code), 'the interface accepts the code the creator typed');
        assert.equal(link.searchParams.get('u'), 'teacher_1');
        // No router and no tunnel here: a global link never falls back to a plain address.
        assert.equal(link.searchParams.get('e'), null, 'no plain address in a global link');
        assert.equal(session.publicReach, false, 'shown as not reachable from the internet');

        const noToken = await ctx.open();
        assert.equal((await ask(noToken, 'student:join', { code, title: 'x', username: 'teacher_1' })).ok, false);
        const badToken = await ctx.open();
        assert.equal((await ask(badToken, 'student:join', {
            code, title: 'x', username: 'teacher_1', token: 'WRONGWRONGWR'
        })).ok, false);
        const badUser = await ctx.open();
        assert.equal((await ask(badUser, 'student:join', { code, title: 'x', username: 'other', token })).ok, false);

        await sharingStudent(ctx, session, 'Remote student', { username: 'teacher_1', token });
    } finally {
        await ctx.close();
    }
});

test("global session: the teacher's own screen share joins with the session identity", async () => {
    const ctx = await startNode();
    try {
        const { teacher, session } = await teacherWithSession(ctx, {
            durationMinutes: 60, networkMode: 'global', username: 'teacher_2'
        });
        // The teacher window receives username and token in its session state,
        // exactly what frontend/pages/home/app.js now passes for "share my screen too".
        const selfIdentity = { username: session.username, token: session.relayToken };
        const self = await sharingStudent(ctx, session, 'بث الأستاذ', selfIdentity);
        assert.equal((await ask(teacher, 'host:select', { studentId: self.id })).ok, true);
    } finally {
        await ctx.close();
    }
});

test('global mode needs a valid unique name', async () => {
    const ctx = await startNode();
    try {
        const teacher = await ctx.open();
        await ask(teacher, 'host:register', { secret: ctx.info.hostSecret });
        const refused = await ask(teacher, 'host:create', { code: CHOSEN_CODE, networkMode: 'global', username: 'a b' });
        assert.equal(refused.ok, false);
    } finally {
        await ctx.close();
    }
});

test('incompatible protocol versions are refused', async () => {
    const ctx = await startNode();
    try {
        const { session } = await teacherWithSession(ctx);
        const old = await ctx.open();
        assert.equal((await ask(old, 'student:join', { code: session.code, title: 'x', protocolVersion: 1 })).ok, false);
        // A 3.1 member would join but its screen would never arrive (it does not serve it itself).
        const before = await ctx.open();
        const refused = await ask(before, 'student:join', { code: session.code, token: session.relayToken, title: 'x', protocolVersion: 4 });
        assert.equal(refused.error, 'incompatible');
    } finally {
        await ctx.close();
    }
});

test('UDP discovery: the code owner answers with its port, and an active code is reported as taken', async () => {
    // Use a private UDP port so a running Lab show instance (or the preview server)
    // cannot take the broadcast port and swallow this test's unicast probe.
    const ctx = await startNode({ udpPort: 0 });
    const probe = dgram.createSocket('udp4');
    try {
        const { session } = await teacherWithSession(ctx);
        await new Promise((resolve) => probe.bind(0, '127.0.0.1', resolve));
        const reply = (message) => new Promise((resolve) => {
            const timer = setTimeout(() => { probe.removeAllListeners('message'); resolve(null); }, 800);
            probe.once('message', (msg) => { clearTimeout(timer); resolve(msg.toString()); });
            probe.send(Buffer.from(message), ctx.info.udpPort, '127.0.0.1');
        });
        assert.equal(await reply(`LAB_SHOW_FIND:${session.code}`), `LAB_SHOW_MATCH:${session.code}:${ctx.info.port}`);
        assert.equal(await reply('LAB_SHOW_FIND:ZZZZZZZZZZZZ'), null, 'other codes get no answer');
        assert.equal(await reply(`LAB_SHOW_CHECK_CODE:${session.code}`), `LAB_SHOW_CODE_TAKEN:${session.code}`);
    } finally {
        probe.close();
        await ctx.close();
    }
});

test('creating a code does not collide with its own UDP probe', async () => {
    // Before the fix, the node answered its own probe and every attempt counted as
    // "taken": 8 attempts x 350 ms before giving up, wherever broadcasts loop back.
    const ctx = await startNode();
    try {
        const teacher = await ctx.open();
        await ask(teacher, 'host:register', { secret: ctx.info.hostSecret });
        const started = Date.now();
        const created = await ask(teacher, 'host:create', { code: CHOSEN_CODE, durationMinutes: 20 }, 10000);
        const elapsed = Date.now() - started;
        assert.equal(created.ok, true);
        assert.ok(elapsed < 1000, `code created in ${elapsed} ms`);
    } finally {
        await ctx.close();
    }
});

test('helpers: local-subnet check and constant-time secret comparison', () => {
    assert.equal(isOnLocalSubnet('127.0.0.1'), true);
    assert.equal(isOnLocalSubnet('::ffff:127.0.0.1'), true);
    assert.equal(isOnLocalSubnet('8.8.8.8'), false);
    assert.equal(isOnLocalSubnet('not-an-ip'), false);
    assert.equal(secretsMatch('abc', 'abc'), true);
    assert.equal(secretsMatch('abc', 'abd'), false);
    assert.equal(secretsMatch('abc', 'abcd'), false);
    assert.equal(secretsMatch('abc', undefined), false);
});

// ---------- global mode: no key control ----------

test('global session: allowing key control is refused, and keys cannot be sent', async () => {
    const ctx = await startNode();
    try {
        const { teacher, session } = await teacherWithSession(ctx, { durationMinutes: 60, networkMode: 'global' });
        const token = new URL(session.globalUrl).searchParams.get('t');
        const a = await sharingStudent(ctx, session, 'Remote', { token });
        await ask(teacher, 'host:select', { studentId: a.id });
        const permission = await ask(a.student, 'student:permission', { enabled: true });
        assert.equal(permission.ok, false);
        assert.equal(permission.error, 'control-local-only');
        const keySeen = receivesWithin(a.student, 'control:key');
        const sent = await ask(teacher, 'host:key', { studentId: a.id, key: 'Enter' });
        assert.equal(sent.error, 'control-local-only');
        assert.equal(await keySeen, false);
    } finally {
        await ctx.close();
    }
});

test('local session still allows key control after the global block', async () => {
    const ctx = await startNode();
    try {
        const { teacher, session } = await teacherWithSession(ctx);
        const a = await sharingStudent(ctx, session, 'Local');
        await ask(teacher, 'host:select', { studentId: a.id });
        assert.equal((await ask(a.student, 'student:permission', { enabled: true })).ok, true);
        assert.equal((await ask(teacher, 'host:key', { studentId: a.id, key: 'Enter' })).ok, true);
    } finally {
        await ctx.close();
    }
});

// ---------- global links carry the router's public address ----------

async function startNodeWith(resolvePublicEndpoint) {
    const node = createLocalHostNode({ resolvePublicEndpoint });
    const info = await node.start();
    const sockets = [];
    return {
        info,
        open: async () => { const s = await connect(info.port); sockets.push(s); return s; },
        close: async () => { sockets.forEach((s) => s.disconnect()); await node.stop(); }
    };
}

test('global code: the link holds the public address the router opened', async () => {
    const asked = [];
    const ctx = await startNodeWith(async (port, protocol = 'TCP') => {
        asked.push([port, protocol]);
        return { reachable: true, ip: '203.0.113.9', port: protocol === 'UDP' ? 40405 : 40404 };
    });
    try {
        // Many shares to one: the members serve their own screens, so only the TLS port opens.
        const { session } = await teacherWithSession(ctx, { networkMode: 'global' });
        assert.deepEqual(asked, [[ctx.info.tlsPort, 'TCP']], 'this node\'s own TLS port (TCP, never the plain one)');
        assert.equal(new URL(session.globalUrl).searchParams.get('e'), '203.0.113.9:40404');
        assert.equal(new URL(session.globalUrl).searchParams.get('f'), ctx.info.tlsFingerprint,
            'the link pins this device\'s certificate');
        assert.match(session.globalUrl, /^https:\/\/203\.0\.113\.9:40404\/j\?/);
        assert.equal(session.reachability, 'internet');
        const token = new URL(session.globalUrl).searchParams.get('t');
        const joiner = await ctx.open();
        const joined = await ask(joiner, 'student:join', { code: session.code, title: 'x', token, protocolVersion: 5 });
        assert.equal(joined.ok, true);
        assert.equal(joined.iceServers, undefined, 'a member is not handed this device\'s relay');

        // One broadcast to everyone streams from this device: it also opens its relay (UDP), and a
        // viewer that proves it holds the link receives credentials of this broadcast only.
        asked.length = 0;
        const single = await teacherWithSession(ctx, { networkMode: 'global', broadcastMode: 'single' });
        assert.deepEqual(asked, [[ctx.info.tlsPort, 'TCP'], [ctx.info.turnPort, 'UDP']]);
        const singleToken = new URL(single.session.globalUrl).searchParams.get('t');
        const watcher = await ctx.open();
        const watching = await ask(watcher, 'room:join', { code: single.session.code, token: singleToken, name: 'v', protocolVersion: 5 });
        assert.equal(watching.ok, true, watching.message);
        assert.equal(watching.iceServers.length, 1);
        assert.deepEqual(watching.iceServers[0].urls, ['turn:203.0.113.9:40405?transport=udp']);
        assert.match(watching.iceServers[0].username, /^ls-[0-9a-f]{12}$/);
        assert.ok(watching.iceServers[0].credential.length >= 20);
        const refused = await ctx.open();
        const noToken = await ask(refused, 'room:join', { code: single.session.code, name: 'x', protocolVersion: 5 });
        assert.equal(noToken.ok, false);
        assert.equal(noToken.iceServers, undefined, 'no relay credentials without the link');
    } finally {
        await ctx.close();
    }
});

test('global code: a router-only fallback is marked as not publicly reachable', async () => {
    const ctx = await startNodeWith(async () => ({ reachable: false, reason: 'cgnat' }));
    try {
        const { session } = await teacherWithSession(ctx, { networkMode: 'global' });
        assert.equal(session.reachability, 'cgnat');
        assert.equal(session.publicReach, false, 'the interface must not present this as a global link');
        assert.equal(new URL(session.globalUrl).searchParams.get('e'), null, 'no plain LAN address in a global link');
    } finally {
        await ctx.close();
    }
});

test('local code: the router is not asked', async () => {
    let asked = false;
    const ctx = await startNodeWith(async () => { asked = true; return null; });
    try {
        const { session } = await teacherWithSession(ctx);
        assert.equal(asked, false);
        assert.equal(session.reachability, 'lan');
    } finally {
        await ctx.close();
    }
});

test('the link creator can talk to viewers without becoming a student', async () => {
    const ctx = await startNode();
    try {
        const { teacher, session } = await teacherWithSession(ctx);
        const { student } = await sharingStudent(ctx, session, 'Viewer');
        const heard = nextEvent(student, 'session:audio');
        const ownEcho = receivesWithin(teacher, 'session:audio');
        teacher.emit('host:audio', { type: 'audio', ts: 1, sr: 48000, ch: 1 }, Buffer.alloc(64, 3));
        assert.equal((await heard).from, 'host', 'the host voice reaches every viewer');
        assert.equal(await ownEcho, false, 'the speaker does not hear their own voice back');

        const intruder = await ctx.open();
        const secondVoice = receivesWithin(student, 'session:audio');
        intruder.emit('host:audio', { type: 'audio', ts: 2, sr: 48000, ch: 1 }, Buffer.alloc(64, 4));
        assert.equal(await secondVoice, false, 'only the registered host can use this path');
    } finally {
        await ctx.close();
    }
});

// ---------- public broadcast (room) ----------

async function ownerWithRoom(ctx, payload = { title: 'Lecture', networkMode: 'local', ownerName: 'Host A' }) {
    const owner = await ctx.open();
    assert.deepEqual(await ask(owner, 'room:owner', { secret: ctx.info.hostSecret }), { ok: true });
    const created = await ask(owner, 'room:create', { code: CHOSEN_CODE, ...payload }, 10000);
    assert.equal(created.ok, true, created.message);
    return { owner, room: created.room };
}

async function viewer(ctx, room, name) {
    const socket = await ctx.open();
    const link = new URL(room.link);
    const joined = await ask(socket, 'room:join', {
        code: room.code, token: link.searchParams.get('t'), name, protocolVersion: 5
    });
    assert.equal(joined.ok, true, joined.message);
    return { socket, id: joined.viewerId, joined };
}

test('room: only this computer\'s window with the secret can own a public broadcast', async () => {
    const ctx = await startNode();
    try {
        const intruder = await ctx.open();
        assert.equal((await ask(intruder, 'room:owner', { secret: 'nope' })).ok, false);
        assert.equal((await ask(intruder, 'room:create', { title: 'x' })).ok, false);
    } finally {
        await ctx.close();
    }
});

test('one session is the same entity as its single public broadcast', async () => {
    const ctx = await startNode();
    try {
        const hostSocket = await ctx.open();
        assert.deepEqual(await ask(hostSocket, 'host:register', { secret: ctx.info.hostSecret }), { ok: true });
        const created = await ask(hostSocket, 'host:create', {
            code: CHOSEN_CODE, title: 'Shared lab', durationMinutes: 60, networkMode: 'local',
            username: 'Host', maxViewers: 20,
            broadcastMode: 'single', publicMaxViewers: 0, protocolVersion: 5
        }, 10000);
        assert.equal(created.ok, true, created.message);
        assert.equal(created.session.broadcastMode, 'single');
        assert.equal(created.session.publicMaxViewers, 0);
        assert.equal(created.room.code, created.session.code, 'one code for both views');
        assert.equal(created.room.maxViewers, 0, 'unlimited public viewers are honoured');

        const link = new URL(created.session.globalUrl);
        assert.equal(link.searchParams.get('k'), 'r');
        assert.equal(link.searchParams.has('p'), false, 'no password is shared through the link');
        assert.equal(link.searchParams.has('c'), false, 'the code is typed, not carried by the link');
        const code = created.session.code;
        const token = link.searchParams.get('t');

        const stranger = await ctx.open();
        assert.equal((await ask(stranger, 'room:join', {
            code: 'WRONGWRONGWR', token, name: 'Omar', protocolVersion: 5
        })).error, 'bad-code', 'the typed code is the single gate');

        const namesSeen = nextEvent(hostSocket, 'room:participants');
        const watcher = await ctx.open();
        const joined = await ask(watcher, 'room:join', {
            code, token, password: 'ignored', name: 'Sara', protocolVersion: 5
        });
        assert.equal(joined.ok, true, joined.message);
        assert.deepEqual((await namesSeen).map((person) => person.name), ['Host', 'Sara'],
            'the name entered on the join page is shown to the owner');

        const owner = await ctx.open();
        assert.deepEqual(await ask(owner, 'room:owner', { secret: ctx.info.hostSecret }), { ok: true });
        const reused = await ask(owner, 'room:create-from-session', {}, 10000);
        assert.equal(reused.ok, true, reused.message);
        assert.equal(reused.room.code, created.session.code, 'opening the broadcast window reuses, not replaces, the code');
        assert.equal(reused.room.maxViewers, 0);

        const endedOnWatcher = nextEvent(watcher, 'room:ended');
        const endedOnHost = nextEvent(hostSocket, 'room:ended');
        hostSocket.emit('host:delete');
        assert.equal((await endedOnWatcher).reason, 'session-ended');
        assert.equal((await endedOnHost).reason, 'session-ended');
        assert.equal((await ask(stranger, 'room:join', {
            code, token, name: 'Late', protocolVersion: 5
        })).error, 'no-room');
    } finally {
        await ctx.close();
    }
});

test('a global public broadcast carries microphone state and audio in both directions', async (t) => {
    const ctx = await startNodeWith(async () => ({ reachable: true, ip: '203.0.113.9', port: 40404 }));
    try {
        const { owner, room } = await ownerWithRoom(ctx, {
            title: 'Global conversation', networkMode: 'global', ownerName: 'Host', durationMinutes: 60
        });
        const listener = await viewer(ctx, room, 'Sara');

        const micSeen = new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('microphone state was not shared')), 3000);
            function handler(list) {
                const person = Array.isArray(list) && list.find((entry) => entry.id === listener.id);
                if (!person || !person.micOn) return;
                clearTimeout(timer);
                owner.off('room:participants', handler);
                resolve(list);
            }
            owner.on('room:participants', handler);
        });
        listener.socket.emit('room:mic', { on: true });
        const people = await micSeen;
        assert.equal(people.find((person) => person.id === listener.id).micOn, true);

        const fromListener = new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('no room:audio at the owner')), 3000);
            owner.once('room:audio', (meta, data) => {
                clearTimeout(timer);
                resolve({ meta, data });
            });
        });
        const uplink = Buffer.from([1, 2, 3, 4, 5]);
        const sentAt = Date.now();
        listener.socket.emit('room:audio', { type: 'audio', ts: 1000, sr: 48000, ch: 1 }, uplink);
        const incoming = await fromListener;
        assert.equal(incoming.meta.from, listener.id);
        assert.deepEqual(Buffer.from(incoming.data), uplink);

        const fromOwner = new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('no room:audio at the viewer')), 3000);
            listener.socket.once('room:audio', (meta, data) => {
                clearTimeout(timer);
                resolve({ meta, data });
            });
        });
        const downlink = Buffer.from([9, 8, 7, 6]);
        owner.emit('room:audio-to', { type: 'audio', ts: 2000, sr: 48000, ch: 1, to: listener.id }, downlink);
        const outgoing = await fromOwner;
        assert.equal(outgoing.meta.from, 'owner');
        assert.deepEqual(Buffer.from(outgoing.data), downlink);
        t.diagnostic(`local global-room audio relay round trip: ${Date.now() - sentAt} ms`);
    } finally {
        await ctx.close();
    }
});

test('room: code and link, joining, participants and comments for everyone', async () => {
    const ctx = await startNode();
    try {
        const { owner, room } = await ownerWithRoom(ctx);
        assert.match(room.code, /^[A-HJ-NP-Z2-9]{12}$/);
        const link = new URL(room.link);
        assert.equal(link.searchParams.get('k'), 'r');
        assert.equal(link.searchParams.has('c'), false, 'the join code is typed separately');
        assert.equal(link.searchParams.get('t'), room.token, 'the token identifies this broadcast');
        assert.match(link.searchParams.get('e'), new RegExp(`:${ctx.info.port}$`), 'this device serves its own broadcast');

        const stranger = await ctx.open();
        assert.equal((await ask(stranger, 'room:join', { code: room.code, token: 'WRONGWRONGWR' })).error, 'bad-token');
        assert.equal((await ask(stranger, 'room:join', { code: room.code })).error, 'bad-token');

        const joinedSeen = nextEvent(owner, 'room:viewer-joined');
        const a = await viewer(ctx, room, 'Sara');
        assert.equal((await joinedSeen).viewerId, a.id);
        assert.equal(a.joined.room.title, 'Lecture');

        const listSeen = nextEvent(a.socket, 'room:participants');
        const b = await viewer(ctx, room, 'Omar');
        assert.deepEqual((await listSeen).map((p) => p.name), ['Host A', 'Sara', 'Omar']);

        // A comment from a viewer reaches the owner and every viewer.
        const seen = [nextEvent(owner, 'room:comment'), nextEvent(a.socket, 'room:comment'), nextEvent(b.socket, 'room:comment')];
        assert.equal((await ask(b.socket, 'room:comment', { text: 'Question about slide 3' })).ok, true);
        for (const comment of await Promise.all(seen)) {
            assert.equal(comment.text, 'Question about slide 3');
            assert.equal(comment.name, 'Omar');
        }
        // The owner's comment is marked as the owner's.
        const ownerComment = nextEvent(a.socket, 'room:comment');
        await ask(owner, 'room:comment', { text: 'Welcome' });
        assert.equal((await ownerComment).isOwner, true);

        // A late viewer gets the history.
        const c = await viewer(ctx, room, 'Late');
        assert.deepEqual(c.joined.room.comments.map((x) => x.text), ['Question about slide 3', 'Welcome']);

        // Someone not in the room cannot comment.
        assert.equal((await ask(stranger, 'room:comment', { text: 'spam' })).error, 'not-in-room');
    } finally {
        await ctx.close();
    }
});

test('room: microphones show for everyone', async () => {
    const ctx = await startNode();
    try {
        const { owner, room } = await ownerWithRoom(ctx);
        const a = await viewer(ctx, room, 'Sara');
        const updated = new Promise((resolve) => {
            owner.on('room:participants', (list) => {
                if (list.some((p) => p.id === a.id && p.micOn)) resolve(list);
            });
        });
        a.socket.emit('room:mic', { on: true });
        const list = await Promise.race([updated, new Promise((_, reject) => setTimeout(() => reject(new Error('no update')), 3000))]);
        assert.equal(list.find((p) => p.id === a.id).micOn, true);
    } finally {
        await ctx.close();
    }
});

test('room: WebRTC signaling goes owner -> one viewer, and viewer -> owner only', async () => {
    const ctx = await startNode();
    try {
        const { owner, room } = await ownerWithRoom(ctx);
        const a = await viewer(ctx, room, 'A');
        const b = await viewer(ctx, room, 'B');

        const bSeen = receivesWithin(b.socket, 'room:signal');
        const aSeen = nextEvent(a.socket, 'room:signal');
        owner.emit('room:signal', { to: a.id, data: { sdp: { type: 'offer', sdp: 'v=0' } } });
        assert.deepEqual(await aSeen, { from: 'owner', data: { sdp: { type: 'offer', sdp: 'v=0' } } });
        assert.equal(await bSeen, false, 'other viewers do not see it');

        const ownerSeen = nextEvent(owner, 'room:signal');
        const aEcho = receivesWithin(a.socket, 'room:signal');
        b.socket.emit('room:signal', { to: a.id, data: { sdp: { type: 'answer', sdp: 'v=0-b' } } });
        assert.deepEqual(await ownerSeen, { from: b.id, data: { sdp: { type: 'answer', sdp: 'v=0-b' } } },
            'a viewer cannot address another viewer; it always reaches the owner, under its own id');
        assert.equal(await aEcho, false);
    } finally {
        await ctx.close();
    }
});

test('room: removing a viewer, ending, and the owner leaving', async () => {
    const ctx = await startNode();
    try {
        const { owner, room } = await ownerWithRoom(ctx);
        const a = await viewer(ctx, room, 'A');
        const removed = nextEvent(a.socket, 'room:ended');
        owner.emit('room:kick', { viewerId: a.id });
        assert.equal((await removed).reason, 'removed');

        const b = await viewer(ctx, room, 'B');
        const ended = nextEvent(b.socket, 'room:ended');
        owner.emit('room:end');
        assert.equal((await ended).reason, 'ended');
        const late = await ctx.open();
        assert.equal((await ask(late, 'room:join', { code: room.code, token: 'X' })).error, 'no-room');

        const second = await ask(owner, 'room:create', { code: 'ABCDEF234567', title: 'Again' }, 10000);
        const c = await viewer(ctx, second.room, 'C');
        const gone = nextEvent(c.socket, 'room:ended');
        owner.disconnect();
        assert.equal((await gone).reason, 'owner-left');
    } finally {
        await ctx.close();
    }
});

test('a device can receive private broadcasts and run a public broadcast at the same time', async () => {
    const ctx = await startNode();
    try {
        const { teacher, session } = await teacherWithSession(ctx);
        const { room } = await ownerWithRoom(ctx, {
            title: 'Lecture', networkMode: 'local', ownerName: 'Host A', code: 'ABCDEF234567'
        });
        const sender = await sharingStudent(ctx, session, 'Sender');
        const watcher = await viewer(ctx, room, 'Watcher');
        assert.notEqual(session.code, room.code);
        assert.equal((await ask(teacher, 'host:select', { studentId: sender.id })).ok, true);
        assert.ok(watcher.id.startsWith('v'));
    } finally {
        await ctx.close();
    }
});

// ---------- real links, the landing page, and the WebSocket media fallback ----------

test('global code with a tunnel: the link is the device\'s https address and opens its page', async () => {
    const ctx = await startNodeWithOptions({ resolveWebUrl: async () => 'https://quiet-sun.trycloudflare.com' });
    try {
        const { session } = await teacherWithSession(ctx, { networkMode: 'global' });
        assert.ok(session.globalUrl.startsWith('https://quiet-sun.trycloudflare.com/j?'), session.globalUrl);
        assert.equal(session.reachability, 'tunnel');
        assert.equal(session.publicReach, true, 'the interface can show this link as global');
        assert.equal(new URL(session.globalUrl).searchParams.has('e'), false,
            'the plaintext endpoint must not travel with an HTTPS global link');
        assert.equal(new URL(session.globalUrl).searchParams.has('p'), false, 'no password exists');
        assert.equal(new URL(session.globalUrl).searchParams.has('c'), false,
            'the join code is not carried by the link');
        // The same page the tunnel serves, asked from this node directly.
        const path = new URL(session.globalUrl).pathname + new URL(session.globalUrl).search;
        const response = await fetch(`http://127.0.0.1:${ctx.info.port}${path}`);
        const html = await response.text();
        assert.equal(response.status, 200);
        assert.match(response.headers.get('content-security-policy'), /default-src 'none'/);
        assert.ok(html.includes('Lab show'), 'the page proves the link reaches this device');
        assert.ok(!html.includes(session.code), 'the page never shows the join code');
        assert.ok(!html.includes(new URL(session.globalUrl).searchParams.get('t')), 'the page never shows the token');
        const injected = await (await fetch(`http://127.0.0.1:${ctx.info.port}/j?c=<script>alert(1)</script>`)).text();
        assert.ok(!injected.includes('<script>alert'), 'nothing from the query string is printed');
    } finally {
        await ctx.close();
    }
});

async function startNodeWithOptions(options) {
    const node = createLocalHostNode(options);
    const info = await node.start();
    const sockets = [];
    return {
        info,
        open: async () => { const s = await connect(info.port); sockets.push(s); return s; },
        close: async () => { sockets.forEach((s) => s.disconnect()); await node.stop(); }
    };
}

test('fallback media (public broadcast): picture to WebSocket viewers only, voices routed per viewer', async () => {
    const ctx = await startNode();
    try {
        const { owner, room } = await ownerWithRoom(ctx);
        const wsViewer = await viewer(ctx, room, 'WS');
        const rtcViewer = await viewer(ctx, room, 'RTC');
        const told = nextEvent(owner, 'room:viewer-transport');
        wsViewer.socket.emit('room:transport', { mode: 'ws' });
        assert.deepEqual(await told, { viewerId: wsViewer.id, mode: 'ws' });

        const frame = new Promise((resolve) => wsViewer.socket.once('room:video', (meta, data) => resolve({ meta, size: data.byteLength })));
        const rtcSees = receivesWithin(rtcViewer.socket, 'room:video');
        owner.emit('room:video', { type: 'key', ts: 5, codec: 'vp8' }, Buffer.alloc(1000, 2));
        assert.deepEqual((await frame).meta, { type: 'key', ts: 5, codec: 'vp8' });
        assert.equal(await rtcSees, false, 'WebRTC viewers get the picture over WebRTC, not here');

        // A viewer's microphone reaches the owner, marked with who spoke.
        const voice = new Promise((resolve) => owner.once('room:audio', (meta) => resolve(meta)));
        wsViewer.socket.emit('room:audio', { type: 'audio', ts: 7, sr: 48000, ch: 1 }, Buffer.alloc(80, 3));
        assert.deepEqual(await voice, { from: wsViewer.id, ts: 7, sr: 48000, ch: 1 });

        // The owner's mix for one viewer goes to that viewer only.
        const mix = new Promise((resolve) => wsViewer.socket.once('room:audio', (meta) => resolve(meta)));
        const rtcHears = receivesWithin(rtcViewer.socket, 'room:audio');
        owner.emit('room:audio-to', { to: wsViewer.id, type: 'audio', ts: 8, sr: 48000, ch: 1 }, Buffer.alloc(80, 4));
        assert.deepEqual(await mix, { from: 'owner', ts: 8, sr: 48000, ch: 1 });
        assert.equal(await rtcHears, false);

        // Only the owner may send the picture.
        const forged = receivesWithin(wsViewer.socket, 'room:video');
        rtcViewer.socket.emit('room:video', { type: 'key', ts: 9 }, Buffer.alloc(10));
        assert.equal(await forged, false);

        // Key frame requests from a viewer reach the owner.
        const keyRequest = nextEvent(owner, 'room:keyframe-request');
        wsViewer.socket.emit('room:keyframe');
        assert.deepEqual(await keyRequest, { viewerId: wsViewer.id });
    } finally {
        await ctx.close();
    }
});

test('the institution\'s own TURN server is handed to viewers with this device\'s relay', async () => {
    const extra = [{ urls: ['turns:turn.university.edu:443?transport=tcp'], username: 'u', credential: 'c' }];
    const ctx = await startNodeWithOptions({ extraIceServers: extra });
    try {
        const { session } = await teacherWithSession(ctx, { networkMode: 'global', broadcastMode: 'single' });
        const token = new URL(session.globalUrl).searchParams.get('t');
        const joiner = await ctx.open();
        const joined = await ask(joiner, 'room:join', { code: session.code, name: 'x', token, protocolVersion: 5 });
        assert.deepEqual(joined.iceServers, extra);
    } finally {
        await ctx.close();
    }
});

// A broadcast with no fixed limit is bounded by what this device can carry.
test('a busy device takes nobody new, and says how many it already carries', async () => {
    let busy = false;
    const deviceLoad = { start() {}, stop() {}, isOverloaded: () => busy };
    const ctx = await startNodeWithOptions({ deviceLoad });
    try {
        const { session } = await teacherWithSession(ctx, { durationMinutes: 60, maxViewers: 0 });
        const first = await ctx.open();
        assert.equal((await ask(first, 'student:join', { code: session.code, token: session.relayToken, title: 'a', protocolVersion: 5 })).ok, true);
        busy = true;
        const second = await ctx.open();
        const refused = await ask(second, 'student:join', { code: session.code, token: session.relayToken, title: 'b', protocolVersion: 5 });
        assert.equal(refused.error, 'device-busy');
        assert.equal(refused.limit, 1);
        // Someone without the right link learns nothing about the device.
        const guesser = await ctx.open();
        assert.equal((await ask(guesser, 'student:join', { code: session.code, token: 'WRONGTOKEN23', title: 'c', protocolVersion: 5 })).error, 'bad-token');
        busy = false;
        assert.equal((await ask(second, 'student:join', { code: session.code, token: session.relayToken, title: 'b', protocolVersion: 5 })).ok, true);

        const { session: single } = await teacherWithSession(ctx, { durationMinutes: 60, broadcastMode: 'single', publicMaxViewers: 0 });
        busy = true;
        const viewerSocket = await ctx.open();
        const full = await ask(viewerSocket, 'room:join', { code: single.code, token: single.relayToken, name: 'v', protocolVersion: 5 });
        assert.equal(full.error, 'device-busy');
        assert.equal(full.limit, 0);
    } finally {
        await ctx.close();
    }
});

test('malformed signaling payloads are refused without killing the node', async () => {
    const ctx = await startNode({ udpPort: 0 });
    try {
        const socket = await ctx.open();
        for (const event of ['host:select', 'student:join', 'room:join', 'mesh:attach-child', 'room:comment']) {
            const reply = await ask(socket, event, null, 2000);
            assert.equal(reply.ok, false, `${event} must be refused`);
        }
        // The same process still answers normal requests afterwards.
        assert.equal((await ask(socket, 'host:register', { secret: ctx.info.hostSecret })).ok, true);
    } finally {
        await ctx.close();
    }
});

test('the presenter is promoted on first share and relay changes need membership', async () => {
    const ctx = await startNode({ udpPort: 0 });
    try {
        const { session } = await teacherWithSession(ctx);
        const first = await ctx.open();
        const second = await ctx.open();
        const outsider = await ctx.open();
        const a = await ask(first, 'student:join', {
            code: session.code, token: session.relayToken, title: 'first', role: 'broadcaster', protocolVersion: 5
        });
        const b = await ask(second, 'student:join', {
            code: session.code, token: session.relayToken, title: 'second', role: 'broadcaster', protocolVersion: 5
        });
        assert.equal(a.ok, true);
        assert.equal(a.role, 'viewer', 'joining alone never grants the presenter role');
        assert.equal(b.ok, true);
        assert.equal(b.role, 'viewer', 'a client cannot claim the presenter role');

        // Starting a share promotes the first active sender.
        first.emit('student:start');
        const third = await ctx.open();
        const c = await ask(third, 'student:join', {
            code: session.code, token: session.relayToken, title: 'third'
        });
        assert.equal(c.broadcasterId, a.studentId, 'first sharer becomes presenter');

        const tamper = await ask(outsider, 'mesh:attach-child', { parentId: a.studentId, childId: b.studentId });
        assert.equal(tamper.ok, false);
        assert.equal(tamper.error, 'not-in-session');
    } finally {
        await ctx.close();
    }
});

test('joining needs the typed code and the link token, and nothing else', async () => {
    const ctx = await startNode({ udpPort: 0 });
    try {
        const host = await ctx.open();
        assert.equal((await ask(host, 'host:register', { secret: ctx.info.hostSecret })).ok, true);
        const created = await ask(host, 'host:create', { code: CHOSEN_CODE, durationMinutes: 60, password: 'ignored' });
        assert.equal(created.ok, true);
        const session = created.session;
        const link = new URL(session.globalUrl);
        assert.equal(link.searchParams.has('p'), false, 'there is no password field or payload');
        assert.equal(link.searchParams.has('c'), false, 'the typed code is never in the link');
        assert.equal(session.password, undefined, 'the session stores no password');

        const joiner = await ctx.open();
        assert.equal((await ask(joiner, 'student:join', {
            code: session.code, password: 'anything', protocolVersion: 5
        })).error, 'bad-token', 'a password cannot replace the link token');
        assert.equal((await ask(joiner, 'student:join', {
            code: 'ZZZZZZZZZZZZ', token: session.relayToken, password: 'anything', protocolVersion: 5
        })).error, 'bad-code', 'the link token cannot replace the typed code');
        assert.equal((await ask(joiner, 'student:join', {
            code: session.code, token: session.relayToken, password: 'anything', protocolVersion: 5
        })).ok, true, 'code and token are the only gates');
    } finally {
        await ctx.close();
    }
});

test('LAN discovery finds the code owner over a real UDP socket', async () => {
    const ctx = await startNode({ udpPort: 0 });
    try {
        const { session } = await teacherWithSession(ctx);
        const found = await findHostByCodeOnLan(session.code, {
            port: ctx.info.udpPort, targets: ['127.0.0.1'], timeoutMs: 1000
        });
        assert.deepEqual(found, { ip: '127.0.0.1', port: ctx.info.port });
    } finally {
        await ctx.close();
    }
});
