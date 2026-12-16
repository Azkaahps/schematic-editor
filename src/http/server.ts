import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { BlockRegistry, PlanRequest } from "../executor/types";
import { PlanRequestSchema, ApplyRequestSchema, VerifyRequestSchema } from "../executor/types";
import { plan } from "../executor/plan";
import { apply } from "../executor/apply";
import { verifyPhase, type PhaseChecks } from "../executor/verify";
import { Session } from "./session";

/**
 * server — lapisan HTTP TIPIS di atas executor (SPEC §12, Manuel #4.1).
 * - Murni delegasi: validasi Zod (schema = tipe = kontrak agent) → executor.
 * - SEMUA tulis = proses executor (session): apply→oplog, approve→approval.json,
 *   note→CATATAN.md path TETAP. TIDAK ADA endpoint yang menulis plan.json.
 * - Error membawa petunjuk perbaikan SATU KALIMAT (Manuel langkah 6).
 * - Token lokal X-Build-Token (env BUILD_TOKEN) — bind 127.0.0.1.
 */

export interface ServerOptions {
  session: Session;
  token?: string;
}

const json = (res: ServerResponse, code: number, body: unknown): void => {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

const readBody = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });

/** petunjuk satu kalimat per error kind — dipakai di semua respons error. */
export const FIX_HINT: Record<string, string> = {
  "unknown-block": "pakai nama penuh minecraft:... atau paling dekat lewat suggest()",
  "out-of-bounds": "geser anchor/koordinat ke dalam batas dunia",
  "unknown-anchor": "deklarasikan anchor di anchors sebelum dipakai",
  "guard-mismatch": "cocokkan guard dengan keadaan grid saat ini (re-plan)",
  "outside-allowed-region": "persempit op ke allowedRegion fase",
  "limit-exceeded": "pecah op besar menjadi beberapa fase/plan kecil",
  "unknown-plan": "jalankan /plan ulang (cache hilang saat restart)",
  "plan-expired": "jalankan /plan ulang (TTL habis)",
  "touched-region-changed": "ada edit di luar region — jalankan /plan ulang",
  "idempotency-key-reuse": "pakai idempotencyKey baru per apply baru",
  "persist-failed": "cek disk/i/o dari proses executor",
  "invalid-json": "kirim JSON valid dengan content-type application/json",
  "unknown-endpoint": "cek daftar tool yang tersedia",
};

