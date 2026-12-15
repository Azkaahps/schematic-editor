// llm-batch.spec — harness uji LLM asli: loop tool-use model sungguhan.
// Sistem prompt = docs/agent-prompt.md apa adanya; tools plan/apply/verify/
// grid_slice (JSON Schema dari Zod); temperature rendah; batas turn per run.
// Server HTTP per run fresh (in-process). Transkrip + histogram error otomatis.
import { it, expect } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSession } from "../src/http/session";
import { startServer } from "../src/http/server";
import { loadRegistryFromBundle } from "../src/executor/registry";
import type { BlockRegistry } from "../src/executor/types";

const env = (n: string, d: string): string => process.env[n] ?? d;
const BASE = env("LLM_BASE_URL", "http://localhost:20128/v1");
const KEY = env("LLM_API_KEY", "");
const MODEL = env("LLM_MODEL", "hb/deepseek-v4-flash:free");
const MAX_TURNS = Number(env("LLM_MAX_TURNS", "8"));
const OUT_DIR = env("LLM_OUT_DIR", "reports/llm-batch");
const OUT_SUB = env("LLM_OUT_SUB", ""); // subdir per batch (menara/rumah/dinding) supaya transkrip tidak tertimpa
const TASK_FILE = env("LLM_TASK_FILE", "reports/llm-batch/tasks-menara.jsonl");
const REAL = new URL("../src/executor/registry.json", import.meta.url).pathname;

const SYSTEM = readFileSync(new URL("../docs/agent-prompt.md", import.meta.url), "utf8");

