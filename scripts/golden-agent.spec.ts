// Golden build MENARA — 10 run, tiap run sesi FRESH + SATU kesalahan khas LLM.
// Tujuan (Manuel): ukur kualitas pesan error terstruktur — apakah kind+fix
// menuntun recovery, dan error mana yang bikin agent muter.
// Recovery policy: baca error.kind + error.fix → perbaiki plan → re-plan.
import { mkdtempSync, appendFileSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSession } from "../src/http/session.ts";
import { startServer } from "../src/http/server.ts";
import { loadRegistryFromBundle } from "../src/executor/registry.ts";

import { it, expect } from "vitest";
const TOKEN = "golden-token";
const REAL = new URL("../src/executor/registry.json", import.meta.url).pathname;

// ── request user + constraints (orchestrator menulis, agent tidak) ──
const USER_REQUEST = {
  minHeight: 12,
  maxHeight: 20,
  footprint: { from: { x: 0, y: 60, z: 0 }, to: { x: 8, y: 60, z: 8 } },
  floors: 4,
  symmetry: "x",
};

// ── plan menara yang BENAR (template dasar, dimutasi per run dengan 1 kesalahan) ──
function towerPlan(dz: number, ddir: string): object {
  // menara 5x5 (x 1..5, z 1..5), dinding perimeter 1..5, tinggi 64..79 (16)
  const y0 = 64;
  const y1 = 79;
  const ops: object[] = [
    { type: "box", anchor: "world", block: { id: "minecraft:stone_bricks" }, from: { x: 1, y: y0, z: 1 }, to: { x: 5, y: y0, z: 5 } }, // lantai dasar
    { type: "walls", anchor: "world", block: { id: "minecraft:stone_bricks" }, from: { x: 1, y: y0 + 1, z: 1 }, to: { x: 5, y: y1, z: 5 } }, // dinding
    { type: "box", anchor: "world", block: { id: "minecraft:stone_bricks" }, from: { x: 1, y: y1, z: 1 }, to: { x: 5, y: y1, z: 5 } }, // atap
    { type: "box", anchor: "world", block: { id: "minecraft:air" }, onExisting: "overwrite", from: { x: 1, y: 65, z: 3 }, to: { x: 1, y: 66, z: 3 } }, // ukir pintu: box AIR + overwrite (remove = snapshot pra-plan, tidak bisa untuk dinding plan sama)
    { type: "box", anchor: "world", block: { id: "minecraft:glass_pane" }, from: { x: 3, y: y0 + 6, z: 1 }, to: { x: 3, y: y0 + 8, z: 1 } }, // jendela kaca
  ];
  return { buildId: "menara", baseRev: 0, anchors: {}, palette: {}, guards: [], ops };
}

const OPENINGS = [{ coord: { x: 1, y: 65, z: 3 }, height: 2 }];

const VERIFY_CFG = {
  checks: ["constraints", "wall_continuous", "diff_whitelist", "no_floating", "door_reachable", "symmetry"],
  allowedRegion: { from: { x: 1, y: 64, z: 1 }, to: { x: 5, y: 79, z: 5 } },
  constraints: USER_REQUEST,
  symmetry: { x: true },
  openings: OPENINGS,
};

// ── variasi kesalahan khas LLM per run ──
const MISTAKES = [
  { name: "typo-blok", mutate: (p) => { p.ops[1].block = { id: "minecraft:ston_brick" }; } },
  { name: "lupa-pintu", mutate: (p) => { p.ops.splice(3, 1); } },  { name: "anchor-nyasar", mutate: (p) => { p.ops[0].anchor = "menara-pintu"; } },
  { name: "di-luar-region", mutate: (p) => { p.ops[2].to = { x: 12, y: 79, z: 5 }; } },
  { name: "terlalu-pendek", mutate: (p) => { p.ops[1].to = { x: 5, y: 71, z: 5 }; } },
  { name: "tidak-simetris", mutate: (p) => { p.ops.push({ type: "box", anchor: "world", block: { id: "minecraft:stone_bricks" }, from: { x: 2, y: 70, z: 4 }, to: { x: 3, y: 70, z: 4 } }); } },
  { name: "overlap-dinding", mutate: (p) => { p.ops[1].from = { x: 0, y: 65, z: 0 }; } },
  { name: "radius-raksasa", mutate: (p) => { p.ops = [{ type: "cylinder", anchor: "world", block: { id: "minecraft:stone_bricks" }, base: { x: 3, y: 64, z: 3 }, radius: 64, height: 256 }]; } },
  { name: "remove-salah", mutate: (p) => { p.ops.push({ type: "remove", anchor: "world", from: { x: 6, y: 64, z: 6 }, to: { x: 8, y: 64, z: 8 } }); } },
  { name: "palette-kosong", mutate: (p) => { p.palette = { $W: { id: "minecraft:stone_bricks" } }; p.ops[1].block = "$W"; } },
];

