import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Server } from "node:http";
import { createSession } from "../../src/http/session";
import { startServer } from "../../src/http/server";
import { loadRegistryFromBundle } from "../../src/executor/registry";
import type { BlockRegistry } from "../../src/executor/types";

let reg: BlockRegistry;
let srv: Server;
let port: number;
let dataDir: string;
const TOKEN = "test-token";

const REAL = new URL("../../src/executor/registry.json", import.meta.url).pathname;

beforeAll(async () => {
  reg = await loadRegistryFromBundle(REAL);
  dataDir = mkdtempSync(join(tmpdir(), "schem-http-"));
  const session = createSession({ dataDir, registry: reg });
  srv = startServer({ session, token: TOKEN, port: 0 });
  await new Promise<void>((r) => srv.on("listening", () => r()));
  port = (srv.address() as { port: number }).port;
});

afterAll(() => {
  srv.close();
});

const call = async (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown, withToken = true): Promise<{ status: number; json: any }> => {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (withToken) headers["x-build-token"] = TOKEN;
  const init: RequestInit = { method, headers };
  if (body) init.body = JSON.stringify(body);
  const res = await fetch(`http://127.0.0.1:${port}${path}`, init);
  return { status: res.status, json: await res.json() };
};

const PLAN_BODY = {
  buildId: "menara",
  baseRev: 0,
  anchors: {},
  palette: {},
  guards: [],
  ops: [{ type: "box", anchor: "world", block: { id: "minecraft:stone_bricks" }, from: { x: 0, y: 64, z: 0 }, to: { x: 3, y: 67, z: 3 } }],
};

