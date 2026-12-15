import { z } from "zod";

// ─────────────────────────────────────────────────────────────
// Konstanta (SPEC §13) — semua configurable
// ─────────────────────────────────────────────────────────────
export const LIMITS = {
  MAX_OPS_PER_PLAN: 200,
  MAX_EXPANDED_BLOCKS_PER_PLAN: 5000,
  MAX_GUARDS: 50,
  MAX_ALIASES: 64,
  MAX_ANCHORS: 64,
  MAX_ERRORS_REPORTED: 25,
  MAX_COORD_ABS: 30_000_000,
  MAX_VERIFY_VOLUME: 4_000_000,
  PLAN_TTL_MS: 10 * 60 * 1000,
  CHUNK: 32,
  REVISI_PER_FASE: 4,
  FIX_PER_FASE: 3,
  LOOP_SAME_ERROR: 2,
  /** lebar rentang expect maks (cek plan.json agar agent tidak longgar sendiri). */
  MAX_EXPECT_SPAN: 1024,
} as const;

export const AIR = "minecraft:air";
export const WORLD_ANCHOR = "world";
export const ANCHOR_REGEX = /^\$[A-Z][A-Z0-9_]*$/;

// ─────────────────────────────────────────────────────────────
// Geometri
// ─────────────────────────────────────────────────────────────
export const Vec3Schema = z.object({ x: z.number().int(), y: z.number().int(), z: z.number().int() });
export type Vec3 = z.infer<typeof Vec3Schema>;

export const BoxSchema = z.object({ from: Vec3Schema, to: Vec3Schema });
export type Box = z.infer<typeof BoxSchema>;

// ─────────────────────────────────────────────────────────────
// Blok, alias, anchor (SPEC §5.2)
// ─────────────────────────────────────────────────────────────
export const BlockSpecSchema = z.strictObject({
  id: z.string().regex(/^minecraft:[a-z0-9_]+$/, "id harus minecraft:<name>"),
  props: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
});
export type BlockSpec = z.infer<typeof BlockSpecSchema>;

// "$ALIAS" | BlockSpec — string "minecraft:x" polos DITOLAK
export const BlockRefSchema = z.union([z.string().regex(ANCHOR_REGEX), BlockSpecSchema]);
export type BlockRef = z.infer<typeof BlockRefSchema>;

export const PaletteSchema = z
  .record(z.string().regex(ANCHOR_REGEX, "alias palette harus dimulai $ (mis. $W)"), BlockSpecSchema)
  .refine((r) => Object.keys(r).length <= LIMITS.MAX_ALIASES, `maks ${LIMITS.MAX_ALIASES} alias`);
export type Palette = z.infer<typeof PaletteSchema>;

export const AnchorSchema = z.strictObject({
  origin: Vec3Schema,
  rotationY: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).default(0),
  mirrorX: z.boolean().default(false),
});
export type Anchor = z.infer<typeof AnchorSchema>;

export const OnExistingSchema = z.enum(["only-air", "overwrite"]);
export type OnExisting = z.infer<typeof OnExistingSchema>;
export const ShapeModeSchema = z.enum(["solid", "hollow", "outline"]);
export type ShapeMode = z.infer<typeof ShapeModeSchema>;

const AnchorNameSchema = z.string().min(1).max(64).default(WORLD_ANCHOR);
const blockFields = { block: BlockRefSchema, onExisting: OnExistingSchema.default("only-air") };
const blockShapeFields = { ...blockFields, mode: ShapeModeSchema.default("solid") };

