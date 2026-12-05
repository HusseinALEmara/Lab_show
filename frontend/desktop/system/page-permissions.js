// What the app's pages may ask the system for. Electron grants every permission by default;
// here only what the pages really use is allowed, and only for the app's own pages: the
// microphone (never the camera), screen capture (which also needs a click, see
// capture-consent.js), copying a link to the clipboard and full screen. Everything else
// (camera, location, notifications, MIDI, USB ...) is refused (security review, 2026-12-05).
const ALLOWED = new Set(['media', 'display-capture', 'clipboard-sanitized-write', 'fullscreen']);

function isAppPage(url) {
    return typeof url === 'string' && url.startsWith('file://');
}

// details.mediaTypes lists 'audio' and/or 'video' for a media request.
function allows(permission, details = {}) {
    if (!ALLOWED.has(permission)) return false;
    if (!isAppPage(details.requestingUrl || details.securityOrigin || '')) return false;
    if (permission === 'media' && Array.isArray(details.mediaTypes) && details.mediaTypes.includes('video')) return false;
    return true;
}

function installPagePermissions(session) {
    session.setPermissionRequestHandler((contents, permission, callback, details) => {
        callback(allows(permission, { ...details, requestingUrl: details.requestingUrl || contents.getURL() }));
    });
    session.setPermissionCheckHandler((contents, permission, origin, details) => (
        allows(permission, { ...details, requestingUrl: (details && details.requestingUrl) || origin })
    ));
}

module.exports = { installPagePermissions, allows };
