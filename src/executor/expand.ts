import {
  WORLD_ANCHOR,
  type Anchor,
  type BlockRef,
  type BlockRegistry,
  type BlockSpec,
  type ExpandedPlacement,
  type Op,
  type PlanError,
  type ResolvedBlock,
  type Vec3,
} from "./types";

/**
 * expand — perluasan shape deterministik (SPEC §5.3, §5.8).
 * Pure: tidak menyentuh grid. `replace`/`remove` adalah op grid-aware
 * dan diproses oleh plan.ts, bukan di sini.
 */
export interface ExpandCtx {
  anchors: Record<string, Anchor>;
  palette: Record<string, BlockSpec>;
  registry: BlockRegistry;
  maxExpanded: number;
}

export interface ExpandOutcome {
  placements: ExpandedPlacement[];
  error?: PlanError;
}

// ── transform anchor: mirrorX → rotateY (CW dari atas) → translate (SPEC §1) ──
function rotateY(x: number, z: number, deg: Anchor["rotationY"]): [number, number] {
  switch (deg) {
    case 0:
      return [x, z];
    case 90:
      return [-z, x];
    case 180:
      return [-x, -z];
    case 270:
      return [z, -x];
  }
}

export function applyAnchor(p: Vec3, a: Anchor): Vec3 {
  const mx = a.mirrorX ? -p.x : p.x;
  const [rx, rz] = rotateY(mx, p.z, a.rotationY);
  return { x: a.origin.x + rx, y: a.origin.y + p.y, z: a.origin.z + rz };
}

// ── resolusi blok: alias → spec → def registry + validasi state + default props ──
export function resolveBlock(
  ref: BlockRef,
  palette: Record<string, BlockSpec>,
  registry: BlockRegistry,
  opIndex: number,
): { block: ResolvedBlock } | { error: PlanError } {
  let spec: BlockSpec;
  if (typeof ref === "string") {
    const hit = palette[ref];
    if (!hit) return { error: { kind: "unknown-alias", opIndex, alias: ref } };
    spec = hit;
  } else {
    spec = ref;
  }

  const def = registry.get(spec.id);
  if (!def) {
    return {
      error: {
        kind: "unknown-block",
        opIndex,
        name: spec.id,
        suggestions: registry.suggest(spec.id),
      },
    };
  }

  const props = spec.props ?? {};
  for (const [key, raw] of Object.entries(props)) {
    const value = String(raw);
    if (!(key in def.states)) {
      return {
        error: { kind: "invalid-property", opIndex, block: spec.id, property: key, allowedProperties: Object.keys(def.states) },
      };
    }
    if (!def.states[key]!.includes(value)) {
      return {
        error: { kind: "invalid-property-value", opIndex, block: spec.id, property: key, value, allowedValues: def.states[key]! },
      };
    }
  }

  // defaultProps + props eksplisit, nilai string, key kanonik terurut
  const merged: Record<string, string> = { ...def.defaultProps };
  for (const [k, v] of Object.entries(props)) merged[k] = String(v);
  const block: ResolvedBlock = { name: spec.id, props: {} };
  for (const k of Object.keys(merged).sort()) block.props[k] = merged[k]!;
  return { block };
}

// ── shape generator (koordinat LOKAL) ──
type CellsResult = { cells: Vec3[] } | { error: PlanError };

function normBox(from: Vec3, to: Vec3): { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number } {
  return {
    x0: Math.min(from.x, to.x),
    x1: Math.max(from.x, to.x),
    y0: Math.min(from.y, to.y),
    y1: Math.max(from.y, to.y),
    z0: Math.min(from.z, to.z),
    z1: Math.max(from.z, to.z),
  };
}

function boxCells(from: Vec3, to: Vec3, mode: "solid" | "hollow" | "outline"): CellsResult {
  const b = normBox(from, to);
  const cells: Vec3[] = [];
  for (let z = b.z0; z <= b.z1; z++)
    for (let y = b.y0; y <= b.y1; y++)
      for (let x = b.x0; x <= b.x1; x++) {
        const bc = (x === b.x0 || x === b.x1 ? 1 : 0) + (y === b.y0 || y === b.y1 ? 1 : 0) + (z === b.z0 || z === b.z1 ? 1 : 0);
        const inShape = mode === "solid" ? true : mode === "hollow" ? bc >= 1 : bc >= 2;
        if (inShape) cells.push({ x, y, z });
      }
  return { cells };
}

