import { describe, it, expect } from "vitest";
import { parsePlanFile, PlanFileSchema, hashPlanFile } from "../../src/executor/planfile";
import type { PlanFile } from "../../src/executor/planfile";

const VALID = JSON.stringify({
  buildId: "menara",
  anchors: { tower: { origin: { x: 10, y: 64, z: 10 }, rotationY: 90 } },
  palette: { $WALL: { id: "minecraft:stone_bricks" } },
  phases: [
    {
      name: "dinding",
      type: "walls",
      allowedRegion: { from: { x: 8, y: 64, z: 8 }, to: { x: 12, y: 80, z: 12 } },
      expect: { "minecraft:stone_bricks": [380, 420] },
      checks: ["wall_continuous", "no_floating", "door_reachable", "diff_whitelist"],
      openings: [{ coord: { x: 10, y: 64, z: 8 }, height: 2 }],
    },
  ],
});

describe("planfile: plan.json machine-checkable", () => {
  it("file valid di-parse dengan default", () => {
    const pf = parsePlanFile(VALID);
    expect(pf.buildId).toBe("menara");
    expect(pf.phases[0]!.checks).toEqual(["wall_continuous", "no_floating", "door_reachable", "diff_whitelist"]);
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
    const ok = PlanFileSchema.parse({ ...pf, phases: [{ ...pf.phases[0]!, name: "g", type: "generic", checks: ["diff_whitelist"], openings: [{ coord: { x: 0, y: 0, z: 0 }, height: 3 }] }] });
    expect(ok.phases[0]!.openings?.[0]!.height).toBe(3);
    expect(() => PlanFileSchema.parse({ ...pf, phases: [{ ...pf.phases[0]!, name: "g", type: "generic", checks: ["diff_whitelist"], allowFloating: ["lantern"] }] })).toThrow();
  });
});

describe("planfile: anti-self-lowering (Manuel #1)", () => {
  it("fase walls tanpa wall_continuous → ditolak (check minimum wajib)", () => {
    const bad = JSON.parse(VALID) as { phases: Array<{ type: string; checks: string[] }> };
    bad.phases[0]!.checks = ["diff_whitelist"];
    expect(() => parsePlanFile(JSON.stringify(bad))).toThrow(/wall_continuous/);
  });

  it("fase foundation tanpa no_gravity_floating → ditolak", () => {
    const bad = JSON.parse(VALID) as { phases: Array<{ type: string; checks: string[] }> };
    bad.phases[0]!.type = "foundation";
    bad.phases[0]!.checks = ["diff_whitelist"];
    expect(() => parsePlanFile(JSON.stringify(bad))).toThrow(/no_gravity_floating/);
  });

  it("rentang expect lebih lebar dari MAX_EXPECT_SPAN → ditolak", () => {
    const bad = JSON.parse(VALID) as { phases: Array<{ expect: Record<string, [number, number]> }> };
    bad.phases[0]!.expect = { "minecraft:stone_bricks": [0, 2000] };
    expect(() => PlanFileSchema.parse(bad)).toThrow(/rentang expect/);
  });

  it("hashPlanFile: deterministik + berubah jika plan diubah (kunci setelah disetujui)", () => {
    const pf = parsePlanFile(VALID);
    const h1 = hashPlanFile(pf);
    const h2 = hashPlanFile(parsePlanFile(VALID));
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    const tampered: PlanFile = { ...pf, phases: [{ ...pf.phases[0]!, expect: { "minecraft:stone_bricks": [380, 421] } }] };
    expect(hashPlanFile(tampered)).not.toBe(h1);
  });
});
