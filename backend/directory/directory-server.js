// An institution's own links directory: the same rules as the public one (directory-core.mjs),
// served by Node. Run it on a server the institution controls, behind HTTPS, and put its
// address in each app's .env (LABSHOW_DIRECTORY_URL). The list is kept in a file.
//   node backend/directory/directory-server.js [port] [file]
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

async function startDirectoryServer({ port = 8787, file = null, host = '0.0.0.0', now = () => Date.now() } = {}) {
    const core = await import('./directory-core.mjs');
    const directory = core.createDirectory({
        now,
        load: async () => {
            if (!file) return [];
            try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; }
        },
        save: async (entries) => {
            if (!file) return;
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, JSON.stringify(entries), { mode: 0o600 });
        }
    });
    const allow = core.createRateLimit({ now });
    const server = http.createServer((req, res) => {
        let bodyText = '';
        let tooLarge = false;
        req.on('data', (chunk) => {
            bodyText += chunk;
            if (bodyText.length > core.LIMITS.maxBodyBytes) {
                tooLarge = true;
                req.destroy();
            }
        });
        req.on('end', async () => {
            if (tooLarge) return;
            const result = await core.handle(directory, allow, {
                method: req.method, path: new URL(req.url, 'http://x').pathname, address: req.socket.remoteAddress, bodyText
            });
            res.writeHead(result.status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
            res.end(JSON.stringify(result.body));
        });
    });
    await new Promise((resolve) => server.listen(port, host, resolve));
    return { server, port: server.address().port, close: () => new Promise((resolve) => server.close(resolve)) };
}

if (require.main === module) {
    const port = Number(process.argv[2]) || 8787;
    const file = process.argv[3] || path.join(process.cwd(), 'labshow-directory.json');
    startDirectoryServer({ port, file }).then(({ port: bound }) => console.log(`Lab show links directory on port ${bound}`));
}

module.exports = { startDirectoryServer };
