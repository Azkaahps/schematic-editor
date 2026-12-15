import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { Grid, xxhash64, foldEvents, type GridEvent } from "../../src/executor/grid";
import type { BlockRegistry, Box, Vec3 } from "../../src/executor/types";

const BOUNDS: Box = { from: { x: 0, y: 0, z: 0 }, to: { x: 31, y: 31, z: 31 } };
const AIR_RT = 0;

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

describe("xxhash64 (test vector kanonik v0.8, diverifikasi vs xxhash-wasm)", () => {
  it("vector seed 0", () => {
    expect(xxhash64(enc(""))).toBe("ef46db3751d8e999"); // 0 byte
    expect(xxhash64(enc("a"))).toBe("d24ec4f1a98c6e5b"); // tail 1 byte
    expect(xxhash64(enc("abc"))).toBe("44bc2cf5ad770999"); // tail 3 byte
    expect(xxhash64(enc("hello world"))).toBe("45ab6734b21e6968"); // 8 + tail 3
    expect(xxhash64(enc("12345678901234567890"))).toBe("ebab9f9f8b4ae622"); // 8+8+4
    expect(xxhash64(enc("The quick brown fox jumps over the lazy dog"))).toBe("0b242d361fda71bc"); // 5x8 + tail 3
  });

  it("deterministik + sensitif terhadap isi", () => {
    const a = xxhash64(enc("hello"));
    const b = xxhash64(enc("hello"));
    const c = xxhash64(enc("hellp"));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("Grid: get/set/rev", () => {
  it("kosong: get → null, rev 0", () => {
    const g = new Grid(BOUNDS);
    expect(g.get({ x: 0, y: 0, z: 0 })).toBeNull();
    expect(g.rev).toBe(0);
    expect(g.size).toBe(0);
  });

  it("set/get roundtrip, termasuk koordinat negatif", () => {
    const g = new Grid({ from: { x: -10, y: -5, z: -4 }, to: { x: 10, y: 5, z: 4 } });
    g.set({ x: -10, y: -5, z: -4 }, 42);
    g.set({ x: 10, y: 5, z: 4 }, 7);
    g.set({ x: 0, y: 0, z: 0 }, 99);
    expect(g.get({ x: -10, y: -5, z: -4 })).toBe(42);
    expect(g.get({ x: 10, y: 5, z: 4 })).toBe(7);
    expect(g.get({ x: 0, y: 0, z: 0 })).toBe(99);
    expect(g.get({ x: 1, y: 0, z: 0 })).toBeNull();
  });

  it("set air → sel dihapus (tidak disimpan)", () => {
    const g = new Grid(BOUNDS);
    g.set({ x: 1, y: 1, z: 1 }, 5);
    g.set({ x: 1, y: 1, z: 1 }, AIR_RT);
    expect(g.get({ x: 1, y: 1, z: 1 })).toBeNull();
    expect(g.size).toBe(0);
  });

  it("rev naik hanya saat ada perubahan nyata (idempoten aman)", () => {
    const g = new Grid(BOUNDS);
    g.set({ x: 0, y: 0, z: 0 }, 5);
    const rev1 = g.rev;
    g.set({ x: 0, y: 0, z: 0 }, 5); // nilai sama
    expect(g.rev).toBe(rev1);
    g.set({ x: 0, y: 0, z: 0 }, 6); // nilai beda
    expect(g.rev).toBe(rev1 + 1);
  });
});

describe("Grid: bounds & rekey", () => {
  it("blok di luar bounds awal → bounds tumbuh, data lama tetap terbaca", () => {
    const g = new Grid({ from: { x: 0, y: 0, z: 0 }, to: { x: 2, y: 2, z: 2 } });
    g.set({ x: 1, y: 1, z: 1 }, 11);
    g.set({ x: 100, y: 0, z: 0 }, 22); // trigger rekey
    expect(g.get({ x: 1, y: 1, z: 1 })).toBe(11);
    expect(g.get({ x: 100, y: 0, z: 0 })).toBe(22);
    expect(g.get({ x: 50, y: 0, z: 0 })).toBeNull();
    const b = g.bounds;
    expect((b as Box).to.x).toBeGreaterThanOrEqual(100);
  });

  it("grid tanpa bounds awal: set pertama menentukan 1 sel, lalu tumbuh", () => {
    const g = new Grid();
    g.set({ x: 5, y: 5, z: 5 }, 9);
    expect(g.get({ x: 5, y: 5, z: 5 })).toBe(9);
    g.set({ x: -5, y: 0, z: 0 }, 3);
    expect(g.get({ x: 5, y: 5, z: 5 })).toBe(9);
    expect(g.get({ x: -5, y: 0, z: 0 })).toBe(3);
  });
});

describe("regionHash (chunk 32³, inkremental)", () => {
  it("hash stabil untuk konten sama, berubah saat satu sel berubah", () => {
    const a = new Grid(BOUNDS);
    const b = new Grid(BOUNDS);
    a.set({ x: 1, y: 2, z: 3 }, 100);
    b.set({ x: 1, y: 2, z: 3 }, 100);
    const box: Box = { from: { x: 0, y: 0, z: 0 }, to: { x: 63, y: 63, z: 63 } };
    expect(a.regionHash(box)).toBe(b.regionHash(box));
    b.set({ x: 5, y: 5, z: 5 }, 200);
    expect(a.regionHash(box)).not.toBe(b.regionHash(box));
  });

  it("perubahan di luar region tidak mengubah hash region itu (inkremental)", () => {
    const g = new Grid(BOUNDS);
    g.set({ x: 0, y: 0, z: 0 }, 100);
    const boxA: Box = { from: { x: 0, y: 0, z: 0 }, to: { x: 5, y: 5, z: 5 } };
    const boxB: Box = { from: { x: 40, y: 40, z: 40 }, to: { x: 63, y: 63, z: 63 } };
    const h1 = g.regionHash(boxA);
    g.set({ x: 50, y: 50, z: 50 }, 300); // chunk lain
    expect(g.regionHash(boxA)).toBe(h1);
    g.set({ x: 1, y: 1, z: 1 }, 400); // dalam boxA
    expect(g.regionHash(boxA)).not.toBe(h1);
    void boxB;
  });

  it("region hash beda untuk konten di chunk berbeda dengan isi sama", () => {
    const a = new Grid(BOUNDS);
    a.set({ x: 1, y: 0, z: 0 }, 5);
    const b2 = new Grid(BOUNDS);
    b2.set({ x: 33, y: 0, z: 0 }, 5); // chunk tetangga (1,0,0)
    const boxOf = (c: Vec3): Box => ({ from: c, to: c });
    expect(a.regionHash(boxOf({ x: 1, y: 0, z: 0 }))).not.toBe(b2.regionHash(boxOf({ x: 33, y: 0, z: 0 })));
  });
});

describe("foldEvents (event sourcing replay, blok = {name,props})", () => {
  // stub registry minimal: nama → runtimeId
  const stubReg = (names: Record<string, number>): BlockRegistry => ({
    version: "stub",
    sourceHash: "s",
    get: (n) => {
      const rt = names[n];
      return rt === undefined ? undefined : { name: n, runtimeId: rt, minStateId: rt, maxStateId: rt, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "block", fullCube: true };
    },
    idOf: () => undefined,
    decode: () => undefined,
    encode: () => undefined,
    suggest: () => [],
  });
  const reg = stubReg({ "minecraft:block_x": 10, "minecraft:block_y": 20 });

  it("fold = hasil inkremental yang sama", () => {
    const g = new Grid(BOUNDS);
    const events: GridEvent[] = [];
    const apply = (e: GridEvent) => {
      for (const op of e.ops) {
        const c = { x: op.x, y: op.y, z: op.z };
        const rt = op.to ? reg.get(op.to.name)!.runtimeId : 0;
        g.set(c, rt);
      }
      events.push(e);
    };
    apply({ rev: 1, planId: "p1", idempotencyKey: "k1", ops: [{ x: 0, y: 0, z: 0, from: null, to: { name: "minecraft:block_x", props: {} } }] });
    apply({
      rev: 2,
      planId: "p2",
      idempotencyKey: "k2",
      ops: [
        { x: 0, y: 0, z: 0, from: { name: "minecraft:block_x", props: {} }, to: null },
        { x: 1, y: 1, z: 1, from: null, to: { name: "minecraft:block_y", props: {} } },
      ],
    });

    const folded = foldEvents(events, reg, BOUNDS);
    expect(folded.get({ x: 0, y: 0, z: 0 })).toBeNull();
    expect(folded.get({ x: 1, y: 1, z: 1 })).toBe(20);
    expect(folded.rev).toBe(2);
    expect(folded.size).toBe(1);
  });

  it("event dengan nilai sama tidak menaikkan rev", () => {
    const g = new Grid(BOUNDS);
    g.set({ x: 2, y: 2, z: 2 }, 7);
    const events: GridEvent[] = [
      { rev: 1, planId: null, idempotencyKey: null, ops: [{ x: 2, y: 2, z: 2, from: { name: "minecraft:block_x", props: {} }, to: { name: "minecraft:block_x", props: {} } }] },
    ];
    const folded = foldEvents(events, stubReg({ "minecraft:block_x": 7 }), BOUNDS, g.rev);
    expect(folded.get({ x: 2, y: 2, z: 2 })).toBe(7);
    expect(folded.rev).toBe(1);
  });
});

describe("property: Grid vs model referensi", () => {
  it("sequence acak set/delete = model naif (Map koordinat)", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            x: fc.integer({ min: -8, max: 8 }),
            y: fc.integer({ min: -8, max: 8 }),
            z: fc.integer({ min: -8, max: 8 }),
            rt: fc.integer({ min: 1, max: 5000 }),
            del: fc.boolean(),
          }),
          { maxLength: 120 },
        ),
        (ops) => {
          const bounds: Box = { from: { x: -10, y: -10, z: -10 }, to: { x: 10, y: 10, z: 10 } };
          const g = new Grid(bounds);
          const ref = new Map<string, number>();
          for (const op of ops) {
            const c = { x: op.x, y: op.y, z: op.z };
            const k = `${c.x},${c.y},${c.z}`;
            if (op.del) {
              g.set(c, AIR_RT);
              ref.delete(k);
            } else {
              g.set(c, op.rt);
              ref.set(k, op.rt);
            }
          }
          for (const [k, rt] of ref) {
            const [x, y, z] = k.split(",").map(Number);
            if (g.get({ x: x!, y: y!, z: z! }) !== rt) {
              return false;
            }
          }
          expect(g.size).toBe(ref.size);
          return true;
        },
      ),
    );
  });

  it("hash region konsisten untuk konten acak yang sama", () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ x: fc.integer({ min: 0, max: 95 }), y: fc.integer({ min: 0, max: 31 }), z: fc.integer({ min: 0, max: 95 }), rt: fc.integer({ min: 1, max: 30000 }) }), { maxLength: 200 }),
        (ops) => {
          const box: Box = { from: { x: 0, y: 0, z: 0 }, to: { x: 100, y: 40, z: 100 } };
          const a = new Grid({ from: { x: 0, y: 0, z: 0 }, to: { x: 120, y: 60, z: 120 } });
          const b = new Grid({ from: { x: 0, y: 0, z: 0 }, to: { x: 120, y: 60, z: 120 } });
          for (const op of ops) {
            a.set({ x: op.x, y: op.y, z: op.z }, op.rt);
            b.set({ x: op.x, y: op.y, z: op.z }, op.rt);
          }
          return a.regionHash(box) === b.regionHash(box);
        },
      ),
    );
  });
});