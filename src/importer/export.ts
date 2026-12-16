/**
 * export — tulis grid → Sponge .schem v3 (varint BlockData) untuk round-trip
 * importer→editor→exporter. Palette dibangun dari blok yang terpakai.
 */
import * as nbt from "prismarine-nbt";
import { gzipSync } from "node:zlib";
import type { BlockRegistry, Vec3 } from "../executor/types";

/** VarInt Minecraft (LEB128 7-bit). */
function writeVarInt(v: number): number[] {
  const out: number[] = [];
  let x = v >>> 0;
  do {
    let b = x & 0x7f;
    x >>>= 7;
    if (x !== 0) b |= 0x80;
    out.push(b);
  } while (x !== 0);
  return out;
}

export interface ExportOptions {
  offset?: Vec3;
}

/** grid.entries() → .schem v3 (gzip). Pallete urut pertama-ditemui; air index 0. */
export function exportSchematicV3(entries: Array<{ coord: Vec3; runtimeId: number }>, registry: BlockRegistry, opts: ExportOptions = {}): Uint8Array {
  const idOf = (rt: number): string => registry.idOf(rt) ?? "minecraft:air";

  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const e of entries) {
    if (e.runtimeId === 0) continue;
    if (e.coord.x < x0) x0 = e.coord.x;
    if (e.coord.x > x1) x1 = e.coord.x;
    if (e.coord.y < y0) y0 = e.coord.y;
    if (e.coord.y > y1) y1 = e.coord.y;
    if (e.coord.z < z0) z0 = e.coord.z;
    if (e.coord.z > z1) z1 = e.coord.z;
  }
  if (x1 < x0) throw new Error("grid kosong — tidak bisa export");
  const w = x1 - x0 + 1, h = y1 - y0 + 1, l = z1 - z0 + 1;
  const off = opts.offset ?? { x: x0, y: y0, z: z0 };

  const palette: Array<{ name: { type: "string"; value: string } }> = [{ name: { type: "string", value: "minecraft:air" } }];
  const paletteIndex = new Map<string, number>([["minecraft:air", 0]]);
  const byKey = new Map<number, { x: number; y: number; z: number; rt: number }>();
  for (const e of entries) {
    if (e.runtimeId === 0) continue;
    const name = idOf(e.runtimeId);
    if (!paletteIndex.has(name)) {
      paletteIndex.set(name, palette.length);
      palette.push({ name: { type: "string", value: name } });
    }
    const key = (e.coord.x - off.x) + (e.coord.y - off.y) * w + (e.coord.z - off.z) * w * h;
    byKey.set(key, { x: e.coord.x, y: e.coord.y, z: e.coord.z, rt: e.runtimeId });
  }

  // BlockData varint per sel urut x,y,z (seperti Sponge v3)
  const varints: number[] = [];
  for (let z = 0; z < l; z++)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const key = x + y * w + z * w * h;
        const cell = byKey.get(key);
        const idx = cell ? paletteIndex.get(idOf(cell.rt))! : 0;
        varints.push(...writeVarInt(idx));
      }

  const root = {
    name: "Schematic",
    type: "compound",
    value: {
      Version: { type: "int", value: 3 },
      DataVersion: { type: "int", value: 3953 },
      Width: { type: "int", value: w },
      Height: { type: "int", value: h },
      Length: { type: "int", value: l },
      Offset: { type: "intArray", value: [off.x, off.y, off.z] },
      Palette: { type: "list", value: { type: "compound", value: palette } },
      BlockData: { type: "byteArray", value: new Uint8Array(varints) },
    },
  };
  return gzipSync(nbt.writeUncompressed(root as any));
}
