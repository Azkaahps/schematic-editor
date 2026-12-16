// agentloop-live.spec — bukti end-to-end langkah 8: agentloop (push-back +
// feedback progress) dengan model NYATA via gateway. Server HTTP fresh per run.
import { it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createSession } from "../src/http/session";
import { startServer } from "../src/http/server";
import { loadRegistryFromBundle } from "../src/executor/registry";
import { runAgentLoop, type ToolDef } from "../src/http/agentloop";

const BASE = process.env.LLM_BASE_URL ?? "http://localhost:20128/v1";
const KEY = process.env.LLM_API_KEY ?? "";
const MODEL = process.env.LLM_MODEL ?? "hb/deepseek-v4-flash:free";
const REAL = new URL("../src/executor/registry.json", import.meta.url).pathname;
const SYSTEM = readFileSync(new URL("../docs/agent-prompt.md", import.meta.url), "utf8");

const vec3 = { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, z: { type: "number" } }, required: ["x", "y", "z"] } as const;
const boxFields = { from: vec3, to: vec3 } as const;
const boxSchema = { type: "object", properties: boxFields, required: ["from", "to"] } as const;
const opBase = { anchor: { type: "string", description: '"world" atau nama anchor' }, block: { anyOf: [{ type: "string" }, { type: "object", properties: { id: { type: "string" }, props: { type: "object" } }, required: ["id"] }], description: 'id penuh {id:"minecraft:x"} ATAU alias palette "$X" (string)' }, onExisting: { type: "string", enum: ["only-air", "overwrite"] }, mode: { type: "string", enum: ["solid", "hollow", "outline"] } } as const;
const planTool: ToolDef = { type: "function", function: { name: "plan", description: "Dry-run (TIDAK mengubah grid): planId + stats.perOp + warnings.", parameters: { type: "object", properties: { buildId: { type: "string" }, baseRev: { type: "number" }, anchors: { type: "object" }, palette: { type: "object" }, guards: { type: "array" }, ops: { type: "array", items: { type: "object", oneOf: [{ type: "object", properties: { type: { const: "place" }, at: vec3, ...opBase }, required: ["type", "at"] }, { type: "object", properties: { type: { const: "box" }, ...boxFields, ...opBase }, required: ["type", "from", "to"] }, { type: "object", properties: { type: { const: "walls" }, ...boxFields, ...opBase }, required: ["type", "from", "to"] }, { type: "object", properties: { type: { const: "remove" }, ...boxFields }, required: ["type", "from", "to"] }, { type: "object", properties: { type: { const: "cylinder" }, base: vec3, radius: { type: "number" }, height: { type: "number" }, ...opBase }, required: ["type", "base", "radius", "height"] }] } } }, required: ["buildId", "baseRev", "ops"] } } };
const applyTool: ToolDef = { type: "function", function: { name: "apply", description: "Terapkan plan (SATU-SATUNYA yang mengubah grid). idempotencyKey min 8 char.", parameters: { type: "object", properties: { planId: { type: "string", pattern: "^[0-9a-f]{64}$" }, idempotencyKey: { type: "string", minLength: 8 } }, required: ["planId", "idempotencyKey"] } } };
const verifyTool: ToolDef = { type: "function", function: { name: "verify", description: "Verifikasi struktur. checks: constraints/diff_whitelist/wall_continuous/door_reachable/no_floating/no_gravity_floating/symmetry. allowedRegion = whitelist; checkRegion = kotak BANGUNAN (wall/door); openings = celah disengaja [{coord,height}]. constraints ditulis ORCHESTRATOR — jangan kirim constraints/symmetry di sini (akan ditolak). Hasil pass/fail/warning/inconclusive/deferred.", parameters: { type: "object", properties: { checks: { type: "array", items: { type: "string" } }, allowedRegion: boxSchema, checkRegion: boxSchema, openings: { type: "array", items: { type: "object", properties: { coord: vec3, height: { type: "number" } }, required: ["coord"] } }, strict: { type: "boolean" } }, required: ["checks"] } } };
const gridTool: ToolDef = { type: "function", function: { name: "grid_slice", description: "Peta teks lapisan y + legend — lihat grid.", parameters: { type: "object", properties: { y: { type: "number" } }, required: ["y"] } } };
const TOOLS: ToolDef[] = [planTool, applyTool, verifyTool, gridTool];

