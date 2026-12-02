// Runs under the real Electron (npm run test:electron): proves that the certificate pin of the
// direct global path works in Chromium's own network stack, with the fingerprint format
// Electron really reports, from a sandboxed window like the app's.
//   - the pinned certificate is accepted (main-process fetch and a sandboxed page);
//   - the same server is refused in a session pinned to another fingerprint;
//   - it is refused with no pin at all (no certificate authority vouches for it).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, net, session } = require('electron');

const { createLocalHostNode } = require('../../backend/server/server');
const { createCertificatePins } = require('../../desktop/system/certificate-pins');

app.commandLine.appendSwitch('disable-gpu');
// The check closes its own windows; that must not end it before the last result.
app.on('window-all-closed', () => {});

async function reach(targetSession, url) {
    try {
        const response = await targetSession.fetch(url);
        return response.ok;
    } catch {
        return false;
    }
}

async function pageReach(targetSession, url) {
    const win = new BrowserWindow({ show: false, webPreferences: { session: targetSession, sandbox: true, contextIsolation: true } });
    try {
        await win.loadURL('data:text/html,<p>pin</p>');
        // no-cors: an opaque answer still proves the TLS handshake was accepted.
        return await win.webContents.executeJavaScript(
            `fetch(${JSON.stringify(url)}, { mode: 'no-cors' }).then(() => true, () => false)`
        );
    } finally {
        win.destroy();
    }
}

app.whenReady().then(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'labshow-pin-'));
    const node = createLocalHostNode({ turn: false, udpPort: 0, tlsDir: dir });
    const info = await node.start();
    const url = `https://127.0.0.1:${info.tlsPort}/health`;
    const results = [];
    const check = (name, ok) => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); };
    try {
        const good = session.fromPartition('pin-good');
        const goodPins = createCertificatePins();
        goodPins.install(good);
        goodPins.pin('127.0.0.1', info.tlsFingerprint);
        check('pinned certificate accepted (main process)', await reach(good, url));
        check('pinned certificate accepted (sandboxed page)', await pageReach(good, url));

        const wrong = session.fromPartition('pin-wrong');
        const wrongPins = createCertificatePins();
        wrongPins.install(wrong);
        wrongPins.pin('127.0.0.1', 'A'.repeat(43));
        check('another fingerprint refused', !(await reach(wrong, url)));

        const none = session.fromPartition('pin-none');
        createCertificatePins().install(none);
        check('no pin refused', !(await reach(none, url)));
        check('net module available', typeof net.fetch === 'function');
    } catch (error) {
        console.log(`FAIL ${error.message}`);
        results.push(false);
    } finally {
        await node.stop();
        fs.rmSync(dir, { recursive: true, force: true });
        const passed = results.length > 0 && results.every(Boolean);
        console.log(`${passed ? "ALL PASSED" : "SOME FAILED"} (${results.filter(Boolean).length}/${results.length})`);
        setTimeout(() => app.exit(passed ? 0 : 1), 300);
    }
});
