/**
 * Zero-dependency PNG icon generator for TransReel.
 * Mirrors docs/brand/transreel-icon.svg (Scheme D refined: bold dual leaf-ribbons)
 * using 8x8 supersampled analytic SDF rendering.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SIZES = [16, 32, 48, 128];
const SS = 8;
const OUT_DIR = path.resolve(import.meta.dirname, '..', 'public', 'icons');

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function sdRoundedBox4(px, py, x0, y0, x1, y1, rTL, rTR, rBR, rBL) {
  const cx = (x0 + x1) * 0.5;
  const cy = (y0 + y1) * 0.5;
  const hw = (x1 - x0) * 0.5;
  const hh = (y1 - y0) * 0.5;
  const rx = px - cx;
  const ry = py - cy;
  const r = rx > 0 ? (ry > 0 ? rBR : rTR) : (ry > 0 ? rBL : rTL);
  const qx = Math.abs(rx) - hw + r;
  const qy = Math.abs(ry) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdTriangle(px, py, x0, y0, x1, y1, x2, y2) {
  const e0x = x1 - x0;
  const e0y = y1 - y0;
  const e1x = x2 - x1;
  const e1y = y2 - y1;
  const e2x = x0 - x2;
  const e2y = y0 - y2;
  const v0x = px - x0;
  const v0y = py - y0;
  const v1x = px - x1;
  const v1y = py - y1;
  const v2x = px - x2;
  const v2y = py - y2;
  const clamp01 = (t) => (t < 0 ? 0 : t > 1 ? 1 : t);
  const t0 = clamp01((v0x * e0x + v0y * e0y) / (e0x * e0x + e0y * e0y));
  const t1 = clamp01((v1x * e1x + v1y * e1y) / (e1x * e1x + e1y * e1y));
  const t2 = clamp01((v2x * e2x + v2y * e2y) / (e2x * e2x + e2y * e2y));
  const pq0x = v0x - e0x * t0;
  const pq0y = v0y - e0y * t0;
  const pq1x = v1x - e1x * t1;
  const pq1y = v1y - e1y * t1;
  const pq2x = v2x - e2x * t2;
  const pq2y = v2y - e2y * t2;
  const s = Math.sign(e0x * e2y - e0y * e2x);
  const minD = Math.min(
    pq0x * pq0x + pq0y * pq0y,
    pq1x * pq1x + pq1y * pq1y,
    pq2x * pq2x + pq2y * pq2y,
  );
  const minC = Math.min(
    s * (v0x * e0y - v0y * e0x),
    s * (v1x * e1y - v1y * e1x),
    s * (v2x * e2y - v2y * e2x),
  );
  return -Math.sqrt(minD) * Math.sign(minC);
}

const C_BG = [32, 36, 38]; // #202426
const C_BORDER = [54, 60, 64]; // #363C40
const C_PAPER = [243, 240, 234]; // #F3F0EA
const C_VERMILION = [255, 90, 5]; // #FF5A05

function sampleIcon(u, v, topLeaf, playTri, bottomLeaf) {
  const dBg = sdRoundedBox4(u, v, 0, 0, 128, 128, 28, 28, 28, 28);
  if (dBg > 0) return null;

  let color = dBg >= -1.5 ? C_BORDER : C_BG;

  // Upper warm-paper leaf ribbon with sharp top-right tip
  if (sdRoundedBox4(u, v, ...topLeaf) <= 0) {
    color = C_PAPER;
  }

  // Play triangle cutout inside upper ribbon (rounded corner offset = 2.6)
  if (sdTriangle(u, v, ...playTri) - 2.6 <= 0) {
    color = C_BG;
  }

  // Lower vermilion leaf ribbon with sharp bottom-left tip
  if (sdRoundedBox4(u, v, ...bottomLeaf) <= 0) {
    color = C_VERMILION;
  }

  return color;
}

function renderIcon(size) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  const scale = 128 / size;
  // Snap 16px ribbons to exact integer rows (y=3..8, 1px gap y=8..9, y=9..13)
  const topLeaf =
    size <= 16 ? [18, 24, 110, 64, 20, 1.5, 20, 20] : [18, 22, 110, 62, 20, 1.5, 20, 20];
  const playTri =
    size <= 16 ? [36.0, 35.5, 36.0, 52.5, 50.4, 44.0] : [36.0, 33.5, 36.0, 50.5, 50.4, 42.0];
  const bottomLeaf =
    size <= 16 ? [18, 72, 94, 104, 16, 16, 16, 1.5] : [18, 74, 94, 104, 15, 15, 15, 1.5];
  const samples = SS * SS;

  for (let y = 0; y < size; y++) {
    const rowOff = y * stride;
    raw[rowOff] = 0; // filter: None
    for (let x = 0; x < size; x++) {
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let hits = 0;

      for (let sy = 0; sy < SS; sy++) {
        const v = (y + (sy + 0.5) / SS) * scale;
        for (let sx = 0; sx < SS; sx++) {
          const u = (x + (sx + 0.5) / SS) * scale;
          const c = sampleIcon(u, v, topLeaf, playTri, bottomLeaf);
          if (c !== null) {
            sumR += c[0];
            sumG += c[1];
            sumB += c[2];
            hits++;
          }
        }
      }

      if (hits > 0) {
        const off = rowOff + 1 + x * 4;
        raw[off] = Math.round(sumR / hits);
        raw[off + 1] = Math.round(sumG / hits);
        raw[off + 2] = Math.round(sumB / hits);
        raw[off + 3] = Math.round((hits / samples) * 255);
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const size of SIZES) {
  const file = path.join(OUT_DIR, `icon${size}.png`);
  const png = renderIcon(size);
  fs.writeFileSync(file, png);
  const w = png.readUInt32BE(16);
  const h = png.readUInt32BE(20);
  console.log(`generated ${path.basename(file)}: ${w}x${h} (${png.length} bytes)`);
}
