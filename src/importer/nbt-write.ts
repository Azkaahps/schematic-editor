/**
 * nbt-write — writer NBT MINIMAL (big-endian) browser-clean, menggantikan
 * prismarine-nbt di exporter. Menerima struktur tag {type, value} yang sama
 * dengan nbt-read: compound/int/short/byte/string/list/byteArray/intArray/
 * longArray.
 */
type Tag = { type: string; value: unknown };
export type RawTag = Tag;

const utf8 = new TextEncoder();

class Writer {
  private parts: number[] = [];
  push(...b: number[]): void {
    this.parts.push(...b);
  }
  str(s: string): void {
    const b = utf8.encode(s);
    this.push(b.length >> 8, b.length & 0xff, ...b);
  }
  tagName(name: string): void {
    this.str(name);
  }
  build(): Uint8Array {
    return new Uint8Array(this.parts);
  }
}

function writePayload(w: Writer, t: Tag): void {
  switch (t.type) {
    case "byte": w.push(Number(t.value) & 0xff); break;
    case "short": {
      const v = Number(t.value);
      w.push((v >> 8) & 0xff, v & 0xff);
      break;
    }
    case "int": {
      const v = Number(t.value) >>> 0;
      w.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
      break;
    }
    case "long": {
      const v = BigInt(t.value as bigint);
      w.push(...[...Array(8)].map((_, i) => Number((v >> BigInt(56 - i * 8)) & 0xffn)));
      break;
    }
    case "float": {
      const b = new Uint8Array(4);
      new DataView(b.buffer).setFloat32(0, Number(t.value), false);
      w.push(...b);
      break;
    }
    case "double": {
      const b = new Uint8Array(8);
      new DataView(b.buffer).setFloat64(0, Number(t.value), false);
      w.push(...b);
      break;
    }
    case "byteArray": {
      const arr = t.value instanceof Uint8Array ? t.value : new Uint8Array((t.value as number[]).map(Number));
      w.push((arr.length >> 24) & 0xff, (arr.length >> 16) & 0xff, (arr.length >> 8) & 0xff, arr.length & 0xff, ...arr);
      break;
    }
    case "string": w.str(String(t.value)); break;
    case "list": {
      const listVal = t.value as { type: string; value: Tag[] };
      const items = listVal.value;
      // id tag elemen (dari item pertama; list kosong → compound)
      const id = items.length ? TAG_ID[items[0]!.type] ?? 10 : 10;
      w.push(id);
      w.push((items.length >> 24) & 0xff, (items.length >> 16) & 0xff, (items.length >> 8) & 0xff, items.length & 0xff);
      for (const it of items) {
        // item list-of-compound = plain object (record of tags) → bungkus jadi tag compound
        if (id === 10 && !(it && typeof it === "object" && "type" in it)) writePayload(w, { type: "compound", value: it as Record<string, Tag> });
        else writePayload(w, it as Tag);
      }
      break;
    }
    case "compound": {
      const val = t.value as Record<string, Tag>;
      for (const [k, v] of Object.entries(val)) {
        const id = TAG_ID[v.type];
        if (id === undefined) throw new Error(`nbt-write: tag tak dikenal ${v.type}`);
        w.push(id);
        w.tagName(k);
        writePayload(w, v);
      }
      w.push(0); // TAG_End
      break;
    }
    case "intArray": {
      const arr = t.value as number[];
      w.push((arr.length >> 24) & 0xff, (arr.length >> 16) & 0xff, (arr.length >> 8) & 0xff, arr.length & 0xff);
      for (const v of arr) {
        const u = Number(v) >>> 0;
        w.push((u >>> 24) & 0xff, (u >>> 16) & 0xff, (u >>> 8) & 0xff, u & 0xff);
      }
      break;
    }
    case "longArray": {
      const arr = t.value as bigint[];
      w.push((arr.length >> 24) & 0xff, (arr.length >> 16) & 0xff, (arr.length >> 8) & 0xff, arr.length & 0xff);
      for (const v of arr) {
        const b = BigInt(v);
        for (let i = 0; i < 8; i++) w.push(Number((b >> BigInt(56 - i * 8)) & 0xffn));
      }
      break;
    }
    default: throw new Error(`nbt-write: tag tak dikenal ${t.type}`);
  }
}

const TAG_ID: Record<string, number> = {
  byte: 1, short: 2, int: 3, long: 4, float: 5, double: 6, byteArray: 7, string: 8, list: 9, compound: 10, intArray: 11, longArray: 12,
};

/** Root: tag byte (10) + nama + payload compound. */
export function writeNbtRoot(name: string, value: Record<string, Tag>): Uint8Array {
  const w = new Writer();
  w.push(10);
  w.str(name);
  writePayload(w, { type: "compound", value });
  return w.build();
}
