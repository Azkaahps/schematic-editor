import { describe, it, expect } from "vitest";
import { importSchematic, buildNbtFixture, nb, type SchematicFormat } from "../../src/importer/index";
import { createRegistry } from "../../src/executor/registry";

const blk = (name: string, runtimeId: number) => ({ name, runtimeId, minStateId: runtimeId, maxStateId: runtimeId, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "block" as const, fullCube: true });
const REG = createRegistry({
  version: "test",
  blocks: [
    blk("minecraft:air", 0),
    blk("minecraft:stone", 1),
    blk("minecraft:dirt", 2),
    blk("minecraft:oak_planks", 3),
    blk("minecraft:short_grass", 4),
    blk("minecraft:structure_void", 5),
  ],
});
const rt = (name: string): number => REG.get(name)!.runtimeId;

describe("importer: Sponge .schem", () => {
  it("v2 (byte per blok) + Offset diterapkan", async () => {
    const buf = await buildNbtFixture("Schematic", nb.comp({
      Version: nb.int(2),
      Width: nb.int(2),
      Height: nb.int(2),
      Length: nb.int(2),
      Offset: nb.ints([1, 2, 3]),
      Palette: nb.list([{ name: nb.str("minecraft:stone") }, { name: nb.str("minecraft:oak_planks") }]),
      BlockData: nb.bytes([0, 0, 1, 1, 0, 1, 0, 1]), // 2x2x2
    }));
    const r = await importSchematic(buf, REG);
    expect(r.format).toBe("sponge-v2");
    expect(r.size).toEqual({ x: 2, y: 2, z: 2 });
    expect(r.offset).toEqual({ x: 1, y: 2, z: 3 });
    expect(r.placements.length).toBe(8);
    // sel (0,0,0) = palette[0] = stone → coord (1,2,3)
    expect(r.placements.find((p) => p.coord.x === 1 && p.coord.y === 2 && p.coord.z === 3)?.runtimeId).toBe(rt("minecraft:stone"));
    // sel (0,1,0) = palette[1] = planks → coord (1,3,3)
    expect(r.placements.find((p) => p.coord.x === 1 && p.coord.y === 3 && p.coord.z === 3)?.runtimeId).toBe(rt("minecraft:oak_planks"));
  });

  it("v3 (varint BlockData) + alias grass→short_grass", async () => {
    // palette: air(0), grass(1) → alias short_grass
    const buf = await buildNbtFixture("Schematic", nb.comp({
      Version: nb.int(3),
      Width: nb.int(2),
      Height: nb.int(1),
      Length: nb.int(2),
      Offset: nb.ints([0, 64, 0]),
      Palette: nb.list([{ name: nb.str("minecraft:air") }, { name: nb.str("minecraft:grass") }]),
      BlockData: nb.bytes([0, 1, 1, 1]), // varint 1 byte per index (nilai < 128)
    }));
    const r = await importSchematic(buf, REG);
    expect(r.format).toBe("sponge-v3");
    expect(r.placements.length).toBe(3); // air di-skip
    expect(r.unknown).toEqual([]); // grass → ALIAS short_grass, bukan void
    expect(r.placements.every((p) => p.runtimeId === rt("minecraft:short_grass"))).toBe(true);
  });

  it("blok tak dikenal → structure_void + tercatat unknown (bukan crash)", async () => {
    const buf = await buildNbtFixture("Schematic", nb.comp({
      Version: nb.int(2),
      Width: nb.int(1),
      Height: nb.int(1),
      Length: nb.int(1),
      Palette: nb.list([{ name: nb.str("minecraft:future_block_xyz") }]),
      BlockData: nb.bytes([0]),
    }));
    const r = await importSchematic(buf, REG);
    expect(r.placements.length).toBe(1);
    expect(r.placements[0]!.runtimeId).toBe(rt("minecraft:structure_void"));
    expect(r.unknown).toEqual([{ name: "minecraft:future_block_xyz", count: 1 }]);
  });
});

describe("importer: MCEdit .schematic (legacy id)", () => {
  it("Width/Height/Length + Blocks (numeric id) → nama", async () => {
    const buf = await buildNbtFixture("Schematic", nb.comp({
      Width: nb.int(2),
      Height: nb.int(1),
      Length: nb.int(2),
      Blocks: nb.bytes([1, 1, 3, 3]), // stone, stone, dirt, dirt
      Data: nb.bytes([0, 0, 0, 0]),
    }));
    const r = await importSchematic(buf, REG);
    expect(r.format).toBe("mcedit");
    expect(r.placements.length).toBe(4);
    expect(r.placements.find((p) => p.coord.z === 0)?.runtimeId).toBe(rt("minecraft:stone"));
    expect(r.placements.find((p) => p.coord.z === 1)?.runtimeId).toBe(rt("minecraft:dirt"));
  });
});

