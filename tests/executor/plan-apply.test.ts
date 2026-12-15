import { describe, it, expect } from "vitest";
import { z } from "zod";
import { Grid, foldEvents, type GridEvent } from "../../src/executor/grid";
import { plan, getPlanRecord, clearPlans } from "../../src/executor/plan";
import { apply, resetIdempotency, hydrateIdempotency } from "../../src/executor/apply";
import { decodeState, encodeState } from "../../src/executor/registry";
import { LIMITS, PlanRequestSchema, type BlockDef, type BlockRegistry, type PlanRequest, type Vec3 } from "../../src/executor/types";

const REG: BlockRegistry = {
  version: "stub",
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
  idOf(runtimeId: number): string | undefined {
    if (runtimeId >= 3907 && runtimeId <= 3986) return "minecraft:oak_stairs";
    const m: Record<number, string> = { 0: "minecraft:air", 1: "minecraft:stone", 2401: "minecraft:stone_bricks" };
    return m[runtimeId];
  },
  decode(runtimeId: number): { name: string; props: Record<string, string> } | undefined {
    const name = this.idOf(runtimeId);
    if (!name) return undefined;
    const def = this.get(name)!;
    return { name, props: decodeState(def, runtimeId) };
  },
  encode(name: string, props: Record<string, string>): number | undefined {
    const def = this.get(name);
    if (!def) return undefined;
    const rt = encodeState(def, props);
    return rt !== undefined && rt <= def.maxStateId ? rt : undefined;
  },
  suggest: () => [],
  sourceHash: "stub-1",
};

const BOUNDS = { from: { x: 0, y: 0, z: 0 }, to: { x: 63, y: 63, z: 63 } };
const newGrid = (): Grid => new Grid(BOUNDS);
const SB = { id: "minecraft:stone_bricks" };
const ST = { id: "minecraft:stone" };
const key = "idemkey012345";

const req = (partial: Partial<z.input<typeof PlanRequestSchema>>): PlanRequest =>
  ({
    buildId: "castle",
    baseRev: 0,
    anchors: {},
    palette: {},
    guards: [],
    ops: [{ type: "place", at: { x: 0, y: 0, z: 0 }, block: SB }],
    ...partial,
  }) as unknown as PlanRequest;

describe("plan: kontrak dasar", () => {
  it("place sederhana → ok, planId hex64, stats benar, grid TIDAK berubah", () => {
    clearPlans();
    const g = newGrid();
    const r = plan(req({ baseRev: 0 }), g, REG);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.planId).toMatch(/^[0-9a-f]{64}$/);
    expect(r.stats.expandedCells).toBe(1);
    expect(r.stats.wouldChange).toBe(1);
    expect(r.stats.byBlock["minecraft:stone_bricks"]).toBe(1);
    expect(g.rev).toBe(0); // plan PURE
    expect(getPlanRecord(r.planId)).toBeDefined();
  });

  it("planId deterministik + statis terhadap perubahan palet/anchor", () => {
    clearPlans();
    const g = newGrid();
    const a = plan(req({ ops: [{ type: "place", at: { x: 1, y: 2, z: 3 }, block: SB }] }), g, REG);
    const b = plan(req({ ops: [{ type: "place", at: { x: 1, y: 2, z: 3 }, block: SB }] }), g, REG);
    if (!a.ok || !b.ok) throw new Error("plan gagal");
    expect(a.planId).toBe(b.planId);
    clearPlans();
    const c = plan(req({ ops: [{ type: "place", at: { x: 3, y: 2, z: 1 }, block: SB }] }), g, REG);
    if (!c.ok) throw new Error("plan gagal");
    expect(a.planId).not.toBe(c.planId);
  });

  it("place di sel sudah terisi → skipped (wouldChange 0), expandedCells tetap 1", () => {
    clearPlans();
    const g = newGrid();
    g.set({ x: 0, y: 0, z: 0 }, 2401);
    const r = plan(req({}), g, REG);
    expect(r.ok && r.stats.wouldChange).toBe(0);
    expect(r.ok && r.stats.skipped).toBe(1);
  });

  it("error alias/blok di-propagasi dengan opIndex", () => {
    clearPlans();
    const g = newGrid();
    const r1 = plan(req({ ops: [{ type: "place", at: { x: 0, y: 0, z: 0 }, block: "$NOPE" }] }), g, REG);
    expect(!r1.ok && r1.errors[0]!.kind).toBe("unknown-alias");
    const r2 = plan(req({ ops: [{ type: "place", at: { x: 0, y: 0, z: 0 }, block: { id: "minecraft:nope" } }] }), g, REG);
    expect(!r2.ok && r2.errors[0]!.kind).toBe("unknown-block");
  });
});