// ── JSON Schema tools (dari Zod) ──
const vec3 = { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, z: { type: "number" } }, required: ["x", "y", "z"] } as const;
const boxFields = { from: vec3, to: vec3 } as const;
const boxSchema = { type: "object", properties: boxFields, required: ["from", "to"] } as const;
const opBase = { anchor: { type: "string", description: '"world" atau nama anchor' }, block: { anyOf: [{ type: "string" }, { type: "object", properties: { id: { type: "string" }, props: { type: "object" } }, required: ["id"] }], description: 'id penuh {id:"minecraft:x"} ATAU alias palette "$X" (string)' }, onExisting: { type: "string", enum: ["only-air", "overwrite"] }, mode: { type: "string", enum: ["solid", "hollow", "outline"] } } as const;
const TOOLS = [
  {
    type: "function",
    function: {
      name: "plan",
      description: "Dry-run (TIDAK mengubah grid): planId + stats.perOp + warnings.",
      parameters: {
        type: "object",
        properties: {
          buildId: { type: "string" },
          baseRev: { type: "number" },
          anchors: { type: "object" },
          palette: { type: "object" },
          guards: { type: "array" },
          ops: {
            type: "array",
            items: {
              oneOf: [
                { type: "object", properties: { type: { const: "place" }, at: vec3, ...opBase }, required: ["type", "at"] },
                { type: "object", properties: { type: { const: "box" }, ...boxFields, ...opBase }, required: ["type", "from", "to"] },
                { type: "object", properties: { type: { const: "walls" }, ...boxFields, ...opBase }, required: ["type", "from", "to"] },
                { type: "object", properties: { type: { const: "remove" }, ...boxFields }, required: ["type", "from", "to"] },
                { type: "object", properties: { type: { const: "replace" }, ...boxFields, match: { type: "object" }, ...opBase }, required: ["type", "from", "to", "match"] },
                { type: "object", properties: { type: { const: "cylinder" }, base: vec3, radius: { type: "number" }, height: { type: "number" }, ...opBase }, required: ["type", "base", "radius", "height"] },
              ],
            },
          },
        },
        required: ["buildId", "baseRev", "ops"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "apply",
      description: "Terapkan plan (SATU-SATUNYA yang mengubah grid). idempotencyKey min 8 char.",
      parameters: { type: "object", properties: { planId: { type: "string", pattern: "^[0-9a-f]{64}$" }, idempotencyKey: { type: "string", minLength: 8 } }, required: ["planId", "idempotencyKey"] },
    },
  },
  {
    type: "function",
    function: {
      name: "verify",
      description: "Verifikasi struktur. checks: constraints/diff_whitelist/wall_continuous/door_reachable/no_floating/no_gravity_floating/symmetry. allowedRegion = whitelist; checkRegion = kotak BANGUNAN (wall/door); openings = celah disengaja [{coord,height}]. constraints ditulis ORCHESTRATOR — jangan kirim constraints/symmetry di sini (akan ditolak). Hasil pass/fail/warning/inconclusive/deferred.",
      parameters: {
        type: "object",
        properties: {
          checks: { type: "array", items: { type: "string" } },
          allowedRegion: boxSchema,
          checkRegion: boxSchema,
          openings: { type: "array", items: { type: "object", properties: { coord: vec3, height: { type: "number" } }, required: ["coord"] } },
          strict: { type: "boolean" },
        },
        required: ["checks"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "grid_slice",
      description: "Peta teks lapisan y + legend — lihat grid.",
      parameters: { type: "object", properties: { y: { type: "number" } }, required: ["y"] },
    },
  },
];

// kompaksi history: simpan system+task + 12 pesan terakhir penuh; hasil tool
// yang LEBIH TUA di-truncate ke 150 char (role/tool_call_id dipertahankan)
// → input per request tetap kecil, menghindari throttle payload besar gateway.
function compactMessages(messages: any[]): any[] {
  if (messages.length <= 14) return messages;
  const out: any[] = messages.slice(0, 2);
  const keep = messages.slice(-12);
  for (const m of messages.slice(2, -12)) {
    if (m.role === "tool") out.push({ ...m, content: String(m.content).slice(0, 150) + "…" });
    else out.push(m);
  }
  out.push(...keep);
  return out;
}

async function modelCall(messages: unknown[], tools: unknown[]): Promise<any> {
  let lastErr: Error | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 600000); // gateway free tier bisa lambat (37s–5m) — tunggu, jangan abort
      const res = await fetch(`${BASE}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(KEY ? { authorization: `Bearer ${KEY}` } : {}) },
        body: JSON.stringify({ model: MODEL, messages, tools, temperature: 0.2, stream: false, max_tokens: 4000 }),
        signal: ac.signal,
      });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`model ${res.status}: ${(await res.text()).slice(0, 200)}`);
      return res.json();
    } catch (e) {
      lastErr = e as Error;
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    }
  }
  throw lastErr ?? new Error("model call gagal");
}

async function runOnce(t: { task: string; constraints: unknown; checkRegion: unknown }, idx: number): Promise<any> {
  const dataDir = mkdtempSync(join(tmpdir(), "llm-batch-run-"));
  const session = createSession({ dataDir, registry: (await loadRegistryFromBundle(REAL)) as BlockRegistry });
  const srv = startServer({ session, token: "llm-batch", port: 0 });
  await new Promise<void>((r) => srv.on("listening", () => r()));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const transcript: string[] = [];
  const errors: string[] = [];
  const api = async (m: string, p: string, b?: unknown): Promise<any> => {
    const init: RequestInit = { method: m, headers: { "content-type": "application/json", "x-build-token": "llm-batch" } };
    if (b) init.body = JSON.stringify(b);
    const res = await fetch(base + p, init);
    return res.json();
  };

  const VERIFY_CFG = {
    checks: ["constraints", "diff_whitelist", "wall_continuous", "door_reachable", "no_floating", "symmetry"],
    allowedRegion: (t as any).allowedRegion ?? { from: { x: 0, y: 60, z: 0 }, to: { x: 8, y: 85, z: 8 } },
    checkRegion: t.checkRegion,
    constraints: t.constraints,
    symmetry: {
      x: (t.constraints as any).symmetry === "x" || (t.constraints as any).symmetry === "both",
      z: (t.constraints as any).symmetry === "z" || (t.constraints as any).symmetry === "both",
    },
    // openings = deklarasi model sendiri (celah disengaja), fallback turunan orchestrator dari kalimat user
    openings: (t as any).openings ?? [],
  };
  let modelOpenings: any[] = [];
  let modelCheckRegion: any = null;
  const acceptance = async (): Promise<{ ok: boolean; checks: Array<{ name: string; result: string }> }> => {
    const cfg = {
      ...VERIFY_CFG,
      openings: modelOpenings.length ? modelOpenings : VERIFY_CFG.openings,
      // kotak bangunan dideklarasikan AGENT (posisi dinding/menara pilihan model);
      // orchestrator tetap tegakkan constraints user (extent grid, bukan box deklarasi)
      checkRegion: modelCheckRegion ?? VERIFY_CFG.checkRegion,
    };
    const v = await api("POST", "/verify", cfg);
    if (v.checks) for (const c of v.checks as Array<{ name: string; result: string }>) if (c.result === "fail" || c.result === "deferred") errors.push(`acc:${c.name}`);
    return { ok: v.ok, checks: v.checks };
  };

  const site = (t as any).site ?? { x0: 1, x1: 5, z0: 1, z1: 5 };
  const al = (t as any).allowedRegion ?? { from: { x: 0, y: 60, z: 0 }, to: { x: 8, y: 85, z: 8 } };
  const messages: any[] = [{ role: "system", content: SYSTEM }, { role: "user", content: `${t.task}\n\n(Site: ground y=64; bangunan di dalam kotak x ${site.x0}..${site.x1}, z ${site.z0}..${site.z1}, berdiri di lantai y=64; area diizinkan x ${al.from.x}..${al.to.x}, z ${al.from.z}..${al.to.z}; semua blok di dalam area)` }];
  transcript.push(`TASK: ${t.task}`);
  let turns = 0;
  let verdict = "FAIL";
  let tokens = 0;

  try {
    for (; turns < MAX_TURNS; turns++) {
      const resp = await modelCall(compactMessages(messages), TOOLS);
      tokens += resp.usage?.total_tokens ?? 0;
      const msg = resp.choices[0]!.message;
      transcript.push(`\n--- turn ${turns + 1} ---`);
      transcript.push(JSON.stringify(msg).slice(0, 1500));
      if (msg.tool_calls?.length) {
        messages.push(msg);
        for (const tc of msg.tool_calls) {
          const fn = tc.function.name;
          let args: unknown;
          try {
            args = JSON.parse(tc.function.arguments ?? "{}");
          } catch {
            // argumen malformed → kembalikan error ke model agar bisa memperbaiki sendiri
            const bad = String(tc.function.arguments ?? "").slice(0, 120);
            errors.push(`tool:bad-json-args`);
            transcript.push(`  → ${fn} (argumen bukan JSON valid: ${bad}…)`);
            transcript.push(`  ← {"ok":false,"error":{"kind":"invalid-tool-args","fix":"tulis ulang argumen sebagai JSON valid (kemungkinan terpotong)"}}`);
            messages.push({ role: "tool", tool_call_id: tc.id, content: JSON.stringify({ ok: false, error: { kind: "invalid-tool-args", fix: "tulis ulang argumen sebagai JSON valid (kemungkinan terpotong)" } }) });
            continue;
          }
          let result: unknown;
          if (fn === "plan") result = await api("POST", "/plan", args);
          else if (fn === "apply") result = await api("POST", "/apply", args);
          else if (fn === "verify") {
            result = await api("POST", "/verify", args);
            if ((args as any).openings?.length) modelOpenings = (args as any).openings;
            if ((args as any).checkRegion) modelCheckRegion = (args as any).checkRegion;
          } else if (fn === "grid_slice") result = await api("GET", `/grid/slice?y=${(args as any).y}`);
          else result = { error: `tool tak dikenal: ${fn}` };
          // kumpulkan jenis error
          if (result && typeof result === "object") {
            const r = result as any;
            if (r.ok === false && r.errors) for (const e of r.errors) errors.push(`plan:${e.kind}`);
            if (r.ok === false && r.error) errors.push(`tool:${r.error.kind}`);
            if (r.checks) for (const c of r.checks as Array<{ name: string; result: string }>) if (c.result === "fail" || c.result === "deferred") errors.push(`verify:${c.name}`);
          }
          transcript.push(`  → ${fn} ${fn === "verify" ? JSON.stringify(args).slice(0, 2000) : JSON.stringify(args).slice(0, 200)}`);
          transcript.push(`  ← ${JSON.stringify(result).slice(0, 800)}`);
          messages.push({ role: "tool", tool_call_id: tc.id, content: JSON.stringify(result) });
        }
        // acceptance (ground truth dari orchestrator config) setelah tiap turn
        const acc = await acceptance();
        transcript.push(`  [acceptance] ok=${acc.ok} ${acc.checks.map((c) => `${c.name}:${c.result}${c.result === "fail" || c.result === "deferred" ? `(${(c as any).detail ?? ""}`.slice(0, 90) + ")" : ""}`).join(" ")}`);
        if (acc.ok) {
          verdict = "PASS";
          break;
        }
      } else {
        // model selesai tanpa tool call — menyerah/menjawab
        transcript.push(`  [model] finish_reason=${resp.choices[0]!.finish_reason} tanpa tool call`);
        verdict = "MODEL_STOP";
        break;
      }
    }
    if (verdict === "FAIL" && turns >= MAX_TURNS) verdict = "TURN_LIMIT";
    return { idx, verdict, turns, errors, tokens, task: t.task, transcript };
  } finally {
    srv.close();
  }
}

it("llm batch (menara)", { timeout: 3600000 }, async () => {
  const OUT = OUT_SUB ? join(OUT_DIR, OUT_SUB) : OUT_DIR;
  mkdirSync(OUT, { recursive: true });
  if (!existsSync(TASK_FILE)) throw new Error(`task file tidak ada: ${TASK_FILE}`);
  const tasks = readFileSync(TASK_FILE, "utf8").split("\n").filter((l) => l.trim().length > 0 && !l.trim().startsWith("#")).map((l) => JSON.parse(l));
  const results: any[] = [];
  let infraDown = 0;
  for (let i = 0; i < tasks.length; i++) {
    let r: any;
    try {
      r = await runOnce(tasks[i]!, i + 1);
    } catch (e) {
      r = { idx: i + 1, verdict: "MODEL_ERROR", turns: 0, errors: [(e as Error).message.slice(0, 200)], tokens: 0, task: (tasks[i] as any).task, transcript: [`ERROR: ${(e as Error).message}`] };
    }
    if (r.verdict === "MODEL_ERROR") {
      infraDown++;
      if (infraDown >= 3) {
        console.log(`INFRA DOWN: ${infraDown} run MODEL_ERROR berturut — batch dihentikan; coba lagi nanti`);
        results.push(r);
        break;
      }
    } else infraDown = 0;
    writeFileSync(join(OUT, `run-${String(i + 1).padStart(2, "0")}.jsonl`), r.transcript.join("\n"));
    results.push(r);
    console.log(`run ${String(i + 1).padStart(2, "0")} | ${r.verdict.padEnd(10)} | turns=${r.turns} | tokens=${r.tokens} | errors=${r.errors.slice(0, 6).join(",") || "-"}`);
  }
  // histogram otomatis (jenis unik per run — bukan hitungan per turn)
  const hist: Record<string, number> = {};
  for (const r of results) for (const e of new Set<string>(r.errors)) hist[e] = (hist[e] ?? 0) + 1;
  const summary = {
    model: MODEL,
    runs: results.length,
    pass: results.filter((r) => r.verdict === "PASS").length,
    turnLimit: results.filter((r) => r.verdict === "TURN_LIMIT").length,
    modelStop: results.filter((r) => r.verdict === "MODEL_STOP").length,
    modelError: results.filter((r) => r.verdict === "MODEL_ERROR").length,
    avgTurns: (results.reduce((a, r) => a + r.turns, 0) / results.length).toFixed(1),
    maxTurns: Math.max(...results.map((r) => r.turns)),
    totalTokens: results.reduce((a, r) => a + r.tokens, 0),
    errorHistogram: hist,
    perRun: results.map((r) => ({ run: r.idx, verdict: r.verdict, turns: r.turns, tokens: r.tokens, errors: [...new Set(r.errors)] })),
  };
  writeFileSync(join(OUT, "summary.json"), JSON.stringify(summary, null, 2));
  console.log("\n=== RINGKASAN ===");
  console.log(JSON.stringify(summary, null, 2));
  // laporan data — sukses batch = data terkumpul, bukan semua run pass
  expect(results.length).toBeGreaterThan(0);
});
