import { describe, it, expect } from "vitest";
import { parsePlanFile, PlanFileSchema } from "../../src/executor/planfile";

const VALID = JSON.stringify({
  buildId: "menara",
  anchors: { tower: { origin: { x: 10, y: 64, z: 10 }, rotationY: 90 } },
  palette: { $WALL: { id: "minecraft:stone_bricks" } },
  phases: [
    {
      name: "dinding",
      allowedRegion: { from: { x: 8, y: 64, z: 8 }, to: { x: 12, y: 80, z: 12 } },
      expect: { "minecraft:stone_bricks": [380, 420] },
      checks: ["wall_continuous", "no_floating", "door_reachable"],
      openings: [{ coord: { x: 10, y: 64, z: 8 }, height: 2 }],
    },
  ],
});

describe("planfile: plan.json machine-checkable", () => {
  it("file valid di-parse dengan default", () => {
    const pf = parsePlanFile(VALID);
    expect(pf.buildId).toBe("menara");
    expect(pf.phases[0]!.checks).toEqual(["wall_continuous", "no_floating", "door_reachable"]);
    expect(pf.phases[0]!.openings?.[0]!.height).toBe(2);
    expect(pf.anchors.tower!.rotationY).toBe(90);
  });

  it("nama check di luar registry resmi → ditolak (bukan diam-diam)", () => {
    const bad = JSON.parse(VALID) as { phases: Array<{ checks: string[] }> };
    bad.phases[0]!.checks = ["wall_continuous", "meltdown"];
    expect(() => PlanFileSchema.parse(bad)).toThrow();
  });

  it("expect dengan rentang terbalik / negatif → ditolak", () => {
    const bad = JSON.parse(VALID) as { phases: Array<{ expect: Record<string, [number, number]> }> };
    bad.phases[0]!.expect = { "minecraft:stone_bricks": [5, 3] };
    expect(() => PlanFileSchema.parse(bad)).toThrow();
    bad.phases[0]!.expect = { "minecraft:stone_bricks": [-1, 3] };
    expect(() => PlanFileSchema.parse(bad)).toThrow();
  });

  it("JSON tak valid → error; phases kosong → ditolak", () => {
    expect(() => parsePlanFile("{not json")).toThrow();
    expect(() => parsePlanFile(JSON.stringify({ buildId: "x", phases: [] }))).toThrow();
  });

  it("openings height 1..3; allowFloating harus prefiks minecraft:", () => {
    const pf = parsePlanFile(VALID);
    const ok = PlanFileSchema.parse({ ...pf, phases: [{ ...pf.phases[0]!, openings: [{ coord: { x: 0, y: 0, z: 0 }, height: 3 }] }] });
    expect(ok.phases[0]!.openings?.[0]!.height).toBe(3);
    expect(() => PlanFileSchema.parse({ ...pf, phases: [{ ...pf.phases[0]!, allowFloating: ["lantern"] }] })).toThrow();
  });
});
