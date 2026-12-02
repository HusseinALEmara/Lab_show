// The app's icon for the window and the tray: the designed logo (frontend/assets/app-icon.png),
// or, in a developer copy without it, a small icon drawn here as a PNG.
const path = require('node:path');
const fs = require('node:fs');
const zlib = require('node:zlib');
const { nativeImage } = require('electron');
const { APP_ROOT } = require('../../config/data-folder');

// A 32x32 PNG: blue frame, dark inside, green centre.
function drawnIcon() {
    const width = 32;
    const height = 32;
    const raw = Buffer.alloc(height * (1 + width * 4));
    for (let y = 0; y < height; y++) {
        const rowStart = y * (1 + width * 4);
        raw[rowStart] = 0;
        for (let x = 0; x < width; x++) {
            const idx = rowStart + 1 + x * 4;
            const isBorder = x < 3 || x >= width - 3 || y < 3 || y >= height - 3;
            const isCenter = x >= 11 && x <= 20 && y >= 11 && y <= 20;
            const rgb = isCenter ? [52, 211, 153] : isBorder ? [14, 165, 233] : [15, 23, 42];
            raw[idx] = rgb[0]; raw[idx + 1] = rgb[1]; raw[idx + 2] = rgb[2]; raw[idx + 3] = 255;
        }
    }
    const crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        crcTable[n] = c >>> 0;
    }
    function crc32(buf) {
        let crc = 0xffffffff;
        for (const byte of buf) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
        return (crc ^ 0xffffffff) >>> 0;
    }
    function chunk(type, data) {
        const length = Buffer.alloc(4);
        length.writeUInt32BE(data.length, 0);
        const typeBuffer = Buffer.from(type, 'ascii');
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
        return Buffer.concat([length, typeBuffer, data, crc]);
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    return nativeImage.createFromBuffer(Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', ihdr),
        chunk('IDAT', zlib.deflateSync(raw)),
        chunk('IEND', Buffer.alloc(0))
    ]));
}

function createAppIcon() {
    try {
        const file = path.join(APP_ROOT, 'frontend', 'assets', 'app-icon.png');
        if (fs.existsSync(file)) return nativeImage.createFromPath(file).resize({ width: 32, height: 32 });
    } catch (error) { /* fall through to the drawn icon */ }
    return drawnIcon();
}

module.exports = { createAppIcon };
