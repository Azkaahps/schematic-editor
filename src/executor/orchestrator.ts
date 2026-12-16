import type { VerifyResult } from "./verify";
import { LIMITS } from "./types";

/**
 * orchestrator — state machine fase (SPEC §10), bagian murni.
 * Tri-state (review Manuel #2): inconclusive = ESKALASI/HALT, BUKAN lulus.
 */

export type Verdict = "pass" | "fail" | "inconclusive";

export function classify(r: VerifyResult): Verdict {
  if (r.checks.some((c) => c.result === "fail" || c.result === "deferred")) return "fail";
  if (r.checks.some((c) => c.result === "inconclusive")) return "inconclusive";
  return "pass";
}

export type PhaseStep = "next" | "fix" | "halt";

/** Transisi hasil verifikasi fase → langkah orchestrator. */
export function phaseOutcome(verdict: Verdict, fixesUsed: number): PhaseStep {
  if (verdict === "pass") return "next";
  if (verdict === "inconclusive") return "halt"; // eskalasi, bukan next/fix
  return fixesUsed < LIMITS.FIX_PER_FASE ? "fix" : "halt";
}

/**
 * deriveExpect (Manuel #3): orchestrator MENURUNKAN expect dari hasil dry-run
 * plan yang disetujui (jumlah per blok + toleransi), bukan menulis angka sendiri.
 * Agent hanya mengonfirmasi. Toleransi default diambil relatif terhadap jumlah.
 */
export function deriveExpect(byBlock: Record<string, number>, toleranceRatio = 0.05): Record<string, [number, number]> {
  const out: Record<string, [number, number]> = {};
  for (const [name, n] of Object.entries(byBlock)) {
    const tol = Math.max(1, Math.floor(n * toleranceRatio));
    out[name] = [Math.max(0, n - tol), n + tol];
  }
  return out;
}

/** Constraint REQUEST USER (Manuel #2): diisi orchestrator, bukan agent. */
export interface UserConstraints {
  minHeight?: number;
  maxHeight?: number;
  footprint?: { from: { x: number; y: number; z: number }; to: { x: number; y: number; z: number } };
  floors?: number;
  symmetry?: "x" | "z" | "both";
}

/** Terjemahan request user → constraints hard-check. Orchestrator menulisnya ke plan.json. */
export function deriveConstraints(user: UserConstraints): NonNullable<import("./verify").PhaseChecks["constraints"]> {
  return { ...user };
}

// ─────────────────────────────────────────────────────────────
// Loop state machine (langkah 8 — parameter dari data batch LLM 30 run)
// Data: PASS 2–7 turn; run macet MENGULANG error kind yang sama sampai habis;
// MODEL_STOP = model berhenti yakin selesai padahal acceptance belum ok
// (orchestrator WAJIB push-back); pesan feedback butuh detail per-check.
// ─────────────────────────────────────────────────────────────
export type LoopAction = "tool" | "push_back" | "halt_done" | "halt_loop" | "halt_turns" | "halt_inconclusive";

export interface OrchestratorConfig {
  /** batas turn per tugas (data: PASS 2–7, terberat gagal di 12). */
  maxTurns: number;
  /** N kali error kind DOMINAN sama beruntun tanpa progress → halt_loop. */
  loopRepetition: number;
  /** N kali fingerprint acceptance SAMA beruntun → halt_loop (macet, bukan loop tool). */
  progressRepetition: number;
  /** max push-back setelah MODEL_STOP + acceptance gagal (data: 1x sering cukup). */
  pushBackLimit: number;
}

export const DEFAULT_ORCH_CONFIG: OrchestratorConfig = {
  maxTurns: 14,
  loopRepetition: 3,
  progressRepetition: 3,
  pushBackLimit: 2,
};

export interface LoopState {
  turns: number;
  lastDominant: string | null;
  repeats: number;
  lastFingerprint: string | null;
  sameProgress: number;
  pushBacksUsed: number;
  action: LoopAction | null;
  /** grid rev pada turn terakhir — progress detector. */
  lastRev: number;
}

export interface LoopTurnEvent {
  kind: "tool" | "stop"; // stop = model selesai tanpa tool call (MODEL_STOP)
  errorKinds: string[];
  acceptanceOk: boolean;
  acceptance: VerifyResult;
  /** identitas hasil acceptance (checks+result) — deteksi progress. */
  fingerprint: string;
  /** grid rev setelah turn (dari apply terakhir). rev NAIK = masih membangun
   * (fingerprint sama di turn awal build = NORMAL, bukan macet). */
  rev: number;
}

