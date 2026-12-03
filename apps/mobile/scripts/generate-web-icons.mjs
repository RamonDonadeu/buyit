// Rasterizes the app mark (src/ui/logo.tsx) into the PNG icons used by the PWA manifest, the iOS
// home screen and the favicon. Run it again after changing the logo:
//   node scripts/generate-web-icons.mjs
// Pure Node (no image dependencies), so the output is committed and the web build never needs it.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const PRIMARY = hex('#1F7A4D');
const WHITE = hex('#FFFFFF');
const ACCENT = hex('#FF7A45');

// Shapes of logo.tsx in its 48x48 viewBox, painted in order.
const distSeg = (x, y, ax, ay, bx, by) => {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
};
const inPolygon = (x, y, pts) => {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};
const roundedRect = (x, y, size, r) => {
  const cx = Math.max(r, Math.min(size - r, x));
  const cy = Math.max(r, Math.min(size - r, y));
  return x >= 0 && y >= 0 && x <= size && y <= size && Math.hypot(x - cx, y - cy) <= r;
};
const basket = [
  [10, 21], [38, 21], [34.7, 35.3], [34.1, 36.8], [33.1, 37.7], [31.8, 38],
  [16.2, 38], [14.9, 37.7], [14, 36.8], [13.3, 35.3],
];
const handle = (x, y) =>
  y <= 21 ? Math.abs(Math.hypot(x - 24, y - 21) - 8) <= 1.75 : Math.min(Math.hypot(x - 16, y - 21), Math.hypot(x - 32, y - 21)) <= 1.75;
const slat = (x, y) => [19, 24, 29].some((sx) => distSeg(x, y, sx, 26, sx, 33) <= 1.2);
const sun = (x, y) => Math.hypot(x - 36, y - 12) <= 4.5;

/** Colour of the mark (without its tile) at a viewBox point, or null for the tile/background. */
function mark(x, y) {
  if (sun(x, y)) return ACCENT;
  if (inPolygon(x, y, basket)) return slat(x, y) ? null : WHITE;
  if (handle(x, y)) return WHITE;
  return null;
}

/**
 * @param size output pixels
 * @param variant "rounded": the logo tile on transparency (manifest "any", favicon);
 *   "bleed": opaque full square, the OS applies its own mask (maskable, apple-touch-icon)
 * @param scale how much of the image the 48-unit logo spans (bleed only)
 */
function render(size, variant, scale = 1) {
  const SS = 4;
  const rgba = Buffer.alloc(size * size * 4);
  const span = variant === 'rounded' ? size : size * scale;
  const offset = (size - span) / 2;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = ((px + (sx + 0.5) / SS - offset) / span) * 48;
          const y = ((py + (sy + 0.5) / SS - offset) / span) * 48;
          const onTile = variant === 'bleed' || roundedRect(x, y, 48, 14);
          if (!onTile) continue;
          const c = mark(x, y) ?? PRIMARY;
          r += c[0]; g += c[1]; b += c[2]; a += 255;
        }
      }
      const n = SS * SS;
      const i = (py * size + px) * 4;
      // Colours are averaged over covered samples only, so edges don't darken.
      const covered = a / 255;
      rgba[i] = covered ? Math.round(r / covered) : 0;
      rgba[i + 1] = covered ? Math.round(g / covered) : 0;
      rgba[i + 2] = covered ? Math.round(b / covered) : 0;
      rgba[i + 3] = Math.round(a / n);
    }
  }
  return encodePng(size, rgba);
}

function encodePng(size, rgba) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) rgba.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Maskable icons keep the mark inside the 80% safe circle; 0.78 leaves margin for round masks.
const outputs = {
  'public/icons/icon-192.png': render(192, 'rounded'),
  'public/icons/icon-512.png': render(512, 'rounded'),
  'public/icons/icon-maskable-192.png': render(192, 'bleed', 0.78),
  'public/icons/icon-maskable-512.png': render(512, 'bleed', 0.78),
  'public/icons/apple-touch-icon.png': render(180, 'bleed', 0.9),
  'assets/images/favicon.png': render(48, 'rounded'),
};
for (const [file, png] of Object.entries(outputs)) {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, png);
  console.log(`wrote ${file}`);
}
