/**
 * nbt-read — parser NBT MINIMAL (big-endian) browser-clean, menggantikan
 * prismarine-nbt di importer. Menangani tag yang dipakai format skematik:
 * compound/list/string/int/short/byte/long/float/double/intArray/byteArray/
 * longArray. Hasil = objek polos (simplify-style).
 */
export type TagId =
  | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;

export interface NbtRoot {
  name: string;
  value: unknown;
}

const utf8 = new TextDecoder();

class Reader {
  private dv: DataView;
  private off = 0;
  constructor(private buf: Uint8Array) {
    this.dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  u8(): number {
    return this.buf[this.off++]!;
  }
  i16(): number {
    const v = this.dv.getInt16(this.off, false);
    this.off += 2;
    return v;
  }
  i32(): number {
    const v = this.dv.getInt32(this.off, false);
    this.off += 4;
    return v;
  }
  i64(): bigint {
    const v = this.dv.getBigInt64(this.off, false);
    this.off += 8;
    return v;
  }
  f32(): number {
    const v = this.dv.getFloat32(this.off, false);
    this.off += 4;
    return v;
  }
  f64(): number {
    const v = this.dv.getFloat64(this.off, false);
    this.off += 8;
    return v;
  }
  bytes(n: number): Uint8Array {
    const v = this.buf.slice(this.off, this.off + n);
    this.off += n;
    return v;
  }
  str(): string {
    const len = this.i16();
    return utf8.decode(this.bytes(len));
  }
  get pos(): number {
    return this.off;
  }
}

function readPayload(r: Reader, type: number): unknown {
  switch (type) {
    case 1: return r.u8();
    case 2: return r.i16();
    case 3: return r.i32();
    case 4: return r.i64();
    case 5: return r.f32();
    case 6: return r.f64();
    case 7: return [...r.bytes(r.i32())]; // byteArray → number[]
    case 8: return r.str();
    case 9: {
      const elemType = r.u8();
      const len = r.i32();
      const out: unknown[] = [];
      for (let i = 0; i < len; i++) out.push(readPayload(r, elemType));
      return out;
    }
    case 10: {
      const out: Record<string, unknown> = {};
      for (;;) {
        const t = r.u8();
        if (t === 0) break; // TAG_End
        const name = r.str();
        out[name] = readPayload(r, t);
      }
      return out;
    }
    case 11: {
      // intArray: baca int32 per elemen
      const n = r.i32();
      const out: number[] = [];
      for (let i = 0; i < n; i++) out.push(r.i32());
      return out;
    }
    case 12: {
      const n = r.i32();
      const out: bigint[] = [];
      for (let i = 0; i < n; i++) out.push(r.i64());
      return out;
    }
    default: throw new Error(`nbt: tag tak dikenal ${type}`);
  }
}

/** Parse seluruh berkas NBT (ROOT: tag + nama + compound). */
export function parseNbt(buf: Uint8Array): NbtRoot {
  const r = new Reader(buf);
  const type = r.u8();
  if (type !== 10) throw new Error(`nbt: root bukan compound (${type})`);
  const name = r.str();
  const value = readPayload(r, 10) as Record<string, unknown>;
  return { name, value };
}
