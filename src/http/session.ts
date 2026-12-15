import { appendFileSync, openSync, readFileSync, existsSync, mkdirSync, writeFileSync, closeSync } from "node:fs";
import type { BlockRegistry, PlanResult } from "../executor/types";
import { Grid, type GridEvent } from "../executor/grid";
import { hydrateIdempotency } from "../executor/apply";

/**
 * session — state HTTP (satu build per server).
 * PRINSIP (Manuel #4.1): SEMUA tulis ke builds/ dilakukan proses executor
 * (session ini). Agent HANYA membaca lewat HTTP; tidak ada endpoint yang
 * menulis plan.json — plan.json ditulis ORCHESTRATOR (proses sama), approval
 * hash dikunci di sini. /note hanya append ke CATANAT.md dengan path TETAP.
 */

export interface ApprovedPlan {
  buildId: string;
  planHash: string;
  expect?: Record<string, [number, number]>;
  constraints?: NonNullable<import("../executor/verify").PhaseChecks["constraints"]>;
  ts: number;
}

export interface SessionOptions {
  dataDir: string;
  registry: BlockRegistry;
}

export class Session {
  readonly grid = new Grid();
  readonly registry: BlockRegistry;
  readonly dataDir: string;
  readonly planCache = new Map<string, PlanResult & { ok: true }>();
  readonly approvals = new Map<string, ApprovedPlan>();
  readonly notePath: string;
  readonly oplogPath: string;

  constructor(opts: SessionOptions) {
    this.registry = opts.registry;
    this.dataDir = opts.dataDir;
    this.notePath = `${opts.dataDir}/CATATAN.md`;
    this.oplogPath = `${opts.dataDir}/oplog.jsonl`;
    mkdirSync(opts.dataDir, { recursive: true });
    // replay oplog (idempotensi selamat restart) + hydrate idempotency table
    if (existsSync(this.oplogPath)) {
      const events: GridEvent[] = readFileSync(this.oplogPath, "utf8")
        .split("\n")
        .filter((l) => l.trim().length > 0)
        .map((l) => JSON.parse(l) as GridEvent);
      hydrateIdempotency(events);
      // grid dibangun dari event (from/to = {name,props})
      for (const ev of events) {
        for (const op of ev.ops) {
          if (op.to) {
            const def = this.registry.get(op.to.name);
            if (def) this.grid.set({ x: op.x, y: op.y, z: op.z }, def.runtimeId);
          } else {
            this.grid.set({ x: op.x, y: op.y, z: op.z }, 0);
          }
        }
      }
    }
  }

  /** tulis oplog SINKRON (fsync) — dipanggil apply() SEBELUM mutasi (prepare→persist→commit). */
  persist(event: GridEvent): void {
    const fd = openSync(this.oplogPath, "a");
    try {
      appendFileSync(fd, JSON.stringify(event) + "\n");
      closeSync(fd);
    } catch (e) {
      closeSync(fd);
      throw e;
    }
  }

  /** /note: APPEND-ONLY ke path TETAP; tidak menerima path dari agent. */
  appendNote(content: string): void {
    const stamp = new Date().toISOString();
    appendFileSync(this.notePath, `\n--- ${stamp} ---\n${content}\n`);
  }

  /** Kunci plan.json: hash + constraint dipegang di sini (executor-owned file). */
  approve(p: ApprovedPlan): void {
    this.approvals.set(p.buildId, p);
    const file = `${this.dataDir}/approval.json`;
    writeFileSync(file, JSON.stringify([...this.approvals.values()], null, 2));
  }

  loadApprovals(): void {
    const file = `${this.dataDir}/approval.json`;
    if (existsSync(file)) {
      for (const a of JSON.parse(readFileSync(file, "utf8")) as ApprovedPlan[]) this.approvals.set(a.buildId, a);
    }
  }
}

export function createSession(opts: SessionOptions): Session {
  const s = new Session(opts);
  s.loadApprovals();
  return s;
}
