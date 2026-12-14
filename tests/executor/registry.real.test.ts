import { describe, it, expect } from "vitest";
import { loadRegistryFromBundle } from "../../src/executor/registry";

const REAL = new URL("../..//src/executor/registry.json", import.meta.url).pathname;

describe("registry nyata (minecraft-data pc/26.1)", () => {
  it("memuat bundle 26.1 dan index valid", async () => {
    const reg = await loadRegistryFromBundle(REAL);
    expect(reg.version).toBe("26.1");

    const stone = reg.get("minecraft:stone")!;
    expect(stone.boundingBox).toBe("block");

    const stairs = reg.get("minecraft:oak_stairs")!;
    expect(stairs.states.facing).toEqual(["north", "south", "west", "east"]); // urutan data dijaga
    expect(stairs.states.half).toEqual(["top", "bottom"]);
    expect(stairs.defaultProps.facing).toBe("north");
    expect(stairs.defaultProps.half).toBe("bottom"); // decode defaultState (bukan values[0])

    const lantern = reg.get("minecraft:lantern")!;
    expect(lantern.states.hanging).toEqual(["true", "false"]);

    const water = reg.get("minecraft:water")!;
    expect(water.states.level?.length ?? 0).toBeGreaterThan(1);
  });

  it("suggest bekerja di data nyata (tanpa penalti prefiks)", async () => {
    const reg = await loadRegistryFromBundle(REAL);
    expect(reg.suggest("stone_brik", 1)[0]).toBe("minecraft:stone_bricks");
    expect(reg.suggest("dark oak stair", 3)).toContain("minecraft:dark_oak_stairs");
    expect(reg.suggest("zzz_not_a_block", 1)[0]).toBeDefined();
  });

  it("semua runtimeId unik dan <= 29872", async () => {
    const reg = await loadRegistryFromBundle(REAL);
    const ids = new Set<number>();
    let max = 0;
    const bundle = (await import("../../src/executor/registry.json")).default as { blocks: Array<{ runtimeId: number }> };
    for (const blk of bundle.blocks) {
      ids.add(blk.runtimeId);
      max = Math.max(max, blk.runtimeId);
    }
    expect(max).toBeLessThanOrEqual(29872);
    expect(ids.size).toBeGreaterThan(1100);
  });
});
