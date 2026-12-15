import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { expandAll, applyAnchor, type ExpandCtx } from "../../src/executor/expand";
import { decodeState, encodeState } from "../../src/executor/registry";
import { LIMITS, WORLD_ANCHOR, type Anchor, type BlockDef, type BlockRegistry, type Op, type Vec3 } from "../../src/executor/types";

// ── stub registry (implementasi nyata menyusul di langkah 3) ──
const STUB_REGISTRY: BlockRegistry = {
  version: "stub-1.0",
  get(name: string): BlockDef | undefined {
    const map: Record<string, BlockDef> = {
      "minecraft:air": { name: "minecraft:air", runtimeId: 0, minStateId: 0, maxStateId: 0, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "empty", fullCube: false },
      "minecraft:stone_bricks": { name: "minecraft:stone_bricks", runtimeId: 2401, minStateId: 2401, maxStateId: 2401, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "block", fullCube: true },
      "minecraft:stone": { name: "minecraft:stone", runtimeId: 1, minStateId: 1, maxStateId: 1, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "block", fullCube: true },
      "minecraft:oak_stairs": {
        name: "minecraft:oak_stairs",
        runtimeId: 3918,
        minStateId: 3907,
        maxStateId: 3986,
        states: { facing: ["north", "south", "east", "west"], half: ["top", "bottom"], waterlogged: ["true", "false"] },
        stateDecode: [
          { name: "facing", numValues: 4 },
          { name: "half", numValues: 2 },
          { name: "waterlogged", numValues: 2 },
        ],
        defaultProps: { facing: "north", half: "bottom", waterlogged: "false" },
        boundingBox: "block", fullCube: true,
      },
    };
    return map[name];
  },
  idOf(runtimeId: number): string | undefined {
    const m: Record<number, string> = { 0: "minecraft:air", 1: "minecraft:stone", 2401: "minecraft:stone_bricks" };
    return m[runtimeId];
  },
  decode(runtimeId: number): { name: string; props: Record<string, string> } | undefined {
    const name = this.idOf(runtimeId);
    if (!name) return undefined;
    const def = this.get(name)!;
    return { name, props: decodeState(def, runtimeId) };
  },
  encode(name: string, props: Record<string, string>): number | undefined {
    const def = this.get(name);
    if (!def) return undefined;
    const rt = encodeState(def, props);
    return rt !== undefined && rt <= def.maxStateId ? rt : undefined;
  },
  suggest(name: string, limit = 5): string[] {
    return ["minecraft:stone_bricks"].slice(0, limit);
  },
  sourceHash: "stub-1",
};

const ctx: ExpandCtx = { anchors: {}, palette: {}, registry: STUB_REGISTRY, maxExpanded: LIMITS.MAX_EXPANDED_BLOCKS_PER_PLAN };
const STONE = { id: "minecraft:stone_bricks" };
const opx = (o: Record<string, unknown>): Op => o as unknown as unknown as Op;
const place = (at: Vec3, block: Record<string, unknown> = STONE): Op => opx({ type: "place", at, block });

const sortCells = (cells: Vec3[]): string[] => cells.map((c) => `${c.x},${c.y},${c.z}`).sort();

describe("expand: place & anchor transform", () => {
  it("place satu sel di world anchor", () => {
    const r = expandAll([place({ x: 0, y: 0, z: 0 })], ctx);
    expect(r.error).toBeUndefined();
    expect(r.placements).toHaveLength(1);
    expect(r.placements[0]!.coord).toEqual({ x: 0, y: 0, z: 0 });
    expect(r.placements[0]!.block.name).toBe("minecraft:stone_bricks");
  });

  it("rotasi 90 (CW dari atas) mengubah (1,0,0) → (0,0,1) relatif origin", () => {
    const anchor: Anchor = { origin: { x: 10, y: 0, z: 0 }, rotationY: 90, mirrorX: false };
    const r = expandAll([opx({ type: "place", anchor: "a", at: { x: 1, y: 0, z: 0 }, block: STONE })], {
      ...ctx,
      anchors: { a: anchor },
    });
    expect(r.placements[0]!.coord).toEqual({ x: 10, y: 0, z: 1 });
  });

  it("mirrorX memantulkan x: (2,0,0) + origin(10,0,0) → (8,0,0)", () => {
    const anchor: Anchor = { origin: { x: 10, y: 0, z: 0 }, rotationY: 0, mirrorX: true };
    const r = expandAll([opx({ type: "place", anchor: "a", at: { x: 2, y: 0, z: 0 }, block: STONE })], {
      ...ctx,
      anchors: { a: anchor },
    });
    expect(r.placements[0]!.coord).toEqual({ x: 8, y: 0, z: 0 });
  });

  it("anchor tak dikenal → unknown-anchor", () => {
    const op = { type: "place", anchor: "a", at: { x: 0, y: 0, z: 0 }, block: STONE } as unknown as Op;
    const r = expandAll([op], ctx);
    expect(r.error?.kind).toBe("unknown-anchor");
  });
});

