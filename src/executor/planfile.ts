import { z } from "zod";
import { AnchorSchema, PaletteSchema, Vec3Schema, BoxSchema } from "./types";
import { CHECK_NAMES } from "./verify";

/**
 * planfile — plan.json machine-checkable (SPEC §8.1, §9).
 * Acceptance criteria sebagai DATA: fase, allowedRegion, expect, checks,
 * allowFloating, openings, symmetry. Nama check divalidasi ke registry resmi.
 */

export const PhaseSchema = z.object({
  name: z.string().min(1),
  allowedRegion: BoxSchema.optional(),
  expect: z
    .record(z.string(), z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]))
    .refine((rec) => Object.values(rec).every(([min, max]) => min <= max), "rentang expect terbalik (min > max)")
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
  symmetry: z.object({ x: z.boolean().optional(), z: z.boolean().optional() }).optional(),
});

export const PlanFileSchema = z.object({
  buildId: z.string().min(1).max(64),
  anchors: z.record(z.string().min(1).max(64), AnchorSchema).default({}),
  palette: PaletteSchema.default({}),
  phases: z.array(PhaseSchema).min(1),
});

export type PlanFile = z.infer<typeof PlanFileSchema>;

export function parsePlanFile(raw: string): PlanFile {
  return PlanFileSchema.parse(JSON.parse(raw));
}
