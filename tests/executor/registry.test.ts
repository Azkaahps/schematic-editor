import { describe, it, expect } from "vitest";
import { createRegistry, levenshtein, loadRegistryFromBundle, type RegistryBundle } from "../../src/executor/registry";

const FIXTURE = new URL("../fixtures/registry-fixture.json", import.meta.url).pathname;

const bundle: RegistryBundle = {
  version: "fixture-26.1",
  blocks: [
    { name: "minecraft:air", runtimeId: 0, minStateId: 0, maxStateId: 0, states: {}, defaultProps: {}, boundingBox: "empty" },
    { name: "minecraft:stone", runtimeId: 1, minStateId: 1, maxStateId: 1, states: {}, defaultProps: {}, boundingBox: "block" },
    { name: "minecraft:stone_bricks", runtimeId: 2401, minStateId: 2401, maxStateId: 2401, states: {}, defaultProps: {}, boundingBox: "block" },
    {
      name: "minecraft:oak_stairs",
      runtimeId: 3918,
      minStateId: 3907,
      maxStateId: 3986,
      states: { facing: ["east", "north", "south", "west"], half: ["top", "bottom"], waterlogged: ["true", "false"] },
      defaultProps: { facing: "north", half: "top", waterlogged: "false" },
      boundingBox: "block",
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

  it("states dinormalisasi terurut ascending", () => {
    const s = reg.get("minecraft:oak_stairs")!;
    expect(s.states.facing).toEqual(["east", "north", "south", "west"]);
    expect(s.defaultProps.facing).toBe("north");
  });

  it("tolak nama tanpa prefiks minecraft:", () => {
    expect(() =>
      createRegistry({ version: "x", blocks: [{ name: "air", runtimeId: 0, minStateId: 0, maxStateId: 0, states: {}, defaultProps: {}, boundingBox: "empty" }] }),
    ).toThrow();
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
    expect(reg.get("minecraft:oak_stairs")?.states.waterlogged).toEqual(["false", "true"]);
  });

  it("bundle tak valid → error", async () => {
    await expect(loadRegistryFromBundle("/nonexistent/registry.json")).rejects.toThrow();
  });
});
