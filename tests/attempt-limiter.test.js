// Brute-force protection for the join handlers: unit tests for the pure limiter,
// the password policy and the client-address helper. No sockets, no express.
const test = require('node:test');
const assert = require('node:assert/strict');

const { createAttemptLimiter } = require('../src/security/attempt-limiter');
const { validatePassword } = require('../src/security/password-policy');
const { clientAddress } = require('../src/network/net-utils');

function clock(start = 1_000_000) {
    let value = start;
    return { now: () => value, advance: (ms) => { value += ms; } };
}

test('limiter: locks a client after too many failures, and only that client', () => {
    const time = clock();
    const limiter = createAttemptLimiter({ maxFailures: 3, windowMs: 60_000, lockMs: 120_000, now: time.now });
    assert.equal(limiter.isLocked('1.1.1.1'), false);
    limiter.fail('1.1.1.1');
    limiter.fail('1.1.1.1');
    assert.equal(limiter.isLocked('1.1.1.1'), false, 'two failures are still allowed');
    limiter.fail('1.1.1.1');
    assert.equal(limiter.isLocked('1.1.1.1'), true, 'the third failure locks');
    assert.equal(limiter.isLocked('2.2.2.2'), false, 'another client is not affected');
});

test('limiter: the lock expires, and failures outside the window do not add up', () => {
    const time = clock();
    const limiter = createAttemptLimiter({ maxFailures: 2, windowMs: 10_000, lockMs: 30_000, now: time.now });
    limiter.fail('a');
    time.advance(11_000);
    limiter.fail('a');
    assert.equal(limiter.isLocked('a'), false, 'the first failure aged out of the window');
    limiter.fail('a');
    assert.equal(limiter.isLocked('a'), true);
    assert.ok(limiter.retryAfterMs('a') > 0 && limiter.retryAfterMs('a') <= 30_000);
    time.advance(30_001);
    assert.equal(limiter.isLocked('a'), false, 'the lock ended');
});

test('limiter: a success clears the failures, and a locked client stays locked on success', () => {
    const time = clock();
    const limiter = createAttemptLimiter({ maxFailures: 3, now: time.now });
    limiter.fail('a');
    limiter.fail('a');
    limiter.reset('a');
    limiter.fail('a');
    assert.equal(limiter.isLocked('a'), false, 'reset forgot the earlier failures');
    for (let i = 0; i < 3; i += 1) limiter.fail('b');
    limiter.reset('b');
    assert.equal(limiter.isLocked('b'), true, 'reset must not unlock a locked client');
});

test('limiter: memory stays bounded when many addresses fail once', () => {
    const time = clock();
    const limiter = createAttemptLimiter({ maxEntries: 50, windowMs: 1000, now: time.now });
    for (let i = 0; i < 500; i += 1) limiter.fail(`10.0.${Math.floor(i / 250)}.${i % 250}`);
    assert.ok(limiter.size <= 50, `size ${limiter.size} must not exceed the cap`);
});

test('password policy: empty means no password; otherwise 6-32 safe characters, not trivial', () => {
    assert.deepEqual(validatePassword(''), { ok: true });
    assert.deepEqual(validatePassword(undefined), { ok: true });
    assert.equal(validatePassword('abc').error, 'weak-password', 'one error key for every rule');
    assert.equal(validatePassword('abc').ok, false, 'too short');
    assert.equal(validatePassword('abcd').ok, false, '4 characters used to be accepted');
    assert.equal(validatePassword('a'.repeat(33)).ok, false, 'too long');
    assert.equal(validatePassword('abc 123x').ok, false, 'spaces are not allowed');
    assert.equal(validatePassword('123456').ok, false, 'trivial');
    assert.equal(validatePassword('aaaaaaaa').ok, false, 'one repeated character');
    assert.equal(validatePassword('Password').ok, false, 'trivial, case-insensitive');
    assert.equal(validatePassword('abc12345').ok, true);
    assert.equal(validatePassword('PASS1234').ok, true);
    assert.equal(validatePassword('abc-123_XY').ok, true);
});

test('client address: the tunnel hides the visitor, so the Cloudflare header is trusted only from loopback', () => {
    const viaTunnel = { address: '127.0.0.1', headers: { 'cf-connecting-ip': '203.0.113.9' } };
    assert.equal(clientAddress(viaTunnel), '203.0.113.9');
    const direct = { address: '192.168.1.20', headers: { 'cf-connecting-ip': '1.2.3.4' } };
    assert.equal(clientAddress(direct), '192.168.1.20', 'a LAN client cannot forge the header');
    const garbage = { address: '::ffff:127.0.0.1', headers: { 'cf-connecting-ip': 'not-an-ip; drop table' } };
    assert.equal(clientAddress(garbage), '127.0.0.1', 'a malformed header is ignored');
    assert.equal(clientAddress({ address: '::ffff:10.0.0.5', headers: {} }), '10.0.0.5');
    assert.equal(clientAddress({}), 'unknown');
});
