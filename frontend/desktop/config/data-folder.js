// Where the app keeps everything it writes, and the optional institution settings (.env).
// Loaded first: the installed app writes only inside its own folder ("data" next to the
// program): settings, .env, browser caches, logs, crash reports, temporary files and the
// back end's work folder. Nothing else is installed on the system; uninstalling removes it
// all, and updates keep it (installer/installer.nsh).
const path = require('node:path');
const fs = require('node:fs');
const { app } = require('electron');
const { chooseDataRoot, dataPaths, migrateFrom } = require('./app-storage');
const { parseEnv } = require('../../../backend/reach/tunnel/tunnel');

// The application folder: desktop/, frontend/, backend/ and shared/ sit side by side.
const APP_ROOT = path.join(__dirname, '..', '..', '..');

// Asking Electron for its default userData folder creates it, so its path is built by hand
// (the folder older versions used, read once to carry settings over).
const DEFAULT_USER_DATA = path.join(app.getPath('appData'), app.getName());
const DATA_ROOT = chooseDataRoot({ isPackaged: app.isPackaged, execPath: process.execPath });
if (DATA_ROOT) {
    const paths = dataPaths(DATA_ROOT);
    for (const dir of Object.values(paths)) fs.mkdirSync(dir, { recursive: true });
    app.setPath('userData', paths.userData);
    app.setPath('sessionData', paths.sessionData);
    app.setPath('temp', paths.temp);
    app.setPath('crashDumps', paths.crashDumps);
    app.setAppLogsPath(paths.logs);
    migrateFrom(DEFAULT_USER_DATA, paths.userData);
}
const WORK_DIR = path.join(app.getPath('userData'), 'work');
fs.mkdirSync(WORK_DIR, { recursive: true });
process.env.TEMP = process.env.TMP = process.env.TMPDIR = app.getPath('temp');

// Optional institution settings (.env): a fixed public domain through a Cloudflare named
// tunnel, its own TURN and STUN servers, a fixed local port, the load limit. Looked for next
// to the installed program, then in the app's data folder, then the source folder. Values
// already in the environment win. See the .env file at the root of the project.
(function loadEnvFile() {
    const candidates = [
        path.join(path.dirname(process.execPath), '.env'),
        path.join(app.getPath('userData'), '.env'),
        path.join(APP_ROOT, '.env')
    ];
    for (const file of candidates) {
        try {
            const values = parseEnv(fs.readFileSync(file, 'utf8'));
            for (const [key, value] of Object.entries(values)) {
                if (key.startsWith('LABSHOW_') && process.env[key] === undefined) process.env[key] = value;
            }
            return;
        } catch (error) { /* not there: try the next place */ }
    }
}());

// Chromium may still create the default folder at start; remove it when empty (rmdir
// refuses a folder that is not empty, so nothing is ever deleted).
function removeEmptyDefaultFolder() {
    if (!DATA_ROOT) return;
    try { fs.rmdirSync(DEFAULT_USER_DATA); } catch { /* absent or not empty */ }
}

module.exports = { APP_ROOT, WORK_DIR, removeEmptyDefaultFolder };
