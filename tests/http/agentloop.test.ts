import { describe, it, expect } from "vitest";
import { runAgentLoop, compactMessages, fingerprintOf, type AgentLoopDeps } from "../../src/http/agentloop";
import type { VerifyResult } from "../../src/executor/verify";

const TOOL: any = { type: "function", function: { name: "plan", description: "d", parameters: { type: "object" } } };
const chk = (name: string, result: string, detail = ""): VerifyResult["checks"][number] => ({ name, result, detail } as unknown as VerifyResult["checks"][number]);
const accPass: VerifyResult = { ok: true, checks: [chk("constraints", "pass")] };
const accFailC: VerifyResult = { ok: false, checks: [chk("constraints", "fail", "tinggi 9 > max 8")] };
const accFailW: VerifyResult = { ok: false, checks: [chk("wall_continuous", "fail", "12 bolong")] };

/** deps mock: modelCall scripted, api selalu ok, acceptance scripted. */
function deps(script: Array<{ kind: "tool" | "stop"; accept?: VerifyResult }>): AgentLoopDeps & { called: { messages: any[]; api: string[] } } {
  const called = { messages: [] as any[], api: [] as string[] };
  let i = 0;
  const accepts: VerifyResult[] = [];
  return {
    called,
    system: "sistem",
    tools: [TOOL],
    async modelCall(messages) {
      called.messages.push(messages);
      const s = script[Math.min(i, script.length - 1)]!;
      i++;
      if (s.kind === "stop") return { message: { content: "selesai" } };
      return { message: { tool_calls: [{ id: `c${i}`, function: { name: "plan", arguments: "{\"x\":1}" } }] }, usage: { total_tokens: 10 } };
    },
    async api(method, path) {
      called.api.push(path);
      return { ok: true, planId: "a".repeat(64), rev: 1 };
    },
    async acceptance(_openings, _region, _prev) {
      const s = script[Math.min(accepts.length, script.length - 1)]!;
      accepts.push(s.accept ?? accPass);
      return accepts[accepts.length - 1]!;
    },
  };
}

describe("agentloop: loop driver (langkah 8)", () => {
  it("happy path: tool turns → acceptance pass → halt_done", async () => {
    const d = deps([{ kind: "tool", accept: accPass }]);
    const r = await runAgentLoop("tugas", "(Site: y64)", { maxTurns: 5 }, d);
    expect(r.verdict).toBe("halt_done");
    expect(r.turns).toBe(1);
    expect(d.called.api.length).toBe(1); // satu plan dipanggil
  });

  it("MODEL_STOP + acceptance fail → PUSH-BACK dengan feedback, lalu model lanjut → pass", async () => {
    const d = deps([
      { kind: "tool", accept: accFailC }, // turn 1: bangun, acceptance constraints fail
      { kind: "stop", accept: accFailC }, // turn 2: model berhenti yakin selesai, acceptance masih fail → push_back
      { kind: "tool", accept: accPass }, // turn 3: push-back → model lanjut → pass
    ]);
    const r = await runAgentLoop("tugas", "(Site: y64)", { maxTurns: 5, pushBackLimit: 2 }, d);
    expect(r.verdict).toBe("halt_done");
    expect(r.turns).toBe(3);
    // pesan push-back masuk ke history model
    const all = d.called.messages.flat();
    const hasPushback = all.some((m: any) => typeof m.content === "string" && m.content.includes("LANJUTKAN"));
    expect(hasPushback).toBe(true);
  });

  it("MODEL_STOP berulang melewati pushBackLimit → halt_loop (model menyerah)", async () => {
    const d = deps([
      { kind: "stop", accept: accFailC },
      { kind: "stop", accept: accFailC },
      { kind: "stop", accept: accFailC },
      { kind: "stop", accept: accFailC },
    ]);
    const r = await runAgentLoop("tugas", "(Site: y64)", { maxTurns: 10, pushBackLimit: 2 }, d);
    expect(r.verdict).toBe("halt_loop");
    expect(r.turns).toBe(3); // push-back turn 1-2, halt di turn 3
  });

  it("acceptance fingerprint SAMA 3x beruntun → halt_loop (macet tanpa progress)", async () => {
    const d = deps([
      { kind: "tool", accept: accFailC },
      { kind: "tool", accept: accFailC },
      { kind: "tool", accept: accFailC },
      { kind: "tool", accept: accFailC },
    ]);
    const r = await runAgentLoop("tugas", "(Site: y64)", { maxTurns: 10 }, d);
    expect(r.verdict).toBe("halt_loop");
    expect(r.turns).toBe(3); // progressRepetition=3: macet terdeteksi di turn 3
  });

  it("maxTurns → halt_turns", async () => {
    const d = deps([
      { kind: "tool", accept: accFailC },
      { kind: "tool", accept: accFailW },
      { kind: "tool", accept: accFailC },
      { kind: "tool", accept: accFailW },
    ]);
    const r = await runAgentLoop("tugas", "(Site: y64)", { maxTurns: 3 }, d);
    expect(r.verdict).toBe("halt_turns");
    expect(r.turns).toBe(3);
  });

  it("transkrip mencatat acceptance + orchestrator action + feedback", async () => {
    const d = deps([{ kind: "tool", accept: accPass }]);
    const r = await runAgentLoop("tugas", "(Site: y64)", { maxTurns: 5 }, d);
    const t = r.transcript.join("\n");
    expect(t).toContain("[acceptance]");
    expect(t).toContain("[orchestrator] halt_done");
  });

  it("feedback 'TIDAK ADA PERUBAHAN' muncul saat acceptance identik beruntun", async () => {
    const d = deps([
      { kind: "tool", accept: accFailC },
      { kind: "tool", accept: accFailC },
      { kind: "tool", accept: accPass },
    ]);
    const r = await runAgentLoop("tugas", "(Site: y64)", { maxTurns: 5 }, d);
    const t = r.transcript.join("\n");
    expect(t).toContain("TIDAK ADA PERUBAHAN");
  });
});

describe("agentloop: compactMessages + fingerprint", () => {
  it("compact mempertahankan system+task dan N pesan terakhir; pasangan tool lama DROP (pairing tetap valid)", () => {
    const m: any[] = [{ role: "system", content: "s" }, { role: "user", content: "t" }];
    for (let i = 0; i < 20; i++) m.push({ role: "assistant", tool_calls: [{ id: `x${i}`, function: { name: "p", arguments: "{}" } }] }, { role: "tool", tool_call_id: `x${i}`, content: "z".repeat(300) });
    const c = compactMessages(m, 4);
    expect(c.length).toBe(6); // 2 + 4 terakhir
    expect(c.some((x) => x.tool_call_id === "x0")).toBe(false); // lama di-drop
    const last = c.find((x) => x.tool_call_id === "x19");
    expect(last).toBeDefined(); // terakhir utuh
  });

  it("fingerprint stabil untuk hasil sama, berbeda untuk hasil beda", () => {
    expect(fingerprintOf(accFailC)).toBe(fingerprintOf(accFailC));
    expect(fingerprintOf(accFailC)).not.toBe(fingerprintOf(accFailW));
  });
});
