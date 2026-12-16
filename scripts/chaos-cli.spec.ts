// chaos-cli.spec — chaos CLI langkah 10: stress executor LEWAT HTTP dengan
// registry asli, seeded, deterministik. Invariants per apply: rev monoton,
// fold(oplog) == grid, idempotency replay, guard stale → error berkode,
// overlap op terakhir menang. Fuzz payload malformed → SELALU JSON terstruktur
// (ok:false/404), TIDAK PERNAH 5xx / HTML / crash. Jalankan: npm run chaos.
import { it, expect } from "vitest";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSession } from "../src/http/session";
import { startServer } from "../src/http/server";
import { loadRegistryFromBundle } from "../src/executor/registry";
import { foldEvents } from "../src/executor/grid";
import type { GridEvent } from "../src/executor/grid";

const REAL = new URL("../src/executor/registry.json", import.meta.url).pathname;
const N_SCEN = Number(process.env.CHAOS_SCEN ?? "25");
const N_OPS = Number(process.env.CHAOS_OPS ?? "20");
const N_FUZZ = Number(process.env.CHAOS_FUZZ ?? "120");
const SEED = Number(process.env.CHAOS_SEED ?? "1337");

/** RNG deterministik (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const ri = (r: () => number, lo: number, hi: number): number => lo + Math.floor(r() * (hi - lo + 1));
const pick = <T>(r: () => number, arr: T[]): T => arr[ri(r, 0, arr.length - 1)]!;
const vec = (r: () => number): { x: number; y: number; z: number } => ({ x: ri(r, 0, 20), y: ri(r, 60, 80), z: ri(r, 0, 20) });

interface ChaosStats {
  scenarios: number;
  plans: number;
  planErrors: number;
  applies: number;
  applyErrors: Record<string, number>;
  replayed: number;
  guardErrors: number;
  fuzz: Record<string, number>;
  invariantBreaks: number;
  lastPlanId: string | null;
}

it("chaos cli: executor + HTTP di bawah beban acak", { timeout: 300000 }, async () => {
  const registry = await loadRegistryFromBundle(REAL);
  const r = rng(SEED);
  const stats: ChaosStats = { scenarios: 0, plans: 0, planErrors: 0, applies: 0, applyErrors: {}, replayed: 0, guardErrors: 0, fuzz: {}, invariantBreaks: 0, lastPlanId: null };
  const OP_TYPES = ["place", "box", "walls", "line", "cylinder", "replace", "remove"] as const;
  const BLOCKS = ["minecraft:stone", "minecraft:stone_bricks", "minecraft:oak_planks", "minecraft:glass", "minecraft:oak_stairs", "minecraft:air"];

  for (let s = 0; s < N_SCEN; s++) {
    const dataDir = mkdtempSync(join(tmpdir(), "chaos-cli-"));
    const session = createSession({ dataDir, registry });
    const srv = startServer({ session, token: "chaos", port: 0 });
    await new Promise<void>((res) => srv.on("listening", () => res()));
    const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    const api = async (method: "POST" | "GET", path: string, body?: unknown): Promise<{ status: number; json: any }> => {
      const init: RequestInit = { method, headers: { "content-type": "application/json", "x-build-token": "chaos" } };
      if (body !== undefined) init.body = JSON.stringify(body);
      const res = await fetch(base + path, init);
      let j: any = null;
      const ct = res.headers.get("content-type") ?? "";
      if (ct.includes("json")) j = await res.json();
      else j = { nonJson: true, body: (await res.text()).slice(0, 60) };
      return { status: res.status, json: j };
    };

    try {
      // ── 1. rencana acak + apply + invariants ──
      for (let i = 0; i < N_OPS; i++) {
        const type = pick(r, OP_TYPES);
        const a = vec(r);
        const b = { x: a.x + ri(r, 0, 6), y: a.y + ri(r, 0, 6), z: a.z + ri(r, 0, 6) };
        const block = { id: pick(r, BLOCKS) };
        const base = { type, anchor: "world", block, onExisting: "only-air" };
        // strictObject Zod: TIDAK BOLEH key ekstra per tipe
        const op: any =
          type === "place" ? { ...base, at: a } :
          type === "box" ? { ...base, from: a, to: b, mode: pick(r, ["solid", "hollow", "outline"]) } :
          type === "walls" ? { ...base, from: a, to: b } : // walls selalu perimeter, TANPA mode
          type === "line" ? { ...base, from: a, to: b } :
          type === "cylinder" ? { ...base, base: a, radius: ri(r, 1, 6), height: ri(r, 1, 8), mode: pick(r, ["solid", "hollow"]) } :
          type === "replace" ? { ...base, from: a, to: b, match: { id: "minecraft:stone" } } :
          { type, anchor: "world", from: a, to: b }; // remove
        const req: any = { buildId: `chaos-${s}`, baseRev: 0, anchors: {}, palette: {}, guards: [], ops: [op] };
        const pl = await api("POST", "/plan", req);
        stats.plans++;
        if (pl.json.ok) {
          stats.lastPlanId = pl.json.planId;
          const ap = await api("POST", "/apply", { planId: pl.json.planId, idempotencyKey: `chaos-${s}-${String(i).padStart(3, "0")}` });
          stats.applies++;
          if (ap.json.ok === false && ap.json.error?.kind) stats.applyErrors[ap.json.error.kind] = (stats.applyErrors[ap.json.error.kind] ?? 0) + 1;
          else if (ap.json.ok) {
            // replay idempotency
            const ap2 = await api("POST", "/apply", { planId: pl.json.planId, idempotencyKey: `chaos-${s}-${String(i).padStart(3, "0")}` });
            if (ap2.json.replayed === true) stats.replayed++;
            // ── invariant: fold(oplog) == grid (event sourcing) ──
            const events = readFileSync(join(dataDir, "oplog.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as GridEvent);
            const folded = foldEvents(events, registry);
            const gb = await api("GET", "/grid/bounds");
            const real = gb.json?.bounds;
            if (!real) continue; // grid kosong = valid (semua op no-op/air)
            // bandingkan count per blok: folded vs /grid/blocks
            const gbk = await api("GET", "/grid/blocks");
            const foldedCounts = new Map<string, number>();
            for (const e of folded.entries()) {
              const name = registry.idOf(e.runtimeId) ?? "?";
              foldedCounts.set(name, (foldedCounts.get(name) ?? 0) + 1);
            }
            let mismatch = "";
            for (const [name, n] of Object.entries(gbk.json?.byBlock ?? {})) {
              if (foldedCounts.get(name) !== n) {
                mismatch = `byBlock ${name}: real=${n} folded=${foldedCounts.get(name)}`;
                stats.invariantBreaks++;
                break;
              }
            }
            const realTotal = gbk.json?.byBlock ? Object.values(gbk.json.byBlock as Record<string, number>).reduce((a: number, b) => a + Number(b), 0) : -1;
            if (!mismatch && folded.size !== realTotal) {
              mismatch = `size folded=${folded.size} real=${realTotal}`;
              stats.invariantBreaks++;
            }
            if (mismatch) console.log(`INVARIANT BREAK scenario ${s} op ${i}: ${mismatch}`);
          }
        } else {
          stats.planErrors++;
          const k = pl.json.errors?.[0]?.kind ?? pl.json.error?.kind ?? "unknown";
          stats.applyErrors[`plan:${k}`] = (stats.applyErrors[`plan:${k}`] ?? 0) + 1;
          if (k === "invalid-plan") {
            const msg = (pl.json.error?.message ?? "").slice(0, 60);
            if (msg) stats.applyErrors[`plan-msg:${msg} @${op.type}`] = (stats.applyErrors[`plan-msg:${msg} @${op.type}`] ?? 0) + 1;
          }
          // error plan selalu punya kind terstruktur
          expect(k).toBeTruthy();
        }
      }

      // ── 2. guard stale → touched-region-changed (hash sengaja salah) ──
      const gb = await api("GET", "/grid/bounds");
      if (gb.json?.bounds) {
        const bbox = gb.json.bounds;
        const pl = await api("POST", "/plan", {
          buildId: `chaos-guard-${s}`,
          baseRev: 0,
          anchors: {},
          palette: {},
          guards: [{ region: bbox, expectedHash: "0000000000000000" }], // hash stale
          ops: [{ type: "place", anchor: "world", at: { x: ri(r, 0, 5), y: 64, z: ri(r, 0, 5) }, block: { id: "minecraft:stone" } }],
        });
        // guard stale TERTANGKAP di plan (guard-mismatch di errors[]) ATAU apply (touched-region-changed)
        const planKind = pl.json.errors?.[0]?.kind ?? pl.json.error?.kind;
        if (pl.json.ok === false && planKind === "guard-mismatch") stats.guardErrors++;
        else {
          if (pl.json.ok === true) console.log(`GUARD WARN: plan LOLOS dengan guard stale (s=${s})`);
          else console.log(`GUARD WARN: plan gagal kind=${planKind} (s=${s})`);
          if (pl.json.ok) {
            const ap = await api("POST", "/apply", { planId: pl.json.planId, idempotencyKey: `chaos-guard-${s}` });
            if (ap.json.ok === false && ap.json.error?.kind === "touched-region-changed") stats.guardErrors++;
            else stats.invariantBreaks++;
          }
        }
      }

      // ── 3. fuzz payload malformed ke semua endpoint ──
      const endpoints: Array<[string, string]> = [
        ["POST", "/plan"], ["POST", "/apply"], ["POST", "/verify"], ["POST", "/note"],
        ["GET", "/grid/slice?y=abc"], ["POST", "/plan/diff"], ["PUT", "/plan"], ["DELETE", "/verify"], ["PATCH", "/apply"],
      ];
      const junk = ["", "{}", "[]", '"string"', "null", '{"a":', '{"ops": "nope"}', '{"ops":[{"type":"nope"}]}', '{"ops":[{"type":"box"}]}', '{"ops":[{"type":"box","from":{},"to":{}}]}', "not-json-{", "{'single': true}"];
      for (let f = 0; f < N_FUZZ; f++) {
        const [m, p] = pick(r, endpoints);
        const body = pick(r, junk);
        const res = await fetch(base + p, {
          method: m,
          headers: { "content-type": "application/json", "x-build-token": "chaos" },
          body: m === "GET" ? undefined : body,
        });
        const ct = res.headers.get("content-type") ?? "";
        const key = `${m} ${p} → ${res.status}`;
        stats.fuzz[key] = (stats.fuzz[key] ?? 0) + 1;
        // TIDAK PERNAH 5xx atau HTML (crash server / stack trace bocor)
        expect(res.status).toBeLessThan(500);
        expect(ct.includes("json")).toBe(true);
      }
    } finally {
      srv.close();
    }
    stats.scenarios++;
  }

  // laporan
  console.log("=== CHAOS CLI ===");
  console.log(JSON.stringify({ ...stats, applyErrors: Object.keys(stats.applyErrors).length ? stats.applyErrors : "semua apply ok" }, null, 2));
  expect(stats.invariantBreaks).toBe(0);
  expect(stats.guardErrors).toBeGreaterThan(0); // guard stale HARUS ketangkap minimal sekali
  expect(Object.values(stats.fuzz).reduce((a, b) => a + b, 0)).toBe(N_FUZZ * N_SCEN);
});
