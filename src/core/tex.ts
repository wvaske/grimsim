import { deflateSync, crc32 } from 'node:zlib';

export interface Image {
  width: number;
  height: number;
  /** RGBA, 4 bytes per pixel, top row first. */
  rgba: Uint8Array;
}

const c565 = (v: number): [number, number, number] => {
  const r = (v >> 11) & 31;
  const g = (v >> 5) & 63;
  const b = v & 31;
  return [(r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2)];
};

function decodeDxt(d: Buffer, off: number, w: number, h: number, kind: 1 | 3 | 5): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  const block = kind === 1 ? 8 : 16;
  const need = Math.ceil(w / 4) * Math.ceil(h / 4) * block;
  if (off + need > d.length) throw new Error('texture data is shorter than its header says');
  let p = off;
  const alpha = new Uint8Array(16);
  for (let by = 0; by < h; by += 4) {
    for (let bx = 0; bx < w; bx += 4) {
      if (kind === 3) {
        for (let i = 0; i < 16; i++) alpha[i] = ((d[p + (i >> 1)] >> ((i & 1) * 4)) & 15) * 17;
        p += 8;
      } else if (kind === 5) {
        const a0 = d[p];
        const a1 = d[p + 1];
        const table = [a0, a1, 0, 0, 0, 0, 0, 0];
        if (a0 > a1) for (let i = 1; i < 7; i++) table[i + 1] = Math.round(((7 - i) * a0 + i * a1) / 7);
        else {
          for (let i = 1; i < 5; i++) table[i + 1] = Math.round(((5 - i) * a0 + i * a1) / 5);
          table[6] = 0;
          table[7] = 255;
        }
        // 48 bits of 3-bit indices, low bits first
        const lo = d.readUIntLE(p + 2, 3);
        const hi = d.readUIntLE(p + 5, 3);
        for (let i = 0; i < 8; i++) {
          alpha[i] = table[(lo >>> (i * 3)) & 7];
          alpha[i + 8] = table[(hi >>> (i * 3)) & 7];
        }
        p += 8;
      }
      const v0 = d.readUInt16LE(p);
      const v1 = d.readUInt16LE(p + 2);
      const bits = d.readUInt32LE(p + 4);
      p += 8;
      const c0 = c565(v0);
      const c1 = c565(v1);
      const cols: [number, number, number, number][] = [
        [...c0, 255],
        [...c1, 255],
        [0, 0, 0, 255],
        [0, 0, 0, 255],
      ];
      if (kind !== 1 || v0 > v1) {
        for (let k = 0; k < 3; k++) {
          cols[2][k] = Math.round((2 * c0[k] + c1[k]) / 3);
          cols[3][k] = Math.round((c0[k] + 2 * c1[k]) / 3);
        }
      } else {
        for (let k = 0; k < 3; k++) cols[2][k] = Math.round((c0[k] + c1[k]) / 2);
        cols[3] = [0, 0, 0, 0];
      }
      for (let i = 0; i < 16; i++) {
        const x = bx + (i & 3);
        const y = by + (i >> 2);
        if (x >= w || y >= h) continue;
        const c = cols[(bits >>> (i * 2)) & 3];
        const o = (y * w + x) * 4;
        out[o] = c[0];
        out[o + 1] = c[1];
        out[o + 2] = c[2];
        out[o + 3] = kind === 1 ? c[3] : alpha[i];
      }
    }
  }
  return out;
}

/** Width and height of a .tex file, from its header alone. */
export function texSize(d: Buffer): { width: number; height: number } {
  if (d.length < 12 + 128 || d.toString('latin1', 0, 3) !== 'TEX' || d.toString('latin1', 12, 15) !== 'DDS') throw new Error('not a TEX file');
  return { width: d.readUInt32LE(28), height: d.readUInt32LE(24) };
}

/** Decode a Grim Dawn .tex file (a small header around a DDS image) to RGBA. Only the largest mip level is read. */
export function decodeTex(d: Buffer): Image {
  if (d.length < 12 + 128 || d.toString('latin1', 0, 3) !== 'TEX') throw new Error('not a TEX file');
  const dds = 12;
  if (d.toString('latin1', dds, dds + 3) !== 'DDS') throw new Error('TEX file does not hold a DDS image');
  const h = dds + 4;
  const height = d.readUInt32LE(h + 8);
  const width = d.readUInt32LE(h + 12);
  if (!width || !height || width > 8192 || height > 8192) throw new Error(`unreasonable texture size ${width}x${height}`);
  const pf = h + 72;
  const pfFlags = d.readUInt32LE(pf + 4);
  const fourCC = d.toString('latin1', pf + 8, pf + 12);
  const bits = d.readUInt32LE(pf + 12);
  if (d.readUInt32LE(h) !== 124) throw new Error('unexpected DDS header size');
  const data = h + 124;
  if (pfFlags & 4) {
    const kind = fourCC === 'DXT1' ? 1 : fourCC === 'DXT3' ? 3 : fourCC === 'DXT5' ? 5 : 0;
    if (!kind) throw new Error(`unsupported texture compression ${fourCC}`);
    return { width, height, rgba: decodeDxt(d, data, width, height, kind) };
  }
  const bpp = bits / 8;
  if (bpp !== 3 && bpp !== 4) throw new Error(`unsupported texture format (${bits} bits)`);
  if (data + width * height * bpp > d.length) throw new Error('texture data is shorter than its header says');
  const rgba = new Uint8Array(width * height * 4);
  // stored blue, green, red(, alpha)
  for (let i = 0, p = data; i < width * height; i++, p += bpp) {
    rgba[i * 4] = d[p + 2];
    rgba[i * 4 + 1] = d[p + 1];
    rgba[i * 4 + 2] = d[p];
    rgba[i * 4 + 3] = bpp === 4 ? d[p + 3] : 255;
  }
  return { width, height, rgba };
}

function chunk(type: string, body: Buffer): Buffer {
  const out = Buffer.alloc(body.length + 12);
  out.writeUInt32BE(body.length, 0);
  out.write(type, 4, 'latin1');
  body.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
  return out;
}

/** Encode RGBA pixels as a PNG file. */
export function encodePng(img: Image): Buffer {
  const { width, height, rgba } = img;
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8; // bit depth
  head[9] = 6; // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}