// ─────────────────────────────────────────────────────────────
// Op (SPEC §5.3) — discriminated union
// ─────────────────────────────────────────────────────────────
export const PlaceOpSchema = z.strictObject({
  type: z.literal("place"),
  anchor: AnchorNameSchema,
  at: Vec3Schema,
  ...blockFields,
});
export const BoxOpSchema = z.strictObject({
  type: z.literal("box"),
  anchor: AnchorNameSchema,
  from: Vec3Schema,
  to: Vec3Schema,
  ...blockShapeFields,
});
export const WallsOpSchema = z.strictObject({
  type: z.literal("walls"),
  anchor: AnchorNameSchema,
  from: Vec3Schema,
  to: Vec3Schema,
  ...blockFields,
});
export const LineOpSchema = z.strictObject({
  type: z.literal("line"),
  anchor: AnchorNameSchema,
  from: Vec3Schema,
  to: Vec3Schema,
  ...blockFields,
});
export const CylinderOpSchema = z.strictObject({
  type: z.literal("cylinder"),
  anchor: AnchorNameSchema,
  base: Vec3Schema,
  radius: z.number().int().min(1).max(64),
  height: z.number().int().min(1).max(256),
  block: BlockRefSchema,
  onExisting: OnExistingSchema.default("only-air"),
  mode: z.enum(["solid", "hollow"]).default("solid"),
});
export const ReplaceOpSchema = z.strictObject({
  type: z.literal("replace"),
  anchor: AnchorNameSchema,
  from: Vec3Schema,
  to: Vec3Schema,
  match: BlockSpecSchema,
  ...blockFields,
});
export const RemoveOpSchema = z.strictObject({
  type: z.literal("remove"),
  anchor: AnchorNameSchema,
  from: Vec3Schema,
  to: Vec3Schema,
});

export const OpSchema = z.discriminatedUnion("type", [
  PlaceOpSchema,
  BoxOpSchema,
  WallsOpSchema,
  LineOpSchema,
  CylinderOpSchema,
  ReplaceOpSchema,
  RemoveOpSchema,
]);
export type Op = z.infer<typeof OpSchema>;

// ─────────────────────────────────────────────────────────────
// Request (SPEC §5.4)
// ─────────────────────────────────────────────────────────────
export const GuardSchema = z.strictObject({
  region: BoxSchema,
  expectedHash: z.string().regex(/^[0-9a-f]{16}$/, "region hash xxhash64 hex 16"),
});
export type Guard = z.infer<typeof GuardSchema>;

export const PlanRequestSchema = z.strictObject({
  buildId: z.string().min(1).max(64),
  baseRev: z.number().int().nonnegative(),
  anchors: z
    .record(z.string().min(1).max(64), AnchorSchema)
    .refine((r) => Object.keys(r).length <= LIMITS.MAX_ANCHORS, `maks ${LIMITS.MAX_ANCHORS} anchors`)
    .default({}),
  palette: PaletteSchema.default({}),
  ops: z.array(OpSchema).min(1).max(LIMITS.MAX_OPS_PER_PLAN),
  allowedRegion: BoxSchema.optional(),
  guards: z.array(GuardSchema).max(LIMITS.MAX_GUARDS).default([]),
});
export type PlanRequest = z.infer<typeof PlanRequestSchema>;

export const ApplyRequestSchema = z.strictObject({
  planId: z.string().regex(/^[0-9a-f]{64}$/, "planId sha256 hex 64"),
  idempotencyKey: z.string().min(8).max(64),
});
export type ApplyRequest = z.infer<typeof ApplyRequestSchema>;

// ── VerifyRequest: schema = kontrak agent (review #6: /verify tanpa Zod = crash
//    internal pada payload malformed — footprint tanpa from/to, openings tanpa coord).
export const OpeningSchema = z.strictObject({ coord: Vec3Schema, height: z.number().int().min(1).max(3).optional() });
export const ConstraintsSchema = z.strictObject({
  minHeight: z.number().int().min(1).optional(),
  maxHeight: z.number().int().min(1).optional(),
  footprint: BoxSchema.optional(),
  floors: z.number().int().min(1).optional(),
  symmetry: z.enum(["x", "z", "both"]).optional(),
});
export const SymmetrySchema = z.strictObject({ x: z.boolean().optional(), z: z.boolean().optional(), axis: z.strictObject({ x: z.number().int().optional(), z: z.number().int().optional() }).optional() });
export const VerifyRequestSchema = z.strictObject({
  checks: z.array(z.enum(["wall_continuous", "no_floating", "door_reachable", "no_gravity_floating", "symmetry", "diff_whitelist", "constraints"])).min(1),
  allowedRegion: BoxSchema.optional(),
  checkRegion: BoxSchema.optional(),
  exemptRegions: z.array(BoxSchema).optional(),
  expect: z.record(z.string(), z.tuple([z.number().int(), z.number().int()])).optional(),
  allowFloating: z.array(z.string()).optional(),
  openings: z.array(OpeningSchema).optional(),
  symmetry: SymmetrySchema.optional(),
  strict: z.boolean().optional(),
  constraints: ConstraintsSchema.optional(),
});
export type VerifyRequest = z.infer<typeof VerifyRequestSchema>;