describe("plan: replace/remove (grid-aware)", () => {
  it("replace hanya mengubah sel yang cocok match (id)", () => {
    clearPlans();
    const g = newGrid();
    g.set({ x: 1, y: 0, z: 0 }, 1); // stone
    g.set({ x: 2, y: 0, z: 0 }, 2401); // stone_bricks
    const r = plan(req({ ops: [{ type: "replace", from: { x: 0, y: 0, z: 0 }, to: { x: 3, y: 0, z: 0 }, match: ST, block: SB }] }), g, REG);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.stats.expandedCells).toBe(1); // hanya 1 sel cocok
    expect(r.stats.byBlock["minecraft:stone_bricks"]).toBe(1);
  });

  it("replace tanpa match → ok, 0 change", () => {
    clearPlans();
    const g = newGrid();
    const r = plan(req({ ops: [{ type: "replace", from: { x: 0, y: 0, z: 0 }, to: { x: 3, y: 0, z: 0 }, match: ST, block: SB }] }), g, REG);
    expect(r.ok && r.stats.expandedCells).toBe(0);
    expect(r.ok && r.stats.wouldChange).toBe(0);
  });

  it("remove menghapus sel terisi, skip sel kosong", () => {
    clearPlans();
    const g = newGrid();
    g.set({ x: 1, y: 0, z: 0 }, 1);
    g.set({ x: 2, y: 0, z: 0 }, 2401);
    const r = plan(req({ ops: [{ type: "remove", from: { x: 0, y: 0, z: 0 }, to: { x: 3, y: 0, z: 0 } }] }), g, REG);
    expect(r.ok && r.stats.expandedCells).toBe(2);
    expect(r.ok && r.stats.wouldChange).toBe(2);
  });

  it("replace/remove menghormati anchor transform", () => {
    clearPlans();
    const g = newGrid();
    g.set({ x: 10, y: 0, z: 1 }, 2401); // hasil transform anchor (0,0,0)+90° dari lokal (1,0,0)
    const anchors = { a: { origin: { x: 10, y: 0, z: 0 }, rotationY: 90, mirrorX: false } } as PlanRequest["anchors"];
    const r = plan(
      req({ anchors, ops: [{ type: "replace", anchor: "a", from: { x: 0, y: 0, z: 0 }, to: { x: 2, y: 0, z: 2 }, match: { id: "minecraft:stone_bricks" }, block: SB }] }),
      g,
      REG,
    );
    expect(r.ok && r.stats.expandedCells).toBe(1); // (10,0,1) dari lokal (1,0,0)
  });
});

