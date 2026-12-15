import { describe, it, expect } from "vitest";
import { createRegistry, levenshtein, loadRegistryFromBundle, type RegistryBundle } from "../../src/executor/registry";

const FIXTURE = new URL("../fixtures/registry-fixture.json", import.meta.url).pathname;

const bundle: RegistryBundle = {
  version: "fixture-26.1",
  blocks: [
    { name: "minecraft:air", runtimeId: 0, minStateId: 0, maxStateId: 0, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "empty", fullCube: false },
    { name: "minecraft:stone", runtimeId: 1, minStateId: 1, maxStateId: 1, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "block", fullCube: true },
    { name: "minecraft:stone_bricks", runtimeId: 2401, minStateId: 2401, maxStateId: 2401, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "block", fullCube: true },
    {
      name: "minecraft:oak_stairs",
      runtimeId: 3918,
      minStateId: 3907,
      maxStateId: 3986,
      states: { facing: ["north", "south", "west", "east"], half: ["top", "bottom"], shape: ["straight", "inner_left", "inner_right", "outer_left", "outer_right"], waterlogged: ["true", "false"] },
      stateDecode: [
        { name: "facing", numValues: 4 },
        { name: "half", numValues: 2 },
        { name: "shape", numValues: 5 },
        { name: "waterlogged", numValues: 2 },
      ],
      defaultProps: { facing: "north", half: "bottom", shape: "straight", waterlogged: "false" },
      boundingBox: "block", fullCube: true,
    },
  ],
};

describe("levenshtein", () => {
  it("jarak edit standar", () => {
    expect(levenshtein("kitten", "sitting")).toBe(3);
    expect(levenshtein("stone_bricks", "stone_bricks")).toBe(0);
    expect(levenshtein("a", "b")).toBe(1);
  });
});

describe("createRegistry (murni)", () => {
  const reg = createRegistry(bundle);

  it("get() O(1) by name; tak dikenal → undefined", () => {
    expect(reg.get("minecraft:stone_bricks")?.name).toBe("minecraft:stone_bricks");
    expect(reg.get("minecraft:not_a_block")).toBeUndefined();
    expect(reg.version).toBe("fixture-26.1");
  });

  it("suggest() Levenshtein case-insensitive + limit", () => {
    expect(reg.suggest("stone_brik", 1)).toEqual(["minecraft:stone_bricks"]);
    expect(reg.suggest("stone_brik", 2)).toEqual(["minecraft:stone_bricks", "minecraft:stone"]);
    expect(reg.suggest("Stone_Bricks", 1)[0]).toBe("minecraft:stone_bricks");
    expect(reg.suggest("zzzz", 1)).toHaveLength(1);
  });

  it("states dipertahankan urutan asli data (urutan enum = makna radix)", () => {
    const s = reg.get("minecraft:oak_stairs")!;
    expect(s.states.facing).toEqual(["north", "south", "west", "east"]);
    expect(s.states.half).toEqual(["top", "bottom"]);
    expect(s.defaultProps.facing).toBe("north");
  });

  it("tolak nama tanpa prefiks minecraft:", () => {
    expect(() =>
      createRegistry({ version: "x", blocks: [{ name: "air", runtimeId: 0, minStateId: 0, maxStateId: 0, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "empty", fullCube: false }] }),
    ).toThrow();
  });

  it("decode: mixed-radix state-id → props (state terakhir = LSB, konvensi prismarine-block)", () => {
    const reg = createRegistry(bundle);
    // defaultState 3918 (offset 11 dari min 3907): 11 = 1*2*5 + 1*1 → waterlogged=false, shape=straight, half=bottom, facing=north
    expect(reg.decode(3918)).toEqual({
      name: "minecraft:oak_stairs",
      props: { facing: "north", half: "bottom", shape: "straight", waterlogged: "false" },
    });
    // batas bawah: semua nilai pertama
    expect(reg.decode(3907)!.props.half).toBe("top");
    // batas atas: facing=east (idx 3)
    expect(reg.decode(3986)!.props.facing).toBe("east");
    expect(reg.decode(99999)).toBeUndefined();
  });

  it("encode: props → state-id; roundtrip decode∘encode = identitas", () => {
    const reg = createRegistry(bundle);
    // waterlogged=true(0)·shape=outer_right(4)·half=top(0)·facing=east(3) → 0 + 4·2 + 0 + 3·20 = 68
    expect(reg.encode("minecraft:oak_stairs", { facing: "east", half: "top", shape: "outer_right", waterlogged: "true" })).toBe(3907 + 68);
    // semua nilai terakhir → offset maks 79 = maxStateId
    expect(reg.encode("minecraft:oak_stairs", { facing: "east", half: "bottom", shape: "outer_right", waterlogged: "false" })).toBe(3986);
    expect(reg.encode("minecraft:stone", {})).toBe(1);
    expect(reg.encode("minecraft:oak_stairs", { facing: "up" })).toBeUndefined(); // nilai invalid
    expect(reg.encode("minecraft:nope", {})).toBeUndefined();
    for (const rt of [3907, 3918, 3950, 3986]) {
      const d = reg.decode(rt)!;
      expect(reg.encode(d.name, d.props)).toBe(rt);
    }
  });

  it("idOf: inverse runtimeId → nama (rentang state-id)", () => {
    const reg = createRegistry(bundle);
    expect(reg.idOf(1)).toBe("minecraft:stone");
    expect(reg.idOf(3918)).toBe("minecraft:oak_stairs");
    expect(reg.idOf(3907)).toBe("minecraft:oak_stairs"); // batas bawah rentang
    expect(reg.idOf(3986)).toBe("minecraft:oak_stairs"); // batas atas rentang
    expect(reg.idOf(99999)).toBeUndefined();
  });

  it("tolak nama duplikat", () => {
    expect(() => createRegistry({ version: "x", blocks: [bundle.blocks[0]!, bundle.blocks[0]!] })).toThrow();
  });
});

describe("loadRegistryFromBundle (I/O edge)", () => {
  it("memuat fixture dari disk → registry valid", async () => {
    const reg = await loadRegistryFromBundle(FIXTURE);
    expect(reg.version).toBe("fixture-26.1");
    expect(reg.get("minecraft:oak_stairs")?.states.waterlogged).toEqual(["true", "false"]); // urutan dijaga
  });

  it("bundle tak valid → error", async () => {
    await expect(loadRegistryFromBundle("/nonexistent/registry.json")).rejects.toThrow();
  });
});