// ─────────────────────────────────────────────────────────────
// Error terstruktur (SPEC §5.6) — kontrak untuk agent
// ─────────────────────────────────────────────────────────────
const OpIndexSchema = z.number().int().nullable();

export const PlanErrorSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("unknown-block"), opIndex: OpIndexSchema, name: z.string(), suggestions: z.array(z.string()) }),
  z.strictObject({ kind: z.literal("unknown-alias"), opIndex: OpIndexSchema, alias: z.string() }),
  z.strictObject({ kind: z.literal("unknown-anchor"), opIndex: OpIndexSchema, anchor: z.string() }),
  z.strictObject({ kind: z.literal("invalid-property"), opIndex: OpIndexSchema, block: z.string(), property: z.string(), allowedProperties: z.array(z.string()) }),
  z.strictObject({ kind: z.literal("invalid-property-value"), opIndex: OpIndexSchema, block: z.string(), property: z.string(), value: z.string(), allowedValues: z.array(z.string()) }),
  z.strictObject({ kind: z.literal("out-of-bounds"), opIndex: OpIndexSchema, coord: Vec3Schema }),
  z.strictObject({ kind: z.literal("outside-allowed-region"), opIndex: OpIndexSchema, coord: Vec3Schema }),
  z.strictObject({ kind: z.literal("degenerate-shape"), opIndex: OpIndexSchema, reason: z.string() }),
  z.strictObject({ kind: z.literal("guard-mismatch"), opIndex: z.literal(null), guardIndex: z.number().int(), expected: z.string(), actual: z.string() }),
  z.strictObject({ kind: z.literal("limit-exceeded"), opIndex: OpIndexSchema, limit: z.enum(["ops", "expanded-blocks"]), max: z.number().int(), actual: z.number().int() }),
]);
export type PlanError = z.infer<typeof PlanErrorSchema>;

export const ApplyErrorSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("unknown-plan") }),
  z.strictObject({ kind: z.literal("plan-expired") }),
  z.strictObject({ kind: z.literal("touched-region-changed"), expectedHash: z.string(), actualHash: z.string(), currentRev: z.number().int() }),
  z.strictObject({ kind: z.literal("guard-mismatch"), guardIndex: z.number().int(), expected: z.string(), actual: z.string(), currentRev: z.number().int() }),
  z.strictObject({ kind: z.literal("idempotency-key-reuse") }),
  z.strictObject({ kind: z.literal("persist-failed"), message: z.string() }),
]);
export type ApplyError = z.infer<typeof ApplyErrorSchema>;

