import { describe, it, expect } from "vitest";
import { classify, phaseOutcome, deriveExpect, stepLoop, buildFeedback, DEFAULT_ORCH_CONFIG, type LoopState, type LoopTurnEvent, type OrchestratorConfig } from "../../src/executor/orchestrator";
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

// ── Loop state machine (langkah 8: parameter dari data batch LLM) ──
const S0: LoopState = { turns: 0, lastDominant: null, repeats: 0, lastFingerprint: null, sameProgress: 0, pushBacksUsed: 0, action: null, lastRev: -1 };
type VChk = VerifyResult["checks"][number];
const CHK = (name: string, result: string, detail: string): VChk => ({ name, result, detail } as unknown as VChk);
const mkEv = (kind: "tool" | "stop", checks: VChk[], ok: boolean, fp: string, errorKinds: string[] = [], rev = 0): LoopTurnEvent => ({ kind, errorKinds, acceptanceOk: ok, acceptance: { checks, ok } as VerifyResult, fingerprint: fp, rev });
const acc = (name: string, ok: boolean, fp = "c"): LoopTurnEvent => mkEv("tool", [CHK(name, ok ? "pass" : "fail", ok ? "ok" : "buruk")], ok, fp);
const stopEv = (fp: string, ok: boolean): LoopTurnEvent => mkEv("stop", [CHK("constraints", ok ? "pass" : "fail", "d")], ok, fp);

describe("orchestrator: stepLoop (dari data 30 run)", () => {
  const CFG: OrchestratorConfig = { ...DEFAULT_ORCH_CONFIG, maxTurns: 6, loopRepetition: 3, pushBackLimit: 2 };

  it("acceptance pass → halt_done", () => {
    const s = stepLoop(S0, acc("constraints", true, "fp-pass"), CFG);
    expect(s.action).toBe("halt_done");
  });

  it("turn tool dengan fail → lanjut (action tool)", () => {
    const s = stepLoop(S0, { ...acc("constraints", false), errorKinds: ["acc:constraints"] }, CFG);
    expect(s.action).toBe("tool");
    expect(s.turns).toBe(1);
    expect(s.lastDominant).toBe("acc:constraints");
  });

  it("MODEL_STOP + acceptance fail → push_back (bukan langsung halt) — temuan batch: model berhenti yakin selesai padahal belum", () => {
    const s = stepLoop(S0, stopEv("fp", false), CFG);
    expect(s.action).toBe("push_back");
    expect(s.pushBacksUsed).toBe(1);
  });

  it("MODEL_STOP + acceptance pass → halt_done", () => {
    const s = stepLoop(S0, stopEv("fp", true), CFG);
    expect(s.action).toBe("halt_done");
  });

  it("MODEL_STOP berulang setelah push-back habis → halt_loop (model menyerah)", () => {
    let s = stepLoop(S0, stopEv("f1", false), CFG);
    s = stepLoop(s, stopEv("f2", false), CFG);
    s = stepLoop(s, stopEv("f3", false), CFG);
    expect(s.action).toBe("halt_loop");
    expect(s.pushBacksUsed).toBe(2);
  });

  it("loop detection: error kind sama 3x beruntun tanpa progress → halt_loop", () => {
    let s = stepLoop(S0, { ...acc("c", false, "f1"), errorKinds: ["acc:constraints"] }, CFG);
    s = stepLoop(s, { ...acc("c", false, "f2"), errorKinds: ["acc:constraints"] }, CFG);
    s = stepLoop(s, { ...acc("c", false, "f3"), errorKinds: ["acc:constraints"] }, CFG);
    expect(s.action).toBe("halt_loop");
  });

  it("progress = fingerprint acceptance BERUBAH → repetisi direset (bukan loop)", () => {
    let s = stepLoop(S0, { ...acc("c", false, "f1"), errorKinds: ["acc:constraints"] }, CFG);
    s = stepLoop(s, { ...acc("c", false, "f2"), errorKinds: ["acc:wall_continuous"] }, CFG); // kind berubah
    expect(s.action).toBe("tool");
    expect(s.repeats).toBe(1); // reset, bukan 2
    s = stepLoop(s, { ...acc("c", false, "f2b"), errorKinds: ["acc:wall_continuous"] }, CFG);
    expect(s.action).toBe("tool");
    expect(s.repeats).toBe(2);
  });

  it("rev NAIK (masih membangun) → fingerprint sama TIDAK memicu halt — detector tanpa rev membunuh run sehat", () => {
    let s = stepLoop(S0, { ...acc("c", false, "f1"), errorKinds: ["acc:constraints"], rev: 1 }, CFG);
    s = stepLoop(s, { ...acc("c", false, "f2"), errorKinds: ["acc:constraints"], rev: 2 }, CFG);
    s = stepLoop(s, { ...acc("c", false, "f3"), errorKinds: ["acc:constraints"], rev: 3 }, CFG);
    s = stepLoop(s, { ...acc("c", false, "f4"), errorKinds: ["acc:constraints"], rev: 4 }, CFG);
    expect(s.action).toBe("tool"); // rev naik tiap turn = progress, bukan macet
  });

  it("rev DIAM + fingerprint sama 3x beruntun → halt_loop (macet sungguhan)", () => {
    let s = stepLoop(S0, { ...acc("c", false, "f1"), errorKinds: ["acc:constraints"], rev: 1 }, CFG);
    s = stepLoop(s, { ...acc("c", false, "f2"), errorKinds: ["acc:constraints"], rev: 1 }, CFG); // rev diam
    s = stepLoop(s, { ...acc("c", false, "f3"), errorKinds: ["acc:constraints"], rev: 1 }, CFG);
    s = stepLoop(s, { ...acc("c", false, "f4"), errorKinds: ["acc:constraints"], rev: 1 }, CFG);
    expect(s.action).toBe("halt_loop");
  });

  it("turns mencapai maxTurns → halt_turns", () => {
    let s = stepLoop(S0, { ...acc("c", false, "f1"), errorKinds: ["a"] }, CFG);
    const kinds = ["acc:constraints", "acc:wall_continuous", "tool:x"];
    for (let i = 0; i < CFG.maxTurns - 1; i++) s = stepLoop(s, { ...acc("c", false, `f${i}`), errorKinds: [kinds[i % 3]!] }, CFG); // kinds berganti → tidak kena loop detection
    expect(s.action).toBe("halt_turns");
    expect(s.turns).toBe(CFG.maxTurns);
  });

  it("check inconclusive → halt_inconclusive (tri-state, BUKAN lanjut)", () => {
    const s = stepLoop(S0, mkEv("tool", [CHK("constraints", "inconclusive", "volume")], false, "i"), CFG);
    expect(s.action).toBe("halt_inconclusive");
  });
});

