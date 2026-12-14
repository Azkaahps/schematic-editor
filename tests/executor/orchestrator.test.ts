import { describe, it, expect } from "vitest";
import { classify, phaseOutcome } from "../../src/executor/orchestrator";
import type { VerifyResult } from "../../src/executor/verify";

const R = (results: Array<"pass" | "fail" | "warning" | "inconclusive">): VerifyResult => ({
  ok: !results.includes("fail"),
  checks: results.map((result, i) => ({ name: "diff_whitelist" as const, result, detail: `${i}` })),
});

describe("orchestrator: tri-state (Manuel #2)", () => {
  it("pass = hanya pass (warning TIDAK menurunkan verdict)", () => {
    expect(classify(R(["pass", "pass", "warning"]))).toBe("pass");
  });

  it("satu fail = fail meski ada pass", () => {
    expect(classify(R(["pass", "fail", "warning"]))).toBe("fail");
  });

  it("inconclusive = VERDICT SENDIRI: tidak pernah jadi pass", () => {
    expect(classify(R(["pass", "inconclusive"]))).toBe("inconclusive");
    expect(classify(R(["inconclusive", "fail"]))).toBe("fail"); // fail tetap menang
  });

  it("pass → next; inconclusive → halt (BUKAN next/fix)", () => {
    expect(phaseOutcome("pass", 0)).toBe("next");
    expect(phaseOutcome("inconclusive", 0)).toBe("halt");
    expect(phaseOutcome("inconclusive", 3)).toBe("halt");
  });

  it("fail → fix sampai batas FIX_PER_FASE, habis → halt", () => {
    expect(phaseOutcome("fail", 0)).toBe("fix");
    expect(phaseOutcome("fail", 1)).toBe("fix");
    expect(phaseOutcome("fail", 2)).toBe("fix");
    expect(phaseOutcome("fail", 3)).toBe("halt");
  });
});