describe("expand: box", () => {
  it("solid volume = (dx+1)(dy+1)(dz+1)", () => {
    const r = expandAll([{ type: "box", from: { x: 0, y: 0, z: 0 }, to: { x: 3, y: 2, z: 1 }, block: STONE } as unknown as Op], ctx);
    expect(r.placements).toHaveLength(24);
  });

  it("hollow 5³ = volume − interior = 98", () => {
    const r = expandAll([{ type: "box", from: { x: 0, y: 0, z: 0 }, to: { x: 4, y: 4, z: 4 }, mode: "hollow", block: STONE } as unknown as Op], ctx);
    expect(r.placements).toHaveLength(125 - 27);
  });

  it("outline 3³ = 12 rusuk = 20 sel distinct (8 sudut + 12 tengah rusuk)", () => {
    const r = expandAll([{ type: "box", from: { x: 0, y: 0, z: 0 }, to: { x: 2, y: 2, z: 2 }, mode: "outline", block: STONE } as unknown as Op], ctx);
    expect(r.placements).toHaveLength(20);
  });

  it("from/to urutan terbalik dinormalisasi", () => {
    const a = expandAll([{ type: "box", from: { x: 0, y: 0, z: 0 }, to: { x: 2, y: 0, z: 2 }, block: STONE } as unknown as Op], ctx);
    const b = expandAll([{ type: "box", from: { x: 2, y: 0, z: 2 }, to: { x: 0, y: 0, z: 0 }, block: STONE } as unknown as Op], ctx);
    expect(a.placements).toHaveLength(b.placements.length);
  });
});

describe("expand: walls (SPEC: extent Y = from.y..to.y)", () => {
  it("footprint 3×3, tinggi 2 → perimeter 8 × 2 = 16, tanpa lantai/atap", () => {
    const r = expandAll([{ type: "walls", from: { x: 0, y: 0, z: 0 }, to: { x: 2, y: 1, z: 2 }, block: STONE } as unknown as Op], ctx);
    expect(r.placements).toHaveLength(16);
    const keys = new Set(r.placements.map((p) => `${p.coord.x},${p.coord.y},${p.coord.z}`));
    expect(keys.has("1,0,1")).toBe(false); // interior
    expect(keys.has("1,1,1")).toBe(false); // interior lapis atas
    expect(keys.has("0,0,2")).toBe(true);  // pojok dinding
    expect(keys.has("0,1,2")).toBe(true);  // pojok dinding lapis atas
  });

  it("satu lapis = from.y == to.y", () => {
    const r = expandAll([{ type: "walls", from: { x: 0, y: 5, z: 0 }, to: { x: 2, y: 5, z: 2 }, block: STONE } as unknown as Op], ctx);
    expect(r.placements).toHaveLength(8);
    expect(r.placements.every((p) => p.coord.y === 5)).toBe(true);
  });

  it("footprint 1×1 → degenerate-shape", () => {
    const r = expandAll([{ type: "walls", from: { x: 0, y: 0, z: 0 }, to: { x: 0, y: 2, z: 0 }, block: STONE } as unknown as Op], ctx);
    expect(r.error?.kind).toBe("degenerate-shape");
    expect(r.error?.opIndex).toBe(0);
  });

  it("tetap 4 sisi setelah rotasi 90", () => {
    const anchor: Anchor = { origin: { x: 0, y: 0, z: 0 }, rotationY: 90, mirrorX: false };
    const r = expandAll(
      [{ type: "walls", anchor: "a", from: { x: 0, y: 0, z: 0 }, to: { x: 2, y: 1, z: 2 }, block: STONE } as unknown as Op],
      { ...ctx, anchors: { a: anchor } },
    );
    expect(r.placements).toHaveLength(16);
  });
});

