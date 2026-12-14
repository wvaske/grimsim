/** LZ4 block decompression (raw block format, as used by Grim Dawn .arz/.arc). */
export function lz4Block(src: Uint8Array, outLen: number): Uint8Array {
  const dst = new Uint8Array(outLen);
  let i = 0;
  let o = 0;
  const n = src.length;
  while (i < n) {
    const tok = src[i++];
    let ll = tok >> 4;
    if (ll === 15) {
      let b: number;
      do {
        b = src[i++];
        ll += b;
      } while (b === 255);
    }
    dst.set(src.subarray(i, i + ll), o);
    i += ll;
    o += ll;
    if (i >= n) break;
    const off = src[i] | (src[i + 1] << 8);
    i += 2;
    let ml = tok & 15;
    if (ml === 15) {
      let b: number;
      do {
        b = src[i++];
        ml += b;
      } while (b === 255);
    }
    ml += 4;
    let s = o - off;
    if (off >= ml) {
      dst.copyWithin(o, s, s + ml);
      o += ml;
    } else {
      for (let k = 0; k < ml; k++) dst[o++] = dst[s++];
    }
  }
  return o === outLen ? dst : dst.subarray(0, o);
}
