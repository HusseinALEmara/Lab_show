// The web side of the server: the page a link opens in a browser (/j), a health check,
// and the socket.io endpoint, whose connections are counted and bounded before any
// message is read (backend/security/connection-guard.js).
const http = require('node:http');
const express = require('express');
const { Server } = require('socket.io');
const { renderJoinPage } = require('./join-page');
const { clientAddress } = require('../../common/net-utils');

function createHttpApp({ connections }) {
    const app = express();
    app.get('/j', (request, response) => {
        const page = renderJoinPage(request.query.c);
        response.set(page.headers);
        response.send(page.html);
    });
    app.get('/health', (request, response) => response.json({ ok: true }));
    const httpServer = http.createServer(app);

    // Cross-site requests are refused except in development.
    const corsOrigin = process.env.NODE_ENV === 'development' ? '*' : (process.env.LABSHOW_CORS_ORIGIN || 'none');
    const requestAddress = (request) => clientAddress({ address: request.socket && request.socket.remoteAddress, headers: request.headers });
    const io = new Server(httpServer, {
        cors: { origin: corsOrigin },
        // 4 MB: a key frame of the WebSocket fallback video fits in one message.
        maxHttpBufferSize: 4 * 1024 * 1024,
        // Refused before any message is read: too many open connections from one address or in all.
        allowRequest: (request, callback) => {
            const address = requestAddress(request);
            if (!connections.admit(address)) return callback('too many connections', false);
            request.labshowAddress = address;
            callback(null, true);
        }
    });
    // The slot is given back when the connection closes, or when its handshake fails.
    io.engine.on('connection', (conn) => {
        const address = conn.request && conn.request.labshowAddress;
        if (address) conn.once('close', () => connections.release(address));
    });
    io.engine.on('connection_error', (error) => {
        const address = error && error.req && error.req.labshowAddress;
        if (address) connections.release(address);
    });
    return { app, httpServer, io };
}

module.exports = { createHttpApp };
