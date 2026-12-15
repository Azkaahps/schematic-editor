import { describe, it, expect, beforeAll } from "vitest";
import type { BlockRegistry } from "../../src/executor/types";
import { loadRegistryFromBundle } from "../../src/executor/registry";
import { Grid } from "../../src/executor/grid";
import { verifyPhase, type PhaseChecks } from "../../src/executor/verify";

/**
 * Per-state predicates (Manuel #3.1, #3.2) dengan bundle ASLI 26.2-paper:
 * - slab double = full cube (penyangga), bottom = bukan; keduanya beda state.
 * - door terbuka walkable, tertutup blocking (exception props open).
 * - pagar/glass pane menghalangi gerak meski bukan full cube → bukan "celah".
 * - snow 5+ layer menghalangi, 1-4 walkable.
 */

let REG: BlockRegistry;
let rt: (name: string, props?: Record<string, string>) => number;
const REAL = new URL("../../src/executor/registry.json", import.meta.url).pathname;

beforeAll(async () => {
  REG = await loadRegistryFromBundle(REAL);
  rt = (name: string, props?: Record<string, string>): number => {
    const def = REG.get(name)!;
    if (!props) return def.runtimeId;
    const s = def.statesList!.find((x) => Object.entries(props).every(([k, v]) => x.props[k] === v))!;
    return s.id;
  };
});

const rtOf = (name: string, props?: Record<string, string>): number => rt(name, props);

describe("per-state: support & gravitasi", () => {
  it("sand di atas slab DOUBLE → didukung (full cube per state)", () => {
    const g = new Grid({ from: { x: 0, y: 0, z: 0 }, to: { x: 5, y: 5, z: 5 } });
    g.set({ x: 2, y: 1, z: 2 }, rtOf("minecraft:sand"));
    g.set({ x: 2, y: 0, z: 2 }, rtOf("minecraft:oak_slab", { type: "double", waterlogged: "false" }));
    const r = verifyPhase(g, REG, { checks: ["no_gravity_floating"] });
    expect(r.ok).toBe(true);
  });

  it("sand di atas slab BOTTOM → melayang (bukan penyangga)", () => {
    const g = new Grid({ from: { x: 0, y: 0, z: 0 }, to: { x: 5, y: 5, z: 5 } });
    g.set({ x: 2, y: 1, z: 2 }, rtOf("minecraft:sand"));
    g.set({ x: 2, y: 0, z: 2 }, rtOf("minecraft:oak_slab", { type: "bottom", waterlogged: "false" }));
    const r = verifyPhase(g, REG, { checks: ["no_gravity_floating"] });
    expect(findCheck(r, "no_gravity_floating").result).toBe("fail");
  });
});

function kamar(doorProps: Record<string, string>, doorName = "minecraft:oak_door", paneName?: string): Grid {
  const g = new Grid({ from: { x: 0, y: 0, z: 0 }, to: { x: 6, y: 3, z: 6 } });
  for (let y = 0; y <= 3; y++)
    for (let x = 0; x <= 6; x++)
      for (let z = 0; z <= 6; z++) {
        const perimeter = x === 0 || x === 6 || z === 0 || z === 6;
        if (!perimeter) continue;
        if (x === 0 && z === 3 && (y === 1 || y === 2)) {
          // pintu 2 blok (door tanpa waterlogged)
          g.set({ x, y, z }, rtOf(doorName, { ...doorProps, half: y === 1 ? "lower" : "upper", facing: "north", hinge: "right", powered: "false" }));
          continue;
        }
        if (paneName && x === 6 && z === 2 && y === 1) {
          g.set({ x, y, z }, rtOf(paneName, { east: "true", north: "false", south: "false", west: "false", waterlogged: "false" }));
          continue;
        }
        g.set({ x, y, z }, rtOf("minecraft:stone_bricks"));
      }
  return g;
}

const cfgKamar = (): PhaseChecks => ({
  checks: ["wall_continuous", "door_reachable"],
  allowedRegion: { from: { x: 0, y: 0, z: 0 }, to: { x: 6, y: 3, z: 6 } },
  openings: [{ coord: { x: 0, y: 1, z: 3 }, height: 2 }],
});

function findCheck(r: { checks: Array<{ name: string; result: string }> }, name: string) {
  return r.checks.find((c) => c.name === name)!;
}

