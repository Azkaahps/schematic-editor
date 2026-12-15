import type { BlockRegistry, Box, Vec3 } from "./types";
import { LIMITS } from "./types";
import { normBox, inBox } from "./plan";
import type { Grid } from "./grid";

/**
 * verify — verifikasi struktural tanpa vision (SPEC §7, §11).
 * v3 (review Manuel #5):
 * - checkRegion TERPISAH dari allowedRegion: wall/door pakai checkRegion
 *   (kotak BANGUNAN), whitelist pakai allowedRegion — menara inset tidak
 *   otomatis bolong.
 * - Urutan ROOT-CAUSE: constraints → expect → diff_whitelist → wall/door
 *   (deferred bila diff_whitelist gagal) → no_floating → no_gravity → symmetry.
 * - Perimeter checkRegion kosong → pesan spesifik "region lebih besar dari
 *   bangunan".
 */

export const CHECK_NAMES = ["wall_continuous", "no_floating", "door_reachable", "no_gravity_floating", "symmetry", "diff_whitelist", "constraints"] as const;
export type CheckName = (typeof CHECK_NAMES)[number];

const DEFAULT_ALLOW_FLOATING = [
  "minecraft:lantern",
  "minecraft:chain",
  "minecraft:torch",
  "minecraft:wall_torch",
  "minecraft:vine",
  "minecraft:ladder",
  "minecraft:lever",
  "minecraft:button",
  "minecraft:sign",
  "minecraft:wall_sign",
  "minecraft:banner",
  "minecraft:wall_banner",
  "minecraft:flower_pot",
];
const GRAVITY_BLOCKS = new Set(["minecraft:sand", "minecraft:red_sand", "minecraft:gravel", "minecraft:anvil", "minecraft:chipped_anvil", "minecraft:damaged_anvil", "minecraft:concrete_powder"]);

export interface PhaseChecks {
  /** whitelist: perubahan DI LUAR region ini = pelanggaran (diff_whitelist). */
  allowedRegion?: Box;
  /** region untuk check geometris (wall_continuous/door_reachable) — kotak BANGUNAN; default allowedRegion. */
  checkRegion?: Box;
  /** region fase SEBELUMNYA — blok di luar allowedRegion TAPI di dalam exempt = bukan pelanggaran. */
  exemptRegions?: Box[];
  /** total kumulatif per blok di akhir fase: nama → [min, max] inklusif. */
  expect?: Record<string, [number, number]>;
  checks: CheckName[];
  allowFloating?: string[];
  openings?: Array<{ coord: Vec3; height?: number }>;
  symmetry?: { x?: boolean; z?: boolean; axis?: { x?: number; z?: number } };
  /** soft check (no_floating/symmetry) ikut gating. */
  strict?: boolean;
  /**
   * Constraint dari REQUEST USER (ditulis orchestrator, BUKAN agent — Manuel #2):
   * mengukur MAKSUD, bukan konsistensi dry-run. Hard check.
   */
  constraints?: {
    /** tinggi minimum/maksimum build (y-extent). */
    minHeight?: number;
    maxHeight?: number;
    /** footprint maksimum (semua blok build harus di dalam box). */
    footprint?: Box;
    /** jumlah lantai minimum (jumlah level-y berbeda yang punya blok). */
    floors?: number;
    /** simetri wajib per request user. */
    symmetry?: "x" | "z" | "both";
  };
}

export interface VerifyFinding {
  coord: Vec3;
  block: string;
  note: string;
}

export type CheckResult = "pass" | "fail" | "warning" | "inconclusive" | "deferred";

export interface VerifyCheck {
  name: CheckName | "expect";
  result: CheckResult;
  detail: string;
  findings?: VerifyFinding[];
}

export interface VerifyResult {
  ok: boolean;
  checks: VerifyCheck[];
}

const MAX_FINDINGS = 8;