describe("expand: line (Bresenham 3D inklusif)", () => {
  it("(0,0,0)→(5,3,0): 6 sel, endpoint masuk, tanpa gap", () => {
    const r = expandAll([{ type: "line", from: { x: 0, y: 0, z: 0 }, to: { x: 5, y: 3, z: 0 }, block: STONE } as unknown as Op], ctx);
    const cells = r.placements.map((p) => p.coord);
    expect(cells).toHaveLength(6);
    expect(cells[0]).toEqual({ x: 0, y: 0, z: 0 });
    expect(cells.at(-1)).toEqual({ x: 5, y: 3, z: 0 });
    for (let i = 1; i < cells.length; i++) {
      const a = cells[i - 1]!, b = cells[i]!;
      expect(Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z))).toBeLessThanOrEqual(1);
    }
  });

  it("from==to → 1 sel", () => {
    const r = expandAll([{ type: "line", from: { x: 2, y: 2, z: 2 }, to: { x: 2, y: 2, z: 2 }, block: STONE } as unknown as Op], ctx);
    expect(r.placements).toHaveLength(1);
  });
});

describe("expand: cylinder", () => {
  it("solid r=2 h=3: lingkaran 13 sel × 3 = 39", () => {
    const r = expandAll([{ type: "cylinder", base: { x: 0, y: 10, z: 0 }, radius: 2, height: 3, block: STONE } as unknown as Op], ctx);
    expect(r.placements).toHaveLength(39);
  });

  it("hollow r=3: cincin tebal 1 = 16 sel per lapis", () => {
    const r = expandAll([{ type: "cylinder", base: { x: 0, y: 0, z: 0 }, radius: 3, height: 1, mode: "hollow", block: STONE } as unknown as Op], ctx);
    expect(r.placements).toHaveLength(16);
    const keys = sortCells(r.placements.map((p) => p.coord));
    expect(keys).toContain("0,0,3");
    expect(keys).not.toContain("1,0,1"); // dalam cincin
  });
});

describe("expand: palette & block resolution", () => {
  it("$ALIAS di-resolve, default props diisi, props kanonik terurut", () => {
    const r = expandAll([{ type: "place", at: { x: 0, y: 0, z: 0 }, block: "$STAIR" } as unknown as Op], {
      ...ctx,
      palette: { $STAIR: { id: "minecraft:oak_stairs", props: { facing: "east" } } },
    });
    expect(r.error).toBeUndefined();
    const b = r.placements[0]!.block;
    expect(b.name).toBe("minecraft:oak_stairs");
    expect(Object.keys(b.props)).toEqual(["facing", "half", "waterlogged"]); // kanonik terurut
    expect(b.props).toEqual({ facing: "east", half: "bottom", waterlogged: "false" });
  });

  it("alias tak dikenal → unknown-alias", () => {
    const r = expandAll([{ type: "place", at: { x: 0, y: 0, z: 0 }, block: "$NOPE" } as unknown as Op], ctx);
    expect(r.error?.kind).toBe("unknown-alias");
  });

  it("blok tak dikenal → unknown-block + suggestions", () => {
    const r = expandAll([{ type: "place", at: { x: 0, y: 0, z: 0 }, block: { id: "minecraft:not_a_block" } } as unknown as Op], ctx);
    expect(r.error?.kind).toBe("unknown-block");
    expect((r.error as { suggestions: string[] }).suggestions.length).toBeGreaterThan(0);
  });

  it("nilai prop tak diizinkan → invalid-property-value dengan allowedValues", () => {
    const r = expandAll([{ type: "place", at: { x: 0, y: 0, z: 0 }, block: { id: "minecraft:oak_stairs", props: { facing: "up" } } } as unknown as Op], ctx);
    expect(r.error?.kind).toBe("invalid-property-value");
    expect((r.error as { allowedValues: string[] }).allowedValues).toContain("north");
  });

  it("prop tak dikenal → invalid-property", () => {
    const r = expandAll([{ type: "place", at: { x: 0, y: 0, z: 0 }, block: { id: "minecraft:oak_stairs", props: { color: "red" } } } as unknown as Op], ctx);
    expect(r.error?.kind).toBe("invalid-property");
  });
});

