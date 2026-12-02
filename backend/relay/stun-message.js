// The STUN/TURN message format (RFC 5389, RFC 5766): building and reading messages,
// the XOR-mapped addresses, and the long-term credential check (MESSAGE-INTEGRITY).
const crypto = require('node:crypto');

const MAGIC = 0x2112a442;
const METHOD = { BINDING: 0x001, ALLOCATE: 0x003, REFRESH: 0x004, SEND: 0x006, DATA: 0x007, CREATE_PERMISSION: 0x008, CHANNEL_BIND: 0x009 };
const CLASS = { REQUEST: 0x000, INDICATION: 0x010, SUCCESS: 0x100, ERROR: 0x110 };
const ATTR = {
    MAPPED_ADDRESS: 0x0001, USERNAME: 0x0006, MESSAGE_INTEGRITY: 0x0008, ERROR_CODE: 0x0009,
    CHANNEL_NUMBER: 0x000c, LIFETIME: 0x000d, XOR_PEER_ADDRESS: 0x0012, DATA: 0x0013, REALM: 0x0014,
    NONCE: 0x0015, XOR_RELAYED_ADDRESS: 0x0016, REQUESTED_TRANSPORT: 0x0019, XOR_MAPPED_ADDRESS: 0x0020,
    SOFTWARE: 0x8022, FINGERPRINT: 0x8028
};
const DEFAULT_LIFETIME = 600;
const MAX_LIFETIME = 3600;
const PERMISSION_LIFETIME = 300;
const CHANNEL_LIFETIME = 600;
const MAX_ALLOCATIONS = 100;
const MAX_PEERS_PER_REQUEST = 8;
const MAX_PERMISSIONS = 16;

function messageType(method, cls) {
    // Method bits are interleaved with the two class bits (RFC 5389 section 6).
    return ((method & 0x0f80) << 2) | ((method & 0x0070) << 1) | (method & 0x000f) | cls;
}

function parseType(type) {
    const method = ((type & 0x3e00) >> 2) | ((type & 0x00e0) >> 1) | (type & 0x000f);
    return { method, cls: type & 0x0110 };
}

function parseMessage(buffer) {
    if (buffer.length < 20 || (buffer[0] & 0xc0) !== 0 || buffer.readUInt32BE(4) !== MAGIC) return null;
    const length = buffer.readUInt16BE(2);
    if (length + 20 > buffer.length || length % 4 !== 0) return null;
    const { method, cls } = parseType(buffer.readUInt16BE(0));
    const attrs = new Map();
    let integrityOffset = -1;
    let offset = 20;
    while (offset + 4 <= 20 + length) {
        const type = buffer.readUInt16BE(offset);
        const size = buffer.readUInt16BE(offset + 2);
        if (offset + 4 + size > 20 + length) return null;
        if (type === ATTR.MESSAGE_INTEGRITY) integrityOffset = offset;
        if (!attrs.has(type)) attrs.set(type, buffer.subarray(offset + 4, offset + 4 + size));
        if (type === ATTR.XOR_PEER_ADDRESS) {
            const list = attrs.get('peers') || [];
            list.push(buffer.subarray(offset + 4, offset + 4 + size));
            attrs.set('peers', list);
        }
        offset += 4 + size + ((4 - (size % 4)) % 4);
    }
    return { method, cls, transactionId: buffer.subarray(8, 20), attrs, integrityOffset, raw: buffer.subarray(0, 20 + length) };
}

function xorAddress(value, transactionId) {
    if (!value || value.length < 8 || value[1] !== 0x01) return null; // IPv4 only
    const port = value.readUInt16BE(2) ^ (MAGIC >>> 16);
    const ip = (value.readUInt32BE(4) ^ MAGIC) >>> 0;
    return { address: [ip >>> 24, (ip >>> 16) & 255, (ip >>> 8) & 255, ip & 255].join('.'), port };
}

function encodeXorAddress(address, port) {
    const buffer = Buffer.alloc(8);
    buffer[1] = 0x01;
    buffer.writeUInt16BE(port ^ (MAGIC >>> 16), 2);
    const parts = address.split('.').map(Number);
    const ip = ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
    buffer.writeUInt32BE((ip ^ MAGIC) >>> 0, 4);
    return buffer;
}

function attribute(type, value) {
    const padding = (4 - (value.length % 4)) % 4;
    const header = Buffer.alloc(4);
    header.writeUInt16BE(type, 0);
    header.writeUInt16BE(value.length, 2);
    return Buffer.concat([header, value, Buffer.alloc(padding)]);
}

// Builds a message; with `key`, appends MESSAGE-INTEGRITY over everything before it.
function buildMessage(method, cls, transactionId, attributes, key = null) {
    let body = Buffer.concat(attributes.map(([type, value]) => attribute(type, value)));
    const header = Buffer.alloc(20);
    header.writeUInt16BE(messageType(method, cls), 0);
    header.writeUInt32BE(MAGIC, 4);
    transactionId.copy(header, 8);
    if (key) {
        header.writeUInt16BE(body.length + 24, 2);
        const hmac = crypto.createHmac('sha1', key).update(Buffer.concat([header, body])).digest();
        body = Buffer.concat([body, attribute(ATTR.MESSAGE_INTEGRITY, hmac)]);
    }
    header.writeUInt16BE(body.length, 2);
    return Buffer.concat([header, body]);
}

function longTermKey(username, realm, password) {
    return crypto.createHash('md5').update(`${username}:${realm}:${password}`).digest();
}

function integrityValid(message, key) {
    if (message.integrityOffset < 0) return false;
    const copy = Buffer.from(message.raw.subarray(0, message.integrityOffset));
    copy.writeUInt16BE(message.integrityOffset - 20 + 24, 2);
    const expected = crypto.createHmac('sha1', key).update(copy).digest();
    const given = message.raw.subarray(message.integrityOffset + 4, message.integrityOffset + 24);
    return given.length === 20 && crypto.timingSafeEqual(expected, given);
}

module.exports = {
    MAGIC, METHOD, CLASS, ATTR, messageType, parseType, parseMessage, xorAddress, encodeXorAddress,
    attribute, buildMessage, longTermKey, integrityValid
};
