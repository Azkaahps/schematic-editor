import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { Grid, foldEvents, type GridEvent } from "../../src/executor/grid";
import { plan, clearPlans, getPlanRecord } from "../../src/executor/plan";
import { apply, resetIdempotency, hydrateIdempotency } from "../../src/executor/apply";
import { decodeState, encodeState } from "../../src/executor/registry";
import type { BlockDef, BlockRegistry, PlanRequest, Vec3 } from "../../src/executor/types";

// ── stub registry (dengan oak_stairs ber-state) ──
const REG: BlockRegistry = {
  version: "chaos-stub",
  sourceHash: "chaos-1",
  get(name: string): BlockDef | undefined {
    const map: Record<string, BlockDef> = {
      "minecraft:air": { name: "minecraft:air", runtimeId: 0, minStateId: 0, maxStateId: 0, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "empty", fullCube: false },
      "minecraft:stone": { name: "minecraft:stone", runtimeId: 1, minStateId: 1, maxStateId: 1, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "block", fullCube: true },
      "minecraft:stone_bricks": { name: "minecraft:stone_bricks", runtimeId: 2401, minStateId: 2401, maxStateId: 2401, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "block", fullCube: true },
      "minecraft:oak_stairs": {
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
    };
    return map[name];
  },
  idOf(rt: number): string | undefined {
    if (rt >= 3907 && rt <= 3986) return "minecraft:oak_stairs";
    const m: Record<number, string> = { 0: "minecraft:air", 1: "minecraft:stone", 2401: "minecraft:stone_bricks" };
    return m[rt];
  },
  decode(rt: number): { name: string; props: Record<string, string> } | undefined {
    const name = this.idOf(rt);
    if (!name) return undefined;
    const def = this.get(name)!;
    return { name, props: decodeState(def, rt) };
  },
  encode(name: string, props: Record<string, string>): number | undefined {
    const def = this.get(name);
    if (!def) return undefined;
    const rt = encodeState(def, props);
    return rt !== undefined && rt <= def.maxStateId ? rt : undefined;
  },
  suggest: () => [],
};

const BOUNDS = { from: { x: 0, y: 0, z: 0 }, to: { x: 20, y: 20, z: 20 } };
const VALID_RTS = new Set([0, 1, 2401, 3918]);

// ── model referensi NAIF: Map<string, number> + rev (semantik apply sederhana) ──
class Model {
  blocks = new Map<string, number>();
  rev = 0;
  key = (c: Vec3) => `${c.x},${c.y},${c.z}`;
  get(c: Vec3): number {
    return this.blocks.get(this.key(c)) ?? 0;
  }
  set(c: Vec3, rt: number): void {
    const k = this.key(c);
    const old = this.blocks.get(k) ?? 0;
    if (old === rt) return;
    if (rt === 0) this.blocks.delete(k);
    else this.blocks.set(k, rt);
    this.rev++;
  }
  /** terapkan placements dengan semantik apply NAIF (sama spek, beda implementasi) */
  applyPlacements(placements: Array<{ coord: Vec3; block: { name: string }; onExisting: "only-air" | "overwrite" }>): void {
    for (const p of placements) {
      const old = this.get(p.coord);
      if (p.onExisting === "only-air" && old !== 0) continue;
      const newRt = REG.get(p.block.name)?.runtimeId ?? 0;
      if (old === newRt) continue;
      this.set(p.coord, newRt);
    }
  }
}

class System {
  grid = new Grid(BOUNDS);
  model = new Model();
  oplog: GridEvent[] = [];
  lastPlan: string | null = null;
  lastKey: string | null = null;

  assertParity(): void {
    // model == grid + rev
    for (let z = 0; z <= 20; z++)
      for (let y = 0; y <= 20; y++)
        for (let x = 0; x <= 20; x++) {
          const c = { x, y, z };
          const k = `${x},${y},${z}`;
          const realRt = this.grid.get(c) ?? 0;
          const modelRt = this.model.get(c);
          if (realRt !== modelRt) throw new Error(`parity rusak di ${k}: real=${realRt} model=${modelRt}`);
        }
    if (this.grid.rev !== this.model.rev) throw new Error(`rev beda: real=${this.grid.rev} model=${this.model.rev}`);
    // grid tidak boleh memuat id tak valid
    for (const rt of allGridRts(this.grid)) {
      if (rt !== 0 && !VALID_RTS.has(rt)) throw new Error(`id tak valid di grid: ${rt}`);
    }
    // fold(oplog) == model (event sourcing konsisten)
    const folded = foldEvents(this.oplog, REG, BOUNDS);
    for (const [k, rt] of this.model.blocks) {
      const [x, y, z] = k.split(",").map(Number);
      if ((folded.get({ x: x!, y: y!, z: z! }) ?? 0) !== rt) throw new Error(`fold != grid di ${k}`);
    }
  }
}

function allGridRts(g: Grid): number[] {
  const out: number[] = [];
  for (let z = 0; z <= 20; z++) for (let y = 0; y <= 20; y++) for (let x = 0; x <= 20; x++) out.push(g.get({ x, y, z }) ?? 0);
  return out;
}

const coord = fc.integer({ min: 0, max: 20 });
const blkArb = fc.constantFrom("minecraft:stone", "minecraft:stone_bricks", "minecraft:oak_stairs");

// ── command: plan+apply acak (key unik) ──
class PlanApplyCmd {
  constructor(readonly r: { block: string; x: number; y: number; z: number; mode: "box" | "place" }) {}
  async run(m: Model, s: System): Promise<void> {
    const ops: PlanRequest["ops"] =
      this.r.mode === "place"
        ? [{ type: "place", at: { x: this.r.x, y: this.r.y, z: this.r.z }, block: { id: this.r.block } } as never]
        : [{ type: "box", from: { x: this.r.x, y: this.r.y, z: this.r.z }, to: { x: Math.min(this.r.x + 2, 20), y: Math.min(this.r.y + 2, 20), z: Math.min(this.r.z + 2, 20) }, block: { id: this.r.block } } as never];
    const req: PlanRequest = { buildId: "chaos", baseRev: s.grid.rev, anchors: {}, palette: {}, guards: [], ops } as unknown as PlanRequest;
    const p = plan(req, s.grid, REG);
    if (!p.ok) return; // plan ditolak → tidak ada efek apa pun (model tetap)
    const rec = getPlanRecord(p.planId)!;
    // model: aplikasikan placements (naif)
    m.applyPlacements(rec.placements);
    // real: apply + persist ke oplog
    const key = `k${s.oplog.length}${Math.random().toString(36).slice(2, 8)}`;
    const r = apply({ planId: p.planId, idempotencyKey: key }, s.grid, REG, { persist: (ev) => s.oplog.push(ev) });
    if (!r.ok) throw new Error(`apply gagal: ${JSON.stringify(r.error)}`);
    s.lastPlan = p.planId;
    s.lastKey = key;
    s.assertParity();
  }
  check(): void {}
  toString(): string {
    return `planApply ${this.r.mode} ${this.r.block}`;
  }
}

// ── command: edit eksternal (model + grid + oplog manual-edit event) ──
class EditCmd {
  constructor(readonly r: { x: number; y: number; z: number; rt: number }) {}
  run(m: Model, s: System): void {
    const c = { x: this.r.x, y: this.r.y, z: this.r.z };
    const oldRt = s.grid.get(c) ?? 0;
    m.set(c, this.r.rt);
    s.grid.set(c, this.r.rt);
    // edit manual juga dicatat di oplog (lapisan app melakukannya) agar fold≡grid
    const decoded = REG.decode(this.r.rt);
    s.oplog.push({
      rev: s.grid.rev,
      planId: null,
      idempotencyKey: null,
      ops: [
        {
          x: c.x,
          y: c.y,
          z: c.z,
          from: oldRt === 0 ? null : REG.decode(oldRt) ?? null,
          to: this.r.rt === 0 ? null : decoded ?? null,
        },
      ],
    });
    s.assertParity();
  }
  check(): void {}
  toString(): string {
    return `edit ${this.r.rt}@${this.r.x},${this.r.y},${this.r.z}`;
  }
}

// ── command: apply ulang dengan key sama (idempotensi) ──
class ReapplyCmd {
  async run(m: Model, s: System): Promise<void> {
    if (!s.lastPlan || !s.lastKey) return;
    const revBefore = s.grid.rev;
    const r = apply({ planId: s.lastPlan, idempotencyKey: s.lastKey }, s.grid, REG);
    // replayed (plan masih cache) → tidak ada perubahan; atau unknown-plan (cache dibersihkan) → juga tidak ada perubahan
    expect(r.ok ? r.replayed : r.error.kind === "unknown-plan").toBe(true);
    expect(s.grid.rev).toBe(revBefore);
    s.assertParity();
  }
  check(): void {}
  toString(): string {
    return "reapply-last";
  }
}

// ── command: clear cache (simulasi restart) + hydrate ──
class ClearCacheCmd {
  run(m: Model, s: System): void {
    clearPlans();
    resetIdempotency();
    hydrateIdempotency(s.oplog);
    s.assertParity();
  }
  check(): void {}
  toString(): string {
    return "clear-cache";
  }
}

// ── command: stale plan (plan lama, grid diubah di chunk-nya) → ditolak, tanpa mutasi ──
class StalePlanCmd {
  constructor(readonly r: { x: number; y: number; z: number; rt: number }) {}
  run(m: Model, s: System): void {
    if (!s.lastPlan) return;
    // ubah grid + model + oplog (manual edit dicatat agar fold≡grid tetap)
    const c = { x: this.r.x, y: this.r.y, z: this.r.z };
    const oldRt = s.grid.get(c) ?? 0;
    m.set(c, this.r.rt);
    s.grid.set(c, this.r.rt);
    s.oplog.push({
      rev: s.grid.rev,
      planId: null,
      idempotencyKey: null,
      ops: [
        {
          x: c.x,
          y: c.y,
          z: c.z,
          from: oldRt === 0 ? null : REG.decode(oldRt) ?? null,
          to: this.r.rt === 0 ? null : REG.decode(this.r.rt) ?? null,
        },
      ],
    });
    const revBefore = s.grid.rev;
    const evs: GridEvent[] = [];
    const r = apply({ planId: s.lastPlan!, idempotencyKey: `stale${s.oplog.length}` }, s.grid, REG, { persist: (ev) => evs.push(ev) });
    if (!r.ok) {
      expect(["touched-region-changed", "guard-mismatch", "unknown-plan", "idempotency-key-reuse"]).toContain(r.error.kind);
      expect(s.grid.rev).toBe(revBefore); // atomik
    } else if (evs.length > 0) {
      // plan kebetulan masih valid — event persist dicatat agar fold≡grid bertahan
      s.oplog.push(evs[0]!);
    }
    s.assertParity();
  }
  check(): void {}
  toString(): string {
    return "stale-plan";
  }
}

describe("chaos: model-based interleaving (plan/apply/edit/restart/stale)", () => {
  it("urutan acak tidak pernah korup: parity grid≡model, rev≡model, fold≡grid, id valid", async () => {
    const planApplyArb = fc.record({
      block: blkArb,
      x: coord,
      y: coord,
      z: coord,
      mode: fc.constantFrom("box" as const, "place" as const),
    });
    const editArb = fc.record({ x: coord, y: coord, z: coord, rt: fc.constantFrom(0, 1, 2401, 3918) });

    const cmdArb: fc.Arbitrary<{ t: "plan" | "edit" | "reapply" | "clear" | "stale"; r?: unknown }> = fc.oneof(
      planApplyArb.map((r) => ({ t: "plan" as const, r })),
      editArb.map((r) => ({ t: "edit" as const, r })),
      fc.constant({ t: "reapply" as const }),
      fc.constant({ t: "clear" as const }),
      editArb.map((r) => ({ t: "stale" as const, r })),
    );

    await fc.assert(
      fc.asyncProperty(fc.array(cmdArb, { maxLength: 40 }), async (cmds) => {
        const sys = new System();
        for (const cmd of cmds) {
          switch (cmd.t) {
            case "plan":
              await new PlanApplyCmd(cmd.r as ConstructorParameters<typeof PlanApplyCmd>[0]).run(sys.model, sys);
              break;
            case "edit":
              new EditCmd(cmd.r as ConstructorParameters<typeof EditCmd>[0]).run(sys.model, sys);
              break;
            case "reapply":
              await new ReapplyCmd().run(sys.model, sys);
              break;
            case "clear":
              new ClearCacheCmd().run(sys.model, sys);
              break;
            case "stale":
              new StalePlanCmd(cmd.r as ConstructorParameters<typeof StalePlanCmd>[0]).run(sys.model, sys);
              break;
          }
        }
      }),
      { numRuns: 25, seed: 42 },
    );
  }, 60000);
});
