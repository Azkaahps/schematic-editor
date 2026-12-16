/**
 * importer — parse berkas struktur Minecraft → placement batch untuk Grid.bulkSet
 * (langkah 9). Format: Sponge .schem (v2/v3), MCEdit .schematic (legacy id),
 * Litematica .litematic (bitpacked), Bedrock .mcstructure (uncompressed NBT).
 * bulkSet: TIDAK ada set per-sel / rev / bounds per sel — 1M blok ~0,9 s.
 */
import * as nbt from "prismarine-nbt";
import { gzipSync, gunzipSync } from "node:zlib";
import type { BlockRegistry, Vec3 } from "../executor/types";
import { ALIASES } from "./aliases";

export type SchematicFormat = "sponge-v2" | "sponge-v3" | "mcedit" | "litematic" | "mcstructure";

export interface ImportResult {
  format: SchematicFormat;
  placements: Array<{ coord: Vec3; runtimeId: number }>;
  size: Vec3;
  offset: Vec3;
  /** blok yang tidak dikenal registry (alias juga gagal) — dipetakan structure_void. */
  unknown: Array<{ name: string; count: number }>;
}

const isGzip = (b: Uint8Array): boolean => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;

/** Baca + parse NBT: decompress kalau gzip, lalu parseUncompressed (prismarine parse() tidak auto-gunzip). */
async function parseRoot(buf: Uint8Array): Promise<{ name: string; value: any }> {
  const raw = isGzip(buf) ? gunzipSync(buf) : buf;
  const p = await nbt.parseUncompressed(raw as any); // NBT langsung {name, value}
  return { name: p.name, value: nbt.simplify(p as any) };
}

const asInt = (v: any): number => (typeof v === "number" ? Math.trunc(v) : 0);
const asVec = (v: any): Vec3 => (Array.isArray(v) && v.length >= 3 ? { x: asInt(v[0]), y: asInt(v[1]), z: asInt(v[2]) } : { x: 0, y: 0, z: 0 });

/** resolusi nama → runtimeId: registry → alias → structure_void → air(0). */
function resolveName(name: string, registry: BlockRegistry, unknown: Map<string, number>): number {
  const raw = name.startsWith("minecraft:") ? name : `minecraft:${name}`;
  const hit = registry.get(raw);
  if (hit) return hit.runtimeId;
  const alias = ALIASES[raw];
  if (alias) {
    const a = registry.get(alias);
    if (a) return a.runtimeId;
  }
  const wild = registry.get("minecraft:structure_void");
  if (wild) {
    unknown.set(raw, (unknown.get(raw) ?? 0) + 1);
    return wild.runtimeId;
  }
  return 0; // air
}

/** Sponge v3: BlockData = byte array berisi VarInt (LEB128, 7-bit). */
function readVarInts(buf: Uint8Array, count: number): number[] {
  const out: number[] = [];
  let i = 0;
  while (out.length < count && i < buf.length) {
    let v = 0;
    let shift = 0;
    let b: number;
    do {
      b = buf[i++]!;
      v |= (b & 0x7f) << shift;
      shift += 7;
    } while (b & 0x80 && i < buf.length);
    out.push(v >>> 0);
  }
  return out;
}

/** Packing Litematica/Bedrock: bits per blok LSB-first. simplify longArray → [low,high] pairs. */
function unpackBits(words: Array<number | bigint | [number, number]>, total: number, bits: number): number[] {
  const out = new Array<number>(total);
  let idx = 0;
  for (let wi = 0; wi < words.length && idx < total; wi++) {
    const w = words[wi]!;
    const word = (Array.isArray(w) ? Number(w[0]!) * 2 ** 32 + Number(w[1]!) : Number(w)) >>> 0;
    for (let off = 0; off + bits <= 32 && idx < total; off += bits) {
      out[idx++] = (word >> off) & ((1 << bits) - 1);
      if (idx >= total) break;
    }
  }
  return out;
}