describe("orchestrator: buildFeedback (progress feedback dari data batch)", () => {
  it("feedback = akar masalah PALING ATAS + detail (urutan constraints → diff_whitelist → wall/door → lain)", () => {
    const a: VerifyResult = { ok: false, checks: [CHK("constraints", "fail", "tinggi 9 > max 8"), CHK("diff_whitelist", "pass", ""), CHK("wall_continuous", "deferred", "perbaiki diff_whitelist dulu")] };
    const msg = buildFeedback(a, null);
    expect(msg).toContain("constraints");
    expect(msg).toContain("tinggi 9 > max 8");
    expect(msg).not.toContain("wall_continuous"); // akar lain disembunyikan sampai akar beres
  });

  it("feedback menyebut tidak ada perubahan bila identik dengan turn sebelumnya", () => {
    const a: VerifyResult = { ok: false, checks: [CHK("constraints", "fail", "tinggi 9 > max 8")] };
    const b: VerifyResult = { ok: false, checks: [CHK("constraints", "fail", "tinggi 9 > max 8")] };
    const msg = buildFeedback(a, b);
    expect(msg).toContain("TIDAK ADA PERUBAHAN");
  });

  it("feedback memakai detail check yang berubah dari sebelumnya", () => {
    const prev: VerifyResult = { ok: false, checks: [CHK("constraints", "fail", "tinggi 9 > max 8")] };
    const now: VerifyResult = { ok: false, checks: [CHK("constraints", "fail", "tinggi 10 > max 8")] };
    const msg = buildFeedback(now, prev);
    expect(msg).toContain("tinggi 10 > max 8");
    expect(msg).not.toContain("TIDAK ADA PERUBAHAN");
  });
});
