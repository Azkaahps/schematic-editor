import { z } from "zod";
import { createHash } from "node:crypto";
import { AnchorSchema, PaletteSchema, Vec3Schema, BoxSchema, LIMITS } from "./types";
import { CHECK_NAMES } from "./verify";

/**
 * planfile — plan.json machine-checkable (SPEC §8.1, §9).
 * Acceptance criteria sebagai DATA: fase, allowedRegion, expect, checks,
 * allowFloating, openings, symmetry. Anti-self-lowering (review Manuel #1):
 * - tiap tipe fase punya check minimum WAJIB (walls → wall_continuous + whitelist).
 * - lebar rentang expect dibatasi (MAX_EXPECT_SPAN).
 * - hash plan file untuk dikunci setelah disetujui user/orchestrator.
 */

export const PHASE_TYPES = ["foundation", "walls", "roof", "interior", "decor", "generic"] as const;
export type PhaseType = (typeof PHASE_TYPES)[number];

/** check minimum per tipe fase — agent tidak bisa menurunkan standar sendiri. */
export const REQUIRED_CHECKS: Record<PhaseType, string[]> = {
  foundation: ["diff_whitelist", "no_gravity_floating"],
  walls: ["wall_continuous", "diff_whitelist"],
  roof: ["diff_whitelist"],
  interior: ["diff_whitelist"],
  decor: ["diff_whitelist"],
  generic: ["diff_whitelist"],
};

export const PhaseSchema = z.object({
  name: z.string().min(1),
  type: z.enum(PHASE_TYPES).default("generic"),
  allowedRegion: BoxSchema.optional(),
  /** region check geometris (wall/door) — kotak BANGUNAN; default allowedRegion. */
  checkRegion: BoxSchema.optional(),
  expect: z
    .record(z.string(), z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]))
    .refine(
      (rec) =>
        Object.values(rec).every(([min, max]) => min <= max && max - min <= LIMITS.MAX_EXPECT_SPAN),
      `rentang expect harus min<=max dan lebar <= ${LIMITS.MAX_EXPECT_SPAN}`,
    )
    .optional(),
  checks: z.array(z.enum(CHECK_NAMES)).default([]),
  allowFloating: z.array(z.string().regex(/^minecraft:/)).optional(),
  openings: z
    .array(
      z.object({
        coord: Vec3Schema,
        height: z.number().int().min(1).max(3).default(2),
      }),
    )
    .optional(),
  symmetry: z
    .object({
      x: z.boolean().optional(),
      z: z.boolean().optional(),
      axis: z.object({ x: z.number().int().optional(), z: z.number().int().optional() }).optional(),
    })
    .optional(),
  /** soft check (no_floating/symmetry) ikut gating. */
  strict: z.boolean().default(false),
  /** constraint REQUEST USER — ditulis orchestrator, bukan agent (Manuel #2). */
  constraints: z
    .object({
      minHeight: z.number().int().min(1).optional(),
      maxHeight: z.number().int().min(1).optional(),
      footprint: BoxSchema.optional(),
      floors: z.number().int().min(1).optional(),
      symmetry: z.enum(["x", "z", "both"]).optional(),
    })
    .optional(),
});

export const PlanFileSchema = z.object({
  buildId: z.string().min(1).max(64),
  anchors: z.record(z.string().min(1).max(64), AnchorSchema).default({}),
  palette: PaletteSchema.default({}),
  phases: z.array(PhaseSchema).min(1),
});

export type PlanFile = z.infer<typeof PlanFileSchema>;

export function parsePlanFile(raw: string): PlanFile {
  const pf = PlanFileSchema.parse(JSON.parse(raw));
  // check minimum per tipe fase — wajib, bukan saran
  for (const phase of pf.phases) {
    const required = REQUIRED_CHECKS[phase.type];
    const missing = required.filter((c) => !phase.checks.includes(c as never));
    if (missing.length > 0) {
      throw new Error(`plan.json fase '${phase.name}' (${phase.type}) kurang check wajib: ${missing.join(", ")}`);
    }
  }
  return pf;
}

/** Kunci plan.json: hash kanonik (untuk disimpan/dibandingkan setelah disetujui). */
export function hashPlanFile(pf: PlanFile): string {
  const canonical = JSON.stringify(pf, (k, v) => {
    if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(v as Record<string, unknown>).sort()) out[key] = (v as Record<string, unknown>)[key];
      return out;
    }
    return v;
  });
  return createHash("sha256").update(canonical).digest("hex");
}
