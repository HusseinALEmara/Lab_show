// Build the Windows icon from the exact image shown as the logo on the main page.
// An ICO may contain a PNG payload; embedding the PNG bytes keeps the shortcut,
// taskbar and installer icon pixel-identical to the in-app logo.
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..', '..');
const logo = fs.readFileSync(path.join(root, 'frontend', 'assets', 'logo.png'));

if (logo.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    throw new Error('frontend/assets/logo.png is not a PNG image');
}
const width = logo.readUInt32BE(16);
const height = logo.readUInt32BE(20);
if (width !== height || width < 256) {
    throw new Error('frontend/assets/logo.png must be a square image of at least 256x256');
}

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(1, 4); // one image

const entry = Buffer.alloc(16);
entry[0] = width >= 256 ? 0 : width;
entry[1] = height >= 256 ? 0 : height;
entry[2] = 0; // no palette
entry[3] = 0; // reserved
entry.writeUInt16LE(1, 4); // colour planes
entry.writeUInt16LE(32, 6); // bits per pixel
entry.writeUInt32LE(logo.length, 8);
entry.writeUInt32LE(header.length + entry.length, 12);

const target = path.join(root, 'frontend', 'installer', 'icon.ico');
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, Buffer.concat([header, entry, logo]));
console.log(`installer/icon.ico regenerated from frontend/assets/logo.png (${width}x${height})`);
