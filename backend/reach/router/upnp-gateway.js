// Finding the home router on the LAN (SSDP) and talking to it (SOAP over HTTP): the
// low-level half of the UPnP client. Answers are trusted only from a router on the same
// network whose description points back to itself.
const dgram = require('node:dgram');
const http = require('node:http');
const os = require('node:os');
const { ipv4ToNumber, getPrimaryIPv4, refreshPrimaryIPv4 } = require('../../common/net-utils');

// A minimal UPnP Internet Gateway Device client (UPnP IGD v1/v2, the interface home
// routers expose for "automatic port forwarding"): find the router with SSDP, ask it
// for the public address, and map one TCP port to this computer. This is what makes a
// global link reachable from the internet while this device stays the server of its
// own broadcast.
const SSDP_ADDRESS = '239.255.255.250';
const SSDP_PORT = 1900;
const SEARCH_TARGETS = [
    'urn:schemas-upnp-org:device:InternetGatewayDevice:1',
    'urn:schemas-upnp-org:device:InternetGatewayDevice:2',
    'urn:schemas-upnp-org:service:WANIPConnection:1',
    'urn:schemas-upnp-org:service:WANIPConnection:2',
    'urn:schemas-upnp-org:service:WANPPPConnection:1'
];
const SERVICE_PATTERN = /urn:schemas-upnp-org:service:WAN(?:IP|PPP)Connection:\d/;
const LEASE_SECONDS = 7200;

// Addresses that are not reachable from the internet: private ranges, carrier-grade
// NAT (100.64.0.0/10, the address many mobile and fibre providers give routers),
// loopback, link-local.
function isNonPublicIPv4(address) {
    const n = ipv4ToNumber(address);
    if (n === null) return true;
    const inRange = (base, bits) => (n >>> (32 - bits)) === (ipv4ToNumber(base) >>> (32 - bits));
    return inRange('10.0.0.0', 8) || inRange('172.16.0.0', 12) || inRange('192.168.0.0', 16) ||
        inRange('100.64.0.0', 10) || inRange('127.0.0.0', 8) || inRange('169.254.0.0', 16) ||
        inRange('0.0.0.0', 8);
}

function xmlValue(xml, tag) {
    const match = new RegExp(`<(?:[A-Za-z0-9]+:)?${tag}>([^<]*)</(?:[A-Za-z0-9]+:)?${tag}>`).exec(xml);
    return match ? match[1].trim() : null;
}

function escapeXml(value) {
    return String(value).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
}

function httpRequest(url, { method = 'GET', headers = {}, body = null, timeoutMs = 3000 } = {}) {
    return new Promise((resolve, reject) => {
        const request = http.request(url, { method, headers, timeout: timeoutMs }, (response) => {
            let data = '';
            response.setEncoding('utf8');
            response.on('data', (chunk) => {
                data += chunk;
                if (data.length > 512 * 1024) request.destroy(new Error('response too large'));
            });
            response.on('end', () => resolve({ status: response.statusCode, body: data }));
        });
        request.on('timeout', () => request.destroy(new Error('timeout')));
        request.on('error', reject);
        if (body) request.write(body);
        request.end();
    });
}