export function createHttpHandler(opts: ServerOptions): (req: IncomingMessage, res: ServerResponse) => void {
  const { session, token } = opts;

  return async (req, res) => {
    // auth tipis
    if (token && req.headers["x-build-token"] !== token) {
      json(res, 401, { ok: false, error: { kind: "unauthorized", message: "X-Build-Token salah", fix: "minta token ke orchestrator" } });
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const method = req.method ?? "GET";

    try {
      // ── GET /health ──
      if (method === "GET" && path === "/health") {
        json(res, 200, {
          ok: true,
          registry: { version: session.registry.version, sourceHash: session.registry.sourceHash },
          grid: { bounds: session.grid.bounds, rev: session.grid.rev, size: session.grid.size },
        });
        return;
      }

      // ── POST /plan (dry-run, PURE) ──
      if (method === "POST" && path === "/plan") {
        const parsed = PlanRequestSchema.safeParse(JSON.parse(await readBody(req)));
        if (!parsed.success) {
          const i = parsed.error.issues[0]!;
          json(res, 422, { ok: false, error: { kind: "invalid-plan", message: `${i.path.length ? i.path.join(".") : "body"}: ${i.message}`, fix: "perbaiki payload sesuai schema (Zod)" } });
          return;
        }
        const req2 = parsed.data as PlanRequest;
        const r = plan(req2, session.grid, session.registry);
        if (r.ok) {
          session.planCache.set(r.planId, r);
          json(res, 200, {
            ok: true,
            planId: r.planId,
            stats: { ...r.stats, sampleCoords: r.stats.sampleCoords ?? [], perOp: r.stats.perOp ?? [] },
            warnings: r.warnings,
            tips: r.stats.overlappedCells > 0 ? ["ada overlap antar-op: cek ulang hitungan (op terakhir menang)"] : [],
          });
        } else {
          json(res, 200, { ok: false, errors: r.errors.map((e) => ({ ...e, fix: FIX_HINT[e.kind] ?? "lihat SPEC" })) });
        }
        return;
      }

      // ── POST /apply (mutasi — satu-satunya jalur tulis grid via HTTP) ──
      if (method === "POST" && path === "/apply") {
        const parsed = ApplyRequestSchema.safeParse(JSON.parse(await readBody(req)));
        if (!parsed.success) {
          json(res, 422, { ok: false, error: { kind: "invalid-apply", message: parsed.error.issues[0]?.message, fix: "perbaiki payload (planId + idempotencyKey)" } });
          return;
        }
        const r = apply(parsed.data, session.grid, session.registry, { persist: (ev) => session.persist(ev) });
        if (r.ok) {
          json(res, 200, { ok: true, rev: r.newRev, replayed: r.replayed, changed: r.changed, planId: parsed.data.planId });
        } else {
          json(res, 200, { ok: false, error: { ...r.error, fix: FIX_HINT[r.error.kind] ?? "lihat SPEC" } });
        }
        return;
      }

      // ── GET /grid/bounds ──
      if (method === "GET" && path === "/grid/bounds") {
        json(res, 200, { ok: true, bounds: session.grid.bounds, rev: session.grid.rev, size: session.grid.size });
        return;
      }

      // ── GET /grid/blocks (byBlock counts) ──
      if (method === "GET" && path === "/grid/blocks") {
        const counts: Record<string, number> = {};
        for (const e of session.grid.entries()) {
          const n = session.registry.idOf(e.runtimeId);
          if (n) counts[n] = (counts[n] ?? 0) + 1;
        }
        json(res, 200, { ok: true, byBlock: counts });
        return;
      }

      // ── GET /grid/slice?y= (peta teks per lapisan + legend palette) ──
      if (method === "GET" && path === "/grid/slice") {
        const y = Number(url.searchParams.get("y"));
        if (!Number.isInteger(y)) {
          json(res, 422, { ok: false, error: { kind: "invalid-y", message: "parameter y wajib integer", fix: "kirim ?y=<level>" } });
          return;
        }
        const b = session.grid.bounds;
        if (!b || y < b.from.y || y > b.to.y) {
          json(res, 200, { ok: true, text: "(lapisan kosong)", legend: {}, y });
          return;
        }
        const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
        const legend: Record<string, string> = {};
        const rows: string[] = [];
        for (let z = b.from.z; z <= b.to.z; z++) {
          let row = "";
          for (let x = b.from.x; x <= b.to.x; x++) {
            const rt = session.grid.get({ x, y, z }) ?? 0;
            if (rt === 0) {
              row += "·";
            } else {
              const name = session.registry.idOf(rt) ?? "?";
              let ch = legend[name];
              if (!ch) {
                ch = chars[Object.keys(legend).length % chars.length]!;
                legend[name] = ch;
              }
              row += ch;
            }
          }
          rows.push(`z=${z} ${row}`);
        }
        json(res, 200, { ok: true, y, text: rows.join("\n"), legend });
        return;
      }

      // ── GET /planfile (BACA SAJA — tidak ada endpoint tulis) ──
      if (method === "GET" && path === "/planfile") {
        const buildId = url.searchParams.get("buildId");
        if (!buildId || !session.approvals.has(buildId)) {
          json(res, 404, { ok: false, error: { kind: "no-approved-plan", message: "belum ada plan disetujui untuk buildId ini", fix: "minta orchestrator menulis & mengunci plan.json" } });
          return;
        }
        json(res, 200, { ok: true, approval: session.approvals.get(buildId) });
        return;
      }

      // ── POST /plan/approve (orchestrator-only lock; file ditulis executor) ──
      if (method === "POST" && path === "/plan/approve") {
        const body = JSON.parse(await readBody(req)) as { buildId?: string; planHash?: string; expect?: Record<string, [number, number]>; constraints?: NonNullable<import("../executor/verify").PhaseChecks["constraints"]> };
        if (!body.buildId || !body.planHash) {
          json(res, 422, { ok: false, error: { kind: "invalid-approve", message: "butuh buildId + planHash", fix: "approve hanya dari orchestrator setelah persetujuan user" } });
          return;
        }
        session.approve({
          buildId: body.buildId,
          planHash: body.planHash,
          ...(body.expect ? { expect: body.expect } : {}),
          ...(body.constraints ? { constraints: body.constraints } : {}),
          ts: Date.now(),
        });
        json(res, 200, { ok: true, locked: body.planHash.slice(0, 12) });
        return;
      }

      // ── POST /verify (read-only) ──
      if (method === "POST" && path === "/verify") {
        let cfg: import("../executor/verify").PhaseChecks;
        try {
          cfg = VerifyRequestSchema.parse(JSON.parse(await readBody(req))) as unknown as import("../executor/verify").PhaseChecks;
        } catch (e) {
          json(res, 422, { ok: false, error: { kind: "invalid-verify", message: (e as Error).message.slice(0, 160), fix: "perbaiki payload verify sesuai schema (checks wajib; footprint butuh from/to)" } });
          return;
        }
        const r = verifyPhase(session.grid, session.registry, cfg);
        json(res, 200, { ok: r.ok, checks: r.checks });
        return;
      }

      // ── POST /note (APPEND-ONLY ke CATATAN.md, path TETAP) ──
      if (method === "POST" && path === "/note") {
        const body = JSON.parse(await readBody(req)) as { content?: string } | null;
        if (!body || typeof body !== "object" || !body.content || body.content.length > 4000) {
          json(res, 422, { ok: false, error: { kind: "invalid-note", message: "note butuh content (maks 4000)", fix: "kirim {content}" } });
          return;
        }
        session.appendNote(body.content); // path TETAP — body tidak bisa pilih path
        json(res, 200, { ok: true, path: session.notePath });
        return;
      }

      // ── POST /plan/diff (ringkasan yang bisa dibandingkan agent dgn niatnya) ──
      if (method === "POST" && path === "/plan/diff") {
        const body = JSON.parse(await readBody(req)) as { planId?: string } | null;
        if (!body || typeof body !== "object") {
          json(res, 400, { ok: false, error: { kind: "invalid-json", message: "body harus objek JSON {planId}", fix: FIX_HINT["invalid-json"] } });
          return;
        }
        const cached = body.planId ? session.planCache.get(body.planId) : undefined;
        if (!cached) {
          json(res, 404, { ok: false, error: { kind: "unknown-plan", message: "planId tidak dikenal", fix: FIX_HINT["unknown-plan"] } });
          return;
        }
        const stats = cached.stats;
        json(res, 200, { ok: true, byBlock: stats.byBlock, bounds: stats.bounds, overlappedCells: stats.overlappedCells, sampleCoords: stats.sampleCoords ?? [], expandedCells: stats.expandedCells, wouldChange: stats.wouldChange });
        return;
      }

      json(res, 404, { ok: false, error: { kind: "unknown-endpoint", message: `${method} ${path}`, fix: FIX_HINT["unknown-endpoint"] } });
    } catch (e) {
      // JSON.parse gagal = request malformed (400), BUKAN bug server (500)
      if (e instanceof SyntaxError) {
        json(res, 400, { ok: false, error: { kind: "invalid-json", message: (e as Error).message.slice(0, 120), fix: FIX_HINT["invalid-json"] } });
        return;
      }
      json(res, 500, { ok: false, error: { kind: "internal", message: (e as Error).message, fix: "laporkan ke orchestrator dengan transkrip request" } });
    }
  };
}

export function startServer(opts: ServerOptions & { port: number; host?: string }): ReturnType<typeof createServer> {
  const handler = createHttpHandler(opts);
  const srv = createServer(handler);
  srv.listen(opts.port, opts.host ?? "127.0.0.1");
  return srv;
}

export function loadRegistryForServer(): Promise<BlockRegistry> {
  return import("../executor/registry").then((m) => m.loadRegistryFromBundle(new URL("../executor/registry.json", import.meta.url).pathname));
}
