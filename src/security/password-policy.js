// Session / broadcast password rules, enforced where the password is created
// (the server), so a modified client cannot choose a weak one.
// An empty password is allowed: it means "no password".
const MIN_LENGTH = 6;
const MAX_LENGTH = 32;
const ALLOWED = /^[A-Za-z0-9_-]+$/;
const TRIVIAL = new Set([
    '123456', '1234567', '12345678', '123456789', '0123456', '654321', 'password', 'passw0rd',
    'qwerty', 'qwerty123', 'abc123', 'abcdef', 'abcd1234', 'iloveyou', 'letmein', '111111', '000000'
]);

// Returns { ok: true } or { ok: false, error: 'weak-password' }. One error key for every
// rule: the translated message lists the rules, and 'bad-password' stays reserved for
// "the password you typed to JOIN is wrong".
function validatePassword(password) {
    if (password === undefined || password === null || password === '') return { ok: true };
    if (typeof password !== 'string') return { ok: false, error: 'weak-password' };
    if (password.length < MIN_LENGTH || password.length > MAX_LENGTH || !ALLOWED.test(password)) {
        return { ok: false, error: 'weak-password' };
    }
    if (TRIVIAL.has(password.toLowerCase()) || new Set(password).size === 1) {
        return { ok: false, error: 'weak-password' };
    }
    return { ok: true };
}

module.exports = { validatePassword, MIN_LENGTH, MAX_LENGTH };