function wallsCells(from: Vec3, to: Vec3, opIndex: number): CellsResult {
  const b = normBox(from, to);
  if (b.x0 === b.x1 && b.z0 === b.z1) {
    return { error: { kind: "degenerate-shape", opIndex, reason: "footprint walls 1x1 tanpa perimeter" } };
  }
  const cells: Vec3[] = [];
  for (let z = b.z0; z <= b.z1; z++)
    for (let y = b.y0; y <= b.y1; y++)
      for (let x = b.x0; x <= b.x1; x++) {
        if (x === b.x0 || x === b.x1 || z === b.z0 || z === b.z1) cells.push({ x, y, z });
      }
  return { cells };
}

function lineCells(from: Vec3, to: Vec3): CellsResult {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const n = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz));
  const cells: Vec3[] = [];
  for (let i = 0; i <= n; i++) {
    cells.push({
      x: Math.round(from.x + (dx * i) / n),
      y: Math.round(from.y + (dy * i) / n),
      z: Math.round(from.z + (dz * i) / n),
    });
  }
  return { cells };
}

function cylinderCells(base: Vec3, radius: number, height: number, mode: "solid" | "hollow"): CellsResult {
  const cells: Vec3[] = [];
  for (let z = base.z - radius; z <= base.z + radius; z++)
    for (let y = base.y; y < base.y + height; y++)
      for (let x = base.x - radius; x <= base.x + radius; x++) {
        const r2 = (x - base.x) ** 2 + (z - base.z) ** 2;
        const inShape = mode === "solid" ? r2 <= radius ** 2 : r2 > (radius - 1) ** 2 && r2 <= radius ** 2;
        if (inShape) cells.push({ x, y, z });
      }
  return { cells };
}

const byZYX = (a: Vec3, b: Vec3): number => a.z - b.z || a.y - b.y || a.x - b.x;

// ── expandAll: urutan op dipertahankan, sel tiap op diurutkan z,y,x naik ──
export function expandAll(ops: Op[], ctx: ExpandCtx): ExpandOutcome {
  const placements: ExpandedPlacement[] = [];
  for (let oi = 0; oi < ops.length; oi++) {
    const op = ops[oi]!;

    switch (op.type) {
      case "replace":
      case "remove":
        continue; // grid-aware → plan.ts
      default:
        break;
    }

    const anchorName = op.anchor ?? WORLD_ANCHOR;
    const anchor = anchorName === WORLD_ANCHOR ? undefined : ctx.anchors[anchorName];
    if (anchorName !== WORLD_ANCHOR && !anchor) {
      return { placements, error: { kind: "unknown-anchor", opIndex: oi, anchor: anchorName } };
    }
    const anchorCfg: Anchor = anchor ?? { origin: { x: 0, y: 0, z: 0 }, rotationY: 0, mirrorX: false };

    const resolved = resolveBlock(op.block, ctx.palette, ctx.registry, oi);
    if ("error" in resolved) return { placements, error: resolved.error };

    let cellsResult: CellsResult;
    switch (op.type) {
      case "place":
        cellsResult = { cells: [op.at] };
        break;
      case "box":
        cellsResult = boxCells(op.from, op.to, op.mode ?? "solid");
        break;
      case "walls":
        cellsResult = wallsCells(op.from, op.to, oi);
        break;
      case "line":
        cellsResult = lineCells(op.from, op.to);
        break;
      case "cylinder":
        cellsResult = cylinderCells(op.base, op.radius, op.height, op.mode ?? "solid");
        break;
    }
    if ("error" in cellsResult) return { placements, error: cellsResult.error };

    const world = cellsResult.cells.map((c) => applyAnchor(c, anchorCfg)).sort(byZYX);

    for (const coord of world) {
      if (placements.length >= ctx.maxExpanded) {
        return {
          placements,
          error: { kind: "limit-exceeded", opIndex: null, limit: "expanded-blocks", max: ctx.maxExpanded, actual: ctx.maxExpanded + 1 },
        };
      }
      placements.push({ coord, block: resolved.block, opIndex: oi, onExisting: op.onExisting ?? "only-air" });
    }
  }
  return { placements };
}
