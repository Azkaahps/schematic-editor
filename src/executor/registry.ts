import type { BlockDef, BlockRegistry } from "./types";

/**
 * registry — loader & index atas bundle registry.json (SPEC §2, §6).
 * createRegistry murni (tanpa I/O); loadRegistryFromBundle = boundary I/O.
 */

export interface RegistryBundle {
  version: string;
  blocks: Array<{
    name: string;
    runtimeId: number;
    minStateId: number;
    maxStateId: number;
    states: Record<string, string[]>;
    stateDecode: Array<{ name: string; numValues: number }>;
    defaultProps: Record<string, string>;
    boundingBox: "empty" | "block";
  }>;
}

/**
 * Mixed-radix decode state-id → props (konvensi prismarine-block).
 * offset = rt − minStateId; state TERAKHIR = digit LSB.
 */
export function decodeState(def: BlockDef, runtimeId: number): Record<string, string> {
  const props: Record<string, string> = {};
  let offset = runtimeId - def.minStateId;
  for (let i = def.stateDecode.length - 1; i >= 0; i--) {
    const st = def.stateDecode[i]!;
    const values = def.states[st.name] ?? [];
    const idx = offset % st.numValues;
    props[st.name] = values[idx] ?? String(idx);
    offset = Math.floor(offset / st.numValues);
  }
  return props;
}

/** Mixed-radix encode props → state-id (offset dari minStateId). Undefined bila prop invalid. */
export function encodeState(def: BlockDef, props: Record<string, string>): number | undefined {
  let offset = 0;
  let mult = 1;
  for (let i = def.stateDecode.length - 1; i >= 0; i--) {
    const st = def.stateDecode[i]!;
    const idx = (def.states[st.name] ?? []).indexOf(String(props[st.name]));
    if (idx === -1) return undefined;
    offset += idx * mult;
    mult *= st.numValues;
  }
  return def.minStateId + offset;
}

export function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n]!;
}

export function createRegistry(bundle: RegistryBundle): BlockRegistry {
  const map = new Map<string, BlockDef>();
  for (const blk of bundle.blocks) {
    if (!blk.name.startsWith("minecraft:")) {
      throw new Error(`registry: nama tanpa prefiks 'minecraft:': ${blk.name}`);
    }
    if (map.has(blk.name)) {
      throw new Error(`registry: nama duplikat: ${blk.name}`);
    }
    const states: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(blk.states)) states[k] = [...v]; // urutan enum DIPERTAHANKAN (makna radix)
    map.set(blk.name, {
      name: blk.name,
      runtimeId: blk.runtimeId,
      minStateId: blk.minStateId,
      maxStateId: blk.maxStateId,
      states,
      stateDecode: blk.stateDecode ?? Object.keys(states).map((name) => ({ name, numValues: states[name]!.length || 1 })),
      defaultProps: { ...blk.defaultProps },
      boundingBox: blk.boundingBox,
    });
  }

  // interval state-id per blok, terurut ascending — untuk idOf (binary search)
  const ranges: Array<[number, number, string]> = bundle.blocks
    .filter((b) => b.maxStateId >= b.minStateId)
    .map((b): [number, number, string] => [b.minStateId, b.maxStateId, b.name])
    .sort((a, b) => a[0] - b[0]);

  const names = [...map.keys()].sort();
  const PREFIX = "minecraft:";
  return {
    version: bundle.version,
    get: (name: string) => map.get(name),
    idOf(runtimeId: number): string | undefined {
      let lo = 0;
      let hi = ranges.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const [min, max, name] = ranges[mid]!;
        if (runtimeId < min) hi = mid - 1;
        else if (runtimeId > max) lo = mid + 1;
        else return name;
      }
      return undefined;
    },
    decode(runtimeId: number): { name: string; props: Record<string, string> } | undefined {
      const name = this.idOf(runtimeId);
      if (!name) return undefined;
      const def = map.get(name);
      if (!def) return undefined;
      return { name, props: decodeState(def, runtimeId) };
    },
    encode(name: string, props: Record<string, string>): number | undefined {
      const def = map.get(name);
      if (!def) return undefined;
      const rt = encodeState(def, props);
      return rt !== undefined && rt <= def.maxStateId ? rt : undefined;
    },
    suggest(name: string, limit = 5): string[] {
      const q = name.toLowerCase();
      return names
        .map((n) => ({ n, d: levenshtein(q, n.startsWith(PREFIX) ? n.slice(PREFIX.length) : n) }))
        .sort((a, b) => a.d - b.d || a.n.localeCompare(b.n))
        .slice(0, limit)
        .map((x) => x.n);
    },
  };
}

export async function loadRegistryFromBundle(path: string): Promise<BlockRegistry> {
  const fs = await import("node:fs");
  let raw: string;
  try {
    raw = fs.readFileSync(path, "utf8");
  } catch (err) {
    throw new Error(`registry: tidak bisa membaca ${path}: ${(err as Error).message}`);
  }
  const bundle = JSON.parse(raw) as RegistryBundle;
  if (!bundle.version || !Array.isArray(bundle.blocks)) {
    throw new Error("registry: bundle tidak valid (version/blocks wajib)");
  }
  return createRegistry(bundle);
}
