// Shows the pages in an ordinary browser for a quick look at the design (npm run preview);
// the actions need the desktop app.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createLocalHostNode } = require('../../backend/server/server');

const ROOT = path.resolve(__dirname, '..', '..');
const PREVIEW_PORT = 4173;
// The preview page is served from 127.0.0.1:4173 while its signaling node is on
// another port; Socket.IO needs development CORS only for this local harness.
process.env.NODE_ENV = process.env.NODE_ENV || 'development';

const CONTENT_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.min.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8'
};

function contentType(filePath) {
    if (filePath.endsWith('.min.js')) return CONTENT_TYPES['.min.js'];
    return CONTENT_TYPES[path.extname(filePath)] || 'application/octet-stream';
}

// A plain prefix test would also accept sibling folders such as "<ROOT>-other";
// path.relative tells whether the target really lies inside ROOT.
function safeResolve(relativePath) {
    const target = path.resolve(ROOT, '.' + relativePath);
    const relative = path.relative(ROOT, target);
    if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) return target;
    return null;
}

function readFile(filePath, encoding = null) {
    return new Promise((resolve, reject) => {
        fs.readFile(filePath, encoding, (error, data) => error ? reject(error) : resolve(data));
    });
}

function previewStub(signalingPort, hostSecret) {
    return `window.electronAPI = {
  getHostInfo: async () => ({ port: ${signalingPort}, ips: ['127.0.0.1'], hostSecret: ${JSON.stringify(hostSecret)} }),
  findHostByCode: async () => ({ ip: '127.0.0.1', port: ${signalingPort} }),
  openRoom: async () => ({ ok: true }),
  setFullScreen() {}, setWindowSizeMode() {}, showWindow() {},
  setOutgoingState() {}, setStudentControlEnabled() {},
  applyControlKey: async () => ({ ok: true, message: 'المعاينة: تم استلام المفتاح.' }),
  onTrayStopBroadcast() {}, onTrayTogglePause() {}, onTrayToggleControl() {}, onFloatingClosed() {}
};`;
}

async function buildPreviewHtml() {
    const template = await readFile(path.join(ROOT, 'frontend', 'pages', 'home', 'index.html'), 'utf8');
    return template
        .replace('<head>', '<head>\n        <base href="/frontend/pages/home/" />')
        .replace('<script src="app.js"></script>',
            '<script src="/preview-stub.js"></script>\n    <script src="app.js"></script>');
}

async function main() {
    const signaling = createLocalHostNode();
    const info = await signaling.start();

    const server = http.createServer(async (request, response) => {
        const urlPath = decodeURIComponent((request.url || '/').split('?')[0]);
        try {
            if (urlPath === '/preview-stub.js') {
                response.writeHead(200, { 'Content-Type': CONTENT_TYPES['.js'] });
                response.end(previewStub(info.port, info.hostSecret));
                return;
            }
            if (urlPath === '/preview' || urlPath === '/frontend/pages/home/__harness.html') {
                const html = await buildPreviewHtml();
                response.writeHead(200, { 'Content-Type': CONTENT_TYPES['.html'] });
                response.end(html);
                return;
            }
            const relative = urlPath === '/' ? '/frontend/pages/home/index.html' : urlPath;
            const filePath = safeResolve(relative);
            if (!filePath) {
                response.writeHead(403);
                response.end('Forbidden');
                return;
            }
            const data = await readFile(filePath);
            response.writeHead(200, { 'Content-Type': contentType(filePath) });
            response.end(data);
        } catch (error) {
            if (response.headersSent) {
                response.end();
                return;
            }
            response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            response.end('الملف غير موجود');
        }
    });

    server.listen(PREVIEW_PORT, '127.0.0.1', () => {
        console.log(`معاينة Lab show: http://127.0.0.1:${PREVIEW_PORT}/preview`);
        console.log(`خادم الإشارات المحلي: ${info.port}`);
    });

    const shutdown = async () => {
        server.close();
        await signaling.stop();
        process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}

if (require.main === module) main().catch((error) => {
    console.error('تعذر تشغيل المعاينة:', error);
    process.exit(1);
});

module.exports = { safeResolve, ROOT };
