// Rate limit for the local-network discovery port (UDP 41234). A device on the network could
// otherwise ask "is code X here?" for every possible code in seconds (10,000 guesses took
// 1.1 s in the review of 2026-12-01) and learn the code that joiners type. With 20 questions
// per 10 seconds per address, the 1,000,000 six-digit codes take about six days.
const DEFAULTS = { maxPerWindow: 20, windowMs: 10_000, maxEntries: 4096 };

function createUdpLimiter(options = {}) {
    const { maxPerWindow, windowMs, maxEntries } = { ...DEFAULTS, ...options };
    const now = typeof options.now === 'function' ? options.now : Date.now;
    const seen = new Map(); // address -> { start, count }

    return {
        allow(address) {
            const current = now();
            let entry = seen.get(address);
            if (!entry || current - entry.start >= windowMs) {
                if (!entry && seen.size >= maxEntries) {
                    for (const [key, value] of seen) if (current - value.start >= windowMs) seen.delete(key);
                    if (seen.size >= maxEntries) return false; // flooded from many addresses: answer nobody new
                }
                entry = { start: current, count: 0 };
                seen.set(address, entry);
            }
            entry.count += 1;
            return entry.count <= maxPerWindow;
        },
        get size() { return seen.size; }
    };
}

module.exports = { createUdpLimiter, DEFAULTS };
