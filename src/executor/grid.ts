import type { BlockRegistry, Box, ResolvedBlock, Vec3 } from "./types";

/**
 * grid — MAP terpaket + region hash inkremental per chunk 32³ (SPEC §7, §5).
 * Air (runtimeId 0) tidak disimpan. Hash: xxhash64.
 */

export const AIR_RUNTIME_ID = 0;
const CHUNK = 32;
const MASK64 = 0xffffffffffffffffn;
const P1 = 11400714785074694791n;
const P2 = 14029467366897019727n;
const P3 = 1609587929392839161n;
const P4 = 9650029242287828579n;
const P5 = 2870177450012600261n;

const rotl = (x: bigint, r: number): bigint => (r === 0 ? x & MASK64 : ((x << BigInt(r)) | (x >> BigInt(64 - r))) & MASK64);
const round = (acc: bigint, input: bigint): bigint => rotl((acc + input * P2) & MASK64, 31) * P1 & MASK64;
const merge = (acc: bigint, v: bigint): bigint => (((acc ^ round(0n, v)) & MASK64) * P1 + P4) & MASK64;

/** XXH64 (seed 0) → hex 16 — implementasi murni, deterministik. */
export function xxhash64(bytes: Uint8Array, seed = 0n): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const readU64 = (off: number): bigint => view.getBigUint64(off, true);
  const readU32 = (off: number): number => view.getUint32(off, true);
  const n = bytes.length;
  let h: bigint;
  let i = 0;

  if (n >= 32) {
    let v1 = (seed + P1 + P2) & MASK64;
    let v2 = (seed + P2) & MASK64;
    let v3 = seed & MASK64;
    let v4 = (seed - P1) & MASK64;
    for (; i + 32 <= n; i += 32) {
      v1 = round(v1, readU64(i));
      v2 = round(v2, readU64(i + 8));
      v3 = round(v3, readU64(i + 16));
      v4 = round(v4, readU64(i + 24));
    }
    h = (rotl(v1, 1) + rotl(v2, 7) + rotl(v3, 12) + rotl(v4, 18)) & MASK64;
    h = merge(h, v1);
    h = merge(h, v2);
    h = merge(h, v3);
    h = merge(h, v4);
  } else {
    h = (seed + P5) & MASK64;
  }
  h = (h + BigInt(n)) & MASK64;

  for (; i + 8 <= n; i += 8) {
    const k1 = round(0n, readU64(i));
    h = (((rotl((h ^ k1) & MASK64, 27) * P1) & MASK64) + P4) & MASK64;
  }
  if (i + 4 <= n) {
    h = (((rotl((h ^ ((BigInt(readU32(i)) * P1) & MASK64)) & MASK64, 23) * P2) & MASK64) + P3) & MASK64;
    i += 4;
  }
  for (; i < n; i++) {
    h = (rotl((h ^ ((BigInt(bytes[i]!) * P5) & MASK64)) & MASK64, 11) * P1) & MASK64;
  }
  h ^= h >> 33n;
  h = (h * P2) & MASK64;
  h ^= h >> 29n;
  h = (h * P3) & MASK64;
  h ^= h >> 32n;
  return h.toString(16).padStart(16, "0");
}

/**
 * Event append-only untuk replay (event sourcing).
 * Blok disimpan sebagai {name, props} BUKAN runtimeId — selamat dari perubahan
 * registry; planId+idempotencyKey dibawa agar replay idempotensi selamat dari restart.
 */
export interface GridEvent {
  rev: number;
  planId: string | null;
  idempotencyKey: string | null;
  ops: Array<{ x: number; y: number; z: number; from: ResolvedBlock | null; to: ResolvedBlock | null }>;
}

const chunkStr = (cx: number, cy: number, cz: number): string => `${cx},${cy},${cz}`;
const chunkOf = (c: Vec3): [number, number, number] => [Math.floor(c.x / CHUNK), Math.floor(c.y / CHUNK), Math.floor(c.z / CHUNK)];
export class Grid {
  rev = 0;

  private blocks = new Map<number, number>(); // packedKey → runtimeId
  private chunks = new Map<string, Map<number, number>>(); // chunkKey → (packedKey → runtimeId)
  private chunkHashCache = new Map<string, string>();
  private dirty = new Set<string>();

