import { createHash } from "node:crypto";
import type {
  Anchor,
  BlockRegistry,
  Box,
  ExpandedPlacement,
  GridLike,
  Op,
  PlanError,
  PlanOk,
  PlanRequest,
  PlanResult,
  PlanStats,
  ResolvedBlock,
  Vec3,
} from "./types";
import { LIMITS, AIR } from "./types";
import { applyAnchor, expandAll, resolveBlock, type ExpandCtx } from "./expand";
import { xxhash64 } from "./grid";

/**
 * plan — dry-run murni (SPEC §5.5, §5.7). Tidak memutasi grid.
 * planId = sha256(kanonik(placements expand) + kanonik(allowedRegion) + baseRev + touchedHash).
 */

export interface PlannedRecord {
  planId: string;
  req: PlanRequest;
  placements: ExpandedPlacement[];
  touchedHash: string;
  baseRev: number;
  at: number;
}

const cache = new Map<string, PlannedRecord>();

export function getPlanRecord(planId: string): PlannedRecord | undefined {
  return cache.get(planId);
}
export function clearPlans(): void {
  cache.clear();
}

export const EMPTY_REGION_HASH = xxhash64(new Uint8Array(0));
const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

// ── canonical JSON: kunci terurut rekursif, number apa adanya ──
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) => {
    if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(v as Record<string, unknown>).sort()) out[key] = (v as Record<string, unknown>)[key];
      return out;
    }
    return v;
  });
}

interface NormBox {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  z0: number;
  z1: number;
}
export function normBox(b: Box): NormBox {
  return {
    x0: Math.min(b.from.x, b.to.x),
    x1: Math.max(b.from.x, b.to.x),
    y0: Math.min(b.from.y, b.to.y),
    y1: Math.max(b.from.y, b.to.y),
    z0: Math.min(b.from.z, b.to.z),
    z1: Math.max(b.from.z, b.to.z),
  };
}
export function inBox(c: Vec3, b: NormBox): boolean {
  return c.x >= b.x0 && c.x <= b.x1 && c.y >= b.y0 && c.y <= b.y1 && c.z >= b.z0 && c.z <= b.z1;
}
export function boundsOf(placements: ExpandedPlacement[]): Box | null {
  if (placements.length === 0) return null;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of placements) {
    const c = p.coord;
    if (c.x < x0) x0 = c.x;
    if (c.x > x1) x1 = c.x;
    if (c.y < y0) y0 = c.y;
    if (c.y > y1) y1 = c.y;
    if (c.z < z0) z0 = c.z;
    if (c.z > z1) z1 = c.z;
  }
  return { from: { x: x0, y: y0, z: z0 }, to: { x: x1, y: y1, z: z1 } };
}

export const AIR_BLOCK: ResolvedBlock = { name: AIR, props: {} };

function rtOf(registry: BlockRegistry, name: string): number {
  const def = registry.get(name);
  if (!def) throw new Error(`registri berubah antara plan dan apply untuk ${name} — invariant dilanggar`);
  return def.runtimeId;
}

const worldAnchor: Anchor = { origin: { x: 0, y: 0, z: 0 }, rotationY: 0, mirrorX: false };

/**
 * replace/remove (grid-aware): hasil expand bergantung isi grid.
 * replace: HANYA sel yang id-nya cocok `match` (props diabaikan — waiver v1, lihat SPEC/CATANAT).
 * remove: sel terisi → air; sel sudah air dilewati.
 */
function gridAwareOp(
  op: Extract<Op, { type: "replace" } | { type: "remove" }>,
  grid: GridLike,
  ctx: ExpandCtx,
  oi: number,
): { placements: ExpandedPlacement[] } | { error: PlanError } {
  const anchorName = op.anchor ?? "world";
  const anchor = anchorName === "world" ? undefined : ctx.anchors[anchorName];
  if (anchorName !== "world" && !anchor) return { error: { kind: "unknown-anchor", opIndex: oi, anchor: anchorName } };
  const anchorCfg = anchor ?? worldAnchor;

  let block: ResolvedBlock;
  if (op.type === "replace") {
    // validasi `match` dan `block` (id ada + props valid)
    const matchRes = resolveBlock(op.match, ctx.palette, ctx.registry, oi);
    if ("error" in matchRes) return { error: matchRes.error };
    const blk = resolveBlock(op.block, ctx.palette, ctx.registry, oi);
    if ("error" in blk) return { error: blk.error };
    block = blk.block;
  } else {
    block = AIR_BLOCK;
  }

  const b = normBox({ from: op.from, to: op.to });
  const placements: ExpandedPlacement[] = [];
  for (let z = b.z0; z <= b.z1; z++)
    for (let y = b.y0; y <= b.y1; y++)
      for (let x = b.x0; x <= b.x1; x++) {
        const world = applyAnchor({ x, y, z }, anchorCfg);
        const rt = grid.get(world);
        if (op.type === "remove") {
          if (rt === null) continue; // sudah air → skip
          placements.push({ coord: world, block: AIR_BLOCK, opIndex: oi, onExisting: "overwrite" });
        } else {
          // replace: runtimeId sel cocok dengan id match, dan setiap prop match
          // cocok dengan props hasil decode (props tak disebut = any)
          if (rt === null) continue;
          const cellDecoded = ctx.registry.decode(rt);
          if (!cellDecoded || cellDecoded.name !== op.match.id) continue;
          let propsMatch = true;
          for (const [k, v] of Object.entries(op.match.props ?? {})) {
            if (cellDecoded.props[k] !== String(v)) {
              propsMatch = false;
              break;
            }
          }
          if (!propsMatch) continue;
          placements.push({ coord: world, block, opIndex: oi, onExisting: "overwrite" });
        }
        if (placements.length > ctx.maxExpanded) {
          return { error: { kind: "limit-exceeded", opIndex: null, limit: "expanded-blocks", max: ctx.maxExpanded, actual: ctx.maxExpanded + 1 } };
        }
      }
  return { placements };
}