it("replace match memfilter props hasil decode (bukan cuma id)", () => {
    clearPlans();
    const g = newGrid();
    // dua oak_stairs: satu half=top, satu half=bottom (state-id via encode)
    const top = REG.encode("minecraft:oak_stairs", { facing: "north", half: "top", shape: "straight", waterlogged: "false" })!;
    const bottom = REG.encode("minecraft:oak_stairs", { facing: "north", half: "bottom", shape: "straight", waterlogged: "false" })!;
    g.set({ x: 1, y: 0, z: 0 }, top);
    g.set({ x: 2, y: 0, z: 0 }, bottom);
    const r = plan(
      req({
        ops: [
          {
            type: "replace",
            from: { x: 0, y: 0, z: 0 },
            to: { x: 3, y: 0, z: 0 },
            match: { id: "minecraft:oak_stairs", props: { half: "top" } },
            block: SB,
          },
        ],
      }),
      g,
      REG,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.stats.expandedCells).toBe(1); // hanya half=top
  });

  it("overlap antar-op: op berindeks lebih besar menang + overlappedCells", () => {
    clearPlans();
    const g = newGrid();
    const r = plan(
      req({
        ops: [
          { type: "place", at: { x: 5, y: 5, z: 5 }, block: ST },
          { type: "place", at: { x: 5, y: 5, z: 5 }, block: SB },
        ],
      }),
      g,
      REG,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.stats.expandedCells).toBe(1); // dedupe
    expect(r.stats.overlappedCells).toBe(1);
    const a = apply({ planId: r.planId, idempotencyKey: key }, g, REG);
    expect(a.ok).toBe(true);
    expect(g.get({ x: 5, y: 5, z: 5 })).toBe(2401); // op kedua menang
  });

  it("touchedHash granular: chunk KOSONG di antara dua op tidak menyeret plan", () => {
    clearPlans();
    resetIdempotency();
    const g = newGrid();
    // placement di chunk (0,0,0) dan (2,0,0); chunk (1,0,0) di antaranya kosong
    const p = plan(
      req({
        ops: [
          { type: "place", at: { x: 0, y: 0, z: 0 }, block: SB },
          { type: "place", at: { x: 70, y: 0, z: 0 }, block: ST },
        ],
      }),
      g,
      REG,
    );
    if (!p.ok) throw new Error("plan gagal");
    // edit di chunk tengah (1,0,0) — TIDAK membatalkan (bbox lama akan membatalkan)
    g.set({ x: 40, y: 0, z: 0 }, 42);
    const a = apply({ planId: p.planId, idempotencyKey: key }, g, REG);
    expect(a.ok).toBe(true);
    expect(g.get({ x: 0, y: 0, z: 0 })).toBe(2401);
    expect(g.get({ x: 70, y: 0, z: 0 })).toBe(1);
  });

describe("plan: batas & guards", () => {
  it("di luar allowedRegion → outside-allowed-region", () => {
    clearPlans();
    const g = newGrid();
    const r = plan(req({ allowedRegion: { from: { x: 0, y: 0, z: 0 }, to: { x: 2, y: 2, z: 2 } }, ops: [{ type: "place", at: { x: 10, y: 0, z: 0 }, block: SB }] }), g, REG);
    expect(!r.ok && r.errors[0]!.kind).toBe("outside-allowed-region");
  });

  it("koordinat > MAX_COORD_ABS → out-of-bounds", () => {
    clearPlans();
    const g = newGrid();
    const r = plan(req({ ops: [{ type: "place", at: { x: LIMITS.MAX_COORD_ABS + 1, y: 0, z: 0 }, block: SB }] }), g, REG);
    expect(!r.ok && r.errors[0]!.kind).toBe("out-of-bounds");
  });

  it("guard mismatch (dry-run) → guard-mismatch dengan guardIndex", () => {
    clearPlans();
    const g = newGrid();
    const region = { from: { x: 0, y: 0, z: 0 }, to: { x: 1, y: 1, z: 1 } };
    const p = plan(req({ ops: [{ type: "place", at: { x: 5, y: 5, z: 5 }, block: SB }] }), g, REG);
    const guards = [{ region, expectedHash: "0".repeat(16) }]; // hash salah
    const r = plan(req({ guards, ops: [{ type: "place", at: { x: 5, y: 5, z: 5 }, block: SB }] }), g, REG);
    expect(!r.ok && r.errors[0]!.kind).toBe("guard-mismatch");
    void p;
  });

  it("expanded > limit → limit-exceeded", () => {
    clearPlans();
    const g = newGrid();
    const r = plan(req({ ops: [{ type: "box", from: { x: 0, y: 0, z: 0 }, to: { x: 99, y: 99, z: 99 }, block: SB }] }), g, REG);
    expect(!r.ok && r.errors[0]!.kind).toBe("limit-exceeded");
  });
});

