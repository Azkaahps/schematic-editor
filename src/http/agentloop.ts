/**
 * agentloop — driver loop agent (langkah 8, parameter dari data batch 30 run).
 * Lapisan I/O TIPIS di atas orchestrator (state machine murni di
 * src/executor/orchestrator.ts): memanggil model (tool-use), menjalankan tool
 * HTTP, menjalankan acceptance (config orchestrator), memberi feedback
 * progress via buildFeedback, dan PUSH-BACK saat model berhenti yakin selesai
 * padahal acceptance belum lulus (temuan batch: pola paling sering FAIL→PASS).
 *
 * Semua dependensi (modelCall/api/acceptance/tools/system) DIINJEKSIKAN —
 * loop-nya bisa dites penuh dengan mock tanpa jaringan.
 */
import {
  stepLoop,
  buildFeedback,
  initialLoopState,
  DEFAULT_ORCH_CONFIG,
  type LoopState,
  type LoopAction,
  type OrchestratorConfig,
} from "../executor/orchestrator";
import type { VerifyResult } from "../executor/verify";

export type ToolDef = { type: "function"; function: { name: string; description: string; parameters: unknown } };
export type AgentTurnKind = "tool" | "stop";

export interface AgentLoopDeps {
  /** panggil model OpenAI-compatible; kembalikan message (tool_calls/content) + usage. */
  modelCall(messages: unknown[], tools: ToolDef[]): Promise<{ message: { content?: string; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> }; usage?: { total_tokens?: number }; finishReason?: string }>;
  /** panggil API HTTP builder (plan/apply/verify/grid_slice). */
  api(method: "POST" | "GET", path: string, body?: unknown): Promise<any>;
  /** acceptance: verify dengan config ORCHESTRATOR (constraints user + openings/checkRegion deklarasi model). */
  acceptance(modelOpenings: unknown[], modelCheckRegion: unknown, prev: VerifyResult | null): Promise<VerifyResult>;
  system: string;
  tools: ToolDef[];
}

export interface AgentLoopResult {
  verdict: LoopAction;
  turns: number;
  tokens: number;
  transcript: string[];
  errorKinds: string[];
  finalAcceptance: VerifyResult | null;
}

const ROOT_CHECK_NAMES = ["constraints", "diff_whitelist", "wall_continuous", "door_reachable", "no_gravity_floating", "no_floating", "symmetry"] as const;
/** identitas hasil acceptance (checks name:result) — deteksi progress macet. */
export function fingerprintOf(r: VerifyResult | null): string {
  if (!r) return "";
  return r.checks
    .slice()
    .sort((a, b) => (ROOT_CHECK_NAMES.indexOf(a.name as (typeof ROOT_CHECK_NAMES)[number]) || 99) - (ROOT_CHECK_NAMES.indexOf(b.name as (typeof ROOT_CHECK_NAMES)[number]) || 99))
    .map((c) => `${c.name}:${c.result}`)
    .join("|");
}

/** kompaksi history: system+task + N pesan terakhir penuh; pasangan tool lama DROP
 * (assistant+result dibuang bersama supaya tool_call_id pairing tetap valid). */
export function compactMessages(messages: any[], keep = 12): any[] {
  if (messages.length <= keep + 2) return messages;
  const out = messages.slice(0, 2);
  // drop pasangan lama (indeks 2..-(keep+1)) UTUH — assistant+tool bersama-sama
  const tail = messages.slice(-keep);
  out.push(...tail);
  return out;
}