  private bx0 = 0;
  private by0 = 0;
  private bz0 = 0;
  private bx1 = -1;
  private by1 = -1;
  private bz1 = -1;

  constructor(bounds?: Box) {
    if (bounds) this.resetBounds(bounds);
  }

  get size(): number {
    return this.blocks.size;
  }

  get bounds(): Box | null {
    if (this.bx1 < this.bx0) return null;
    return { from: { x: this.bx0, y: this.by0, z: this.bz0 }, to: { x: this.bx1, y: this.by1, z: this.bz1 } };
  }

  private resetBounds(b: Box): void {
    this.bx0 = Math.min(b.from.x, b.to.x);
    this.bx1 = Math.max(b.from.x, b.to.x);
    this.by0 = Math.min(b.from.y, b.to.y);
    this.by1 = Math.max(b.from.y, b.to.y);
    this.bz0 = Math.min(b.from.z, b.to.z);
    this.bz1 = Math.max(b.from.z, b.to.z);
  }

  private keyOf(c: Vec3): number {
    return (c.x - this.bx0) + (c.y - this.by0) * this.sx() + (c.z - this.bz0) * this.sx() * this.sy();
  }

  private sx(): number {
    return this.bx1 - this.bx0 + 1;
  }
  private sy(): number {
    return this.by1 - this.by0 + 1;
  }

  private coordOf(k: number): Vec3 {
    const sx = this.sx();
    return {
      x: this.bx0 + (k % sx),
      y: this.by0 + Math.floor(k / sx) % this.sy(),
      z: this.bz0 + Math.floor(k / (sx * this.sy())),
    };
  }

  /** enumerasi sel terisi (untuk verifier/analisis) */
  entries(): Array<{ coord: Vec3; runtimeId: number }> {
    const out: Array<{ coord: Vec3; runtimeId: number }> = [];
    for (const [k, rt] of this.blocks) out.push({ coord: this.coordOf(k), runtimeId: rt });
    return out;
  }

  get(c: Vec3): number | null {
    if (this.bx1 < this.bx0) return null;
    if (c.x < this.bx0 || c.x > this.bx1 || c.y < this.by0 || c.y > this.by1 || c.z < this.bz0 || c.z > this.bz1) return null;
    return this.blocks.get(this.keyOf(c)) ?? null;
  }

  set(c: Vec3, runtimeId: number): void {
    if (this.bx1 < this.bx0) this.resetBounds({ from: c, to: c });
    if (c.x < this.bx0 || c.x > this.bx1 || c.y < this.by0 || c.y > this.by1 || c.z < this.bz0 || c.z > this.bz1) {
      this.growTo(c);
    }
    const key = this.keyOf(c);
    const [cx, cy, cz] = chunkOf(c);
    const ck = chunkStr(cx, cy, cz);
    const isAir = runtimeId === AIR_RUNTIME_ID;

    if (isAir) {
      if (this.blocks.delete(key)) {
        this.chunks.get(ck)?.delete(key);
        this.dirty.add(ck);
        this.rev++;
      }
      return;
    }
    if (this.blocks.get(key) === runtimeId) return; // idempoten: nilai sama → tidak ada perubahan
    this.blocks.set(key, runtimeId);
    let cm = this.chunks.get(ck);
    if (!cm) {
      cm = new Map();
      this.chunks.set(ck, cm);
    }
    cm.set(key, runtimeId);
    this.dirty.add(ck);
    this.rev++;
  }

  /**
   * bulkSet — load MASSAL (importer .schem/litematic; 1M blok wajib batch):
   * bounds dihitung SEKALI, rekey SEKALI (kalau perlu), insert batch, rev SATU.
   * Air diabaikan; duplikat ditimpa. Tanpa rev/bounds/hash per sel.
   */
  bulkSet(cells: Array<{ coord: Vec3; runtimeId: number }>): void {
    if (cells.length === 0) return;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const c of cells) {
      if (c.runtimeId === AIR_RUNTIME_ID) continue;
      if (c.coord.x < x0) x0 = c.coord.x;
      if (c.coord.x > x1) x1 = c.coord.x;
      if (c.coord.y < y0) y0 = c.coord.y;
      if (c.coord.y > y1) y1 = c.coord.y;
      if (c.coord.z < z0) z0 = c.coord.z;
      if (c.coord.z > z1) z1 = c.coord.z;
    }
    if (x1 < x0) return; // semua air
    const cellsBox: Box = { from: { x: x0, y: y0, z: z0 }, to: { x: x1, y: y1, z: z1 } };

