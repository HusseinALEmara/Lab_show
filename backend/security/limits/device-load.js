// How busy this device is. A broadcast has no fixed viewer limit: it is bounded by what the
// broadcasting device can carry. Founder's order (2026-12-06): each join request is judged
// by a fresh measurement, the average of the next five seconds, before it is let in (or
// before the owner is asked). Once the processor or the memory in use reaches the limit
// (96% by default, LABSHOW_LOAD_LIMIT in .env), that person is refused with a clear message
// instead of slowing down everyone already watching.
// Memory in use is the share not available: on Windows os.freemem() counts the reusable
// standby cache as available (85.7% in use with 1.1 GB available was measured on the
// founder's 8 GB laptop, far from the limit).
const os = require('node:os');

const DEFAULT_LIMIT_PERCENT = 96;
const MEASURE_MS = 5000;
// Memory is read this many times across the measurement, and averaged.
const MEMORY_READINGS = 6;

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

function limitFromEnv(value) {
    const percent = Number(value);
    return Number.isFinite(percent) && percent >= 50 && percent <= 100 ? percent : DEFAULT_LIMIT_PERCENT;
}

const pause = (ms) => new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
});

// readCpu / readMemory / wait are replaceable for tests. Returns { measure, isOverloaded, last }.
function createDeviceLoad({
    limitPercent = limitFromEnv(process.env.LABSHOW_LOAD_LIMIT),
    readCpu = cpuTimes,
    readMemory = memoryShare,
    measureMs = MEASURE_MS,
    wait = pause
} = {}) {
    const limit = limitPercent / 100;
    // Requests arriving together share the measurement already running: one five-second
    // reading answers them all, and a crowd cannot start a crowd of timers.
    let running = null;
    let last = null;

    async function takeMeasurement() {
        const start = readCpu();
        const memory = [readMemory()];
        const step = measureMs / (MEMORY_READINGS - 1);
        for (let i = 1; i < MEMORY_READINGS; i += 1) {
            await wait(step);
            memory.push(readMemory());
        }
        const end = readCpu();
        const spent = end.total - start.total;
        const cpu = spent > 0 ? Math.min(1, Math.max(0, 1 - (end.idle - start.idle) / spent)) : 0;
        const mem = memory.reduce((sum, value) => sum + value, 0) / memory.length;
        last = { cpu, memory: mem, limit, overloaded: cpu >= limit || mem >= limit, at: Date.now() };
        return last;
    }

    // The average load over the next five seconds: { cpu, memory, limit, overloaded }.
    function measure() {
        if (!running) running = takeMeasurement().finally(() => { running = null; });
        return running;
    }

    return {
        measure,
        isOverloaded: async () => (await measure()).overloaded,
        last: () => last
    };
}

module.exports = { createDeviceLoad, DEFAULT_LIMIT_PERCENT, MEASURE_MS, limitFromEnv };
