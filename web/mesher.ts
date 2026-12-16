/**
 * mesher — culling wajah ekspos (solid-faces) MURNI (tanpa three.js), bisa dites.
 * Untuk tiap sel non-air: wajah dikeluarkan bila tetangga = air/kosong.
 * Return: daftar wajah {face: 'px'|'nx'|'py'|'ny'|'pz'|'nz', x,y,z, color}.
 */
import type { BlockRegistry } from "../src/executor/types";

export type FaceName = "px" | "nx" | "py" | "ny" | "pz" | "nz";

export interface Face {
  face: FaceName;
  x: number;
  y: number;
  z: number;
  runtimeId: number;
  color: [number, number, number];
}

const DIRS: Array<[FaceName, [number, number, number]]> = [
  ["px", [1, 0, 0]],
  ["nx", [-1, 0, 0]],
  ["py", [0, 1, 0]],
  ["ny", [0, -1, 0]],
  ["pz", [0, 0, 1]],
  ["nz", [0, 0, -1]],
];

/** warna blok (RGB 0..1) — palet dasar + fallback hash. */
const PALETTE: Record<string, [number, number, number]> = {
  "minecraft:air": [0, 0, 0],
  "minecraft:stone": [0.5, 0.5, 0.5],
  "minecraft:stone_bricks": [0.45, 0.45, 0.45],
  "minecraft:dirt": [0.44, 0.32, 0.2],
  "minecraft:grass_block": [0.35, 0.55, 0.25],
  "minecraft:oak_planks": [0.65, 0.5, 0.3],
  "minecraft:oak_log": [0.4, 0.28, 0.18],
  "minecraft:oak_leaves": [0.2, 0.45, 0.15],
  "minecraft:glass": [0.7, 0.85, 0.95],
  "minecraft:glass_pane": [0.7, 0.85, 0.95],
  "minecraft:white_wool": [0.9, 0.9, 0.9],
  "minecraft:sand": [0.85, 0.78, 0.55],
  "minecraft:cobblestone": [0.4, 0.4, 0.4],
  "minecraft:water": [0.2, 0.4, 0.85],
  "minecraft:iron_block": [0.75, 0.75, 0.8],
  "minecraft:gold_block": [0.9, 0.75, 0.2],
  "minecraft:lantern": [0.95, 0.75, 0.3],
  "minecraft:torch": [0.95, 0.7, 0.2],
  "minecraft:structure_void": [0.1, 0.1, 0.15],
};

export function blockColor(name: string): [number, number, number] {
  const hit = PALETTE[name];
  if (hit) return hit;
  // fallback deterministik: hash nama → HSL
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  const hue = h % 360;
  const sat = 0.55 + ((h >> 8) % 40) / 100;
  const lum = 0.45 + ((h >> 16) % 30) / 100;
  // HSL→RGB sederhana
  const c = (1 - Math.abs(2 * lum - 1)) * sat;
  const hp = hue / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let rgb: [number, number, number];
  if (hp < 1) rgb = [c, x, 0];
  else if (hp < 2) rgb = [x, c, 0];
  else if (hp < 3) rgb = [0, c, x];
  else if (hp < 4) rgb = [0, x, c];
  else if (hp < 5) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  const m = lum - c / 2;
  return [rgb[0] + m, rgb[1] + m, rgb[2] + m];
}

export interface MesherInput {
  cells: Array<{ coord: { x: number; y: number; z: number }; runtimeId: number }>;
  isSolid: (c: { x: number; y: number; z: number }) => boolean; // tetangga solid?
  nameOf: (runtimeId: number) => string | null;
}

/** Hasilkan wajah ekspos (tetangga tidak solid). */
export function mesherFaces(input: MesherInput): Face[] {
  const out: Face[] = [];
  for (const cell of input.cells) {
    if (cell.runtimeId === 0) continue;
    const name = input.nameOf(cell.runtimeId) ?? "minecraft:structure_void";
    const color = blockColor(name);
    for (const [face, [dx, dy, dz]] of DIRS) {
      if (!input.isSolid({ x: cell.coord.x + dx, y: cell.coord.y + dy, z: cell.coord.z + dz })) {
        out.push({ face, x: cell.coord.x, y: cell.coord.y, z: cell.coord.z, runtimeId: cell.runtimeId, color });
      }
    }
  }
  return out;
}
