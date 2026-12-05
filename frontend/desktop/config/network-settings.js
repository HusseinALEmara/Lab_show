// Network settings read from .env: the STUN servers, an institution's own TURN server, and
// where the cloudflared program is.
const path = require('node:path');
const fs = require('node:fs');
const { APP_ROOT } = require('./data-folder');

// Public STUN servers only tell each device its own internet address so two can connect
// directly; the picture never passes through them. LABSHOW_STUN_URLS (comma-separated)
// replaces them, for example on a private network.
const STUN_URLS = String(process.env.LABSHOW_STUN_URLS ||
    'stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302')
    .split(',').map((url) => url.trim()).filter(Boolean);

// An institution's own TURN server (for example on port 443 over TLS), handed to viewers of
// this device's global broadcasts in addition to this device's own relay.
const INSTITUTION_TURN = process.env.LABSHOW_TURN_URLS ? [{
    urls: process.env.LABSHOW_TURN_URLS.split(',').map((url) => url.trim()).filter(Boolean),
    username: process.env.LABSHOW_TURN_USERNAME || '',
    credential: process.env.LABSHOW_TURN_CREDENTIAL || ''
}] : [];

// cloudflared ships next to the app (the installer puts it in resources/; a developer
// copy lives in installer/bundled/), or its path is given in .env.
function cloudflaredPath() {
    const exe = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
    const candidates = [
        process.env.LABSHOW_CLOUDFLARED,
        process.resourcesPath ? path.join(process.resourcesPath, exe) : null,
        path.join(APP_ROOT, 'frontend', 'installer', 'bundled', exe)
    ].filter(Boolean);
    return candidates.find((file) => { try { return fs.statSync(file).isFile(); } catch { return false; } }) || exe;
}

// The links directory every global link is listed in: the public one, or an institution's
// own (LABSHOW_DIRECTORY_URL in .env). The public address is set once it is deployed
// (backend/directory/wrangler.toml); until then only the institution's directory is used.
const PUBLIC_DIRECTORY_URL = '';
const DIRECTORY_URL = String(process.env.LABSHOW_DIRECTORY_URL || PUBLIC_DIRECTORY_URL).trim();

module.exports = { STUN_URLS, INSTITUTION_TURN, cloudflaredPath, DIRECTORY_URL };
