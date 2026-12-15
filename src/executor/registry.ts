import type { BlockDef, BlockRegistry } from "./types";
import { xxhash64 } from "./grid";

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
    statesList?: Array<{ id: number; props: Record<string, string> }>;
    defaultProps: Record<string, string>;
    boundingBox: "empty" | "block";
    fullCube: boolean;
    fullCubeStates?: boolean[];
    blocksMovementStates?: boolean[];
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
      ...(blk.statesList ? { statesList: blk.statesList.map((s) => ({ id: s.id, props: { ...s.props } })) } : {}),
      defaultProps: { ...blk.defaultProps },
      boundingBox: blk.boundingBox,
      fullCube: blk.fullCube,
      ...(blk.fullCubeStates ? { fullCubeStates: [...blk.fullCubeStates] } : {}),
      ...(blk.blocksMovementStates ? { blocksMovementStates: [...blk.blocksMovementStates] } : {}),
    });
  }

  // interval state-id per blok, terurut ascending — untuk idOf (binary search)
  const ranges: Array<[number, number, string]> = bundle.blocks
    .filter((b) => b.maxStateId >= b.minStateId)
    .map((b): [number, number, string] => [b.minStateId, b.maxStateId, b.name])
    .sort((a, b) => a[0] - b[0]);

  const names = [...map.keys()].sort();
  const PREFIX = "minecraft:";
  // indeks state-list (Paper): id→props & props→id — dibangun sekali
  const listIndex = new WeakMap<BlockDef, { idToProps: Map<number, Record<string, string>>; propsToId: Map<string, number> }>();
  for (const def of map.values()) {
    if (def.statesList) {
      const idToProps = new Map<number, Record<string, string>>();
      const propsToId = new Map<string, number>();
      for (const s of def.statesList) {
        idToProps.set(s.id, s.props);
        propsToId.set(JSON.stringify(s.props), s.id);
      }
      listIndex.set(def, { idToProps, propsToId });
    }
  }
  // stempel isi bundle: hash kanonik atas blok terurut (nama+min/max+runtimeId)
  const canonical = JSON.stringify(
    bundle.blocks
      .map((b) => ({ n: b.name, min: b.minStateId, max: b.maxStateId, rt: b.runtimeId }))
      .sort((a, b) => a.n.localeCompare(b.n)),
  );
  const sourceHash = xxhash64(new TextEncoder().encode(canonical));
  // fullCube WAJIB per blok (review Manuel #6) — registry korup ditolak saat load
  for (const b of bundle.blocks) {
    if (typeof b.fullCube !== "boolean") {
      throw new Error(`registry korup: blok '${b.name}' tanpa fullCube (ada data collision?)`);
    }
  }
  return {
    version: bundle.version,
    sourceHash,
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
      const idx = listIndex.get(def);
      const props = idx ? idx.idToProps.get(runtimeId) : undefined;
      return { name, props: props ? { ...props } : decodeState(def, runtimeId) };
    },
    encode(name: string, props: Record<string, string>): number | undefined {
      const def = map.get(name);
      if (!def) return undefined;
      const idx = listIndex.get(def);
      const found = idx ? idx.propsToId.get(JSON.stringify(props)) : undefined;
      if (idx) return found;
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

/** Stempel persistensi: version#sourceHash — tulis di header grid_state/oplog. */
export function fingerprint(reg: BlockRegistry): string {
  return `${reg.version}#${reg.sourceHash}`;
}

/** Tolak muat bila stempel tidak cocok dengan registry yang dipakai sekarang. */
export function assertFingerprint(reg: BlockRegistry, expected: string): boolean {
  return fingerprint(reg) === expected;
}
