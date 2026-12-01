// Brute-force protection for the join handlers. Counts failed attempts per client
// address inside a sliding window; after `maxFailures` the client is locked for
// `lockMs`. A success clears the failures but never lifts an active lock.
//
// Pure and clock-injectable so it can be tested without sockets or timers.
const DEFAULTS = {
    // 15, not fewer: a whole class can sit behind one school router and share one public
    // address, and a few typos each must not lock the room. 15 wrong guesses per 10 minutes
    // is still far too slow to guess a 6+ character password or a 12-character code.
    maxFailures: 15,         // failures allowed inside the window
    windowMs: 5 * 60_000,    // how long a failure counts
    lockMs: 5 * 60_000,      // how long a locked client waits
    maxEntries: 5000         // hard cap on tracked addresses (memory bound)
};

function createAttemptLimiter(options = {}) {
    const { maxFailures, windowMs, lockMs, maxEntries } = { ...DEFAULTS, ...options };
    const now = typeof options.now === 'function' ? options.now : Date.now;
    const entries = new Map(); // key -> { failures: number[], lockedUntil: number }

    function prune(current) {
        for (const [key, entry] of entries) {
            const idle = entry.failures.every((t) => current - t >= windowMs);
            if (idle && entry.lockedUntil <= current) entries.delete(key);
        }
        // Still too many (an attacker rotating addresses): drop the oldest first.
        while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
    }

    function entryFor(key, current) {
        let entry = entries.get(key);
        if (!entry) {
            entry = { failures: [], lockedUntil: 0 };
            entries.set(key, entry);
        }
        entry.failures = entry.failures.filter((t) => current - t < windowMs);
        return entry;
    }

    return {
        isLocked(key) {
            const entry = entries.get(key);
            return Boolean(entry && entry.lockedUntil > now());
        },
        retryAfterMs(key) {
            const entry = entries.get(key);
            return entry ? Math.max(0, entry.lockedUntil - now()) : 0;
        },
        // Records one failed attempt; returns true when this failure locked the client.
        fail(key) {
            const current = now();
            if (entries.size >= maxEntries) prune(current);
            const entry = entryFor(key, current);
            // Make room for this entry too, so the cap is a real ceiling.
            while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
            entry.failures.push(current);
            if (entry.failures.length >= maxFailures && entry.lockedUntil <= current) {
                entry.lockedUntil = current + lockMs;
                entry.failures = [];
                return true;
            }
            return false;
        },
        reset(key) {
            const entry = entries.get(key);
            if (!entry) return;
            if (entry.lockedUntil > now()) return; // a lock is not undone by a later success
            entries.delete(key);
        },
        get size() { return entries.size; }
    };
}

module.exports = { createAttemptLimiter, DEFAULTS };