export async function runAgentLoop(task: string, siteMessage: string, cfg: Partial<OrchestratorConfig>, deps: AgentLoopDeps): Promise<AgentLoopResult> {
  const config: OrchestratorConfig = { ...DEFAULT_ORCH_CONFIG, ...cfg };
  const transcript: string[] = [];
  const errorKinds: string[] = [];
  let state: LoopState = initialLoopState();
  let tokens = 0;
  let modelOpenings: unknown[] = [];
  let modelCheckRegion: unknown = null;
  let prevAcceptance: VerifyResult | null = null;
  let finalAcceptance: VerifyResult | null = null;
  let appliedRev = 0; // rev grid terakhir dari hasil apply — progress detector

  const messages: any[] = [{ role: "system", content: deps.system }, { role: "user", content: `${task}\n\n${siteMessage}` }];
  transcript.push(`TASK: ${task}`);

  const collectErrors = (r: any, prefix: string) => {
    if (!r || typeof r !== "object") return;
    if (r.ok === false && r.errors) for (const e of r.errors as Array<{ kind?: string }>) if (e.kind) errorKinds.push(`${prefix}:${e.kind}`);
    if (r.ok === false && r.error?.kind) errorKinds.push(`${prefix}:${r.error.kind}`);
    if (r.checks) for (const c of r.checks as Array<{ name: string; result: string }>) if (c.result === "fail" || c.result === "deferred") errorKinds.push(`${prefix}:${c.name}`);
  };

  for (;;) {
    const resp = await deps.modelCall(compactMessages(messages), deps.tools);
    tokens += resp.usage?.total_tokens ?? 0;
    const msg = resp.message;
    transcript.push(`\n--- turn ${state.turns + 1} ---`);
    transcript.push(JSON.stringify(msg).slice(0, 800));
    const turnKinds: string[] = [];

    if (msg.tool_calls?.length) {
      messages.push(msg);
      for (const tc of msg.tool_calls) {
        const fn = tc.function.name;
        let args: unknown;
        try {
          args = JSON.parse(tc.function.arguments ?? "{}");
        } catch {
          turnKinds.push("tool:bad-json-args");
          transcript.push(`  → ${fn} (argumen bukan JSON — potong?)`);
          messages.push({ role: "tool", tool_call_id: tc.id, content: JSON.stringify({ ok: false, error: { kind: "invalid-tool-args", fix: "tulis ulang argumen sebagai JSON valid (kemungkinan terpotong)" } }) });
          continue;
        }
        let result: unknown;
        if (fn === "plan") result = await deps.api("POST", "/plan", args);
        else if (fn === "apply") {
          result = await deps.api("POST", "/apply", args);
          if (result && typeof result === "object" && (result as any).ok && typeof (result as any).rev === "number") appliedRev = (result as any).rev;
        }
        else if (fn === "verify") {
          result = await deps.api("POST", "/verify", args);
          if ((args as any).openings?.length) modelOpenings = (args as any).openings;
          if ((args as any).checkRegion) modelCheckRegion = (args as any).checkRegion;
        } else if (fn === "grid_slice") result = await deps.api("GET", `/grid/slice?y=${(args as any).y}`);
        else result = { error: `tool tak dikenal: ${fn}` };
        collectErrors(result, fn === "plan" ? "plan" : fn === "apply" ? "apply" : "verify");
        transcript.push(`  → ${fn} ${JSON.stringify(args).slice(0, 200)}`);
        transcript.push(`  ← ${JSON.stringify(result).slice(0, 700)}`);
        messages.push({ role: "tool", tool_call_id: tc.id, content: JSON.stringify(result) });
      }
    }

    // acceptance (ground truth orchestrator) setelah tiap turn
    const acceptance = await deps.acceptance(modelOpenings, modelCheckRegion, prevAcceptance);
    finalAcceptance = acceptance;
    const fp = fingerprintOf(acceptance);
    collectErrors(acceptance, "acc");
    transcript.push(`  [acceptance] ok=${acceptance.ok} ${acceptance.checks.map((c) => `${c.name}:${c.result}`).join(" ")}`);

    const ev = {
      kind: (msg.tool_calls?.length ? "tool" : "stop") as AgentTurnKind,
      errorKinds: turnKinds,
      acceptanceOk: acceptance.ok,
      acceptance,
      fingerprint: fp,
      rev: appliedRev,
    };
    state = stepLoop(state, ev, config);
    errorKinds.push(...turnKinds);
    transcript.push(`  [orchestrator] ${state.action} (turns=${state.turns})`);

    if (state.action === "halt_done" || state.action?.startsWith("halt_")) break;

    // feedback progress ke model: akar masalah + detail; TIDAK ADA PERUBAHAN bila macet
    const feedback = buildFeedback(acceptance, prevAcceptance);
    transcript.push(`  [feedback] ${feedback}`);
    if (state.action === "push_back") {
      messages.push({ role: "user", content: `${feedback}. Kamu berhenti sebelum selesai — LANJUTKAN perbaikan.` });
    } else {
      messages.push({ role: "user", content: feedback });
    }
    prevAcceptance = acceptance;
  }

  return { verdict: state.action ?? "halt_turns", turns: state.turns, tokens, transcript, errorKinds, finalAcceptance };
}