const fail = (name: VerifyCheck["name"], detail: string, findings: VerifyFinding[] = []): VerifyCheck => ({
  name,
  result: "fail",
  detail,
  findings: findings.slice(0, MAX_FINDINGS),
});
const pass = (name: VerifyCheck["name"], detail: string): VerifyCheck => ({ name, result: "pass", detail });
/** soft check: warning kecuali strict. */
const soft = (cfg: PhaseChecks, name: VerifyCheck["name"], detail: string, findings: VerifyFinding[] = []): VerifyCheck => ({
  name,
  result: cfg.strict ? "fail" : "warning",
  detail,
  findings: findings.slice(0, MAX_FINDINGS),
});
/** akar belum beres → turunan tidak dievaluasi (Manuel #5: sembunyikan sampai akar beres). */
const deferred = (name: VerifyCheck["name"], root: string): VerifyCheck => ({
  name,
  result: "deferred",
  detail: `tidak dievaluasi: perbaiki ${root} dulu (akar masalah)`,
});

/** blocking sejati: FULL CUBE dari collision shapes (bukan boundingBox "block"). */
function perState(reg: BlockRegistry, rt: number, arrName: "fullCubeStates" | "blocksMovementStates"): boolean | undefined {
  const name = reg.idOf(rt);
  if (!name) return undefined;
  const def = reg.get(name);
  if (!def) return undefined;
  const arr = def[arrName];
  const statesList = def.statesList;
  if (!arr || !statesList) return undefined;
  const d = reg.decode(rt);
  if (!d) return undefined;
  // posisi dalam statesList (urutan id server) — cocokkan props, bukan posisi
  const pos = statesList.findIndex((s) => {
    const a = s.props;
    const b = d.props;
    const ka = Object.keys(a);
    if (ka.length !== Object.keys(b).length) return false;
    return ka.every((k) => a[k] === b[k]);
  });
  return pos >= 0 ? arr[pos] : undefined;
}

function isFullCube(reg: BlockRegistry, rt: number): boolean {
  if (rt === 0) return false;
  const name = reg.idOf(rt) ?? "";
  const def = reg.get(name);
  if (!def) return false;
  return perState(reg, rt, "fullCubeStates") ?? def.fullCube;
}

const OPENABLE_DOOR = /_door$/;

/** blok menghalangi gerak: AABB top > 0.6 (step-up); door terbuka = walkable. */
function blocksMovement(reg: BlockRegistry, rt: number): boolean {
  if (rt === 0) return false;
  const name = reg.idOf(rt) ?? "";
  const def = reg.get(name);
  if (!def) return false;
  const base = perState(reg, rt, "blocksMovementStates") ?? def.fullCube;
  if (base && OPENABLE_DOOR.test(name)) {
    const d = reg.decode(rt);
    if (d && d.props["open"] === "true") return false; // pintu terbuka: tidak ada collision di MC
  }
  return base;
}

/**
 * Bisa dibuka pemain TANPA alat (right-click / power):
 * door kayu & bambu (BUKAN iron/copper), semua trapdoor, semua fence_gate.
 * Dipakai door_reachable: pintu tertutup kayu TETAP jalan masuk.
 */
const isPlayerOpenable = (name: string): boolean => {
  if (name.endsWith("_trapdoor")) return true;
  if (name.endsWith("_fence_gate")) return true;
  if (name.endsWith("_door")) return !/iron|copper/.test(name);
  return false;
};

const DIR6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const;

