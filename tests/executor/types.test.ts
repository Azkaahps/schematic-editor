import { z } from "zod";
import { describe, it, expect } from "vitest";
import {
  PlanRequestSchema,
  ApplyRequestSchema,
  OpSchema,
  BlockRefSchema,
  BlockSpecSchema,
  AnchorSchema,
  PlanErrorSchema,
  ApplyErrorSchema,
  LIMITS,
  WORLD_ANCHOR,
  type PlanError,
  type ApplyError,
} from "../../src/executor/types";

const validPlan: z.input<typeof PlanRequestSchema> = {
  buildId: "castle",
  baseRev: 0,
  ops: [{ type: "place", at: { x: 0, y: 0, z: 0 }, block: { id: "minecraft:stone_bricks" } }],
};

describe("kontrak PlanRequest (strictObject)", () => {
  it("menerima request minimal yang valid", () => {
    const r = PlanRequestSchema.parse(validPlan);
    expect(r.ops[0]!.type).toBe("place");
    expect((r.ops[0] as { onExisting: string }).onExisting).toBe("only-air"); // default
  });

  it("menolak key asing (mis. checkRef gaya v2)", () => {
    const bad = { ...validPlan, checkRef: { rev: 0, expected: [1, 2, 3] } };
    expect(() => PlanRequestSchema.parse(bad)).toThrow();
  });

  it("menolak ops kosong dan ops > MAX_OPS_PER_PLAN", () => {
    expect(() => PlanRequestSchema.parse({ ...validPlan, ops: [] })).toThrow();
    const many = Array.from({ length: LIMITS.MAX_OPS_PER_PLAN + 1 }, () => ({
      type: "place",
      at: { x: 0, y: 0, z: 0 },
      block: { id: "minecraft:stone_bricks" },
    }));
    expect(() => PlanRequestSchema.parse({ ...validPlan, ops: many })).toThrow();
  });

  it("menolak guards > MAX_GUARDS dan palette > MAX_ALIASES", () => {
    const guards = Array.from({ length: LIMITS.MAX_GUARDS + 1 }, () => ({
      region: { from: { x: 0, y: 0, z: 0 }, to: { x: 1, y: 1, z: 1 } },
      expectedHash: "0".repeat(16),
    }));
    expect(() => PlanRequestSchema.parse({ ...validPlan, guards })).toThrow();

    const palette: Record<string, { id: string }> = {};
    for (let i = 0; i < LIMITS.MAX_ALIASES + 1; i++) palette[`$B${i}`] = { id: "minecraft:air" };
    expect(() => PlanRequestSchema.parse({ ...validPlan, palette })).toThrow();
  });

  it("menolak koordinat non-integer", () => {
    const bad = {
      ...validPlan,
      ops: [{ type: "place", at: { x: 0.5, y: 0, z: 0 }, block: { id: "minecraft:air" } }],
    };
    expect(() => PlanRequestSchema.parse(bad)).toThrow();
  });

  it("menolak baseRev negatif", () => {
    expect(() => PlanRequestSchema.parse({ ...validPlan, baseRev: -1 })).toThrow();
  });
});

describe("BlockRef & BlockSpec", () => {
  it("menerima $ALIAS dan BlockSpec, menolak string 'minecraft:x' polos", () => {
    expect(BlockRefSchema.parse("$WALL")).toBe("$WALL");
    expect((BlockRefSchema.parse({ id: "minecraft:stone_bricks" }) as { id: string }).id).toBe("minecraft:stone_bricks");
    expect(() => BlockRefSchema.parse("minecraft:stone_bricks")).toThrow();
  });

  it("menolak id non-minecraft dan props tipe aneh", () => {
    expect(() => BlockSpecSchema.parse({ id: "stone_bricks" })).toThrow();
    expect(() =>
      BlockSpecSchema.parse({ id: "minecraft:stone_bricks", props: { facing: [1, 2] } }),
    ).toThrow();
  });

  it("menerima props string|number|boolean", () => {
    const b = BlockSpecSchema.parse({
      id: "minecraft:oak_stairs",
      props: { facing: "north", half: "bottom", waterlogged: false, level: 2 },
    });
    expect(b.props?.facing).toBe("north");
  });
});

describe("Anchor", () => {
  it("hanya menerima rotationY 0|90|180|270 dan mirrorX boolean", () => {
    expect(AnchorSchema.parse({ origin: { x: 0, y: 0, z: 0 }, rotationY: 90 }).rotationY).toBe(90);
    expect(() => AnchorSchema.parse({ origin: { x: 0, y: 0, z: 0 }, rotationY: 45 })).toThrow();
    expect(() =>
      AnchorSchema.parse({ origin: { x: 0, y: 0, z: 0 }, mirrorX: "ya" }),
    ).toThrow();
  });
});