/** MCEdit .schematic: legacy numeric id → nama (subset umum; lainnya → void). */
const LEGACY_ID: Record<number, string> = {
  0: "minecraft:air", 1: "minecraft:stone", 2: "minecraft:grass_block", 3: "minecraft:dirt", 4: "minecraft:cobblestone",
  5: "minecraft:oak_planks", 12: "minecraft:sand", 13: "minecraft:gravel", 17: "minecraft:oak_log", 18: "minecraft:oak_leaves",
  20: "minecraft:glass", 24: "minecraft:sandstone", 35: "minecraft:white_wool", 41: "minecraft:gold_block", 42: "minecraft:iron_block",
  45: "minecraft:bricks", 48: "minecraft:mossy_cobblestone", 49: "minecraft:obsidian", 57: "minecraft:diamond_block",
  61: "minecraft:furnace", 73: "minecraft:redstone_ore", 78: "minecraft:snow", 79: "minecraft:ice", 80: "minecraft:snow_block",
  82: "minecraft:clay", 87: "minecraft:netherrack", 89: "minecraft:glowstone", 98: "minecraft:stone_bricks", 103: "minecraft:melon",
  121: "minecraft:end_stone", 133: "minecraft:emerald_block", 152: "minecraft:redstone_block", 155: "minecraft:quartz_block",
};

/** Sponge v2/v3 (.schem): Version 2 = BlockData byte per blok; v3 = varint. */
function parseSponge(root: any, registry: BlockRegistry, unknown: Map<string, number>): Omit<ImportResult, "format" | "unknown"> {
  const ver = asInt(root.Version ?? 2);
  const w = asInt(root.Width ?? 0);
  const h = asInt(root.Height ?? 0);
  const l = asInt(root.Length ?? 0);
  const offset = asVec(root.Offset ?? [0, 0, 0]);
  const palette: Array<{ name: string }> = Array.isArray(root.Palette) ? root.Palette : [];
  const data = root.BlockData;
  const size = w * h * l;
  let indices: number[] = [];
  if (ver === 2) {
    indices = Array.from(data ?? []); // byte array: 1 byte per blok
  } else {
    indices = readVarInts(data ?? [], size); // v3 varint
  }
  const placements: ImportResult["placements"] = [];
  const nameOf = (i: number): string => (palette[i] ? String(palette[i]!.name ?? "minecraft:air") : "minecraft:air");
  for (let i = 0; i < Math.min(size, indices.length); i++) {
    const rt = resolveName(nameOf(indices[i]!), registry, unknown);
    if (rt === 0) continue;
    placements.push({
      coord: { x: offset.x + (i % w), y: offset.y + Math.floor(i / w) % h, z: offset.z + Math.floor(i / (w * h)) },
      runtimeId: rt,
    });
  }
  return { placements, size: { x: w, y: h, z: l }, offset };
}

/** MCEdit .schematic: Width/Height/Length + Blocks/Data (legacy numeric id). */
function parseMCEdit(root: any, registry: BlockRegistry, unknown: Map<string, number>): Omit<ImportResult, "format" | "unknown"> {
  const w = asInt(root.Width ?? 0);
  const h = asInt(root.Height ?? 0);
  const l = asInt(root.Length ?? 0);
  const blocks = Array.from(root.Blocks ?? []) as number[];
  const placements: ImportResult["placements"] = [];
  for (let i = 0; i < blocks.length; i++) {
    const name = LEGACY_ID[blocks[i]!];
    if (!name || name === "minecraft:air") continue;
    const rt = resolveName(name, registry, unknown);
    if (rt === 0) continue;
    placements.push({
      coord: { x: i % w, y: Math.floor(i / w) % h, z: Math.floor(i / (w * h)) },
      runtimeId: rt,
    });
  }
  return { placements, size: { x: w, y: h, z: l }, offset: { x: 0, y: 0, z: 0 } };
}

/** Litematica .litematic: Regions {name: {Position, Size, BlockStatePalette, BlockStates}}. */
function parseLitematic(root: any, registry: BlockRegistry, unknown: Map<string, number>): Omit<ImportResult, "format" | "unknown"> {
  const regions = root.Regions ?? {};
  const placements: ImportResult["placements"] = [];
  let size = { x: 0, y: 0, z: 0 };
  let offset = { x: 0, y: 0, z: 0 };
  for (const name of Object.keys(regions)) {
    const reg = regions[name]!;
    const pos = asVec(reg.Position ?? [0, 0, 0]);
    const sz = asVec(reg.Size ?? [0, 0, 0]);
    const palette = Array.isArray(reg.BlockStatePalette) ? (reg.BlockStatePalette as Array<{ name?: string }>) : [];
    const words = Array.from(reg.BlockStates ?? []) as number[];
    const total = sz.x * sz.y * sz.z;
    const bits = Math.max(1, Math.ceil(Math.log2(Math.max(1, palette.length))));
    const idxs = unpackBits(words, total, bits);
    for (let i = 0; i < total; i++) {
      const p = palette[idxs[i]!];
      const rt = resolveName(p?.name ?? "minecraft:air", registry, unknown);
      if (rt === 0) continue;
      placements.push({
        coord: { x: pos.x + (i % sz.x), y: pos.y + Math.floor(i / sz.x) % sz.y, z: pos.z + Math.floor(i / (sz.x * sz.y)) },
        runtimeId: rt,
      });
    }
    size = sz;
    offset = pos;
  }
  return { placements, size, offset };
}