// Accept an SSDP answer only from a router on the local network, and only when its
// description URL points back to that same device. Without this, any LAN host can
// make the app POST SOAP to an arbitrary internal address (SSRF).
function trustedGatewayLocation(location, sender, allowLoopback = false) {
    let url;
    try { url = new URL(String(location)); } catch { return null; }
    if (url.protocol !== 'http:' || url.username || url.password) return null;
    if (!url.hostname || url.hostname !== sender) return null;
    if (!allowLoopback && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')) return null;
    if (isNonPublicIPv4(url.hostname) === false) return null;
    return url.toString();
}

function sameGatewayHost(controlUrl, gateway) {
    try {
        const url = new URL(controlUrl);
        return url.protocol === 'http:' && url.hostname === gateway.host;
    } catch { return false; }
}

// Picks this computer's address on the same subnet as the router.
function localAddressFor(gatewayHost) {
    const gateway = ipv4ToNumber(gatewayHost);
    let fallback = null;
    for (const interfaces of Object.values(os.networkInterfaces())) {
        for (const iface of interfaces || []) {
            if (iface.family !== 'IPv4' || iface.internal) continue;
            fallback = fallback || iface.address;
            const local = ipv4ToNumber(iface.address);
            const mask = ipv4ToNumber(iface.netmask);
            if (gateway !== null && local !== null && mask !== null && (gateway & mask) === (local & mask)) {
                return iface.address;
            }
        }
    }
    return fallback;
}

function searchGateway({ ssdpAddress, ssdpPort, timeoutMs }) {
    return new Promise((resolve) => {
        const socket = dgram.createSocket('udp4');
        const allowLoopback = ssdpAddress === '127.0.0.1'; // used by the fake-router tests
        let done = false;
        const finish = (location) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            try { socket.close(); } catch { /* already closed */ }
            resolve(location);
        };
        const timer = setTimeout(() => finish(null), timeoutMs);
        socket.on('message', (msg, rinfo) => {
            if (!isNonPublicIPv4(rinfo.address) || (!allowLoopback && rinfo.address === '127.0.0.1')) return;
            const text = msg.toString();
            if (!/^HTTP\/1\.1 200/i.test(text)) return;
            const location = /^location:\s*(\S+)/im.exec(text);
            if (location && trustedGatewayLocation(location[1], rinfo.address, allowLoopback)) {
                finish(location[1]);
            }
        });
        socket.on('error', () => { /* one failed send must not end the search */ });
        // Ask through the real connection: with virtual adapters (VirtualBox, Hyper-V, VPN)
        // the system may send the multicast search out of one of those, where no router
        // answers. The primary address comes from the system's own routing (net-utils).
        const primary = allowLoopback ? null : getPrimaryIPv4();
        socket.bind(primary ? { address: primary } : {}, () => {
            if (primary) {
                try { socket.setMulticastInterface(primary); } catch { /* the default interface then */ }
            }
            for (const st of SEARCH_TARGETS) {
                const message = [
                    'M-SEARCH * HTTP/1.1',
                    `HOST: ${SSDP_ADDRESS}:${SSDP_PORT}`,
                    'MAN: "ssdp:discover"',
                    'MX: 2',
                    `ST: ${st}`,
                    '', ''
                ].join('\r\n');
                socket.send(Buffer.from(message), ssdpPort, ssdpAddress, () => { /* errors ignored */ });
            }
        });
    });
}

async function readGateway(location) {
    const description = await httpRequest(location);
    if (description.status !== 200) throw new Error(`gateway description HTTP ${description.status}`);
    const services = description.body.split(/<service>/i).slice(1);
    for (const block of services) {
        const type = xmlValue(block, 'serviceType');
        const control = xmlValue(block, 'controlURL');
        if (type && control && SERVICE_PATTERN.test(type)) {
            const base = xmlValue(description.body, 'URLBase') || location;
            const controlUrl = new URL(control, base);
            const host = new URL(location).hostname;
            if (!sameGatewayHost(controlUrl.toString(), { host })) continue;
            return { serviceType: type, controlUrl: controlUrl.toString(), host };
        }
    }
    throw new Error('no WAN connection service on the gateway');
}

async function soap(gateway, action, args = {}) {
    if (!sameGatewayHost(gateway.controlUrl, gateway)) {
        throw new Error('SOAP target is not the discovered gateway');
    }
    const argXml = Object.entries(args).map(([k, v]) => `<${k}>${escapeXml(v)}</${k}>`).join('');
    const body = '<?xml version="1.0"?>' +
        '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" ' +
        's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>' +
        `<u:${action} xmlns:u="${gateway.serviceType}">${argXml}</u:${action}>` +
        '</s:Body></s:Envelope>';
    const response = await httpRequest(gateway.controlUrl, {
        method: 'POST',
        headers: {
            'Content-Type': 'text/xml; charset="utf-8"',
            SOAPAction: `"${gateway.serviceType}#${action}"`,
            'Content-Length': Buffer.byteLength(body)
        },
        body
    });
    if (response.status !== 200) {
        const error = new Error(`${action} failed (${xmlValue(response.body, 'errorCode') || response.status})`);
        error.upnpCode = Number(xmlValue(response.body, 'errorCode')) || null;
        throw error;
    }
    return response.body;
}


module.exports = {
    SSDP_ADDRESS, SSDP_PORT, SEARCH_TARGETS, SERVICE_PATTERN, LEASE_SECONDS,
    isNonPublicIPv4, localAddressFor, searchGateway, readGateway, soap, escapeXml, xmlValue, sameGatewayHost
};