describe("Op union", () => {
  it("mengenal semua tipe op dan menolak tipe tak dikenal", () => {
    for (const type of ["place", "box", "walls", "line", "cylinder", "replace", "remove"]) {
      const base: Record<string, unknown> = { type };
      if (type === "place") Object.assign(base, { at: { x: 0, y: 0, z: 0 }, block: { id: "minecraft:stone" } });
      else if (type === "cylinder") Object.assign(base, { base: { x: 0, y: 0, z: 0 }, radius: 2, height: 3, block: { id: "minecraft:stone" } });
      else if (type === "remove") Object.assign(base, { from: { x: 0, y: 0, z: 0 }, to: { x: 1, y: 1, z: 1 } });
      else if (type === "replace") Object.assign(base, { from: { x: 0, y: 0, z: 0 }, to: { x: 1, y: 1, z: 1 }, match: { id: "minecraft:air" }, block: { id: "minecraft:stone" } });
      else Object.assign(base, { from: { x: 0, y: 0, z: 0 }, to: { x: 1, y: 1, z: 1 }, block: { id: "minecraft:stone" } });
      expect(OpSchema.parse(base).type, type).toBe(type);
    }
    expect(() =>
      OpSchema.parse({ type: "spawn", at: { x: 0, y: 0, z: 0 }, block: { id: "minecraft:air" } }),
    ).toThrow();
  });

  it("cylinder radius 1..64, height 1..256", () => {
    expect(() =>
      OpSchema.parse({
        type: "cylinder",
        base: { x: 0, y: 0, z: 0 },
        radius: 0,
        height: 3,
        block: { id: "minecraft:stone" },
      }),
    ).toThrow();
    expect(() =>
      OpSchema.parse({
        type: "cylinder",
        base: { x: 0, y: 0, z: 0 },
        radius: 65,
        height: 3,
        block: { id: "minecraft:stone" },
      }),
    ).toThrow();
  });

  it("default anchor ke WORLD_ANCHOR", () => {
    const op = OpSchema.parse({
      type: "place",
      at: { x: 0, y: 0, z: 0 },
      block: { id: "minecraft:stone" },
    }) as { anchor: string };
    expect(op.anchor).toBe(WORLD_ANCHOR);
  });
});

describe("ApplyRequest", () => {
  it("planId hex64 dan idempotencyKey 8..64", () => {
    const ok = { planId: "a".repeat(64), idempotencyKey: "k".repeat(12) };
    expect(ApplyRequestSchema.parse(ok).idempotencyKey).toHaveLength(12);
    expect(() =>
      ApplyRequestSchema.parse({ planId: "abc", idempotencyKey: "short" }),
    ).toThrow();
    expect(() =>
      ApplyRequestSchema.parse({ planId: "a".repeat(64), idempotencyKey: "x".repeat(7) }),
    ).toThrow();
  });
});

describe("Error schemas (kontrak agent)", () => {
  it("PlanError: tiap item punya opIndex (null = level-plan) + payload wajib", () => {
    const err: PlanError = {
      kind: "unknown-block",
      opIndex: 3,
      name: "minecraft:not_a_block",
      suggestions: ["minecraft:stone"],
    };
    expect(PlanErrorSchema.parse(err).opIndex).toBe(3);

    const planLevel: PlanError = {
      kind: "limit-exceeded",
      opIndex: null,
      limit: "expanded-blocks",
      max: 5000,
      actual: 5001,
    };
    expect(PlanErrorSchema.parse(planLevel).opIndex).toBeNull();
  });

  it("menolak PlanError tanpa payload yang dijanjikan", () => {
    expect(() =>
      PlanErrorSchema.parse({ kind: "unknown-block", opIndex: 0, name: "x" }),
    ).toThrow(); // suggestions wajib
  });

  it("ApplyError: semua varian + currentRev pada mismatch", () => {
    const e: z.input<typeof ApplyErrorSchema> = {
      kind: "touched-region-changed",
      expectedHash: "0".repeat(16),
      actualHash: "1".repeat(16),
      currentRev: 7,
    };
    expect((ApplyErrorSchema.parse(e) as { currentRev: number }).currentRev).toBe(7);
    expect(ApplyErrorSchema.parse({ kind: "unknown-plan" }).kind).toBe("unknown-plan");
  });
});