describe("apply: jalan normal & idempotensi", () => {
  it("plan → apply → grid berubah, newRev, changed; apply ulang key sama → replayed", () => {
    clearPlans();
    resetIdempotency();
    const g = newGrid();
    const p = plan(req({ ops: [{ type: "box", from: { x: 0, y: 0, z: 0 }, to: { x: 1, y: 1, z: 1 }, block: SB }] }), g, REG);
    if (!p.ok) throw new Error("plan gagal");
    const a1 = apply({ planId: p.planId, idempotencyKey: key }, g, REG);
    expect(a1.ok).toBe(true);
    if (!a1.ok) return;
    expect(a1.changed).toBe(8);
    expect(a1.newRev).toBe(8);
    expect(g.get({ x: 0, y: 0, z: 0 })).toBe(2401);
    const a2 = apply({ planId: p.planId, idempotencyKey: key }, g, REG);
    expect(a2.ok && a2.replayed).toBe(true);
    expect(g.get({ x: 0, y: 0, z: 0 })).toBe(2401);
    expect(g.rev).toBe(8); // tidak apply ulang
  });

  it("key sama + plan beda → idempotency-key-reuse", () => {
    clearPlans();
    resetIdempotency();
    const g = newGrid();
    const p1 = plan(req({ ops: [{ type: "place", at: { x: 0, y: 0, z: 0 }, block: SB }] }), g, REG);
    if (!p1.ok) return;
    apply({ planId: p1.planId, idempotencyKey: key }, g, REG);
    const p2 = plan(req({ ops: [{ type: "place", at: { x: 1, y: 0, z: 0 }, block: SB }] }), g, REG);
    if (!p2.ok) return;
    const r = apply({ planId: p2.planId, idempotencyKey: key }, g, REG);
    expect(!r.ok && !("error" in r && !r.ok) ? r : r).toBeDefined();
    if (r.ok) throw new Error("harusnya gagal");
    expect(r.error.kind).toBe("idempotency-key-reuse");
  });

  it("plan tak dikenal → unknown-plan; plan expired → plan-expired", () => {
    clearPlans();
    resetIdempotency();
    const g = newGrid();
    expect(apply({ planId: "f".repeat(64), idempotencyKey: key }, g, REG).ok).toBe(false);
    const p = plan(req({}), g, REG);
    if (!p.ok) return;
    const far = Date.now() + LIMITS.PLAN_TTL_MS + 1000;
    const r = apply({ planId: p.planId, idempotencyKey: key }, g, REG, { now: far });
    expect(!r.ok && r.error.kind).toBe("plan-expired");
  });

  it("prepare→persist→commit: persist gagal → persist-failed, grid tak berubah", () => {
    clearPlans();
    resetIdempotency();
    const g = newGrid();
    const p = plan(req({ ops: [{ type: "place", at: { x: 0, y: 0, z: 0 }, block: SB }] }), g, REG);
    if (!p.ok) return;
    const revBefore = g.rev;
    const r = apply({ planId: p.planId, idempotencyKey: key }, g, REG, {
      persist: () => {
        throw new Error("disk penuh");
      },
    });
    expect(!r.ok && r.error.kind).toBe("persist-failed");
    expect(g.rev).toBe(revBefore);
    expect(g.get({ x: 0, y: 0, z: 0 })).toBeNull();
  });

  it("persist TIDAK dipanggil saat validasi gagal (urutan: verifikasi → persist)", () => {
    clearPlans();
    resetIdempotency();
    const g = newGrid();
    const p = plan(req({ ops: [{ type: "place", at: { x: 0, y: 0, z: 0 }, block: SB }] }), g, REG);
    if (!p.ok) return;
    g.set({ x: 0, y: 0, z: 0 }, 1); // touched berubah
    let persisted = false;
    const r = apply({ planId: p.planId, idempotencyKey: key }, g, REG, {
      persist: () => {
        persisted = true;
      },
    });
    expect(!r.ok && r.error.kind).toBe("touched-region-changed");
    expect(persisted).toBe(false); // persist di belakang verifikasi
  });

  it("event membawa idempotencyKey+planId; setelah restart tidak pernah dobel-apply", () => {
    clearPlans();
    resetIdempotency();
    const g = newGrid();
    const events: GridEvent[] = [];
    const p = plan(req({ ops: [{ type: "box", from: { x: 0, y: 0, z: 0 }, to: { x: 1, y: 0, z: 0 }, block: SB }] }), g, REG);
    if (!p.ok) return;
    const a1 = apply({ planId: p.planId, idempotencyKey: key }, g, REG, { persist: (ev) => events.push(ev) });
    expect(a1.ok && events.length).toBe(1);
    expect(events[0]!.idempotencyKey).toBe(key);
    expect(events[0]!.planId).toBe(p.planId);
    expect(events[0]!.rev).toBe(g.rev);
    const revAfterApply = g.rev;

    // SIMULASI RESTART: cache plan + idem hilang; hydrate dari oplog
    clearPlans();
    resetIdempotency();
    hydrateIdempotency(events);

    // (a) retry payload lama (planId lama): plan cache kosong → unknown-plan, bukan dobel-apply
    const retry = apply({ planId: p.planId, idempotencyKey: key }, g, REG);
    expect(!retry.ok && retry.error.kind).toBe("unknown-plan");

    // (b) agent re-plan (state sudah bergeser → planId baru); key lama → reuse (aman, perubahan sudah ada)
    const p2 = plan(req({ ops: [{ type: "box", from: { x: 0, y: 0, z: 0 }, to: { x: 1, y: 0, z: 0 }, block: SB }] }), g, REG);
    if (!p2.ok) throw new Error("plan ulang gagal");
    expect(p2.planId).not.toBe(p.planId); // state bergeser → planId berbeda
    const reuse = apply({ planId: p2.planId, idempotencyKey: key }, g, REG);
    expect(!reuse.ok && reuse.error.kind).toBe("idempotency-key-reuse");
    expect(g.rev).toBe(revAfterApply); // tidak dobel

    // (c) re-plan + key BARU → efek nol (sel sudah terisi, only-air) — tidak menaikkan rev
    const p3 = plan(req({ ops: [{ type: "box", from: { x: 0, y: 0, z: 0 }, to: { x: 1, y: 0, z: 0 }, block: SB }] }), g, REG);
    if (!p3.ok) throw new Error("plan ulang gagal");
    const fresh = apply({ planId: p3.planId, idempotencyKey: "idemkey999999" }, g, REG);
    expect(fresh.ok).toBe(true);
    if (!fresh.ok) return;
    expect(fresh.changed).toBe(0); // sel sudah terisi → skipped
    expect(g.rev).toBe(revAfterApply);
  });

  it("read-before-write: grid berubah di touched region → touched-region-changed, ATOMIK (rev tidak naik)", () => {
    clearPlans();
    resetIdempotency();
    const g = newGrid();
    const p = plan(req({ ops: [{ type: "place", at: { x: 0, y: 0, z: 0 }, block: SB }] }), g, REG);
    if (!p.ok) return;
    g.set({ x: 0, y: 0, z: 0 }, 1); // region disentuh berubah
    const revBefore = g.rev;
    const r = apply({ planId: p.planId, idempotencyKey: key }, g, REG);
    expect(!r.ok && r.error.kind).toBe("touched-region-changed");
    expect(g.rev).toBe(revBefore); // atomik: tidak ada mutasi
    expect(g.get({ x: 0, y: 0, z: 0 })).toBe(1); // tetap stone
  });

  it("perubahan DI LUAR touched region tidak membatalkan plan", () => {
    clearPlans();
    resetIdempotency();
    const g = newGrid();
    const p = plan(req({ ops: [{ type: "place", at: { x: 1, y: 1, z: 1 }, block: SB }] }), g, REG);
    if (!p.ok) return;
    g.set({ x: 50, y: 50, z: 50 }, 1); // jauh, chunk lain
    const r = apply({ planId: p.planId, idempotencyKey: key }, g, REG);
    expect(r.ok).toBe(true);
    expect(g.get({ x: 1, y: 1, z: 1 })).toBe(2401);
  });
});

