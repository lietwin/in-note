// Draws the extension icons (a yellow sticky with a folded corner and text lines) as PNGs,
// with Node built-ins only. Run: node tools/make-icons.mjs
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';

const OUT = path.join(import.meta.dirname, '..', 'extension', 'icons');
const SIZES = [16, 32, 48, 128];
const SUPERSAMPLE = 4;

const PAPER = [255, 214, 64];
const FOLD = [222, 170, 20];
const LINE = [60, 52, 30];

// Shape in unit coordinates (0..1): returns an RGB color or null for transparent.
function colorAt(x, y) {
  const margin = 0.08;
  const radius = 0.12;
  const fold = 0.28;
  const left = margin;
  const top = margin;
  const right = 1 - margin;
  const bottom = 1 - margin;
  if (x < left || x > right || y < top || y > bottom) return null;
  for (const [cx, cy] of [
    [left + radius, top + radius],
    [right - radius, top + radius],
    [left + radius, bottom - radius],
  ]) {
    const outsideX = (x < left + radius && cx === left + radius) || (x > right - radius && cx === right - radius);
    const outsideY = (y < top + radius && cy === top + radius) || (y > bottom - radius && cy === bottom - radius);
    if (outsideX && outsideY && Math.hypot(x - cx, y - cy) > radius) return null;
  }
  // Folded bottom-right corner: cut along the diagonal, fold triangle drawn darker.
  const d = x - (right - fold) + (y - (bottom - fold));
  if (d > fold) return null;
  if (x > right - fold && y > bottom - fold) return FOLD;
  const lineLeft = left + 0.14;
  const lineHeight = 0.075;
  for (const [ly, lineRight] of [
    [0.3, right - 0.14],
    [0.46, right - 0.14],
    [0.62, right - 0.34],
  ]) {
    if (y >= ly && y <= ly + lineHeight && x >= lineLeft && x <= lineRight) return LINE;
  }
  return PAPER;
}

function render(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const n = SUPERSAMPLE;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let covered = 0;
      for (let sy = 0; sy < n; sy++) {
        for (let sx = 0; sx < n; sx++) {
          const color = colorAt((px + (sx + 0.5) / n) / size, (py + (sy + 0.5) / n) / size);
          if (!color) continue;
          r += color[0];
          g += color[1];
          b += color[2];
          covered++;
        }
      }
      const i = (py * size + px) * 4;
      if (covered) {
        pixels[i] = Math.round(r / covered);
        pixels[i + 1] = Math.round(g / covered);
        pixels[i + 2] = Math.round(b / covered);
      }
      pixels[i + 3] = Math.round((255 * covered) / (n * n));
    }
  }
  return pixels;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, k) => {
  let c = k;
  for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function png(size, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) rgba.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

await fs.mkdir(OUT, { recursive: true });
for (const size of SIZES) {
  const file = path.join(OUT, `icon${size}.png`);
  await fs.writeFile(file, png(size, render(size)));
  console.log(`wrote ${path.relative(process.cwd(), file)}`);
}
