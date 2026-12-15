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