describe("apply: guard re-check (bukan cuma dry-run)", () => {
  it("region guard berubah antara plan dan apply → guard-mismatch", () => {
    clearPlans();
    resetIdempotency();
    const g = newGrid();
    const region = { from: { x: 0, y: 0, z: 0 }, to: { x: 3, y: 3, z: 3 } };
    const guards = [{ region, expectedHash: g.regionHash(region) }];
    const p = plan(req({ guards, ops: [{ type: "place", at: { x: 10, y: 0, z: 0 }, block: SB }] }), g, REG);
    if (!p.ok) return;
    g.set({ x: 0, y: 0, z: 0 }, 2399); // ubah region guard
    const r = apply({ planId: p.planId, idempotencyKey: key }, g, REG);
    expect(!r.ok && r.error.kind).toBe("guard-mismatch");
  });
});

describe("konsistensi fold: apply → grid ≡ fold(events)", () => {
  it("apply lalu fold event yang sama = konten identik (semua sel wilayah)", () => {
    clearPlans();
    resetIdempotency();
    const g = newGrid();
    const ops = [
      { type: "box", from: { x: 0, y: 0, z: 0 }, to: { x: 2, y: 2, z: 2 }, block: SB },
      { type: "remove", from: { x: 1, y: 1, z: 1 }, to: { x: 1, y: 1, z: 1 } },
    ] as unknown as PlanRequest["ops"];

    const p = plan(req({ ops }), g, REG);
    if (!p.ok) throw new Error("plan gagal");

    // before-state (null = air)
    const before = new Map<string, number | null>();
    for (let z = 0; z <= 2; z++) for (let y = 0; y <= 2; y++) for (let x = 0; x <= 2; x++) before.set(`${x},${y},${z}`, g.get({ x, y, z }));

    const a = apply({ planId: p.planId, idempotencyKey: key }, g, REG);
    if (!a.ok) throw new Error("apply gagal");

    // fold dari placements + before-state (apa yang dilakukan apply)
    const placements = getPlanRecord(p.planId)!.placements;
    const ev: GridEvent = {
      rev: a.newRev,
      planId: p.planId,
      idempotencyKey: key,
      ops: placements.map((pl) => ({
        x: pl.coord.x,
        y: pl.coord.y,
        z: pl.coord.z,
        from: (() => {
          const rt = before.get(`${pl.coord.x},${pl.coord.y},${pl.coord.z}`);
          return rt === undefined || rt === null ? null : REG.decode(rt) ?? null;
        })(),
        to: REG.get(pl.block.name)!.runtimeId === 0 ? null : { name: pl.block.name, props: pl.block.props },
      })),
    };

    const folded = foldEvents([ev], REG, BOUNDS);
    let same = true;
    for (let z = 0; z <= 2; z++) for (let y = 0; y <= 2; y++) for (let x = 0; x <= 2; x++) {
      if ((folded.get({ x, y, z }) ?? 0) !== (g.get({ x, y, z }) ?? 0)) same = false;
    }
    expect(same).toBe(true);
    expect(a.changed).toBeGreaterThan(0);
    expect(g.rev).toBe(a.newRev);
  });
});