export function verifyPhase(grid: Grid, reg: BlockRegistry, cfg: PhaseChecks): VerifyResult {
  const checks: VerifyCheck[] = [];

  for (const c of cfg.checks) {
    if (!(CHECK_NAMES as readonly string[]).includes(c)) {
      throw new Error(`verifier: check tak dikenal '${c}'`);
    }
  }

  const bounds = grid.bounds;
  const groundY = bounds ? Math.min(bounds.from.y, bounds.to.y) : 0;
  const regionBox = cfg.checkRegion ? normBox(cfg.checkRegion) : cfg.allowedRegion ? normBox(cfg.allowedRegion) : null;

  // ── constraints: MAKSUD request user (ditulis orchestrator, bukan agent) ──
  if (cfg.checks.includes("constraints")) {
    const c = cfg.constraints;
    if (!c) {
      checks.push(fail("constraints", "butuh constraints (ditulis orchestrator, bukan agent)"));
    } else {
      // ukur BUILD (extent blok terpasang), bukan box deklarasi grid
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      const levels = new Set<number>();
      let n = 0;
      for (const e of grid.entries()) {
        x0 = Math.min(x0, e.coord.x); x1 = Math.max(x1, e.coord.x);
        y0 = Math.min(y0, e.coord.y); y1 = Math.max(y1, e.coord.y);
        z0 = Math.min(z0, e.coord.z); z1 = Math.max(z1, e.coord.z);
        levels.add(e.coord.y);
        n++;
      }
      const bad: string[] = [];
      if (n === 0) bad.push("grid kosong");
      else {
        const height = y1 - y0 + 1;
        if (c.minHeight !== undefined && height < c.minHeight) bad.push(`tinggi ${height} < min ${c.minHeight}`);
        if (c.maxHeight !== undefined && height > c.maxHeight) bad.push(`tinggi ${height} > max ${c.maxHeight}`);
        if (c.footprint) {
          const fp = normBox(c.footprint);
          if (x0 < fp.x0 || x1 > fp.x1 || z0 < fp.z0 || z1 > fp.z1) {
            bad.push(`extent x${x0}..${x1}, z${z0}..${z1} di luar footprint x${fp.x0}..${fp.x1}, z${fp.z0}..${fp.z1}`);
          }
        }
        if (c.floors !== undefined && levels.size < c.floors) bad.push(`lantai ${levels.size} < ${c.floors} (level-y dengan blok)`);
        if (c.symmetry) {
          const sym = cfg.symmetry ?? {};
          const wantX = c.symmetry === "x" || c.symmetry === "both";
          const wantZ = c.symmetry === "z" || c.symmetry === "both";
          if (wantX && !sym.x) bad.push("butuh symmetry.x=true");
          if (wantZ && !sym.z) bad.push("butuh symmetry.z=true");
        }
      }
      checks.push(bad.length ? fail("constraints", bad.join("; ")) : pass("constraints", "memenuhi constraint user"));
    }
  }

  // ── expect: total kumulatif per blok ──
  if (cfg.expect) {
    const counts: Record<string, number> = {};
    for (const e of grid.entries()) {
      const name = reg.idOf(e.runtimeId);
      if (name) counts[name] = (counts[name] ?? 0) + 1;
    }
    const bad: string[] = [];
    for (const [name, [min, max]] of Object.entries(cfg.expect)) {
      if (min > max) return { ok: false, checks: [fail("expect", `rentang terbalik ${name} [${min},${max}]`)] };
      const actual = counts[name] ?? 0;
      if (actual < min || actual > max) bad.push(`${name}=${actual} (butuh ${min}..${max})`);
    }
    checks.push(bad.length ? fail("expect", bad.join("; ")) : pass("expect", "semua jumlah dalam rentang"));
  }

  // ── diff_whitelist: AKAR — sel berubah di luar allowedRegion (dan exempt) ──
  let whitelistOk = true;
  if (cfg.checks.includes("diff_whitelist")) {
    const allowed = cfg.allowedRegion ? normBox(cfg.allowedRegion) : null;
    const exempts = (cfg.exemptRegions ?? []).map(normBox);
    const findings: VerifyFinding[] = [];
    for (const e of grid.entries()) {
      const c = e.coord;
      if (allowed && !inBox(c, allowed) && !exempts.some((b) => inBox(c, b))) {
        findings.push({ coord: c, block: reg.idOf(e.runtimeId) ?? "?", note: "di luar allowedRegion fase" });
      }
    }
    whitelistOk = findings.length === 0;
    checks.push(findings.length ? fail("diff_whitelist", `${findings.length} sel di luar wilayah`, findings) : pass("diff_whitelist", "tidak ada perubahan di luar wilayah"));
  }

  // ── wall_continuous: perimeter checkRegion solid, kecuali openings ──
  if (cfg.checks.includes("wall_continuous")) {
    const b = regionBox;
    if (!b) {
      checks.push(fail("wall_continuous", "butuh checkRegion/allowedRegion"));
    } else if (!whitelistOk) {
      checks.push(deferred("wall_continuous", "diff_whitelist"));
    } else {
      // perimeter region kosong = region lebih besar dari bangunan → pesan spesifik
      let perimeterBlocks = 0;
      for (let y = b.y0; y <= b.y1; y++)
        for (let x = b.x0; x <= b.x1; x++) {
          if (x === b.x0 || x === b.x1) {
            for (let z = b.z0; z <= b.z1; z++) if ((grid.get({ x, y, z }) ?? 0) !== 0) perimeterBlocks++;
          } else if ((grid.get({ x, y, z: b.z0 }) ?? 0) !== 0 || (grid.get({ x, y, z: b.z1 }) ?? 0) !== 0) {
            perimeterBlocks++;
          }
        }
      if (perimeterBlocks === 0) {
        checks.push(fail("wall_continuous", `perimeter region x${b.x0}..${b.x1}, y${b.y0}..${b.y1}, z${b.z0}..${b.z1} TIDAK berisi blok — region mungkin lebih besar dari bangunan; kecilkan checkRegion ke kotak bangunan`));
      } else {
        const openings = (cfg.openings ?? []).map((o) => ({
          x: o.coord.x,
          y0: o.coord.y,
          y1: o.coord.y + (o.height ?? 2) - 1,
          z: o.coord.z,
        }));
        const findings: VerifyFinding[] = [];
        for (let y = b.y0; y <= b.y1; y++)
          for (let z = b.z0; z <= b.z1; z++)
            for (let x = b.x0; x <= b.x1; x++) {
              const onPerimeter = x === b.x0 || x === b.x1 || z === b.z0 || z === b.z1;
              if (!onPerimeter) continue;
              if (openings.some((o) => o.x === x && o.z === z && y >= o.y0 && y <= o.y1)) continue;
              const rt = grid.get({ x, y, z }) ?? 0;
              if (!blocksMovement(reg, rt)) findings.push({ coord: { x, y, z }, block: reg.idOf(rt) ?? "air", note: "bolong di perimeter (tak menghalangi gerak)" });
            }
        checks.push(findings.length ? fail("wall_continuous", `${findings.length} bolong di perimeter`, findings) : pass("wall_continuous", "perimeter solid"));
      }
    }
  }

  // ── door_reachable: BFS dari luar, celah passable tinggi 2 ──
  if (cfg.checks.includes("door_reachable")) {
    const b = regionBox;
    if (!b) {
      checks.push(fail("door_reachable", "butuh checkRegion/allowedRegion"));
    } else if (!whitelistOk) {
      checks.push(deferred("door_reachable", "diff_whitelist"));
    } else {
      const volume = (b.x1 - b.x0 + 1) * (b.y1 - b.y0 + 1) * (b.z1 - b.z0 + 1);
      if (volume > LIMITS.MAX_VERIFY_VOLUME) {
        checks.push({
          name: "door_reachable",
          result: "inconclusive",
          detail: `volume ${volume} > MAX_VERIFY_VOLUME (${LIMITS.MAX_VERIFY_VOLUME}) — persempit checkRegion fase (per lantai) atau naikkan batas`,
        });
      } else {
        const goals = (cfg.openings ?? []).map((o) => `${o.coord.x},${o.coord.y},${o.coord.z}`);
        const walkable = (c: Vec3): boolean => {
          const rt = grid.get(c) ?? 0;
          const rtUp = grid.get({ x: c.x, y: c.y + 1, z: c.z }) ?? 0;
          const pass = (r: number): boolean => {
            if (!blocksMovement(reg, r)) return true;
            const n = reg.idOf(r) ?? "";
            return isPlayerOpenable(n); // pintu kayu tertutup/trapdoor/gate: pemain bisa buka
          };
          return pass(rt) && pass(rtUp);
        };
        const inRegion = (c: Vec3): boolean => c.x >= b.x0 - 1 && c.x <= b.x1 + 1 && c.y >= b.y0 && c.y <= b.y1 && c.z >= b.z0 - 1 && c.z <= b.z1 + 1;
        const queue: Vec3[] = [];
        const visited = new Set<string>();
        const push = (c: Vec3) => {
          const k = `${c.x},${c.y},${c.z}`;
          if (!visited.has(k) && inRegion(c) && walkable(c)) {
            visited.add(k);
            queue.push(c);
          }
        };
        for (let y = b.y0; y <= b.y1; y++)
          for (let z = b.z0; z <= b.z1; z++) {
            push({ x: b.x0 - 1, y, z });
            push({ x: b.x1 + 1, y, z });
          }
        for (let y = b.y0; y <= b.y1; y++)
          for (let x = b.x0; x <= b.x1; x++) {
            push({ x, y, z: b.z0 - 1 });
            push({ x, y, z: b.z1 + 1 });
          }
        const reached = new Set<string>();
        while (queue.length > 0) {
          const c = queue.shift()!;
          if (goals.includes(`${c.x},${c.y},${c.z}`)) reached.add(`${c.x},${c.y},${c.z}`);
          for (const [dx, dy, dz] of DIR6) push({ x: c.x + dx, y: c.y + dy, z: c.z + dz });
        }
        const unreachable = (cfg.openings ?? []).filter((o) => !reached.has(`${o.coord.x},${o.coord.y},${o.coord.z}`));
        checks.push(
          unreachable.length
            ? fail("door_reachable", `${unreachable.length} opening tak terjangkau`, unreachable.map((o) => ({ coord: o.coord, block: "opening", note: "tidak reachable dari luar" })))
            : pass("door_reachable", "semua opening reachable"),
        );
      }
    }
  }

  // ── no_floating: KONEKTIVITAS (flood-fill 6-arah dari tanah lewat non-air) ──
  if (cfg.checks.includes("no_floating")) {
    const allowFloating = new Set([...DEFAULT_ALLOW_FLOATING, ...(cfg.allowFloating ?? [])]);
    const isSolid = (rt: number): boolean => rt !== 0 && !allowFloating.has(reg.idOf(rt) ?? "");
    const key = (c: Vec3): string => `${c.x},${c.y},${c.z}`;
    const visited = new Set<string>();
    const queue: Vec3[] = [];
    for (const e of grid.entries()) {
      if (e.coord.y === groundY && isSolid(e.runtimeId)) {
        const k = key(e.coord);
        if (!visited.has(k)) {
          visited.add(k);
          queue.push(e.coord);
        }
      }
    }
    while (queue.length > 0) {
      const c = queue.pop()!;
      for (const [dx, dy, dz] of DIR6) {
        const n = { x: c.x + dx, y: c.y + dy, z: c.z + dz };
        const rt = grid.get(n) ?? 0;
        if (isSolid(rt) && !visited.has(key(n))) {
          visited.add(key(n));
          queue.push(n);
        }
      }
    }
    // komponen non-air yang TIDAK terjangkau dari tanah = melayang (satu finding per komponen)
    const findings: VerifyFinding[] = [];
    const scanned = new Set<string>();
    for (const e of grid.entries()) {
      const k = key(e.coord);
      if (visited.has(k) || scanned.has(k) || !isSolid(e.runtimeId)) continue;
      const comp: Vec3[] = [e.coord];
      scanned.add(k);
      const q2: Vec3[] = [e.coord];
      while (q2.length > 0) {
        const c = q2.pop()!;
        for (const [dx, dy, dz] of DIR6) {
          const n = { x: c.x + dx, y: c.y + dy, z: c.z + dz };
          const nk = key(n);
          if (scanned.has(nk)) continue;
          const rt = grid.get(n) ?? 0;
          if (isSolid(rt)) {
            scanned.add(nk);
            q2.push(n);
            comp.push(n);
          }
        }
      }
      const first = comp[0]!;
      findings.push({ coord: first, block: reg.idOf(grid.get(first) ?? 0) ?? "?", note: `komponen melayang (${comp.length} blok)` });
    }
    checks.push(
      findings.length ? soft(cfg, "no_floating", `${findings.length} komponen tak menyentuh tanah`, findings) : pass("no_floating", "semua blok terhubung ke tanah"),
    );
  }

  // ── no_gravity_floating: blok gravitasi butuh full-cube di bawah ──
  if (cfg.checks.includes("no_gravity_floating")) {
    const findings: VerifyFinding[] = [];
    for (const e of grid.entries()) {
      const c = e.coord;
      if (c.y === groundY) continue;
      const name = reg.idOf(e.runtimeId) ?? "?";
      if (!GRAVITY_BLOCKS.has(name)) continue;
      const below = grid.get({ x: c.x, y: c.y - 1, z: c.z }) ?? 0;
      if (!isFullCube(reg, below)) findings.push({ coord: c, block: name, note: "blok gravitasi tanpa full-cube di bawah" });
    }
    checks.push(findings.length ? fail("no_gravity_floating", `${findings.length} blok gravitasi tak tersangga`, findings) : pass("no_gravity_floating", "blok gravitasi tersangga"));
  }

  // ── symmetry: mirror X/Z dengan axis eksplisit (fallback pusat bounds); void = wildcard ──
  if (cfg.checks.includes("symmetry")) {
    const sym = cfg.symmetry ?? {};
    const findings: VerifyFinding[] = [];
    const cells = new Map<string, number>();
    for (const e of grid.entries()) cells.set(`${e.coord.x},${e.coord.y},${e.coord.z}`, e.runtimeId);
    const voidRt = reg.get("minecraft:structure_void")?.runtimeId ?? -1;
    const b = bounds ? normBox(bounds) : regionBox;
    const mirrorX = (x: number): number => (sym.axis?.x !== undefined ? 2 * sym.axis.x - x : b ? b.x0 + b.x1 - x : x);
    const mirrorZ = (z: number): number => (sym.axis?.z !== undefined ? 2 * sym.axis.z - z : b ? b.z0 + b.z1 - z : z);
    const isVoid = (rt: number): boolean => rt === voidRt;
    for (const [k, rt] of cells) {
      const [sx, sy2, sz] = k.split(",");
      const x = Number(sx);
      const y = Number(sy2);
      const z = Number(sz);
      const pairs: Array<[string, string]> = [];
      if (sym.x) pairs.push([`${mirrorX(x)},${y},${z}`, "X"]);
      if (sym.z) pairs.push([`${x},${y},${mirrorZ(z)}`, "Z"]);
      for (const [pk, axis] of pairs) {
        if (isVoid(rt)) continue; // wildcard: boleh tak berpasangan
        const prt = cells.get(pk) ?? 0;
        if (isVoid(prt)) continue;
        if (rt !== prt) {
          findings.push({ coord: { x, y, z }, block: reg.idOf(rt) ?? "?", note: `tidak simetris thd ${axis} (pasangan ${pk} = ${prt})` });
        }
      }
    }
    checks.push(findings.length ? soft(cfg, "symmetry", `${findings.length} sel asimetris`, findings) : pass("symmetry", "simetris"));
  }

  return { ok: checks.every((c) => c.result !== "fail" && c.result !== "deferred"), checks };
}
