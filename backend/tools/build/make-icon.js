// Generates the app icon without external image tools: one PNG for the interface
// and an ICO (PNG payload) for the Windows shortcut and installer.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const SIZE = 256;
const pixels = Buffer.alloc(SIZE * SIZE * 4);

function set(x, y, color, alpha = 255) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= SIZE || y >= SIZE) return;
    const i = (y * SIZE + x) * 4;
    const srcAlpha = alpha / 255;
    const dstAlpha = pixels[i + 3] / 255;
    const outAlpha = srcAlpha + dstAlpha * (1 - srcAlpha);
    if (!outAlpha) return;
    for (let c = 0; c < 3; c++) {
        pixels[i + c] = Math.round((color[c] * srcAlpha + pixels[i + c] * dstAlpha * (1 - srcAlpha)) / outAlpha);
    }
    pixels[i + 3] = Math.round(outAlpha * 255);
}

const NAVY = [15, 23, 42];
const TEAL = [34, 174, 196];
const LIME = [52, 211, 153];
const DARK = [8, 15, 26];

function rect(x0, y0, x1, y1, color) {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) set(x, y, color);
}

function roundedRect(x0, y0, x1, y1, radius, color) {
    for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
            const dx = Math.max(x0 + radius - x, 0, x - (x1 - radius));
            const dy = Math.max(y0 + radius - y, 0, y - (y1 - radius));
            if (dx * dx + dy * dy <= radius * radius) set(x, y, color);
        }
    }
}

function ring(cx, cy, inner, outer, color, from = 0, to = Math.PI * 2) {
    for (let y = Math.floor(cy - outer); y <= cy + outer; y++) {
        for (let x = Math.floor(cx - outer); x <= cx + outer; x++) {
            const r = Math.hypot(x - cx, y - cy);
            if (r < inner || r > outer) continue;
            let angle = Math.atan2(y - cy, x - cx);
            if (angle < from) angle += Math.PI * 2;
            if (angle <= to) set(x, y, color);
        }
    }
}

function triangle(ax, ay, bx, by, cx, cy, color) {
    const minX = Math.floor(Math.min(ax, bx, cx));
    const maxX = Math.ceil(Math.max(ax, bx, cx));
    const minY = Math.floor(Math.min(ay, by, cy));
    const maxY = Math.ceil(Math.max(ay, by, cy));
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (!area) return;
    for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
            const w1 = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / area;
            const w2 = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / area;
            const w3 = 1 - w1 - w2;
            if (w1 >= 0 && w2 >= 0 && w3 >= 0) set(x, y, color);
        }
    }
}

// Background with transparent corners (Windows draws a proper rounded shortcut tile).
roundedRect(0, 0, SIZE - 1, SIZE - 1, 48, NAVY);
// Signal waves: a single source broadcasting to screens around it.
ring(128, 132, 100, 108, TEAL, -Math.PI * 0.88, -Math.PI * 0.12);
ring(128, 132, 116, 124, LIME, -Math.PI * 0.94, -Math.PI * 0.06);
// Monitor and its stand.
roundedRect(36, 54, 220, 178, 14, TEAL);
roundedRect(46, 64, 210, 168, 8, DARK);
rect(116, 178, 140, 196, TEAL);
roundedRect(80, 196, 176, 208, 6, TEAL);
// Play mark: the screen is live.
triangle(106, 88, 106, 146, 158, 117, LIME);

function crcTable() {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        table[n] = c >>> 0;
    }
    return table;
}
const TABLE = crcTable();
function crc32(buf) {
    let crc = 0xffffffff;
    for (const byte of buf) crc = TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const name = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
    return Buffer.concat([length, name, data, crc]);
}

function toPng() {
    const raw = Buffer.alloc(SIZE * (1 + SIZE * 4));
    for (let y = 0; y < SIZE; y++) {
        const row = y * (1 + SIZE * 4);
        raw[row] = 0;
        pixels.copy(raw, row + 1, y * SIZE * 4, (y + 1) * SIZE * 4);
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(SIZE, 0);
    ihdr.writeUInt32BE(SIZE, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', ihdr),
        chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
        chunk('IEND', Buffer.alloc(0))
    ]);
}

function toIco(png) {
    const header = Buffer.alloc(6);
    header.writeUInt16LE(0, 0);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(1, 4);
    const entry = Buffer.alloc(16);
    entry[0] = 0; // 256
    entry[1] = 0; // 256
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(22, 12);
    return Buffer.concat([header, entry, png]);
}

const png = toPng();
for (const file of ['frontend/assets/app-icon.png', 'frontend/assets/logo.png', 'frontend/installer/icon.png']) {
    const target = path.join(ROOT, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, png);
}
fs.writeFileSync(path.join(ROOT, 'frontend', 'installer', 'icon.ico'), toIco(png));
console.log('Generated frontend/assets/app-icon.png, frontend/assets/logo.png, installer/icon.png and installer/icon.ico');
