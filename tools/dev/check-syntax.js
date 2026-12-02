// `npm run check`: parses every JavaScript file of the app and its tools without running
// it, so a syntax error anywhere fails at once. Walks the folders instead of a hand-kept
// list, so a new or moved file can never be left out.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const FOLDERS = ['desktop', 'frontend', 'backend', 'shared', 'tools'];

function collect(dir, out) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) collect(full, out);
        else if (entry.name.endsWith('.js')) out.push(full);
    }
    return out;
}

const files = FOLDERS.flatMap((folder) => collect(path.join(ROOT, folder), []));
let failed = 0;
for (const file of files) {
    try {
        execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    } catch (error) {
        failed += 1;
        console.error(`${path.relative(ROOT, file)}\n${error.stderr}`);
    }
}
console.log(`${files.length - failed} of ${files.length} files parse.`);
process.exit(failed ? 1 : 0);
