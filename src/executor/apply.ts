import type { ApplyRequest, ApplyResult, BlockRegistry, GridLike } from "./types";
import { LIMITS } from "./types";
import { getPlanRecord, EMPTY_REGION_HASH } from "./plan";
import type { GridEvent } from "./grid";

/**
 * apply — satu-satunya titik mutasi (SPEC §5.5, §8).
 * Urutan: plan ada → TTL → idempotency → guards → touchedHash → PREPARE event
 * → PERSIST (sinkron, termasuk fsync; gagal = tidak ada mutasi) → COMMIT ke grid.
 * Semua kegagalan di depan = TIDAK ada mutasi (atomik). Tidak ada await di antara
 * re-check hash dan mutasi — persist sinkron oleh kontrak.
 */

export interface ApplyOptions {
  now?: number;
  /** SINKRON (fsync di dalam) — dipanggil SETELAH semua verifikasi, SEBELUM mutasi. */
  persist?: (event: GridEvent) => void;
}

const idem = new Map<string, { planId: string; newRev: number; changed: number; checkpointId: string }>();

export function resetIdempotency(): void {
  idem.clear();
}

/** Rebuild tabel idempotensi dari oplog setelah restart (replay aman). */
export function hydrateIdempotency(events: GridEvent[]): void {
  for (const ev of events) {
    if (!ev.idempotencyKey) continue;
    idem.set(ev.idempotencyKey, { planId: ev.planId ?? "", newRev: ev.rev, changed: ev.ops.length, checkpointId: `rev-${ev.rev}` });
  }
}

export function apply(req: ApplyRequest, grid: GridLike, registry: BlockRegistry, opts: ApplyOptions = {}): ApplyResult {
  const now = opts.now ?? Date.now();
  const rec = getPlanRecord(req.planId);
  if (!rec) return { ok: false, error: { kind: "unknown-plan" } };
  if (now - rec.at > LIMITS.PLAN_TTL_MS) return { ok: false, error: { kind: "plan-expired" } };

  const idemHit = idem.get(req.idempotencyKey);
  if (idemHit) {
    if (idemHit.planId !== req.planId) return { ok: false, error: { kind: "idempotency-key-reuse" } };
    return { ok: true, newRev: idemHit.newRev, replayed: true, changed: idemHit.changed, checkpointId: idemHit.checkpointId };
  }

  // guards di-re-check SAAT apply (bukan cuma dry-run)
  for (let gi = 0; gi < rec.req.guards.length; gi++) {
    const g = rec.req.guards[gi]!;
    const actual = grid.regionHash(g.region);
    if (actual !== g.expectedHash) {
      return { ok: false, error: { kind: "guard-mismatch", guardIndex: gi, expected: g.expectedHash, actual, currentRev: grid.rev } };
    }
  }

  // touchedHash di-re-check (hash sparse atas chunk placement — sama dengan plan)
  const actualHash = rec.placements.length ? grid.hashChunks(rec.placements.map((p) => p.coord)) : EMPTY_REGION_HASH;
  if (actualHash !== rec.touchedHash) {
    return {
      ok: false,
      error: { kind: "touched-region-changed", expectedHash: rec.touchedHash, actualHash, currentRev: grid.rev },
    };
  }

  // PREPARE: bangun event (from = decode sel; to = blok placement; blok disimpan
  // sebagai {name, props} agar replay selamat dari perubahan registry)
  const ops: GridEvent["ops"] = [];
  for (const p of rec.placements) {
    const oldRt = grid.get(p.coord) ?? 0;
    if (p.onExisting === "only-air" && oldRt !== 0) continue;
    const newRt = registry.get(p.block.name)?.runtimeId ?? 0;
    if (oldRt === newRt) continue;
    ops.push({
      x: p.coord.x,
      y: p.coord.y,
      z: p.coord.z,
      from: oldRt === 0 ? null : registry.decode(oldRt) ?? null,
      to: p.block.name === "minecraft:air" ? null : p.block,
    });
  }
  const event: GridEvent = { rev: grid.rev + ops.length, planId: req.planId, idempotencyKey: req.idempotencyKey, ops };

  // PERSIST: sebelum mutasi. Gagal → persist-failed, grid tidak tersentuh.
  if (opts.persist) {
    try {
      opts.persist(event);
    } catch (err) {
      return { ok: false, error: { kind: "persist-failed", message: (err as Error).message } };
    }
  }

  // COMMIT
  let changed = 0;
  for (const op of event.ops) {
    const toRt = op.to ? (registry.get(op.to.name)?.runtimeId ?? 0) : 0;
    grid.set({ x: op.x, y: op.y, z: op.z }, toRt);
    changed++;
  }

  const checkpointId = `rev-${grid.rev}`;
  idem.set(req.idempotencyKey, { planId: req.planId, newRev: grid.rev, changed, checkpointId });
  return { ok: true, newRev: grid.rev, replayed: false, changed, checkpointId };
}