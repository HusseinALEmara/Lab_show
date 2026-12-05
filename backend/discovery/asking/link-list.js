// The links made on this local network, for the join page: one UDP broadcast "which links
// do you have?", answered by every Lab show device with its own LOCAL link (never a global
// one, never a member's private broadcast). A link alone does not let anyone in: the code
// is still told by voice and typed by each person.
const dgram = require('node:dgram');
const os = require('node:os');
const { UDP_DISCOVERY_PORT } = require('./lan-probe');
const { parseLink } = require('../../shared/links');

const LIST_QUESTION = 'LAB_SHOW_LIST';
const LIST_ANSWER = 'LAB_SHOW_LINKS:';
const MAX_ANSWER_BYTES = 1200;

// What this device answers: its local session link, if it has one.
function localLinkAnswer(session, deviceName = os.hostname()) {
    if (!session || session.networkMode !== 'local' || !session.globalUrl) return null;
    if (session.expiresAt && Date.now() >= session.expiresAt) return null;
    // A stopped broadcast's link takes nobody new: it is no longer told.
    if (session.closingUntil) return null;
    const entry = {
        kind: session.broadcastMode === 'single' ? 'room' : 'send',
        title: String(session.title || '').slice(0, 80),
        device: String(deviceName || '').slice(0, 64),
        link: session.globalUrl
    };
    const text = `${LIST_ANSWER}${JSON.stringify(entry)}`;
    return Buffer.byteLength(text) <= MAX_ANSWER_BYTES ? text : null;
}

// Only well-formed local links are shown; each answer's address must be the address the
// link points to, so one device cannot advertise another device's link.
function readAnswer(text, fromAddress) {
    if (!text.startsWith(LIST_ANSWER) || text.length > MAX_ANSWER_BYTES) return null;
    let entry;
    try { entry = JSON.parse(text.slice(LIST_ANSWER.length)); } catch { return null; }
    if (!entry || typeof entry.link !== 'string') return null;
    const parsed = parseLink(entry.link);
    if (!parsed || parsed.mode !== 'local' || parsed.host !== fromAddress) return null;
    return {
        kind: parsed.kind === 'room' ? 'room' : 'send',
        title: typeof entry.title === 'string' ? entry.title.slice(0, 80) : '',
        device: typeof entry.device === 'string' ? entry.device.slice(0, 64) : '',
        address: fromAddress,
        link: entry.link
    };
}

function broadcastAddresses() {
    const addresses = ['255.255.255.255'];
    for (const interfaces of Object.values(os.networkInterfaces())) {
        for (const iface of interfaces || []) {
            if (iface.family !== 'IPv4' || iface.internal || !iface.netmask) continue;
            const ip = iface.address.split('.').map(Number);
            const mask = iface.netmask.split('.').map(Number);
            addresses.push(ip.map((part, i) => (part | (~mask[i] & 255))).join('.'));
        }
    }
    return addresses;
}

// Resolves with every link heard within the wait: [{ kind, title, device, address, link }].
function listLinksOnLan({ timeoutMs = 900, port = UDP_DISCOVERY_PORT, targets = null } = {}) {
    return new Promise((resolve) => {
        const socket = dgram.createSocket('udp4');
        const found = new Map();
        const finish = () => {
            try { socket.close(); } catch { /* already closed */ }
            resolve(Array.from(found.values()));
        };
        const timer = setTimeout(finish, timeoutMs);
        socket.on('message', (msg, rinfo) => {
            const entry = readAnswer(msg.toString(), rinfo.address);
            if (entry && !found.has(entry.link) && found.size < 50) found.set(entry.link, entry);
        });
        socket.on('error', () => { clearTimeout(timer); finish(); });
        socket.bind(() => {
            socket.setBroadcast(true);
            for (const address of targets || broadcastAddresses()) {
                socket.send(Buffer.from(LIST_QUESTION), port, address, () => {});
            }
        });
    });
}

module.exports = { listLinksOnLan, localLinkAnswer, readAnswer, LIST_QUESTION, LIST_ANSWER };
