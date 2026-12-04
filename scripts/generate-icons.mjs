import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const outDir = path.join(rootDir, 'build-resources');

/** CRC32 para chunks PNG */
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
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

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function blend(dst, r, g, b, a) {
  if (a <= 0) return;
  const srcA = Math.min(1, a);
  const outA = srcA + dst[3] * (1 - srcA);
  if (outA <= 0) return;
  dst[0] = (r * srcA + dst[0] * dst[3] * (1 - srcA)) / outA;
  dst[1] = (g * srcA + dst[1] * dst[3] * (1 - srcA)) / outA;
  dst[2] = (b * srcA + dst[2] * dst[3] * (1 - srcA)) / outA;
  dst[3] = outA;
}

function distRoundedRect(x, y, cx, cy, hw, hh, r) {
  const dx = Math.abs(x - cx) - (hw - r);
  const dy = Math.abs(y - cy) - (hh - r);
  const out = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inside = Math.min(Math.max(dx, dy), 0);
  return out + inside - r;
}

function distSegment(px, py, x1, y1, x2, y2) {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const wx = px - x1;
  const wy = py - y1;
  const len2 = vx * vx + vy * vy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (wx * vx + wy * vy) / len2));
  return Math.hypot(px - (x1 + t * vx), py - (y1 + t * vy));
}

function ellipseStrokeDist(x, y, cx, cy, rx, ry) {
  const nx = (x - cx) / rx;
  const ny = (y - cy) / ry;
  const len = Math.hypot(nx, ny);
  if (len < 1e-6) return Math.min(rx, ry);
  const grad = Math.hypot(nx / (rx * len), ny / (ry * len));
  return Math.abs(len - 1) / Math.max(grad, 1e-6);
}

/**
 * Renderiza o ícone oficial DataAudit (coord. 0..64) com supersampling 3x3.
 */
function sampleIconPixel(x, y) {
  const px = [0, 0, 0, 0];

  // Fundo arredondado (#13141F) + borda (#343852)
  const bgDist = distRoundedRect(x, y, 32, 32, 30.5, 30.5, 13);
  if (bgDist <= 0.5) {
    blend(px, 0x13, 0x14, 0x1f, Math.max(0, Math.min(1, 0.5 - bgDist)));
    if (Math.abs(bgDist) <= 1.25) {
      const borderA = Math.max(0, Math.min(1, 1.25 - Math.abs(bgDist)));
      blend(px, 0x34, 0x38, 0x52, borderA);
    }
  }

  // Corpo do cilindro de banco de dados (x: 18..46, y: 21..42)
  const inCylBody = x >= 18 && x <= 46 && y >= 21 && y <= 42;
  const inTopEll = Math.hypot((x - 32) / 14, (y - 21) / 5.8) <= 1;
  const inBotEll = Math.hypot((x - 32) / 14, (y - 42) / 5.8) <= 1;

  if (inCylBody || inTopEll || inBotEll) {
    blend(px, 0x1a, 0x1c, 0x2a, 1);
  }
  if (inTopEll) {
    blend(px, 0x24, 0x27, 0x3a, 1);
  }

  // Contorno ciano (#8BE9FD) uniforme nas paredes laterais e elipses superior/inferior
  const strokeHalf = 1.3;
  const dLeft = distSegment(x, y, 18, 21, 18, 42);
  const dRight = distSegment(x, y, 46, 21, 46, 42);
  if (dLeft <= strokeHalf) blend(px, 0x8b, 0xe9, 0xfd, 1);
  if (dRight <= strokeHalf) blend(px, 0x8b, 0xe9, 0xfd, 1);

  if (ellipseStrokeDist(x, y, 32, 21, 14, 5.8) <= strokeHalf) {
    blend(px, 0x8b, 0xe9, 0xfd, 1);
  }

  if (y >= 42 && ellipseStrokeDist(x, y, 32, 42, 14, 5.8) <= strokeHalf) {
    blend(px, 0x8b, 0xe9, 0xfd, 1);
  }

  // Faixa violeta intermediária (#9D7CD8)
  if (y >= 31.5 && ellipseStrokeDist(x, y, 32, 31.5, 14, 5.8) <= 1.2) {
    blend(px, 0x9d, 0x7c, 0xd8, 1);
  }

  // Selo de auditoria verde (#50FA7B) no canto inferior direito (cx=46, cy=46, r=10.5)
  const badgeDist = Math.hypot(x - 46, y - 46);
  if (badgeDist <= 10.5) {
    blend(px, 0x0d, 0x0e, 0x14, 1);
  }
  if (Math.abs(badgeDist - 9.8) <= 1.35) {
    blend(px, 0x50, 0xfa, 0x7b, 1);
  }

  // Checkmark dentro do selo (#50FA7B)
  const dCheck1 = distSegment(x, y, 41.6, 46.2, 44.7, 49.3);
  const dCheck2 = distSegment(x, y, 44.7, 49.3, 50.8, 43.0);
  if (Math.min(dCheck1, dCheck2) <= 1.35) {
    blend(px, 0x50, 0xfa, 0x7b, 1);
  }

  return px;
}

function renderIconPng(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = 3; // 3x3 supersampling para bordas suaves
  const invSamples = 1 / (ss * ss);

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < ss; sy += 1) {
        for (let sx = 0; sx < ss; sx += 1) {
          const u = ((px + (sx + 0.5) / ss) / size) * 64;
          const v = ((py + (sy + 0.5) / ss) / size) * 64;
          const c = sampleIconPixel(u, v);
          r += c[0] * c[3];
          g += c[1] * c[3];
          b += c[2] * c[3];
          a += c[3];
        }
      }
      const outA = a * invSamples;
      const offset = (py * size + px) * 4;
      if (outA > 0) {
        rgba[offset] = Math.round(r / a);
        rgba[offset + 1] = Math.round(g / a);
        rgba[offset + 2] = Math.round(b / a);
        rgba[offset + 3] = Math.round(outA * 255);
      }
    }
  }

  return encodePng(size, size, rgba);
}

/** Empacota múltiplas imagens PNG em um arquivo .ico padrão Windows Vista+ */
function buildWindowsIco(entries) {
  const count = entries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  let offset = 6 + count * 16;

  for (const { size, png } of entries) {
    const dir = Buffer.alloc(16);
    dir[0] = size >= 256 ? 0 : size; // 0 significa 256px no formato ICO
    dir[1] = size >= 256 ? 0 : size;
    dir[2] = 0;
    dir[3] = 0;
    dir.writeUInt16LE(1, 4); // planes
    dir.writeUInt16LE(32, 6); // bpp
    dir.writeUInt32LE(png.length, 8);
    dir.writeUInt32LE(offset, 12);
    dirEntries.push(dir);
    offset += png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...entries.map((e) => e.png)]);
}

fs.mkdirSync(outDir, { recursive: true });

const png512 = renderIconPng(512);
fs.writeFileSync(path.join(outDir, 'icon.png'), png512);

const icoSizes = [16, 32, 48, 64, 256];
const icoFrames = icoSizes.map((size) => ({ size, png: renderIconPng(size) }));
const icoBuf = buildWindowsIco(icoFrames);
fs.writeFileSync(path.join(outDir, 'icon.ico'), icoBuf);

console.log(
  `[generate-icons] Ícones gerados em build-resources/: icon.png (${png512.length} B), icon.ico (${icoBuf.length} B, frames: ${icoSizes.join(',')}).`
);
