import type { BlockRegistry, Box, Vec3 } from "./types";
import { LIMITS } from "./types";
import { normBox, inBox } from "./plan";
import type { Grid } from "./grid";

/**
 * verify — verifikasi struktural tanpa vision (SPEC §7, §11).
 * Grid = ground truth. v1: blocking = boundingBox "block" minus door/trapdoor
 * (passable); support = full-cube di bawah; BFS = celah passable tinggi 2.
 */

export const CHECK_NAMES = ["wall_continuous", "no_floating", "door_reachable", "no_gravity_floating", "symmetry", "diff_whitelist"] as const;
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
  allowedRegion?: Box;
  /** region fase SEBELUMNYA — blok di luar allowedRegion TAPI di dalam exempt = bukan pelanggaran. */
  exemptRegions?: Box[];
  /** total kumulatif per blok di akhir fase: nama → [min, max] inklusif. */
  expect?: Record<string, [number, number]>;
  checks: CheckName[];
  allowFloating?: string[];
  openings?: Array<{ coord: Vec3; height?: number }>;
  symmetry?: { x?: boolean; z?: boolean };
}

export interface VerifyFinding {
  coord: Vec3;
  block: string;
  note: string;
}

export interface VerifyCheck {
  name: CheckName | "expect";
  result: "pass" | "fail" | "inconclusive";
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

const isPassableExempt = (name: string): boolean => name.includes("door") || name.includes("trapdoor");

function blocking(reg: BlockRegistry, rt: number): { name: string; blocks: boolean } {
  if (rt === 0) return { name: "minecraft:air", blocks: false };
  const name = reg.idOf(rt) ?? "minecraft:air";
  const def = reg.get(name);
  const isBlock = def?.boundingBox === "block" && !isPassableExempt(name);
  return { name, blocks: isBlock };
}

export function verifyPhase(grid: Grid, reg: BlockRegistry, cfg: PhaseChecks): VerifyResult {
  const checks: VerifyCheck[] = [];

  for (const c of cfg.checks) {
    if (!(CHECK_NAMES as readonly string[]).includes(c)) {
      throw new Error(`verifier: check tak dikenal '${c}'`);
    }
  }

  const bounds = grid.bounds;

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

  // ── diff_whitelist: sel berubah di luar allowedRegion (dan exempt) ──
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
    checks.push(findings.length ? fail("diff_whitelist", `${findings.length} sel di luar wilayah`, findings) : pass("diff_whitelist", "tidak ada perubahan di luar wilayah"));
  }

  // ── no_floating: support = y tanah ATAU full-cube di bawah ATAU allowFloating ──
  if (cfg.checks.includes("no_floating") || cfg.checks.includes("no_gravity_floating")) {
    const groundY = bounds ? Math.min(bounds.from.y, bounds.to.y) : 0;
    const allowFloating = new Set([...DEFAULT_ALLOW_FLOATING, ...(cfg.allowFloating ?? [])]);
    const findingsF = [];
    const findingsG = [];
    for (const e of grid.entries()) {
      const c = e.coord;
      if (c.y === groundY) continue;
      const below = grid.get({ x: c.x, y: c.y - 1, z: c.z }) ?? 0;
      const belowName = reg.idOf(below) ?? "minecraft:air";
      const supported = below !== 0 && reg.get(belowName)?.boundingBox === "block";
      const name = reg.idOf(e.runtimeId) ?? "?";
      if (!supported) {
        if (cfg.checks.includes("no_floating") && !allowFloating.has(name)) findingsF.push({ coord: c, block: name, note: "tidak didukung" });
        if (cfg.checks.includes("no_gravity_floating") && GRAVITY_BLOCKS.has(name)) findingsG.push({ coord: c, block: name, note: "blok gravitasi melayang" });
      }
    }
    if (cfg.checks.includes("no_floating")) checks.push(findingsF.length ? fail("no_floating", `${findingsF.length} blok melayang`, findingsF) : pass("no_floating", "semua blok didukung"));
    if (cfg.checks.includes("no_gravity_floating")) checks.push(findingsG.length ? fail("no_gravity_floating", `${findingsG.length} blok gravitasi melayang`, findingsG) : pass("no_gravity_floating", "blok gravitasi didukung"));
  }

