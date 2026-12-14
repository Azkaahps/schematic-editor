import { describe, it, expect } from "vitest";
import type { BlockDef, BlockRegistry } from "../../src/executor/types";
import { Grid } from "../../src/executor/grid";
import { verifyPhase, type VerifyCheck, type PhaseChecks } from "../../src/executor/verify";

/**
 * Tes metamorfik (Manuel #7): hasil verifier harus invarian terhadap translasi
 * dan rotasi 90°, dan melubangi dinding membalik wall_continuous. Ini menutup
 * blind spot "tes dan implementasi ditulis AI yang sama" dengan properti
 * matematis, bukan ekspektasi manual.
 */

const SB = 2401; // stone_bricks
const REG: BlockRegistry = {
  version: "stub",
  sourceHash: "s",
  get(name: string): BlockDef | undefined {
    const map: Record<string, BlockDef> = {
      "minecraft:air": { name: "minecraft:air", runtimeId: 0, minStateId: 0, maxStateId: 0, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "empty", fullCube: false },
      "minecraft:stone": { name: "minecraft:stone", runtimeId: 1, minStateId: 1, maxStateId: 1, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "block", fullCube: true },
      "minecraft:stone_bricks": { name: "minecraft:stone_bricks", runtimeId: 2401, minStateId: 2401, maxStateId: 2401, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "block", fullCube: true },
      "minecraft:red_carpet": { name: "minecraft:red_carpet", runtimeId: 555, minStateId: 555, maxStateId: 555, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "block", fullCube: false },
      "minecraft:oak_door": { name: "minecraft:oak_door", runtimeId: 600, minStateId: 600, maxStateId: 600, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "block", fullCube: false },
    };
    return map[name];
  },
  idOf(rt: number): string | undefined {
    const m: Record<number, string> = { 0: "minecraft:air", 1: "minecraft:stone", 555: "minecraft:red_carpet", 600: "minecraft:oak_door", 2401: "minecraft:stone_bricks" };
    return m[rt];
  },
  decode: () => undefined,
  encode: () => undefined,
  suggest: () => [],
};

/** kamar 7x7: dinding perimeter x=0|6, z=0|6, y 0..3, pintu di (0,1,3)+(0,2,3). */
function roomGrid(): Grid {
  const g = new Grid({ from: { x: 0, y: 0, z: 0 }, to: { x: 6, y: 3, z: 6 } });
  for (let y = 0; y <= 3; y++)
    for (let x = 0; x <= 6; x++)
      for (let z = 0; z <= 6; z++) {
        if (x === 0 || x === 6 || z === 0 || z === 6) {
          if (x === 0 && z === 3 && (y === 1 || y === 2)) continue; // pintu
          g.set({ x, y, z }, SB);
        }
      }
  return g;
}

const roomChecks = (region: { from: { x: number; y: number; z: number }; to: { x: number; y: number; z: number } }, opening: { coord: { x: number; y: number; z: number }; height: number }): PhaseChecks => ({
  checks: ["wall_continuous", "door_reachable"],
  allowedRegion: region,
  openings: [opening],
});

const names = (r: { checks: VerifyCheck[] }): Record<string, VerifyCheck["result"]> =>
  Object.fromEntries(r.checks.map((c) => [c.name, c.result]));

describe("verify: invarian metamorfik", () => {
  it("translasi (+10,+5,-3) → hasil check identik (verdict & jumlah finding)", () => {
    const g1 = roomGrid();
    const g2 = new Grid({ from: { x: 10, y: 5, z: -3 }, to: { x: 16, y: 8, z: 3 } });
    for (const e of g1.entries()) g2.set({ x: e.coord.x + 10, y: e.coord.y + 5, z: e.coord.z - 3 }, e.runtimeId);

    const r1 = verifyPhase(g1, REG, roomChecks({ from: { x: 0, y: 0, z: 0 }, to: { x: 6, y: 3, z: 6 } }, { coord: { x: 0, y: 1, z: 3 }, height: 2 }));
    const r2 = verifyPhase(g2, REG, roomChecks({ from: { x: 10, y: 5, z: -3 }, to: { x: 16, y: 8, z: 3 } }, { coord: { x: 10, y: 6, z: 0 }, height: 2 }));
    expect(names(r1)).toEqual(names(r2));
    expect(r1.ok).toBe(r2.ok);
  });

  it("rotasi 90° (x,z) → (-z,x) → wall_continuous/door_reachable hasil sama", () => {
    const g1 = roomGrid();
    // rotasi 90° searah jarum jam di sekitar sumbu y, lalu translasi ke positif
    const R = (x: number, z: number): [number, number] => [6 - z, x];
    const cells = [...g1.entries()].map((e) => {
      const [nx, nz] = R(e.coord.x, e.coord.z);
      return { x: nx, y: e.coord.y, z: nz, rt: e.runtimeId };
    });
    const g2 = new Grid({ from: { x: 0, y: 0, z: 0 }, to: { x: 6, y: 3, z: 6 } });
    for (const c of cells) g2.set({ x: c.x, y: c.y, z: c.z }, c.rt);
    // pintu di (0,1,3)+(0,2,3) → setelah rotasi (3,1,0)+(3,2,0)
    const r1 = verifyPhase(g1, REG, roomChecks({ from: { x: 0, y: 0, z: 0 }, to: { x: 6, y: 3, z: 6 } }, { coord: { x: 0, y: 1, z: 3 }, height: 2 }));
    const r2 = verifyPhase(g2, REG, roomChecks({ from: { x: 0, y: 0, z: 0 }, to: { x: 6, y: 3, z: 6 } }, { coord: { x: 3, y: 1, z: 0 }, height: 2 }));
    expect(names(r1)).toEqual(names(r2));
  });

  it("melubangi dinding TANPA mendeklarasikan → wall_continuous pass→fail (flip)", () => {
    const g = roomGrid();
    g.set({ x: 0, y: 1, z: 1 }, 0); // lubang ekstra di perimeter, bukan pintu
    const r = verifyPhase(g, REG, roomChecks({ from: { x: 0, y: 0, z: 0 }, to: { x: 6, y: 3, z: 6 } }, { coord: { x: 0, y: 1, z: 3 }, height: 2 }));
    expect(names(r)["wall_continuous"]).toBe("fail");
    expect(r.ok).toBe(false);
  });

  it("lantai karpet (non-full-cube) TIDAK memblokir BFS: kamar berpintu tetap reachable", () => {
    const g = roomGrid();
    // lantai dalam dipenuhi karpet (rt 555) — kalau boundingBox "block" dipakai, BFS macet
    for (let x = 1; x <= 5; x++)
      for (let z = 1; z <= 5; z++) if (!(x === 0 || z === 0)) g.set({ x, y: 0, z }, 555);
    const r = verifyPhase(g, REG, roomChecks({ from: { x: 0, y: 0, z: 0 }, to: { x: 6, y: 3, z: 6 } }, { coord: { x: 0, y: 1, z: 3 }, height: 2 }));
    expect(names(r)["door_reachable"]).toBe("pass");
  });
});
