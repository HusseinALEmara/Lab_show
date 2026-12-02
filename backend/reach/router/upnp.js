// Automatic port forwarding (UPnP IGD v1/v2, what home routers offer): open one port on
// the router to this computer, keep it renewed, and close it again. This is what makes a
// global link reachable directly while this device stays the server of its own broadcast.
// Finding and talking to the router is in upnp-gateway.js.
const {
    SSDP_ADDRESS, SSDP_PORT, SEARCH_TARGETS, LEASE_SECONDS,
    isNonPublicIPv4, localAddressFor, searchGateway, readGateway, soap, xmlValue
} = require('./upnp-gateway');
const { refreshPrimaryIPv4 } = require('../../common/net-utils');

function createPortMapper({
    ssdpAddress = SSDP_ADDRESS,
    ssdpPort = SSDP_PORT,
    timeoutMs = 2500,
    description = 'Lab show',
    random = Math.random
} = {}) {
    let gateway = null;
    const mappings = new Map(); // "TCP:port" -> { protocol, internalPort, externalPort, ip, renewTimer }

    async function findGateway() {
        if (gateway) return gateway;
        if (ssdpAddress !== '127.0.0.1') await refreshPrimaryIPv4().catch(() => null);
        const location = await searchGateway({ ssdpAddress, ssdpPort, timeoutMs });
        if (!location) throw Object.assign(new Error('no UPnP gateway answered'), { reason: 'upnp-unavailable' });
        gateway = await readGateway(location);
        return gateway;
    }

    async function addMapping(externalPort, internalPort, internalClient, protocol) {
        const args = (lease) => ({
            NewRemoteHost: '',
            NewExternalPort: externalPort,
            NewProtocol: protocol,
            NewInternalPort: internalPort,
            NewInternalClient: internalClient,
            NewEnabled: 1,
            NewPortMappingDescription: description,
            NewLeaseDuration: lease
        });
        try {
            await soap(gateway, 'AddPortMapping', args(LEASE_SECONDS));
            return LEASE_SECONDS;
        } catch (error) {
            // 725: OnlyPermanentLeasesSupported (common on older routers).
            if (error.upnpCode !== 725) throw error;
            await soap(gateway, 'AddPortMapping', args(0));
            return 0;
        }
    }

    // Maps internalPort (TCP or UDP) and returns { reachable, ip, port, reason }.
    async function map(internalPort, protocol = 'TCP') {
        protocol = protocol === 'UDP' ? 'UDP' : 'TCP';
        const existing = mappings.get(`${protocol}:${internalPort}`);
        if (existing) return { reachable: true, ip: existing.ip, port: existing.externalPort };
        try {
            await findGateway();
            const ip = xmlValue(await soap(gateway, 'GetExternalIPAddress'), 'NewExternalIPAddress');
            if (!ip || isNonPublicIPv4(ip)) {
                // The router itself sits behind another NAT (often carrier-grade NAT):
                // a mapping here would not make this device reachable from the internet.
                return { reachable: false, ip, reason: 'cgnat' };
            }
            const internalClient = localAddressFor(gateway.host);
            const candidates = [internalPort];
            for (let i = 0; i < 4; i++) candidates.push(20000 + Math.floor(random() * 40000));
            let lastError = null;
            for (const externalPort of candidates) {
                try {
                    const lease = await addMapping(externalPort, internalPort, internalClient, protocol);
                    const mapping = { protocol, internalPort, externalPort, ip, renewTimer: null };
                    if (lease) {
                        mapping.renewTimer = setInterval(() => {
                            addMapping(externalPort, internalPort, internalClient, protocol).catch(() => {});
                        }, (lease / 2) * 1000);
                        mapping.renewTimer.unref?.();
                    }
                    mappings.set(`${protocol}:${internalPort}`, mapping);
                    return { reachable: true, ip, port: externalPort };
                } catch (error) {
                    lastError = error;
                    // 718: ConflictInMappingEntry - the port is taken; try another one.
                    if (error.upnpCode !== 718) break;
                }
            }
            return { reachable: false, ip, reason: 'upnp-refused', detail: lastError && lastError.message };
        } catch (error) {
            return { reachable: false, reason: error.reason || 'upnp-unavailable', detail: error.message };
        }
    }

    async function removeMapping(mapping) {
        if (mapping.renewTimer) clearInterval(mapping.renewTimer);
        try {
            await soap(gateway, 'DeletePortMapping', {
                NewRemoteHost: '', NewExternalPort: mapping.externalPort, NewProtocol: mapping.protocol
            });
        } catch (error) {
            /* the router may already have dropped it */
        }
    }

    // Closes the router port opened for one local port. Returns true when there was one.
    async function unmap(internalPort, protocol = 'TCP') {
        protocol = protocol === 'UDP' ? 'UDP' : 'TCP';
        const key = `${protocol}:${internalPort}`;
        const mapping = mappings.get(key);
        if (!mapping) return false;
        mappings.delete(key);
        await removeMapping(mapping);
        return true;
    }

    async function release() {
        const current = Array.from(mappings.values());
        mappings.clear();
        for (const mapping of current) await removeMapping(mapping);
    }

    return { map, unmap, release, get mappings() { return Array.from(mappings.values(), (m) => ({ ...m, renewTimer: undefined })); } };
}

module.exports = { createPortMapper, isNonPublicIPv4, localAddressFor, SEARCH_TARGETS };
