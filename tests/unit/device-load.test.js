// The device-load guard: a lasting load at or over the limit refuses new people; a single
// short spike does not; the limit comes from .env only within a sane range.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createDeviceLoad, limitFromEnv, DEFAULT_LIMIT_PERCENT } = require('../../backend/security/device-load');

// A fake processor whose busy share per sample is given in order.
function fakeCpu(busyShares) {
    let idle = 0;
    let total = 0;
    let index = 0;
    return () => {
        const busy = busyShares[Math.min(index, busyShares.length - 1)];
        index += 1;
        total += 1000;
        idle += Math.round(1000 * (1 - busy));
        return { idle, total };
    };
}

test('the limit is 85% unless .env sets a value between 50 and 100', () => {
    assert.equal(DEFAULT_LIMIT_PERCENT, 85);
    assert.equal(limitFromEnv(undefined), 85);
    assert.equal(limitFromEnv('90'), 90);
    assert.equal(limitFromEnv('20'), 85, 'a limit that would refuse almost everyone is ignored');
    assert.equal(limitFromEnv('abc'), 85);
});

test('a lasting processor load at the limit refuses; one short spike does not', () => {
    const load = createDeviceLoad({ readCpu: fakeCpu([0, 0.2, 0.2, 0.99]), readMemory: () => 0.5 });
    load.sample(); // first reading: no share yet
    load.sample();
    load.sample();
    load.sample(); // samples 0.2, 0.2, 0.99: the average stays under 85%
    assert.equal(load.isOverloaded(), false);

    const busy = createDeviceLoad({ readCpu: fakeCpu([0, 0.9, 0.9, 0.9]), readMemory: () => 0.5 });
    for (let i = 0; i < 4; i += 1) busy.sample();
    assert.equal(busy.isOverloaded(), true);
    assert.ok(busy.snapshot().cpu >= 0.85);
});

test('memory at the limit refuses too', () => {
    const load = createDeviceLoad({ readCpu: fakeCpu([0, 0.1]), readMemory: () => 0.86 });
    load.sample();
    load.sample();
    assert.equal(load.isOverloaded(), true);
    const lower = createDeviceLoad({ limitPercent: 90, readCpu: fakeCpu([0, 0.1]), readMemory: () => 0.86 });
    lower.sample();
    lower.sample();
    assert.equal(lower.isOverloaded(), false, 'an institution may raise the limit in .env');
});

test('start and stop sample on a timer that never keeps the process alive', () => {
    const load = createDeviceLoad({ sampleMs: 10 });
    load.start();
    load.start(); // a second start is harmless
    load.stop();
    assert.ok(Number.isFinite(load.snapshot().memory));
});
