// A faster free tunnel: Cloudflare sometimes takes about a minute before it routes a new
// quick-tunnel name (measured on 2026-12-02: 15 s in most runs, 60-75 s in some). When the
// first tunnel is not ready after 20 s, a second one with a fresh name starts beside it;
// whichever is ready first is used and the other is stopped at once. An institution's
// named tunnel (its own domain) is never raced.
const { createTunnel } = require('./tunnel');

function createTunnelRace(options, { raceAfterMs = 20000, create = createTunnel } = {}) {
    if (options.token && options.publicUrl) return create(options);
    let tunnels = [];
    let winner = null;
    let starting = null;
    let generation = 0;

    function stopAll(except = null) {
        for (const tunnel of tunnels) if (tunnel !== except) tunnel.stop();
        tunnels = except ? [except] : [];
    }

    function start() {
        if (winner && winner.url) return Promise.resolve(winner.url);
        if (starting) return starting;
        const mine = ++generation;
        starting = new Promise((resolve, reject) => {
            let settled = false;
            let pending = 0;
            let lastError = null;
            let raced = false;
            const finish = (error, url, tunnel) => {
                settled = true;
                clearTimeout(timer);
                if (error) return reject(error);
                winner = tunnel;
                stopAll(tunnel);
                resolve(url);
            };
            const run = () => {
                const tunnel = create(options);
                tunnels.push(tunnel);
                pending += 1;
                tunnel.start().then((url) => {
                    pending -= 1;
                    // Stopped meanwhile, or the other one won: this one is not needed.
                    if (settled || mine !== generation) return tunnel.stop();
                    finish(null, url, tunnel);
                }, (error) => {
                    pending -= 1;
                    lastError = error;
                    if (settled) return;
                    if (mine !== generation) return finish(error);
                    // A refusal from Cloudflare applies to every new tunnel: none is raced.
                    if (error && error.code === 'tunnel-rate-limited') {
                        stopAll();
                        return finish(error);
                    }
                    if (!raced) return race();
                    if (pending === 0) finish(lastError);
                });
            };
            const race = () => {
                if (raced || settled || mine !== generation) return;
                raced = true;
                run();
            };
            const timer = setTimeout(race, raceAfterMs);
            run();
        }).finally(() => { if (mine === generation) starting = null; });
        return starting;
    }

    function stop() {
        generation += 1;
        winner = null;
        starting = null;
        stopAll();
    }

    return {
        start,
        stop,
        get url() { return winner ? winner.url : null; },
        get named() { return false; },
        get stopping() { return !winner && !starting; }
    };
}

module.exports = { createTunnelRace };