describe("importer: Litematica .litematic (bitpacked)", () => {
  it("Region: Position+Size+Palette+BlockStates LSB-first", async () => {
    // palette [stone, air, planks] → bits = ceil(log2(3)) = 2
    // sel 4 (2x1x2): indices [0,2,0,2] → longs: 0 | 2<<2 | 0<<4 | 2<<6 = 136
    const buf = await buildNbtFixture("Litematic", nb.comp({
      Regions: nb.comp({
        r1: nb.comp({
          Position: nb.ints([5, 60, 7]),
          Size: nb.ints([2, 1, 2]),
          BlockStatePalette: nb.list([
            { name: nb.str("minecraft:stone") },
            { name: nb.str("minecraft:air") },
            { name: nb.str("minecraft:oak_planks") },
          ]),
          BlockStates: nb.longs([136n]),
        }),
      }),
    }));
    const r = await importSchematic(buf, REG);
    expect(r.format).toBe("litematic");
    expect(r.placements.length).toBe(4);
    expect(r.placements.find((p) => p.coord.x === 5 && p.coord.z === 7)?.runtimeId).toBe(rt("minecraft:stone"));
    expect(r.placements.find((p) => p.coord.x === 6 && p.coord.z === 7)?.runtimeId).toBe(rt("minecraft:oak_planks"));
  });
});

describe("importer: Bedrock .mcstructure (uncompressed NBT)", () => {
  it("palette + block_indices urut x,z,y + origin", async () => {
    const buf = await buildNbtFixture("minecraft:structure", nb.comp({
      size: nb.ints([2, 2, 2]),
      structure_world_origin: nb.ints([100, 63, 200]),
      palette: nb.comp({
        default: nb.comp({
          block_palette: nb.list([
            { name: nb.str("minecraft:air") },
            { name: nb.str("minecraft:stone") },
          ]),
        }),
      }),
      structure: nb.comp({
        block_indices: nb.comp({
          default: nb.ints([1, 1, 1, 1, 0, 0, 0, 0]), // y0 = stone 2x2, y1 = air
        }),
      }),
    }), false);
    const r = await importSchematic(buf, REG);
    expect(r.format).toBe("mcstructure");
    expect(r.placements.length).toBe(4);
    // x tercepat lalu z; y = 0 → origin + (0..1, 0, 0..1)
    for (const p of r.placements) {
      expect(p.runtimeId).toBe(rt("minecraft:stone"));
      expect(p.coord.y).toBe(63);
      expect([100, 101]).toContain(p.coord.x);
      expect([200, 201]).toContain(p.coord.z);
    }
  });
});

describe("importer: export .schem v3 (round-trip)", () => {
  it("export → import → placement identik (round-trip bersih)", async () => {
    const { exportSchematicV3 } = await import("../../src/importer/export");
    const cells = [
      { coord: { x: 3, y: 64, z: 5 }, runtimeId: rt("minecraft:stone") },
      { coord: { x: 4, y: 64, z: 5 }, runtimeId: rt("minecraft:oak_planks") },
      { coord: { x: 3, y: 65, z: 5 }, runtimeId: rt("minecraft:stone") },
    ];
    const buf = await exportSchematicV3(cells as any, REG, { offset: { x: 3, y: 64, z: 5 } });
    const r = await importSchematic(buf, REG);
    expect(r.format).toBe("sponge-v3");
    expect(r.size).toEqual({ x: 2, y: 2, z: 1 });
    expect(r.placements.length).toBe(3);
    const sorted = [...r.placements].sort((a, b) => a.coord.x - b.coord.x || a.coord.y - b.coord.y);
    expect(sorted[0]).toEqual({ coord: { x: 3, y: 64, z: 5 }, runtimeId: rt("minecraft:stone") });
    expect(sorted[1]).toEqual({ coord: { x: 3, y: 65, z: 5 }, runtimeId: rt("minecraft:stone") });
    expect(sorted[2]).toEqual({ coord: { x: 4, y: 64, z: 5 }, runtimeId: rt("minecraft:oak_planks") });
  });
});

describe("importer: deteksi & kesalahan", () => {
  it("root tak dikenal → error format", async () => {
    const buf = await buildNbtFixture("StrukturMisterius", nb.comp({ x: nb.int(1) }));
    await expect(importSchematic(buf, REG)).rejects.toThrow("format tak dikenal");
  });

  it("gzip vs polos keduanya terbaca", async () => {
    const gz = await buildNbtFixture("Schematic", nb.comp({ Version: nb.int(2), Width: nb.int(1), Height: nb.int(1), Length: nb.int(1), Palette: nb.list([{ name: nb.str("minecraft:stone") }]), BlockData: nb.bytes([0]) }), true);
    const plain = await buildNbtFixture("Schematic", nb.comp({ Version: nb.int(2), Width: nb.int(1), Height: nb.int(1), Length: nb.int(1), Palette: nb.list([{ name: nb.str("minecraft:stone") }]), BlockData: nb.bytes([0]) }), false);
    const a = await importSchematic(gz, REG);
    const b = await importSchematic(plain, REG);
    expect(a.format).toBe("sponge-v2");
    expect(b.format).toBe("sponge-v2");
    expect(a.placements).toEqual(b.placements);
  });

  it("format type tercatat untuk UI", async () => {
    const fmt: SchematicFormat = "sponge-v2";
    expect(["sponge-v2", "sponge-v3", "mcedit", "litematic", "mcstructure"]).toContain(fmt);
  });
});