describe("property: plan deterministik & apply efek tunggal", () => {
  it("plan untuk grid sama selalu planId sama; apply key sama = 1 efek", () => {
    clearPlans();
    resetIdempotency();
    const g = newGrid();
    const ops = [
      { type: "box", from: { x: 0, y: 0, z: 0 }, to: { x: 2, y: 2, z: 2 }, mode: "hollow", block: SB },
      { type: "line", from: { x: 0, y: 0, z: 0 }, to: { x: 5, y: 3, z: 0 }, block: ST },
    ] as unknown as PlanRequest["ops"];
    const p1 = plan(req({ ops }), g, REG);
    const p2 = plan(req({ ops }), g, REG);
    if (!p1.ok || !p2.ok) throw new Error("plan gagal");
    expect(p1.planId).toBe(p2.planId);
    const k2 = "idemkey012346";
    const a1 = apply({ planId: p1.planId, idempotencyKey: k2 }, g, REG);
    const rev1 = g.rev;
    expect(a1.ok).toBe(true);
    const a2 = apply({ planId: p1.planId, idempotencyKey: k2 }, g, REG);
    expect(a2.ok && a2.replayed).toBe(true);
    expect(g.rev).toBe(rev1);
  });
});

describe("plan: perOp + warnings (Manuel #4 — op tak berefek harus terlihat)", () => {
  const baseReq = { buildId: "b", baseRev: 0, anchors: {}, palette: {}, guards: [] };

  it("remove yang mengenai sel yang ditempati op lain dalam plan sama → warning remove-overlap-same-plan", () => {
    const g = new Grid();
    const r = plan(
      { ...baseReq, ops: [
        { type: "box", anchor: "world", block: { id: "minecraft:stone_bricks" }, from: { x: 1, y: 64, z: 1 }, to: { x: 3, y: 64, z: 1 } },
        { type: "remove", anchor: "world", from: { x: 2, y: 64, z: 1 }, to: { x: 2, y: 64, z: 1 } },
      ] } as unknown as PlanRequest,
      g, REG,
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.warnings.some((w) => w.kind === "remove-overlap-same-plan")).toBe(true);
      expect(r.warnings[0]!.message).toContain("minecraft:air");
      // perOp: op 1 (remove) tidak berefek — snapshot pra-plan
      const op1 = r.stats.perOp!.find((e) => e.opIndex === 1)!;
      expect(op1.expanded).toBe(0);
      expect(op1.wouldChange).toBe(0);
    }
  });

  it("box-air + onExisting overwrite pada plan sama → ukiran bekerja, tanpa warning", () => {
    const g = new Grid();
    const r = plan(
      { ...baseReq, ops: [
        { type: "box", anchor: "world", block: { id: "minecraft:stone_bricks" }, from: { x: 1, y: 64, z: 1 }, to: { x: 3, y: 64, z: 1 } },
        { type: "box", anchor: "world", block: { id: "minecraft:air" }, onExisting: "overwrite", from: { x: 2, y: 64, z: 1 }, to: { x: 2, y: 64, z: 1 } },
      ] } as unknown as PlanRequest,
      g, REG,
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.warnings.some((w) => w.kind === "remove-overlap-same-plan")).toBe(false);
      const op1 = r.stats.perOp!.find((e) => e.opIndex === 1)!;
      expect(op1.wouldChange).toBe(1); // ukiran menang (op terakhir)
    }
  });

  it("op yang mengubah 0 sel (hanya-air menimpa blok sama) → warning op-no-effect", () => {
    const g = new Grid();
    g.set({ x: 1, y: 64, z: 1 }, 2401);
    const r = plan(
      { ...baseReq, ops: [{ type: "box", anchor: "world", block: { id: "minecraft:stone_bricks" }, from: { x: 1, y: 64, z: 1 }, to: { x: 1, y: 64, z: 1 } }] } as unknown as PlanRequest,
      g, REG,
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.warnings.some((w) => w.kind === "op-no-effect")).toBe(true);
      expect(r.stats.perOp![0]!.expanded).toBe(1);
      expect(r.stats.perOp![0]!.wouldChange).toBe(0);
    }
  });
});