export const initialLoopState = (): LoopState => ({
  turns: 0,
  lastDominant: null,
  repeats: 0,
  lastFingerprint: null,
  sameProgress: 0,
  pushBacksUsed: 0,
  action: null,
  lastRev: -1,
});

/** Urutan root-cause (review #6): constraints → diff_whitelist → wall/door → lain. */
const ROOT_ORDER = ["constraints", "diff_whitelist", "wall_continuous", "door_reachable", "no_gravity_floating", "no_floating", "symmetry"] as const;

/** Langkah state machine dari satu turn. MURNI — driver I/O memanggilnya per turn. */
export function stepLoop(prev: LoopState, ev: LoopTurnEvent, cfg: OrchestratorConfig): LoopState {
  const st: LoopState = { ...prev, turns: prev.turns + 1, action: null };

  // acceptance pass → selesai (termasuk setelah MODEL_STOP)
  if (ev.acceptanceOk) return { ...st, action: "halt_done" };

  // inconclusive = verdict sendiri (tri-state)
  if (ev.acceptance.checks.some((c) => c.result === "inconclusive")) return { ...st, action: "halt_inconclusive" };

  // progress: rev NAIK = masih membangun (jangan halangi); fingerprint sama +
  // rev DIAM beruntun = macet (review data: run PASS punya fingerprint sama
  // beruntun di turn awal build — detector tanpa rev membunuh run sehat)
  const progressed = ev.rev > prev.lastRev;
  st.lastRev = ev.rev;
  st.sameProgress = !progressed && ev.fingerprint === st.lastFingerprint ? st.sameProgress + 1 : 1;
  st.lastFingerprint = ev.fingerprint;
  if (!progressed && st.sameProgress >= cfg.progressRepetition) return { ...st, action: "halt_loop" };

  // MODEL_STOP + acceptance gagal → push-back (model menyerah; data: ini paling
  // sering mengubah FAIL→PASS), habis → halt_loop
  if (ev.kind === "stop") {
    if (st.pushBacksUsed < cfg.pushBackLimit) return { ...st, pushBacksUsed: st.pushBacksUsed + 1, action: "push_back" };
    return { ...st, action: "halt_loop" };
  }

  // loop detection: error kind dominan sama beruntun TANPA progress (rev diam)
  const dominant = ev.errorKinds[0] ?? null;
  st.lastDominant = dominant;
  st.repeats = !progressed && dominant !== null && dominant === prev.lastDominant ? prev.repeats + 1 : 1;
  if (!progressed && st.repeats >= cfg.loopRepetition) return { ...st, action: "halt_loop" };

  if (st.turns >= cfg.maxTurns) return { ...st, action: "halt_turns" };
  return { ...st, action: "tool" };
}

/**
 * buildFeedback — pesan perbaikan untuk agent dari hasil acceptance.
 * Root-cause SATU akar paling atas (turunan disembunyikan sampai akar beres),
 * bawa DETAIL check; identik dengan turn sebelumnya → bilang tidak ada perubahan
 * (data batch: model macet karena tidak tahu apa yang harus diubah).
 */
export function buildFeedback(now: VerifyResult, prev: VerifyResult | null): string {
  const failed = now.checks.filter((c) => c.result === "fail" || c.result === "deferred");
  if (failed.length === 0) return "acceptance lulus";
  const top = [...failed].sort((a, b) => {
    const ia = ROOT_ORDER.indexOf(a.name as (typeof ROOT_ORDER)[number]);
    const ib = ROOT_ORDER.indexOf(b.name as (typeof ROOT_ORDER)[number]);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  })[0]!;
  let msg = `acceptance gagal: ${top.name}${top.detail ? ` — ${top.detail}` : ""}`;
  if (prev) {
    const prevTop = prev.checks.filter((c) => c.result === "fail" || c.result === "deferred").map((c) => `${c.name}:${c.detail}`).join("|");
    const nowTop = failed.map((c) => `${c.name}:${c.detail}`).join("|");
    if (prevTop === nowTop) msg += " — TIDAK ADA PERUBAHAN sejak turn lalu, coba pendekatan berbeda";
  }
  return msg;
}
