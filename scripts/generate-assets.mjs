/**
 * Génère les icônes PWA (192, 512, maskable 512, apple-touch-icon 180)
 * ainsi que assets/icon-only.png (1024x1024) et assets/splash.png (2732x2732)
 * sans aucune dépendance native externe (PNG pur + node:zlib).
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter None
    rgba.copy(raw, rowStart + 1, y * stride, y * stride + stride);
  }
  const idat = zlib.deflateSync(raw, { level: 6 });

  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function fillRoundedRect(rgba, w, h, x, y, rw, rh, radius, rgb) {
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(w - 1, Math.ceil(x + rw));
  const y1 = Math.min(h - 1, Math.ceil(y + rh));
  const r = Math.min(radius, rw / 2, rh / 2);
  const r2 = r * r;

  for (let py = y0; py <= y1; py += 1) {
    for (let px = x0; px <= x1; px += 1) {
      let inside = true;
      if (px < x + r && py < y + r) {
        const dx = px - (x + r);
        const dy = py - (y + r);
        inside = dx * dx + dy * dy <= r2;
      } else if (px > x + rw - r && py < y + r) {
        const dx = px - (x + rw - r);
        const dy = py - (y + r);
        inside = dx * dx + dy * dy <= r2;
      } else if (px < x + r && py > y + rh - r) {
        const dx = px - (x + r);
        const dy = py - (y + rh - r);
        inside = dx * dx + dy * dy <= r2;
      } else if (px > x + rw - r && py > y + rh - r) {
        const dx = px - (x + rw - r);
        const dy = py - (y + rh - r);
        inside = dx * dx + dy * dy <= r2;
      }
      if (!inside) continue;
      const idx = (py * w + px) * 4;
      rgba[idx] = rgb[0];
      rgba[idx + 1] = rgb[1];
      rgba[idx + 2] = rgb[2];
      rgba[idx + 3] = 255;
    }
  }
}

function fillCircle(rgba, w, h, cx, cy, r, rgb) {
  const x0 = Math.max(0, Math.floor(cx - r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const x1 = Math.min(w - 1, Math.ceil(cx + r));
  const y1 = Math.min(h - 1, Math.ceil(cy + r));
  const r2 = r * r;
  for (let py = y0; py <= y1; py += 1) {
    for (let px = x0; px <= x1; px += 1) {
      const dx = px - cx;
      const dy = py - cy;
      if (dx * dx + dy * dy <= r2) {
        const idx = (py * w + px) * 4;
        rgba[idx] = rgb[0];
        rgba[idx + 1] = rgb[1];
        rgba[idx + 2] = rgb[2];
        rgba[idx + 3] = 255;
      }
    }
  }
}

function drawBingoMark(rgba, size, boxX, boxY, boxSize) {
  const white = hexToRgb('#FFFFFF');
  const cardRadius = boxSize * 0.145;
  fillRoundedRect(rgba, size, size, boxX, boxY, boxSize, boxSize, cardRadius, white);

  const pad = boxSize * 0.09;
  const gap = boxSize * 0.045;
  const cell = (boxSize - pad * 2 - gap * 2) / 3;
  const cellRadius = cell * 0.21;

  const colors = [
    '#2563EB',
    '#E2E8F0',
    '#DC2626',
    '#E2E8F0',
    '#F59E0B',
    '#E2E8F0',
    '#059669',
    '#E2E8F0',
    '#2563EB',
  ];

  for (let r = 0; r < 3; r += 1) {
    for (let c = 0; c < 3; c += 1) {
      const cx = boxX + pad + c * (cell + gap);
      const cy = boxY + pad + r * (cell + gap);
      fillRoundedRect(rgba, size, size, cx, cy, cell, cell, cellRadius, hexToRgb(colors[r * 3 + c]));
      if (r === 1 && c === 1) {
        // Pastille blanche centrale façon case libre
        fillCircle(rgba, size, size, cx + cell / 2, cy + cell / 2, cell * 0.24, white);
      }
    }
  }
}

function renderIcon(size, bgHex, markRatio) {
  const rgba = Buffer.alloc(size * size * 4);
  const bg = hexToRgb(bgHex);
  for (let i = 0; i < size * size; i += 1) {
    const idx = i * 4;
    rgba[idx] = bg[0];
    rgba[idx + 1] = bg[1];
    rgba[idx + 2] = bg[2];
    rgba[idx + 3] = 255;
  }
  const boxSize = size * markRatio;
  const offset = (size - boxSize) / 2;
  drawBingoMark(rgba, size, offset, offset, boxSize);
  return encodeRgbaPng(size, size, rgba);
}

const root = process.cwd();
fs.mkdirSync(path.join(root, 'public'), { recursive: true });
fs.mkdirSync(path.join(root, 'assets'), { recursive: true });

const targets = [
  { file: 'public/pwa-192x192.png', size: 192, bg: '#1D4ED8', ratio: 0.76 },
  { file: 'public/pwa-512x512.png', size: 512, bg: '#1D4ED8', ratio: 0.76 },
  { file: 'public/pwa-maskable-512x512.png', size: 512, bg: '#1D4ED8', ratio: 0.62 },
  { file: 'public/apple-touch-icon.png', size: 180, bg: '#1D4ED8', ratio: 0.76 },
  { file: 'assets/icon-only.png', size: 1024, bg: '#1D4ED8', ratio: 0.72 },
  { file: 'assets/splash.png', size: 2732, bg: '#0F172A', ratio: 0.26 },
];

for (const t of targets) {
  const png = renderIcon(t.size, t.bg, t.ratio);
  fs.writeFileSync(path.join(root, t.file), png);
  console.log(`Generated ${t.file} (${t.size}x${t.size}, ${png.length} bytes)`);
}