describe("per-state: blocking vs walkable (Manuel #3.2)", () => {
  it("pintu KAYU tertutup = bisa dibuka pemain → tetap reachable; terbuka juga reachable", () => {
    const gClosed = kamar({ open: "false" });
    expect(findCheck(verifyPhase(gClosed, REG, cfgKamar()), "door_reachable").result).toBe("pass");
    const gOpen = kamar({ open: "true" });
    expect(findCheck(verifyPhase(gOpen, REG, cfgKamar()), "door_reachable").result).toBe("pass");
  });

  it("pintu BESI tertutup → memblokir (butuh tombol/plate); terbuka → reachable", () => {
    const gIron = kamar({ open: "false" }, "minecraft:iron_door");
    expect(findCheck(verifyPhase(gIron, REG, cfgKamar()), "door_reachable").result).toBe("fail");
    const gIronOpen = kamar({ open: "true" }, "minecraft:iron_door");
    expect(findCheck(verifyPhase(gIronOpen, REG, cfgKamar()), "door_reachable").result).toBe("pass");
  });

  it("trapdoor tertutup di lantai → walkable (bisa dibuka); gate tertutup → reachable", () => {
    // trapdoor lantai tertutup: ganti pintu kamar dengan trapdoor lantai di (0,0,3)
    const g = new Grid({ from: { x: 0, y: 0, z: 0 }, to: { x: 6, y: 3, z: 6 } });
    for (let y = 0; y <= 3; y++)
      for (let x = 0; x <= 6; x++)
        for (let z = 0; z <= 6; z++) {
          const perimeter = x === 0 || x === 6 || z === 0 || z === 6;
          if (!perimeter) continue;
          if (x === 0 && z === 3 && (y === 0 || y === 1)) {
            // trapdoor lantai (y=0) + udara di atasnya (y=1) = celah tinggi 2
            if (y === 0) g.set({ x, y, z }, rtOf("minecraft:oak_trapdoor", { facing: "north", half: "bottom", open: "false", powered: "false", waterlogged: "false" }));
            continue;
          }
          g.set({ x, y, z }, rtOf("minecraft:stone_bricks"));
        }
    const r = verifyPhase(g, REG, {
      checks: ["door_reachable"],
      allowedRegion: { from: { x: 0, y: 0, z: 0 }, to: { x: 6, y: 3, z: 6 } },
      openings: [{ coord: { x: 0, y: 0, z: 3 }, height: 1 }],
    });
    expect(findCheck(r, "door_reachable").result).toBe("pass");
  });

  it("glass pane di dinding BUKAN celah wall_continuous (menghalangi gerak)", () => {
    const g = kamar({ open: "true" }, "minecraft:oak_door", "minecraft:glass_pane");
    const r = verifyPhase(g, REG, cfgKamar());
    expect(findCheck(r, "wall_continuous").result).toBe("pass");
  });

  it("pagar kayu bukan celah; BFS tidak menembus pagar", () => {
    const g = kamar({ open: "true" }, "minecraft:oak_door", "minecraft:oak_fence");
    const r = verifyPhase(g, REG, cfgKamar());
    expect(findCheck(r, "wall_continuous").result).toBe("pass");
    // jendela pagar di x=6 — BFS dari luar tidak boleh masuk lewat pagar
    // (region sama; BFS start luar di x=7; pagar di x=6 z=2 menghalangi)
    const reach = verifyPhase(g, REG, { ...cfgKamar(), openings: [{ coord: { x: 6, y: 1, z: 2 }, height: 1 }] });
    expect(findCheck(reach, "door_reachable").result).toBe("fail");
  });
});

describe("per-state: snow layer", () => {
  it("snow 3 layer walkable, 7 layer menghalangi (step-up 0.6)", () => {
    const mk = (layers: string) => {
      const g = new Grid({ from: { x: 0, y: 0, z: 0 }, to: { x: 4, y: 3, z: 4 } });
      // lantai penuh snow; opening DI LANTAI di dinding x=0, z=2 (y 0..1)
      for (let x = 0; x <= 4; x++)
        for (let z = 0; z <= 4; z++) g.set({ x, y: 0, z }, rtOf("minecraft:snow", { layers }));
      for (let y = 1; y <= 3; y++)
        for (let x = 0; x <= 4; x++) {
          g.set({ x, y, z: 0 }, rtOf("minecraft:stone_bricks"));
          g.set({ x, y, z: 4 }, rtOf("minecraft:stone_bricks"));
        }
      for (let y = 1; y <= 3; y++)
        for (let z = 1; z <= 3; z++) {
          if (z === 2 && y <= 1) continue; // opening pintu di dinding x=0 (y=1 saja; y=0 lantai snow)
          g.set({ x: 0, y, z }, rtOf("minecraft:stone_bricks"));
          g.set({ x: 4, y, z }, rtOf("minecraft:stone_bricks"));
        }
      return g;
    };
    const region = { from: { x: 0, y: 0, z: 0 }, to: { x: 4, y: 3, z: 4 } };
    const opening = { coord: { x: 0, y: 0, z: 2 }, height: 2 };
    // snow 3 (0.375) → masuk lewat lantai, reachable
    const r3 = verifyPhase(mk("3"), REG, { checks: ["door_reachable"], allowedRegion: region, openings: [opening] });
    expect(findCheck(r3, "door_reachable").result).toBe("pass");
    // snow 7 (0.875 > 0.6) → tak bisa diinjak → pintu di lantai tak terjangkau
    const r7 = verifyPhase(mk("7"), REG, { checks: ["door_reachable"], allowedRegion: region, openings: [opening] });
    expect(findCheck(r7, "door_reachable").result).toBe("fail");
  });
});