const TASK = JSON.parse(readFileSync("reports/llm-batch/tasks-menara.jsonl", "utf8").split("\n").find((l) => l.trim() && !l.trim().startsWith("#"))!);

async function modelCall(messages: unknown[], tools: ToolDef[]): Promise<any> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 600000);
  try {
    const res = await fetch(`${BASE}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(KEY ? { authorization: `Bearer ${KEY}` } : {}) },
      body: JSON.stringify({ model: MODEL, messages, tools, temperature: 0.2, stream: false, max_tokens: 4000 }),
      signal: ac.signal,
    });
    if (!res.ok) throw new Error(`model ${res.status}: ${(await res.text()).slice(0, 120)}`);
    const j = await res.json();
    return { message: j.choices[0]!.message, usage: j.usage, finishReason: j.choices[0]!.finish_reason };
  } finally {
    clearTimeout(timer);
  }
}

it("agentloop live: menara task 1 — push-back + feedback progress dengan model nyata", { timeout: 1800000 }, async () => {
  const dataDir = `/tmp/agentloop-live-${Date.now()}`;
  const session = createSession({ dataDir, registry: (await loadRegistryFromBundle(REAL)) as any });
  const srv = startServer({ session, token: "live", port: 0 });
  await new Promise<void>((r) => srv.on("listening", () => r()));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const api = async (m: string, p: string, b?: unknown): Promise<any> => {
    const init: RequestInit = { method: m, headers: { "content-type": "application/json", "x-build-token": "live" } };
    if (b) init.body = JSON.stringify(b);
    return (await fetch(base + p, init)).json();
  };
  const VERIFY_CFG = {
    checks: ["constraints", "diff_whitelist", "wall_continuous", "door_reachable", "no_floating", "symmetry"],
    allowedRegion: TASK.allowedRegion,
    checkRegion: TASK.checkRegion,
    constraints: TASK.constraints,
    symmetry: { x: (TASK.constraints.symmetry === "x" || TASK.constraints.symmetry === "both"), z: (TASK.constraints.symmetry === "z" || TASK.constraints.symmetry === "both") },
    openings: TASK.openings ?? [],
  };
  const site = TASK.site;
  const al = TASK.allowedRegion;
  const siteMessage = `(Site: ground y=64; bangunan di dalam kotak x ${site.x0}..${site.x1}, z ${site.z0}..${site.z1}, berdiri di lantai y=64; area diizinkan x ${al.from.x}..${al.to.x}, z ${al.from.z}..${al.to.z}; semua blok di dalam area)`;

  try {
    const r = await runAgentLoop(TASK.task, siteMessage, {}, {
      system: SYSTEM,
      tools: TOOLS,
      modelCall,
      api,
      async acceptance(modelOpenings, modelCheckRegion) {
        const cfg = { ...VERIFY_CFG, openings: (modelOpenings as any[])?.length ? modelOpenings : VERIFY_CFG.openings, checkRegion: modelCheckRegion ?? VERIFY_CFG.checkRegion };
        const v = await api("POST", "/verify", cfg);
        return v as any;
      },
    });
    console.log(`VERDICT=${r.verdict} turns=${r.turns} tokens=${r.tokens} errors=${r.errorKinds.slice(0, 6).join(",") || "-"}`);
    console.log(r.transcript.join("\n").slice(-1200));
    expect(["halt_done", "halt_loop", "halt_turns", "halt_inconclusive"]).toContain(r.verdict);
  } finally {
    srv.close();
  }
});