const api = async (base: string, method: string, path: string, body?: unknown): Promise<any> => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json", "x-build-token": TOKEN },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json() };
};

async function runOnce(runId: number, mistake: (typeof MISTAKES)[number], transcript: string[]): Promise<{ verdict: string; attempts: number; errors: string[]; note: string }> {
  const dataDir = mkdtempSync(join(tmpdir(), "golden-run-"));
  const session = createSession({ dataDir, registry: await loadRegistryFromBundle(REAL) });
  const srv = startServer({ session, token: TOKEN, port: 0 });
  await new Promise<void>((r) => srv.on("listening", () => r()));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const errors: string[] = [];
  let verdict = "FAIL";
  let attempts = 0;

  try {
    // draft plan + suntik 1 kesalahan khas
    const draft = towerPlan(0, "north") as { ops: any[]; palette?: Record<string, unknown> };
    mistake.mutate(draft);
    const fixable = { unknownBlock: false, height: false, region: false, door: false, anchor: false, wall: false };
    const maxAttempts = 6;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      attempts++;
      const planRes = await api(base, "POST", "/plan", draft);
      transcript.push(`RUN ${runId} att ${attempt + 1} plan → ${JSON.stringify(planRes.json).slice(0, 400)}`);
      if (planRes.json.ok) {
        const planId = planRes.json.planId;
        // verify dulu? urutan agent: plan → diff → apply → verify. Untuk harness: apply lalu verify.
        const applyRes = await api(base, "POST", "/apply", { planId, idempotencyKey: `golden-${runId}-${attempt}` });
        transcript.push(`RUN ${runId} att ${attempt + 1} apply → ${JSON.stringify(applyRes.json).slice(0, 300)}`);
        if (!applyRes.json.ok) {
          const k = applyRes.json.error.kind;
          errors.push(`apply:${k}`);
          if (k === "unknown-plan") { /* re-plan */ }
          else if (k === "touched-region-changed") { /* re-plan */ }
          else if (k === "guard-mismatch") { verdict = "FAIL"; break; }
          else { verdict = "FAIL"; break; }
        } else {
          const v = await api(base, "POST", "/verify", VERIFY_CFG);
          transcript.push(`RUN ${runId} att ${attempt + 1} verify → ${JSON.stringify(v.json).slice(0, 400)}`);
          const fails = v.json.checks.filter((c) => c.result === "fail");
          const inconclusive = v.json.checks.filter((c) => c.result === "inconclusive");
          if (inconclusive.length > 0) { verdict = "HALT(inconclusive)"; break; }
          if (fails.length === 0) { verdict = "PASS"; break; }
          for (const f of fails) errors.push(`verify:${f.name}`);
          // recovery berbasis error kind (seperti agent membaca fix)
          const kinds = fails.map((f) => f.name);
          if (kinds.includes("constraints") && !fixable.height) { fixable.height = true; draft.ops[1].to = { x: 5, y: 79, z: 5 }; draft.ops[2] = { ...draft.ops[2], to: { x: 5, y: 79, z: 5 } }; continue; }
          if (kinds.includes("wall_continuous") && !fixable.wall) { fixable.wall = true; draft.ops[1].to = { x: 5, y: 79, z: 5 }; continue; }
          if (kinds.includes("door_reachable") && !fixable.door) { fixable.door = true; draft.ops[3] = { type: "box", anchor: "world", block: { id: "minecraft:air" }, onExisting: "overwrite", from: { x: 1, y: 65, z: 3 }, to: { x: 1, y: 66, z: 3 } }; continue; }
          if (kinds.includes("diff_whitelist") && !fixable.region) {
            fixable.region = true;
            // (a) walls mulai di luar (0,0,0) → kembalikan ke 1
            if (draft.ops[1] && draft.ops[1].type === "walls" && draft.ops[1].from && draft.ops[1].from.x < 1) draft.ops[1].from = { x: 1, y: 65, z: 1 };
            // (b) box melebihi x/z 5 → perkecil
            for (const o of draft.ops) {
              if (o.type === "box" && o.to && o.to.x > 5) o.to = { x: 5, y: o.to.y, z: o.to.z };
              if (o.type === "box" && o.to && o.to.z > 5) o.to = { x: o.to.x, y: o.to.y, z: 5 };
              if (o.type === "box" && o.to && o.to.x < 1) o.from = { x: 1, y: o.from.y, z: o.from.z };
              if (o.type === "box" && o.to && o.to.z < 1) o.from = { x: o.from.x, y: o.from.y, z: 1 };
            }
            // (c) bersihkan sel nyasar yang SUDAH ter-apply di luar region (overwrite!)
            draft.ops.push({ type: "box", anchor: "world", block: { id: "minecraft:air" }, onExisting: "overwrite", from: { x: 6, y: 60, z: 0 }, to: { x: 12, y: 80, z: 8 } });
            draft.ops.push({ type: "box", anchor: "world", block: { id: "minecraft:air" }, onExisting: "overwrite", from: { x: 0, y: 60, z: 0 }, to: { x: 0, y: 80, z: 8 } });
            draft.ops.push({ type: "box", anchor: "world", block: { id: "minecraft:air" }, onExisting: "overwrite", from: { x: 1, y: 60, z: 0 }, to: { x: 8, y: 80, z: 0 } });
            continue;
          }
          if (kinds.includes("symmetry")) { /* soft — warning tidak gating tanpa strict; PASS bila tak ada hard */ }
          verdict = "FAIL"; break;
        }
      } else {
        const kinds = planRes.json.errors.map((e) => e.kind);
        for (const k of kinds) errors.push(`plan:${k}`);
        if (kinds.includes("unknown-block") && !fixable.unknownBlock) { fixable.unknownBlock = true; draft.ops[1].block = { id: "minecraft:stone_bricks" }; continue; }
        if (kinds.includes("unknown-anchor") && !fixable.anchor) { fixable.anchor = true; draft.ops[0].anchor = "world"; draft.ops.forEach((o) => { if (o.anchor === "menara-pintu") o.anchor = "world"; }); continue; }
        if (kinds.includes("limit-exceeded")) { verdict = "FAIL(limit)"; break; }
        verdict = "FAIL"; break;
      }
    }
    return { verdict, attempts, errors, note: mistake.name };
  } finally {
    srv.close();
  }
}

it("golden tower 10 run", { timeout: 900000 }, async () => {
  const summary: string[] = [];
  let passCount = 0;
  for (let i = 0; i < MISTAKES.length; i++) {
    const transcript: string[] = [];
    const r = await runOnce(i + 1, MISTAKES[i], transcript);
    if (r.verdict === "PASS") passCount++;
    const line = `run ${String(i + 1).padStart(2)} | ${r.note.padEnd(18)} | verdict=${r.verdict.padEnd(12)} | attempts=${r.attempts} | errors=${r.errors.join(",") || "-"}`;
    summary.push(line);
    console.log(line);
    writeFileSync(join("reports/golden-run-logs", `run-${i + 1}.jsonl`), transcript.join(String.fromCharCode(10)));
  }
  console.log("");
  console.log(`PASS: ${passCount}/10`);
  writeFileSync("reports/golden-menara.tsv", summary.join(String.fromCharCode(10)) + String.fromCharCode(10) + `PASS ${passCount}/10` + String.fromCharCode(10));
  expect(passCount).toBeGreaterThanOrEqual(8);
});
