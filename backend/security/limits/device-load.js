// How busy this device is. A broadcast with no fixed viewer limit is bounded by what the
// broadcasting device can carry: once its processor stays at the limit (85% by default,
// LABSHOW_LOAD_LIMIT in .env), or its available memory falls under 400 MB, new people are
// refused with a clear message instead of slowing down everyone already watching.
// Memory is judged by what is still available, not by the share in use: Windows laptops
// commonly run at 80-90% in use with over a gigabyte still available (85.7% in use and
// 1.1 GB available measured on the founder's 8 GB laptop, 2026-12-02), and a share limit
// refused every viewer there while one more viewer needs only a few megabytes.
const os = require('node:os');

const DEFAULT_LIMIT_PERCENT = 85;
const MIN_FREE_BYTES = 400 * 1024 * 1024;
const SAMPLE_MS = 2000;
// The average of the last three samples (about six seconds): one short spike does not
// refuse anybody, a lasting load does.
const WINDOW = 3;

function cpuTimes() {
    let idle = 0;
    let total = 0;
    for (const cpu of os.cpus()) {
        for (const value of Object.values(cpu.times)) total += value;
        idle += cpu.times.idle;
    }
    return { idle, total };
}

function memoryShare() {
    const total = os.totalmem();
    return total > 0 ? 1 - os.freemem() / total : 0;
}

// Physical memory still available (on Windows this includes the reusable standby cache).
function freeMemory() {
    return os.freemem();
}

function limitFromEnv(value) {
    const percent = Number(value);
    return Number.isFinite(percent) && percent >= 50 && percent <= 100 ? percent : DEFAULT_LIMIT_PERCENT;
}

// readCpu / readMemory are replaceable for tests. Returns { start, stop, sample, isOverloaded, snapshot }.
function createDeviceLoad({
    limitPercent = limitFromEnv(process.env.LABSHOW_LOAD_LIMIT),
    readCpu = cpuTimes,
    readMemory = memoryShare,
    readFreeMemory = freeMemory,
    minFreeBytes = MIN_FREE_BYTES,
    sampleMs = SAMPLE_MS
} = {}) {
    const limit = limitPercent / 100;
    const cpuSamples = [];
    const memorySamples = [];
    const freeSamples = [];
    let last = null;
    let timer = null;

    function sample() {
        const now = readCpu();
        if (last && now.total > last.total) {
            const busy = 1 - (now.idle - last.idle) / (now.total - last.total);
            cpuSamples.push(Math.min(1, Math.max(0, busy)));
            if (cpuSamples.length > WINDOW) cpuSamples.shift();
        }
        last = now;
        memorySamples.push(readMemory());
        if (memorySamples.length > WINDOW) memorySamples.shift();
        freeSamples.push(readFreeMemory());
        if (freeSamples.length > WINDOW) freeSamples.shift();
    }

    const average = (list) => (list.length ? list.reduce((sum, value) => sum + value, 0) / list.length : 0);

    // memory: the share in use (for information); freeBytes: what is still available.
    function snapshot() {
        return {
            cpu: average(cpuSamples),
            memory: average(memorySamples),
            freeBytes: freeSamples.length ? average(freeSamples) : Infinity,
            limit,
            minFreeBytes
        };
    }

    function isOverloaded() {
        const { cpu, freeBytes } = snapshot();
        return cpu >= limit || freeBytes < minFreeBytes;
    }

    return {
        start() {
            if (timer) return;
            sample();
            timer = setInterval(sample, sampleMs);
            timer.unref?.();
        },
        stop() {
            if (timer) clearInterval(timer);
            timer = null;
        },
        sample,
        snapshot,
        isOverloaded
    };
}

module.exports = { createDeviceLoad, DEFAULT_LIMIT_PERCENT, MIN_FREE_BYTES, limitFromEnv };