describe("expand: limit & determinisme", () => {
  it("early-abort saat expanded > max (streaming, bukan materialize dulu)", () => {
    const r = expandAll(
      [{ type: "box", from: { x: 0, y: 0, z: 0 }, to: { x: 99, y: 99, z: 99 }, block: STONE } as unknown as Op],
      { ...ctx, maxExpanded: 5000 },
    );
    expect(r.error?.kind).toBe("limit-exceeded");
    expect((r.error as { limit: string }).limit).toBe("expanded-blocks");
    expect(r.placements.length).toBeLessThanOrEqual(5001);
  });

  it("input sama → output identik (deterministik)", () => {
    const ops: Op[] = [
      { type: "box", from: { x: 0, y: 0, z: 0 }, to: { x: 4, y: 4, z: 4 }, mode: "hollow", block: STONE } as unknown as Op,
      { type: "line", from: { x: 0, y: 0, z: 0 }, to: { x: 9, y: 4, z: 2 }, block: STONE } as unknown as Op,
    ];
    const a = expandAll(ops, ctx);
    const b = expandAll(ops, ctx);
    expect(a).toEqual(b);
  });
});

describe("property: transform anchor", () => {
  it("rotasi 4×90 = identitas (origin bukan nol → translate menumpuk 4×)", () => {
    fc.assert(
      fc.property(fc.integer({ min: -50, max: 50 }), fc.integer({ min: -50, max: 50 }), fc.integer({ min: -50, max: 50 }), (x, y, z) => {
        const origin: Anchor["origin"] = { x: 13, y: 7, z: -5 };
        let p: Vec3 = { x, y, z };
        for (let i = 0; i < 4; i++) p = applyAnchor(p, { origin, rotationY: 90, mirrorX: false });
        // rotasi 4×90 = identitas; translate x/z saling meniadakan (t+Rt+R²t+R³t=0), y menumpuk 4×
        expect(p).toEqual({ x, y: y + 7 * 4, z });
      }),
    );
  });

  it("rotasi penuh dengan origin netral = identitas", () => {
    fc.assert(
      fc.property(fc.integer({ min: -20, max: 20 }), fc.integer({ min: -20, max: 20 }), fc.integer({ min: -20, max: 20 }), (x, y, z) => {
        let p: Vec3 = { x, y, z };
        for (let i = 0; i < 4; i++) p = applyAnchor(p, { origin: { x: 0, y: 0, z: 0 }, rotationY: 90, mirrorX: false });
        expect(p).toEqual({ x, y, z });
      }),
    );
  });

  it("mirror∘mirror = identitas", () => {
    fc.assert(
      fc.property(fc.integer({ min: -20, max: 20 }), fc.integer({ min: -20, max: 20 }), fc.integer({ min: -20, max: 20 }), (x, y, z) => {
        const p1 = applyAnchor({ x, y, z }, { origin: { x: 0, y: 0, z: 0 }, rotationY: 0, mirrorX: true });
        const p2 = applyAnchor(p1, { origin: { x: 0, y: 0, z: 0 }, rotationY: 0, mirrorX: true });
        expect(p2).toEqual({ x, y, z });
      }),
    );
  });

  it("urutan sel deterministik z,y,x naik", () => {
    const r = expandAll([{ type: "box", from: { x: 0, y: 0, z: 0 }, to: { x: 2, y: 2, z: 2 }, block: STONE } as unknown as Op], ctx);
    const coords = r.placements.map((p) => p.coord);
    for (let i = 1; i < coords.length; i++) {
      const a = coords[i - 1]!, b = coords[i]!;
      const zyx = (c: Vec3) => `${c.z}`.padStart(5, "0") + `${c.y}`.padStart(5, "0") + `${c.x}`.padStart(5, "0");
      expect(zyx(a) <= zyx(b)).toBe(true);
    }
  });
});
