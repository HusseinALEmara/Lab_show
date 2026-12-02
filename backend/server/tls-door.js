// The encrypted door to the same server: TLS ends here and the clear stream is handed to
// the HTTP server, so socket.io, the join page and every rule behave exactly as on the
// plain port. Only this port is ever opened on the router.
const tls = require('node:tls');
const { loadOrCreateIdentity } = require('./tls-identity');

function createTlsDoor(node, { httpServer, enabled, dir }) {
    let tlsServer = null;

    async function start() {
        if (!enabled) return;
        try {
            const identity = await loadOrCreateIdentity({ dir });
            node.tlsFingerprint = identity.fingerprint;
            tlsServer = tls.createServer({ key: identity.key, cert: identity.cert, minVersion: 'TLSv1.2' }, (socket) => {
                httpServer.emit('connection', socket);
            });
            // A failed handshake (scanner, wrong client) must not take the server down.
            tlsServer.on('tlsClientError', () => {});
            await new Promise((resolve, reject) => {
                tlsServer.once('error', reject);
                tlsServer.listen(0, '0.0.0.0', () => {
                    tlsServer.removeListener('error', reject);
                    tlsServer.on('error', () => {});
                    resolve();
                });
            });
            node.tlsPort = tlsServer.address().port;
        } catch (error) {
            // Without TLS the direct path is simply not offered; the tunnel still works.
            tlsServer = null;
            node.tlsPort = 0;
            node.tlsFingerprint = '';
        }
    }

    function stop() {
        if (!tlsServer) return;
        try { tlsServer.close(); } catch { /* already closed */ }
        tlsServer = null;
    }

    return { start, stop };
}

module.exports = { createTlsDoor };
