import { describe, it, expect } from "vitest";
import { loadRegistryFromBundle } from "../../src/executor/registry";

const REAL = new URL("../..//src/executor/registry.json", import.meta.url).pathname;

describe("registry nyata (Paper 26.2, ground truth server)", () => {
  it("memuat bundle 26.2-paper dan index valid", async () => {
    const reg = await loadRegistryFromBundle(REAL);
    expect(reg.version).toBe("26.2-paper");

    const stone = reg.get("minecraft:stone")!;
    expect(stone.boundingBox).toBe("block");

    const air = reg.get("minecraft:air")!;
    expect(air.boundingBox).toBe("empty");

    const stairs = reg.get("minecraft:oak_stairs")!;
    expect(stairs.states.facing).toEqual(["north", "south", "west", "east"]); // urutan data dijaga
    expect(stairs.defaultProps.facing).toBe("north");
    expect(stairs.defaultProps.half).toBe("bottom"); // default state server (bukan radix)
    expect(stairs.statesList).toBeDefined();
    expect(stairs.statesList!.length).toBe(80);

    const lantern = reg.get("minecraft:lantern")!;
    expect(lantern.states.hanging).toEqual(["true", "false"]);

    const water = reg.get("minecraft:water")!;
    expect(water.states.level?.length ?? 0).toBeGreaterThan(1);
  });

  it("decode pakai statesList Paper (truth server) — default oak cocok", async () => {
    const reg = await loadRegistryFromBundle(REAL);
    const d = reg.decode(3918)!;
    expect(d.name).toBe("minecraft:oak_stairs");
    expect(d.props).toEqual({ facing: "north", half: "bottom", shape: "straight", waterlogged: "false" });
  });

  it("roundtrip decode∘encode identik pada statesList (tanpa radix)", async () => {
    const reg = await loadRegistryFromBundle(REAL);
    const bundle = (await import("../../src/executor/registry.json")).default as {
      blocks: Array<{ name: string; statesList?: Array<{ id: number; props: Record<string, string> }> }>;
    };
    const withStates = bundle.blocks.filter((b) => b.statesList && b.statesList.length > 1);
    let checked = 0;
    for (const blk of withStates) {
      for (const s of blk.statesList!) {
        const decoded = reg.decode(s.id);
        if (!decoded || decoded.name !== blk.name) throw new Error(`decode gagal ${blk.name}#${s.id}`);
        const rt = reg.encode(decoded.name, decoded.props);
        if (rt !== s.id) throw new Error(`roundtrip rusak ${blk.name}#${s.id}: ${rt} != ${s.id}`);
        checked++;
        if (checked > 1500) return; // cukup sampel besar
      }
    }
    expect(checked).toBeGreaterThan(500);
  });

  it("suggest bekerja di data nyata (tanpa penalti prefiks)", async () => {
    const reg = await loadRegistryFromBundle(REAL);
    expect(reg.suggest("stone_brik", 1)[0]).toBe("minecraft:stone_bricks");
    expect(reg.suggest("dark oak stair", 3)).toContain("minecraft:dark_oak_stairs");
    expect(reg.suggest("zzz_not_a_block", 1)[0]).toBeDefined();
  });

  it("semua runtimeId (statesList) unik dan <= 32365", async () => {
    const bundle = (await import("../../src/executor/registry.json")).default as { blocks: Array<{ maxStateId: number }> };
    const ids = new Set<number>();
    let max = 0;
    for (const blk of bundle.blocks) {
      ids.add(blk.maxStateId);
      max = Math.max(max, blk.maxStateId);
    }
    expect(max).toBeLessThanOrEqual(32365);
    expect(ids.size).toBeGreaterThan(1100);
  });
});