  // ── wall_continuous: perimeter allowedRegion solid, kecuali openings ──
  if (cfg.checks.includes("wall_continuous")) {
    const b = cfg.allowedRegion ? normBox(cfg.allowedRegion) : null;
    if (!b) {
      checks.push(fail("wall_continuous", "butuh allowedRegion"));
    } else {
      const openings = (cfg.openings ?? []).map((o) => ({ x: o.coord.x, y: o.coord.y, z: o.coord.z }));
      const findings: VerifyFinding[] = [];
      for (let y = b.y0; y <= b.y1; y++)
        for (let z = b.z0; z <= b.z1; z++)
          for (let x = b.x0; x <= b.x1; x++) {
            const onPerimeter = x === b.x0 || x === b.x1 || z === b.z0 || z === b.z1;
            if (!onPerimeter) continue;
            if (openings.some((o) => o.x === x && o.y === y && o.z === z)) continue;
            if ((grid.get({ x, y, z }) ?? 0) === 0) findings.push({ coord: { x, y, z }, block: "air", note: "bolong di perimeter" });
          }
      checks.push(findings.length ? fail("wall_continuous", `${findings.length} bolong di perimeter`, findings) : pass("wall_continuous", "perimeter solid"));
    }
  }

  // ── door_reachable: BFS dari luar, celah passable tinggi 2 ──
  if (cfg.checks.includes("door_reachable")) {
    const b = cfg.allowedRegion ? normBox(cfg.allowedRegion) : null;
    if (!b) {
      checks.push(fail("door_reachable", "butuh allowedRegion"));
    } else {
      const volume = (b.x1 - b.x0 + 1) * (b.y1 - b.y0 + 1) * (b.z1 - b.z0 + 1);
      if (volume > LIMITS.MAX_VERIFY_VOLUME) {
        checks.push({ name: "door_reachable", result: "inconclusive", detail: `volume ${volume} > MAX_VERIFY_VOLUME (${LIMITS.MAX_VERIFY_VOLUME}) — BFS dilewati` });
      } else {
        const goals = (cfg.openings ?? []).map((o) => `${o.coord.x},${o.coord.y},${o.coord.z}`);
        const walkable = (c: Vec3): boolean => {
          const rt = grid.get(c) ?? 0;
          const rtUp = grid.get({ x: c.x, y: c.y + 1, z: c.z }) ?? 0;
          return !blocking(reg, rt).blocks && !blocking(reg, rtUp).blocks;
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
        // mulai: sel di luar tiap muka (x=bx0-1, bx1+1, z=bz0-1, z=bz1+1), y0..y1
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
        let reached = new Set<string>();
        while (queue.length > 0) {
          const c = queue.shift()!;
          if (goals.includes(`${c.x},${c.y},${c.z}`)) reached.add(`${c.x},${c.y},${c.z}`);
          for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) {
            push({ x: c.x + dx, y: c.y + dy, z: c.z + dz });
          }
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

  // ── symmetry: mirror X dan/atau Z; structure_void = wildcard ──
  if (cfg.checks.includes("symmetry")) {
    const sym = cfg.symmetry ?? {};
    const findings: VerifyFinding[] = [];
    const cells = new Map<string, number>();
    for (const e of grid.entries()) cells.set(`${e.coord.x},${e.coord.y},${e.coord.z}`, e.runtimeId);
    const voidRt = reg.get("minecraft:structure_void")?.runtimeId ?? -1;
    const b = bounds ? normBox(bounds) : cfg.allowedRegion ? normBox(cfg.allowedRegion) : null;
    const mirroredX = (x: number): number => (b ? b.x0 + b.x1 - x : x);
    const mirroredZ = (z: number): number => (b ? b.z0 + b.z1 - z : z);
    const isVoid = (rt: number): boolean => rt === voidRt;
    for (const [k, rt] of cells) {
      const [sx, sy2, sz] = k.split(",");
      const x = Number(sx);
      const y = Number(sy2);
      const z = Number(sz);
      const pairs: Array<[string, string]> = [];
      if (sym.x) pairs.push([`${mirroredX(x)},${y},${z}`, "X"]);
      if (sym.z) pairs.push([`${x},${y},${mirroredZ(z)}`, "Z"]);
      for (const [pk, axis] of pairs) {
        if (isVoid(rt)) continue; // wildcard: boleh tak berpasangan
        const prt = cells.get(pk) ?? 0;
        if (isVoid(prt)) continue;
        if (rt !== prt) {
          findings.push({ coord: { x, y, z }, block: reg.idOf(rt) ?? "?", note: `tidak simetris thd ${axis} (pasangan ${pk} = ${prt})` });
        }
      }
    }
    checks.push(findings.length ? fail("symmetry", `${findings.length} sel asimetris`, findings) : pass("symmetry", "simetris"));
  }

  return { ok: checks.every((c) => c.result === "pass"), checks };
}