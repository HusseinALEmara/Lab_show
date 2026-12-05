// The answer to someone refused a moment ago who asks again too soon ("ask me first"):
// how many seconds are left before a new request is accepted.
const { safeCallback } = require('../../messages/socket-helpers');
const { MESSAGES } = require('../../messages/errors');

function tooSoon(callback, waitMs) {
    const seconds = Math.ceil(waitMs / 1000);
    safeCallback(callback, {
        ok: false,
        error: 'join-retry-later',
        retryAfter: seconds,
        message: MESSAGES['join-retry-later'].replace('{s}', String(seconds))
    });
}

module.exports = { tooSoon };