// ─────────────────────────────────────────────────────────────
// Registry & hasil expand (SPEC §5.8)
// ─────────────────────────────────────────────────────────────
export interface BlockDef {
  name: string;
  /** protocol runtime id (defaultState) — yang disimpan di grid. */
  runtimeId: number;
  /** rentang state id blok ini (untuk inverse runtimeId → nama). */
  minStateId: number;
  maxStateId: number;
  states: Record<string, string[]>;
  /** urutan state + radix (mixed-radix: state TERAKHIR = digit LSB) — untuk decode/encode. */
  stateDecode: Array<{ name: string; numValues: number }>;
  /** daftar state eksplisit {id, props} dari laporan Paper — decode TRUTH server (tanpa radix). */
  statesList?: Array<{ id: number; props: Record<string, string> }>;
  defaultProps: Record<string, string>;
  /** boundingBox "block" = deklarasi vanilla (karpet/slab/stairs ikut "block"); "empty" = non-blok. */
  boundingBox: "empty" | "block";
  /** full cube SEJATI per blok (semua state) dari collision shapes — WAJIB ada. */
  fullCube: boolean;
  /** per-state full cube, sejajar statesList (urutan id server) — slab double true, bottom false. */
  fullCubeStates?: boolean[];
  /** per-state "menghalangi gerak" (AABB top > 0.6; pagar/pane/wall = true, karpet/slab bawah = false), sejajar statesList. */
  blocksMovementStates?: boolean[];
}

export interface BlockRegistry {
  readonly version: string;
  /** hash isi bundle (xxhash64) — untuk stempel persistensi, tolak load bila beda. */
  readonly sourceHash: string;
  get(name: string): BlockDef | undefined;
  /** Inverse map: runtimeId → nama blok (untuk match replace). */
  idOf(runtimeId: number): string | undefined;
  /** Mixed-radix decode: runtimeId → {name, props penuh} | undefined. */
  decode(runtimeId: number): { name: string; props: Record<string, string> } | undefined;
  /** Mixed-radix encode: {name, props} → runtimeId | undefined (props harus lengkap/valid). */
  encode(name: string, props: Record<string, string>): number | undefined;
  suggest(name: string, limit?: number): string[];
}

/** Proyeksi Grid yang dibutuhkan plan/apply (hindari cycle import). */
export interface GridLike {
  rev: number;
  get(coord: Vec3): number | null;
  set(coord: Vec3, runtimeId: number): void;
  regionHash(box: Box): string;
  /** Hash sparse atas himpunan chunk yang memuat koordinat (touchedHash granular). */
  hashChunks(coords: Vec3[]): string;
}

/** Semua state terisi default, key terurut (kanonik). */
export interface ResolvedBlock {
  name: string;
  props: Record<string, string>;
}

export interface ExpandedPlacement {
  coord: Vec3;
  block: ResolvedBlock;
  opIndex: number;
  onExisting: OnExisting;
}

export interface PlanStats {
  opCount: number;
  expandedCells: number;
  wouldChange: number;
  skipped: number;
  /** jumlah sel yang disentuh ≥2 op dalam satu plan (op terakhir menang). */
  overlappedCells: number;
  byBlock: Record<string, number>;
  bounds: Box | null;
  /** 5 koordinat pertama placements — untuk agent membandingkan dengan niat. */
  sampleCoords?: Vec3[];
  /** rincian per op: berapa sel disentuh vs diubah — op tak berefek harus terlihat. */
  perOp?: Array<{ opIndex: number; expanded: number; wouldChange: number; skipped: number; targetCells: number }>;
}

// ─────────────────────────────────────────────────────────────
// Hasil (SPEC §5.5 / §5.7)
// ─────────────────────────────────────────────────────────────
export interface PlanOk {
  ok: true;
  planId: string;
  baseRev: number;
  touchedHash: string;
  stats: PlanStats;
  /** peringatan non-fatal: op tak berefek, remove-overlap-plan-sama, dsb. */
  warnings: Array<{ opIndex: number | null; kind: string; message: string }>;
}
export interface PlanFail {
  ok: false;
  errors: PlanError[];
  truncated: boolean;
}
export type PlanResult = PlanOk | PlanFail;

export interface ApplyOk {
  ok: true;
  newRev: number;
  replayed: boolean;
  changed: number;
  checkpointId: string;
}
export type ApplyResult = ApplyOk | { ok: false; error: ApplyError };

/** Implementasi referensi kontrak engine (See SPEC §5.8). */
export interface PlanEngine {
  plan(req: PlanRequest, grid: GridLike, registry: BlockRegistry): PlanResult;
  apply(req: ApplyRequest, grid: GridLike, registry: BlockRegistry, now?: number): ApplyResult;
}