/** Bedrock .mcstructure: root "minecraft:structure" — size, structure_world_origin,
 * palette.default.block_palette, structure.block_indices.default (index per sel, urut x,z,y). */
function parseBedrock(root: any, registry: BlockRegistry, unknown: Map<string, number>): Omit<ImportResult, "format" | "unknown"> {
  const sz = asVec(root.size ?? [0, 0, 0]);
  const origin = asVec(root.structure_world_origin ?? [0, 0, 0]);
  const palette = root.palette?.default?.block_palette ?? [];
  const indices = Array.from(root.structure?.block_indices?.default ?? []) as number[];
  const placements: ImportResult["placements"] = [];
  const total = sz.x * sz.y * sz.z;
  for (let i = 0; i < Math.min(total, indices.length); i++) {
    const p = palette[indices[i]!];
    const rt = resolveName(p?.name ?? "minecraft:air", registry, unknown);
    if (rt === 0) continue;
    // urutan Bedrock: x tercepat, lalu z, lalu y
    const x = i % sz.x;
    const z = Math.floor(i / sz.x) % sz.z;
    const y = Math.floor(i / (sz.x * sz.z));
    placements.push({ coord: { x: origin.x + x, y: origin.y + y, z: origin.z + z }, runtimeId: rt });
  }
  return { placements, size: sz, offset: origin };
}

/** Deteksi format + dispatch. NBT bisa gzip atau polos (bedrock biasanya polos). */
export async function importSchematic(buf: Uint8Array, registry: BlockRegistry): Promise<ImportResult> {
  const unknown = new Map<string, number>();
  const root = await parseRoot(buf);
  let format: SchematicFormat;
  let core: Omit<ImportResult, "format" | "unknown">;
  if (root.name === "Litematic") {
    format = "litematic";
    core = parseLitematic(root.value, registry, unknown);
  } else if (root.name === "minecraft:structure") {
    format = "mcstructure";
    core = parseBedrock(root.value, registry, unknown);
  } else if (root.name === "Schematic") {
    const ver = asInt(root.value.Version ?? 0);
    if (ver >= 1) {
      format = ver === 2 ? "sponge-v2" : "sponge-v3";
      core = parseSponge(root.value, registry, unknown);
    } else {
      format = "mcedit";
      core = parseMCEdit(root.value, registry, unknown);
    }
  } else {
    throw new Error(`format tak dikenal (root '${root.name}')`);
  }
  return {
    format,
    placements: core.placements,
    size: core.size,
    offset: core.offset,
    unknown: [...unknown.entries()].map(([name, count]) => ({ name, count })),
  };
}

/** NBT mentah (raw tag) untuk fixture tes: {type:'compound', value:{...}} dst. */
export const nb = {
  comp: (v: Record<string, unknown>) => ({ type: "compound" as const, value: v }),
  str: (v: string) => ({ type: "string" as const, value: v }),
  int: (v: number) => ({ type: "int" as const, value: v }),
  bytes: (v: number[]) => ({ type: "byteArray" as const, value: new Uint8Array(v) }),
  longs: (v: Array<number | bigint>) => ({ type: "longArray" as const, value: v }),
  ints: (v: number[]) => ({ type: "intArray" as const, value: v }),
  list: (v: Array<Record<string, unknown>>) => ({ type: "list" as const, value: { type: "compound" as const, value: v } }),
};

/** Builder fixture untuk tes: root NBT {name, type:'compound', value}. */
export function buildNbtFixture(name: string, value: { type: "compound"; value: unknown }, gzip = true): Uint8Array {
  const buf = nbt.writeUncompressed({ name, ...value } as any);
  return gzip ? gzipSync(buf) : buf;
}