    if (this.bx1 < this.bx0) {
      this.resetBounds(cellsBox);
    } else if (x0 < this.bx0 || x1 > this.bx1 || y0 < this.by0 || y1 > this.by1 || z0 < this.bz0 || z1 > this.bz1) {
      // merged = UNION bounds existing + data baru (bukan replace!)
      this.rekeyTo({
        from: { x: Math.min(x0, this.bx0), y: Math.min(y0, this.by0), z: Math.min(z0, this.bz0) },
        to: { x: Math.max(x1, this.bx1), y: Math.max(y1, this.by1), z: Math.max(z1, this.bz1) },
      });
    }

    let changed = false;
    for (const c of cells) {
      if (c.runtimeId === AIR_RUNTIME_ID) continue;
      const key = this.keyOf(c.coord);
      if (this.blocks.get(key) === c.runtimeId) continue;
      this.blocks.set(key, c.runtimeId);
      const [cx, cy, cz] = chunkOf(c.coord);
      const ck = chunkStr(cx, cy, cz);
      let cm = this.chunks.get(ck);
      if (!cm) {
        cm = new Map();
        this.chunks.set(ck, cm);
      }
      cm.set(key, c.runtimeId);
      this.dirty.add(ck);
      changed = true;
    }
    if (changed) this.rev++;
  }

  private rekeyTo(next: Box): void {
    const old = { bx0: this.bx0, by0: this.by0, bz0: this.bz0, bx1: this.bx1, by1: this.by1, bz1: this.bz1 };
    this.resetBounds(next);
    // rekey: decode dengan parameter lama, encode dengan baru
    const newBlocks = new Map<number, number>();
    const newChunks = new Map<string, Map<number, number>>();
    const sxOld = old.bx1 - old.bx0 + 1;
    const syOld = old.by1 - old.by0 + 1;
    for (const [k, rt] of this.blocks) {
      const coord = {
        x: old.bx0 + (k % sxOld),
        y: old.by0 + Math.floor(k / sxOld) % syOld,
        z: old.bz0 + Math.floor(k / (sxOld * syOld)),
      };
      const nk = this.keyOf(coord);
      newBlocks.set(nk, rt);
      const [cx, cy, cz] = chunkOf(coord);
      const ck = chunkStr(cx, cy, cz);
      let cm = newChunks.get(ck);
      if (!cm) {
        cm = new Map();
        newChunks.set(ck, cm);
      }
      cm.set(nk, rt);
    }
    this.blocks = newBlocks;
    this.chunks = newChunks;
    this.chunkHashCache.clear();
    this.dirty = new Set([...newChunks.keys()]);
  }

  private growTo(c: Vec3): void {
    this.rekeyTo({
      from: { x: Math.min(this.bx0, c.x), y: Math.min(this.by0, c.y), z: Math.min(this.bz0, c.z) },
      to: { x: Math.max(this.bx1, c.x), y: Math.max(this.by1, c.y), z: Math.max(this.bz1, c.z) },
    });
  }

  /** Hash region: hash atas hash chunk yang beririsan, chunk terurut (cx,cy,cz). */
  regionHash(box: Box): string {
    const x0 = Math.min(box.from.x, box.to.x);
    const x1 = Math.max(box.from.x, box.to.x);
    const y0 = Math.min(box.from.y, box.to.y);
    const y1 = Math.max(box.from.y, box.to.y);
    const z0 = Math.min(box.from.z, box.to.z);
    const z1 = Math.max(box.from.z, box.to.z);

    const hashes: Array<[number, number, number, string]> = [];
    for (let cx = Math.floor(x0 / CHUNK); cx <= Math.floor(x1 / CHUNK); cx++)
      for (let cy = Math.floor(y0 / CHUNK); cy <= Math.floor(y1 / CHUNK); cy++)
        for (let cz = Math.floor(z0 / CHUNK); cz <= Math.floor(z1 / CHUNK); cz++) {
          hashes.push([cx, cy, cz, this.chunkHashOf(cx, cy, cz)]);
        }
    hashes.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    return xxhash64(new TextEncoder().encode(hashes.map((h) => h[3]).join("")));
  }

  /**
   * Hash atas HIMPUNAN chunk (sparse, tanpa bbox perantara) — touchedHash plan.
   * Perubahan di chunk yang sama dengan placement membatalkan (false-conflict
   * aman); chunk kosong di antara dua op yang berjauhan TIDAK ikut terseret.
   */
  hashChunks(coords: Vec3[]): string {
    const seen = new Map<string, [number, number, number]>();
    for (const c of coords) {
      const [cx, cy, cz] = chunkOf(c);
      const ck = chunkStr(cx, cy, cz);
      if (!seen.has(ck)) seen.set(ck, [cx, cy, cz]);
    }
    const keys = [...seen.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    const hashes = keys.map(([cx, cy, cz]) => this.chunkHashOf(cx, cy, cz));
    return xxhash64(new TextEncoder().encode(hashes.join("")));
  }

  private chunkHashOf(cx: number, cy: number, cz: number): string {
    const ck = chunkStr(cx, cy, cz);
    if (!this.dirty.has(ck)) {
      const cached = this.chunkHashCache.get(ck);
      if (cached !== undefined) return cached;
    }
    const cm = this.chunks.get(ck);
    const entries = cm ? [...cm.entries()].sort((a, b) => a[0] - b[0]) : [];
    // bytes: (cx,cy,cz) int32 LE + [key u64 LE, runtimeId u32 LE] terurut key
    const buf = new Uint8Array(12 + entries.length * 12);
    const dv = new DataView(buf.buffer);
    dv.setInt32(0, cx, true);
    dv.setInt32(4, cy, true);
    dv.setInt32(8, cz, true);
    let o = 12;
    for (const [k, rt] of entries) {
      dv.setBigUint64(o, BigInt(k), true);
      dv.setUint32(o + 8, rt, true);
      o += 12;
    }
    const hash = xxhash64(buf);
    this.chunkHashCache.set(ck, hash);
    this.dirty.delete(ck);
    return hash;
  }
}