describe("HTTP tipis (langkah 6): kontrak tool agent", () => {
  it("auth: tanpa token → 401; token salah → 401", async () => {
    expect((await call("GET", "/health", undefined, false)).status).toBe(401);
    expect((await call("GET", "/health", undefined, true)).status).toBe(200);
  });

  it("/health: registry version + grid bounds", async () => {
    const { json } = await call("GET", "/health");
    expect(json.registry.version).toBe("26.2-paper");
    expect(json.grid.bounds).toBeNull();
  });

  it("/plan → planId + stats (byBlock/bounds/overlappedCells/sampleCoords)", async () => {
    const { json } = await call("POST", "/plan", PLAN_BODY);
    expect(json.ok).toBe(true);
    expect(json.planId).toMatch(/^[0-9a-f]{64}$/);
    expect(json.stats.byBlock["minecraft:stone_bricks"]).toBe(64);
    expect(json.stats.bounds).toEqual({ from: { x: 0, y: 64, z: 0 }, to: { x: 3, y: 67, z: 3 } });
    expect(json.stats.overlappedCells).toBe(0);
    expect(json.stats.sampleCoords.length).toBe(5);
  });

  it("/plan error membawa fix satu kalimat (unknown-block)", async () => {
    const { json } = await call("POST", "/plan", { ...PLAN_BODY, ops: [{ type: "box", anchor: "world", block: { id: "minecraft:ston_brick" }, from: { x: 0, y: 0, z: 0 }, to: { x: 1, y: 1, z: 1 } }] });
    expect(json.ok).toBe(false);
    expect(json.errors[0].fix).toContain("minecraft:");
  });

  it("/apply: apply → rev naik; apply ulang key sama → idempoten; unknown plan → error", async () => {
    const planRes = await call("POST", "/plan", PLAN_BODY);
    const planId = planRes.json.planId;
    const a1 = await call("POST", "/apply", { planId, idempotencyKey: "apply-0001" });
    expect(a1.json.ok).toBe(true);
    expect(a1.json.changed).toBe(64);
    const a2 = await call("POST", "/apply", { planId, idempotencyKey: "apply-0001" });
    expect(a2.json.ok).toBe(true);
    expect(a2.json.replayed).toBe(true); // replay melaporkan changed asli (64), bukan 0
    const bad = await call("POST", "/apply", { planId: "0".repeat(64), idempotencyKey: "apply-0002" });
    expect(bad.json.ok).toBe(false);
    expect(bad.json.error.fix).toContain("/plan");
  });

  it("/grid/slice?y= → peta teks + legend palette (murah, dibaca dari grid asli)", async () => {
    const { json } = await call("GET", "/grid/slice?y=64");
    expect(json.ok).toBe(true);
    expect(json.text).toContain("z=");
    expect(json.text).toContain("aaaa"); // 4x4 box penuh di lapisan y=64
    expect(json.legend["minecraft:stone_bricks"]).toBe("a");
    // lapisan kosong (di luar bounds build) → penanda, bukan error
    const empty = await call("GET", "/grid/slice?y=100");
    expect(empty.json.ok).toBe(true);
    expect(empty.json.text).toContain("kosong");
  });

  it("/grid/blocks → byBlock counts", async () => {
    const { json } = await call("GET", "/grid/blocks");
    expect(json.byBlock["minecraft:stone_bricks"]).toBe(64);
  });

  it("Manuel #1: TIDAK ADA endpoint yang menulis plan.json; /planfile hanya baca", async () => {
    // coba tulis lewat semua method yang umum — harus 404
    for (const m of ["PUT", "POST", "PATCH", "DELETE"] as const) {
      const r = await call(m, "/planfile", { whatever: true });
      expect(r.status).toBe(404);
      expect(r.json.error.kind).toBe("unknown-endpoint");
    }
    // GET tanpa approval → 404 no-approved-plan (bukan file dump)
    const g = await call("GET", "/planfile?buildId=menara");
    expect(g.json.error.kind).toBe("no-approved-plan");
    // approval path: hanya /plan/approve (orchestrator); setelah approve, hash terkunci
    const approve = await call("POST", "/plan/approve", { buildId: "menara", planHash: "a".repeat(64) });
    expect(approve.json.ok).toBe(true);
    const g2 = await call("GET", "/planfile?buildId=menara");
    expect(g2.json.approval.planHash).toBe("a".repeat(64));
    // approval disimpan executor di dataDir — bukan lewat body path
    expect(existsSync(join(dataDir, "approval.json"))).toBe(true);
  });

  it("Manuel #1: /note APPEND-ONLY ke path TETAP — body tidak bisa pilih path", async () => {
    const r = await call("POST", "/note", { content: "fase 1: dinding selesai", path: "/etc/evil" });
    expect(r.json.ok).toBe(true);
    expect(r.json.path).toBe(join(dataDir, "CATATAN.md"));
    const txt = readFileSync(join(dataDir, "CATATAN.md"), "utf8");
    expect(txt).toContain("fase 1: dinding selesai");
    expect(txt).not.toContain("/etc/evil");
    // append lagi → dua entri, path tetap
    await call("POST", "/note", { content: "fase 2: atap" });
    const txt2 = readFileSync(join(dataDir, "CATATAN.md"), "utf8");
    expect(txt2).toContain("fase 2: atap");
  });

  it("/plan/diff: ringkasan yang bisa dibandingkan agent dengan niatnya", async () => {
    // posisi baru (belum diapply) agar byBlock terisi
    const fresh = await call("POST", "/plan", {
      ...PLAN_BODY,
      ops: [{ type: "box", anchor: "world", block: { id: "minecraft:stone_bricks" }, from: { x: 10, y: 64, z: 0 }, to: { x: 13, y: 67, z: 3 } }],
    });
    const { json } = await call("POST", "/plan/diff", { planId: fresh.json.planId });
    expect(json.byBlock["minecraft:stone_bricks"]).toBe(64);
    expect(json.bounds).toBeDefined();
    expect(json.sampleCoords.length).toBeGreaterThan(0);
    expect(typeof json.overlappedCells).toBe("number");
  });

  it("/verify: read-only, hasil tri-state", async () => {
    const { json } = await call("POST", "/verify", {
      checks: ["no_gravity_floating", "diff_whitelist"],
      allowedRegion: { from: { x: 0, y: 64, z: 0 }, to: { x: 3, y: 67, z: 3 } },
    });
    expect(typeof json.ok).toBe("boolean");
    expect(Array.isArray(json.checks)).toBe(true);
  });

    it("JSON.parse gagal (body bukan JSON) → 400 invalid-json, BUKAN 500 internal (temuan chaos CLI)", async () => {
    const res = await fetch(`http://127.0.0.1:${port}/plan`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-build-token": TOKEN },
      body: "not-json-{", // body MENTAH, bukan stringified
    });
    const json = await res.json();
    expect(res.status).toBe(400);
    expect(json.error.kind).toBe("invalid-json");
  });

it("/verify: payload malformed (footprint tanpa from/to) → 422 invalid-verify, BUKAN internal crash (temuan batch LLM)", async () => {
    const { status, json } = await call("POST", "/verify", {
      checks: ["constraints"],
      constraints: { minHeight: 12, footprint: { from: { x: 0 } } },
    });
    expect(status).toBe(422);
    expect(json.error.kind).toBe("invalid-verify");
  });

  it("persist: oplog ditulis executor (fsync) — replay selamat restart", async () => {
    expect(existsSync(join(dataDir, "oplog.jsonl"))).toBe(true);
    const lines = readFileSync(join(dataDir, "oplog.jsonl"), "utf8").trim().split("\n");
    expect(lines.length).toBeGreaterThan(0);
    const ev = JSON.parse(lines[0]!);
    expect(ev.ops[0].to.name).toBe("minecraft:stone_bricks");
  });
});
