import type { VerifyResult } from "./verify";
import { LIMITS } from "./types";

/**
 * orchestrator — state machine fase (SPEC §10), bagian murni.
 * Tri-state (review Manuel #2): inconclusive = ESKALASI/HALT, BUKAN lulus.
 */

export type Verdict = "pass" | "fail" | "inconclusive";

export function classify(r: VerifyResult): Verdict {
  if (r.checks.some((c) => c.result === "fail")) return "fail";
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
