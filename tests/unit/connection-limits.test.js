// The bounds added after the security review of 2026-12-01: connections per address and
// in all, messages before sign-in, and the local-network discovery rate.
const test = require('node:test');
const assert = require('node:assert/strict');

const { createConnectionGuard, approxPacketBytes } = require('../../backend/security/connection-guard');
const { createUdpLimiter } = require('../../backend/security/udp-limiter');

test('connection guard: a cap per address and in all, and slots come back on close', () => {
    const guard = createConnectionGuard({ perAddress: 2, total: 3 });
    assert.equal(guard.admit('10.0.0.1'), true);
    assert.equal(guard.admit('10.0.0.1'), true);
    assert.equal(guard.admit('10.0.0.1'), false, 'third from the same address');
    assert.equal(guard.admit('10.0.0.2'), true);
    assert.equal(guard.admit('10.0.0.3'), false, 'total reached');
    guard.release('10.0.0.1');
    assert.equal(guard.admit('10.0.0.3'), true, 'a closed connection frees its slot');
    assert.equal(guard.total, 3);
    guard.release('unknown');
    assert.equal(guard.total, 3, 'releasing an unknown address changes nothing');
});

test('connection guard: before sign-in only small messages pass', () => {
    const guard = createConnectionGuard();
    assert.equal(guard.allowsBeforeJoin('student:join', approxPacketBytes([{ code: 'ABC', token: 'X' }])), true);
    assert.equal(guard.allowsBeforeJoin('room:comment', approxPacketBytes([{ text: 'x'.repeat(10_000) }])), false);
    assert.equal(guard.allowsBeforeJoin('student:media', approxPacketBytes([{ type: 'key' }, Buffer.alloc(1_000_000)])), false);
    assert.equal(guard.allowsBeforeJoin(undefined, 0), false);
});

test('udp limiter: 20 questions per 10 s per address, others unaffected, then a new window', () => {
    let now = 0;
    const limiter = createUdpLimiter({ now: () => now });
    let allowed = 0;
    for (let i = 0; i < 100; i += 1) if (limiter.allow('192.168.1.66')) allowed += 1;
    assert.equal(allowed, 20);
    assert.equal(limiter.allow('192.168.1.67'), true, 'another device still gets answers');
    now += 10_000;
    assert.equal(limiter.allow('192.168.1.66'), true, 'the next window opens again');
});

test('udp limiter: memory stays bounded when many addresses ask', () => {
    let now = 0;
    const limiter = createUdpLimiter({ now: () => now, maxEntries: 50 });
    for (let i = 0; i < 500; i += 1) limiter.allow(`10.0.${Math.floor(i / 250)}.${i % 250}`);
    assert.ok(limiter.size <= 50, `size ${limiter.size}`);
});
