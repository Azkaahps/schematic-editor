import { describe, it, expect } from "vitest";
import { classify, phaseOutcome, deriveExpect } from "../../src/executor/orchestrator";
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

describe("orchestrator: deriveExpect (Manuel #3)", () => {
  it("expect diturunkan dari byBlock dry-run + toleransi — agent tidak menulis angka sendiri", () => {
    const e = deriveExpect({ "minecraft:stone_bricks": 400, "minecraft:oak_log": 10 });
    expect(e["minecraft:stone_bricks"]).toEqual([380, 420]); // 5% dari 400 = 20
    expect(e["minecraft:oak_log"]).toEqual([9, 11]); // 5% dari 10 = 0.5 → floor 0 → min 1
  });

  it("toleransi minimum 1 untuk jumlah kecil; hasil selalu non-negatif", () => {
    const e = deriveExpect({ "minecraft:torch": 2 }, 0.1);
    expect(e["minecraft:torch"]).toEqual([1, 3]);
    const zero = deriveExpect({ "minecraft:air": 0 });
    expect(zero["minecraft:air"]).toEqual([0, 1]);
  });
});
