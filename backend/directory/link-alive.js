// Before a global link is shown, its own device is asked whether the link still runs
// (GET /live?t=<token>, answered by backend/server/web/http-app.js). A link whose device is
// off, or that was stopped or deleted, is left out, even while a relay still holds it.
// Answers are kept for a minute; each question waits at most a few seconds.
const http = require('node:http');
const https = require('node:https');
const { parseLink, connectTargets } = require('../shared/links');

const CACHE_MS = 60_000;
const MAX_ASKED = 40;
const cache = new Map(); // link -> { live, at }

function askLive(base, token, timeoutMs) {
    return new Promise((resolve) => {
        let url;
        try { url = new URL(`/live?t=${encodeURIComponent(token)}`, base); } catch { return resolve(false); }
        const client = url.protocol === 'https:' ? https : http;
        // Only a yes / no about a public token is read, so a pinned self-signed certificate
        // is accepted here (joining checks the pin itself).
        const request = client.get(url, { rejectUnauthorized: false, timeout: timeoutMs }, (response) => {
            let body = '';
            response.setEncoding('utf8');
            response.on('data', (chunk) => {
                body += chunk;
                if (body.length > 1024) request.destroy();
            });
            response.on('end', () => {
                try { resolve(response.statusCode === 200 && JSON.parse(body).live === true); } catch { resolve(false); }
            });
        });
        request.on('timeout', () => request.destroy());
        request.on('error', () => resolve(false));
    });
}

async function isLinkLive(link, { timeoutMs = 4000, now = Date.now() } = {}) {
    const known = cache.get(link);
    if (known && now - known.at < CACHE_MS) return known.live;
    const parsed = parseLink(link);
    let live = false;
    if (parsed) {
        const answers = await Promise.all(connectTargets(parsed).map((base) => askLive(base, parsed.token, timeoutMs)));
        live = answers.some(Boolean);
    }
    cache.set(link, { live, at: Date.now() });
    if (cache.size > 2000) cache.delete(cache.keys().next().value);
    return live;
}

// The entries (newest first) whose links answer that they run.
async function liveOnly(entries, options = {}) {
    const asked = (Array.isArray(entries) ? entries : []).slice(0, MAX_ASKED);
    const live = await Promise.all(asked.map((entry) => isLinkLive(entry && entry.link, options).catch(() => false)));
    return asked.filter((entry, index) => live[index]);
}

module.exports = { liveOnly, isLinkLive };