/** chunk 32³ sebuah koordinat — dipakai importer/renderer (chunked Uint32Array). */
export function chunkOfCoord(c: Vec3): [number, number, number] {
  return [Math.floor(c.x / CHUNK), Math.floor(c.y / CHUNK), Math.floor(c.z / CHUNK)];
}

/** key terpaket (integer) untuk bounds tertentu — dipakai importer sebelum grid punya bounds. */
export function packKey(bounds: Box, c: Vec3): number {
  const x0 = Math.min(bounds.from.x, bounds.to.x);
  const x1 = Math.max(bounds.from.x, bounds.to.x);
  const y0 = Math.min(bounds.from.y, bounds.to.y);
  const y1 = Math.max(bounds.from.y, bounds.to.y);
  const z0 = Math.min(bounds.from.z, bounds.to.z);
  const z1 = Math.max(bounds.from.z, bounds.to.z);
  const sx = x1 - x0 + 1;
  const sy = y1 - y0 + 1;
  return (c.x - x0) + (c.y - y0) * sx + (c.z - z0) * sx * sy;
}

/** Replay event sourcing: fold daftar event → Grid (blok via registry; bounds boleh diberikan). */
export function foldEvents(events: GridEvent[], registry: BlockRegistry, bounds?: Box, startRev = 0): Grid {
  const g = new Grid(bounds);
  let rev = startRev;
  for (const ev of events) {
    for (const op of ev.ops) {
      const c = { x: op.x, y: op.y, z: op.z };
      const toRt = op.to ? (registry.get(op.to.name)?.runtimeId ?? 0) : 0;
      g.set(c, toRt);
    }
    rev = ev.rev;
  }
  g.rev = Math.max(startRev, rev);
  return g;
}