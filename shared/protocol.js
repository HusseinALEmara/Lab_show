// The version of the messages devices exchange: two devices must speak the same one.
const PROTOCOL_VERSION = 5;
const MIN_SUPPORTED_VERSION = 2;
// Since version 5 a member who shares its screen serves it from its own device (student:feed);
// an older member could join a session but its screen would never arrive, so it is refused.
const MIN_SESSION_VERSION = 5;

function isCompatible(clientVersion, sessionVersion) {
    if (!clientVersion || !sessionVersion) return true; // older clients without version field
    return Number(clientVersion) >= MIN_SUPPORTED_VERSION &&
        Number(sessionVersion) >= MIN_SUPPORTED_VERSION;
}

// Joining a session (several screens to one): a stated version must be 5 or newer.
function isSessionCompatible(clientVersion) {
    return !clientVersion || Number(clientVersion) >= MIN_SESSION_VERSION;
}

const protocolApi = { PROTOCOL_VERSION, MIN_SUPPORTED_VERSION, MIN_SESSION_VERSION, isCompatible, isSessionCompatible };

if (typeof module !== 'undefined' && module.exports) module.exports = protocolApi;
else if (typeof window !== 'undefined') window.LabShowProtocol = protocolApi;
