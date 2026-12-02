// The two main-process rules that replaced pop-ups and certificate authorities:
// a capture needs the user's click in that window; a direct address needs its pinned certificate.
const test = require('node:test');
const assert = require('node:assert/strict');

const { createCaptureConsent } = require('../../desktop/system/capture-consent');
const { createCertificatePins, electronFingerprint } = require('../../desktop/system/certificate-pins');

test('capture: granted once after a click in that window, never without one, never after expiry', () => {
    let now = 0;
    const consent = createCaptureConsent({ now: () => now, armMs: 1000 });
    assert.equal(consent.consume(7), false, 'no click, no capture');
    consent.arm(7);
    assert.equal(consent.consume(8), false, 'another window cannot use this click');
    assert.equal(consent.consume(7), true);
    assert.equal(consent.consume(7), false, 'one click, one capture');
    consent.arm(7);
    now += 1001;
    assert.equal(consent.consume(7), false, 'a stale click no longer counts');
});

test('capture: the bar follows the windows that are capturing', () => {
    const consent = createCaptureConsent();
    assert.equal(consent.anyActive, false);
    consent.setActive(1, true);
    consent.setActive(2, true);
    consent.setActive(1, false);
    assert.deepEqual(consent.activeIds(), [2]);
    consent.forget(2);
    assert.equal(consent.anyActive, false, 'a closed window stops counting');
});

test('pins: only the pinned certificate of that host is accepted; everything else keeps normal checks', () => {
    const pins = createCertificatePins({ max: 2 });
    const fp = 'abc-_'.repeat(8) + 'xyz'; // 43 base64url characters
    assert.equal(pins.pin('203.0.113.7', fp), true);
    assert.equal(pins.pin('203.0.113.7', 'short'), false, 'a malformed fingerprint is not stored');
    assert.equal(pins.pin('bad host!', fp), false);
    const expected = electronFingerprint(fp);
    assert.match(expected, /^sha256\/[A-Za-z0-9+/]{43}=$/);
    assert.equal(pins.verify({ hostname: '203.0.113.7', certificate: { fingerprint: expected } }), 0);
    assert.equal(pins.verify({ hostname: '203.0.113.7', certificate: { fingerprint: 'sha256/other=' } }), -3);
    assert.equal(pins.verify({ hostname: 'example.org', certificate: { fingerprint: expected } }), -3,
        'a pin for one address is no exception for another');
    pins.pin('a.example', fp);
    pins.pin('b.example', fp);
    assert.equal(pins.size, 2, 'bounded');
});