export function plan(req: PlanRequest, grid: GridLike, registry: BlockRegistry): PlanResult {
  const ctx: ExpandCtx = { anchors: req.anchors, palette: req.palette, registry, maxExpanded: LIMITS.MAX_EXPANDED_BLOCKS_PER_PLAN };
  const placements: ExpandedPlacement[] = [];

  for (let oi = 0; oi < req.ops.length; oi++) {
    const op = req.ops[oi]!;
    if (op.type === "replace" || op.type === "remove") {
      const r = gridAwareOp(op, grid, ctx, oi);
      if ("error" in r) return { ok: false, errors: [r.error], truncated: false };
      for (const p of r.placements) {
        if (placements.length >= ctx.maxExpanded) {
          return { ok: false, errors: [{ kind: "limit-exceeded", opIndex: null, limit: "expanded-blocks", max: ctx.maxExpanded, actual: ctx.maxExpanded + 1 }], truncated: false };
        }
        placements.push(p);
      }
    } else {
      const r = expandAll([op], ctx);
      if (r.error) return { ok: false, errors: [r.error], truncated: false };
      for (const p of r.placements) {
        if (placements.length >= ctx.maxExpanded) {
          return { ok: false, errors: [{ kind: "limit-exceeded", opIndex: null, limit: "expanded-blocks", max: ctx.maxExpanded, actual: ctx.maxExpanded + 1 }], truncated: false };
        }
        p.opIndex = oi; // expandAll dipanggil per-op → opIndex di dalamnya selalu 0
        placements.push(p);
      }
    }
  }

  // aturan overlap: sel yang disentuh ≥2 op → op BERINDEKS LEBIH BESAR menang
  // (dedupe; placement pertama sel itu dibuang). overlappedCells = sel yg overlap.
  const rawPlacements = placements.slice(); // untuk perOp (simulasi urutan SEBELUM dedupe)
  let overlappedCells = 0;
  {
    const byKey = new Map<string, ExpandedPlacement>();
    for (const p of placements) {
      const k = `${p.coord.x},${p.coord.y},${p.coord.z}`;
      if (byKey.has(k)) overlappedCells++;
      byKey.set(k, p);
    }
    placements.length = 0;
    placements.push(...byKey.values());
  }

  // ── perOp + warning (Manuel #4): op yang TIDAK berefek harus terlihat ──
  // Semantik perOp = simulasi URUTAN op: berapa sel yang berubah vs keadaan
  // SEBELUM op itu dalam plan (bukan vs grid pra-plan — air-carve pada dinding
  // plan sama TETAP dihitung berubah).
  const warnings: PlanOk["warnings"] = [];
  const perOp: PlanOk["stats"]["perOp"] = [];
  {
    const running = new Map<string, number>(); // coord → rt (simulasi urutan; seed = grid pra-plan)
    const changedByOp = new Map<number, number>();
    const expandedByOp = new Map<number, number>();
    for (const p of rawPlacements) {
      const k = `${p.coord.x},${p.coord.y},${p.coord.z}`;
      if (!running.has(k)) running.set(k, grid.get(p.coord) ?? 0);
    }
    for (const p of rawPlacements) {
      expandedByOp.set(p.opIndex, (expandedByOp.get(p.opIndex) ?? 0) + 1);
      const k = `${p.coord.x},${p.coord.y},${p.coord.z}`;
      const newRt = rtOf(registry, p.block.name);
      if ((running.get(k) ?? 0) !== newRt) {
        changedByOp.set(p.opIndex, (changedByOp.get(p.opIndex) ?? 0) + 1);
        running.set(k, newRt);
      }
    }
    // deteksi remove yang targetnya (box op) ditempati op LAIN dalam plan sama
    const nonAirByOp = new Map<string, number>(); // coord → opIndex (hanya non-air)
    for (const p of placements) {
      if (p.block.name === "minecraft:air") continue;
      nonAirByOp.set(`${p.coord.x},${p.coord.y},${p.coord.z}`, p.opIndex);
    }
    for (let oi = 0; oi < req.ops.length; oi++) {
      const op = req.ops[oi]!;
      const expanded = expandedByOp.get(oi) ?? 0;
      const changed = changedByOp.get(oi) ?? 0;
      if (op.type === "remove") {
        const anchorName = op.anchor ?? "world";
        const anchorCfg = (anchorName === "world" ? undefined : ctx.anchors[anchorName]) ?? { origin: { x: 0, y: 0, z: 0 }, rotationY: 0, mirrorX: false };
        const b = normBox({ from: op.from, to: op.to });
        let overlapSamePlan = 0;
        for (let z = b.z0; z <= b.z1; z++)
          for (let y = b.y0; y <= b.y1; y++)
            for (let x = b.x0; x <= b.x1; x++) {
              const w = applyAnchor({ x, y, z }, anchorCfg);
              const other = nonAirByOp.get(`${w.x},${w.y},${w.z}`);
              if (other !== undefined && other !== oi) overlapSamePlan++;
            }
        if (overlapSamePlan > 0) {
          warnings.push({
            opIndex: oi,
            kind: "remove-overlap-same-plan",
            message: `remove op #${oi} mengenai ${overlapSamePlan} sel yang ditempati op lain dalam plan sama — snapshot pra-plan membuatnya tak berefek; gunakan box {id:"minecraft:air"} + onExisting:"overwrite"`,
          });
        }
      }
      perOp.push({ opIndex: oi, expanded, wouldChange: changed, skipped: expanded - changed, targetCells: expanded });
    }
    // warning generik: op menyentuh sel tapi TIDAK mengubah apa pun dalam urutan
    for (const e of perOp) {
      if (e.expanded > 0 && e.wouldChange === 0) {
        warnings.push({
          opIndex: e.opIndex,
          kind: "op-no-effect",
          message: `op #${e.opIndex} menyentuh ${e.expanded} sel tapi mengubah 0 sel dalam urutan plan (blok sudah sama atau hanya-air menimpa non-air)`,
        });
      }
    }
  }

  // koordinat & allowedRegion
  const allowed = req.allowedRegion ? normBox(req.allowedRegion) : null;
  for (const p of placements) {
    if (Math.abs(p.coord.x) > LIMITS.MAX_COORD_ABS || Math.abs(p.coord.y) > LIMITS.MAX_COORD_ABS || Math.abs(p.coord.z) > LIMITS.MAX_COORD_ABS) {
      return { ok: false, errors: [{ kind: "out-of-bounds", opIndex: p.opIndex, coord: p.coord }], truncated: false };
    }
    if (allowed && !inBox(p.coord, allowed)) {
      return { ok: false, errors: [{ kind: "outside-allowed-region", opIndex: p.opIndex, coord: p.coord }], truncated: false };
    }
  }

  // guards (dry-run)
  for (let gi = 0; gi < req.guards.length; gi++) {
    const g = req.guards[gi]!;
    const actual = grid.regionHash(g.region);
    if (actual !== g.expectedHash) {
      return { ok: false, errors: [{ kind: "guard-mismatch", opIndex: null, guardIndex: gi, expected: g.expectedHash, actual }], truncated: false };
    }
  }

  // touchedHash = hash sparse HANYA atas chunk yang memuat placement (bukan bbox)
  const touchedHash = placements.length ? grid.hashChunks(placements.map((p) => p.coord)) : EMPTY_REGION_HASH;

  const canonical = canonicalJson({
    p: placements.map((p) => ({ c: [p.coord.x, p.coord.y, p.coord.z], b: p.block.name, p_: p.block.props, o: p.onExisting })),
    r: allowed ? [allowed.x0, allowed.y0, allowed.z0, allowed.x1, allowed.y1, allowed.z1] : null,
    rev: req.baseRev,
    t: touchedHash,
  });
  const planId = sha256(canonical);

  // stats
  let wouldChange = 0;
  let skipped = 0;
  const byBlock: Record<string, number> = {};
  for (const p of placements) {
    const oldRt = grid.get(p.coord) ?? 0;
    const newRt = rtOf(registry, p.block.name);
    if (oldRt !== newRt) {
      wouldChange++;
      byBlock[p.block.name] = (byBlock[p.block.name] ?? 0) + 1;
    } else {
      skipped++;
    }
  }
  const stats: PlanStats = {
    opCount: req.ops.length,
    expandedCells: placements.length,
    wouldChange,
    skipped,
    overlappedCells,
    byBlock,
    bounds: boundsOf(placements),
    sampleCoords: placements.slice(0, 5).map((p) => ({ x: p.coord.x, y: p.coord.y, z: p.coord.z })),
    perOp,
  };

  cache.set(planId, { planId, req, placements, touchedHash, baseRev: req.baseRev, at: Date.now() });
  return { ok: true, planId, baseRev: req.baseRev, touchedHash, stats, warnings };
}