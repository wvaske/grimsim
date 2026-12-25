/** Decrypting reader for Grim Dawn save files (.gdc character, .gst/.gsh stash). */
export class SaveReader {
  readonly d: Buffer;
  p = 0;
  key: number;
  private table = new Uint32Array(256);
  private blocks: number[] = [];

  constructor(data: Buffer) {
    this.d = data;
    let k = (data.readUInt32LE(0) ^ 0x55555555) >>> 0;
    this.p = 4;
    this.key = k;
    for (let i = 0; i < 256; i++) {
      k = ((k >>> 1) | (k << 31)) >>> 0;
      k = Math.imul(k, 39916801) >>> 0;
      this.table[i] = k;
    }
  }

  get eof(): boolean {
    return this.p >= this.d.length;
  }

  /** Read an int without advancing the key (used for block lengths and end markers). */
  nextInt(): number {
    if (this.p + 4 > this.d.length) throw new Error('the file ends too soon');
    const v = (this.d.readUInt32LE(this.p) ^ this.key) >>> 0;
    this.p += 4;
    return v;
  }

  int(): number {
    if (this.p + 4 > this.d.length) throw new Error('the file ends too soon');
    const raw = this.d.readUInt32LE(this.p);
    const v = (raw ^ this.key) >>> 0;
    for (let i = 0; i < 4; i++) this.key = (this.key ^ this.table[this.d[this.p + i]]) >>> 0;
    this.p += 4;
    return v;
  }

  byte(): number {
    if (this.p >= this.d.length) throw new Error('the file ends too soon');
    const b = this.d[this.p++];
    const v = (b ^ this.key) & 0xff;
    this.key = (this.key ^ this.table[b]) >>> 0;
    return v;
  }

  float(): number {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(this.int());
    return b.readFloatLE(0);
  }

  bytes(n: number): Buffer {
    if (n < 0 || this.p + n > this.d.length) throw new Error('the file ends too soon');
    const out = Buffer.alloc(n);
    for (let i = 0; i < n; i++) out[i] = this.byte();
    return out;
  }

  str(): string {
    const n = this.int();
    if (n > 65536) throw new Error(`string too long (${n}) at ${this.p}`);
    return this.bytes(n).toString('latin1');
  }

  wstr(): string {
    const n = this.int();
    if (n > 65536) throw new Error(`wide string too long (${n}) at ${this.p}`);
    return this.bytes(n * 2).toString('utf16le');
  }

  /**
   * A field that is either an int or a record-path string. An empty string and int 0
   * have the same encoding, so this round-trips byte-exactly either way.
   */
  intOrRecord(): number | string {
    const n = this.int();
    if (n >= 8 && n <= 300 && this.p + n <= this.d.length) {
      const sk = this.key;
      const sp = this.p;
      const bs = this.bytes(n);
      if (bs.subarray(0, 8).toString('latin1') === 'records/') return bs.toString('latin1');
      this.key = sk;
      this.p = sp;
    }
    return n;
  }

  blockStart(): { id: number; len: number; end: number } {
    const id = this.int();
    const len = this.nextInt();
    const end = this.p + len;
    // a block that says it runs past the end of the file is not one
    if (end + 4 > this.d.length) throw new Error(`block ${id} runs past the end of the file`);
    this.blocks.push(end);
    return { id, len, end };
  }

  /** End a block. Returns the number of bytes that were left unread (0 when fully parsed). */
  blockEnd(): number {
    const end = this.blocks.pop()!;
    let skipped = 0;
    if (this.p > end) throw new Error(`read past block end (pos ${this.p}, end ${end})`);
    while (this.p < end) {
      this.byte();
      skipped++;
    }
    const z = this.nextInt();
    if (z !== 0) throw new Error(`bad block end marker ${z} at ${this.p}`);
    return skipped;
  }
}
