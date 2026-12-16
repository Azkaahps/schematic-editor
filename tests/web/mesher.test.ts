import { describe, it, expect } from "vitest";
import { mesherFaces, blockColor } from "../../web/mesher";

const solid = (cells: Array<{ x: number; y: number; z: number }>) => {
  const set = new Set(cells.map((c) => `${c.x},${c.y},${c.z}`));
  return (c: { x: number; y: number; z: number }): boolean => set.has(`${c.x},${c.y},${c.z}`);
};

describe("mesher: culling wajah ekspos", () => {
  it("1 blok = 6 wajah", () => {
    const faces = mesherFaces({
      cells: [{ coord: { x: 1, y: 1, z: 1 }, runtimeId: 1 }],
      isSolid: solid([]),
      nameOf: () => "minecraft:stone",
    });
    expect(faces.length).toBe(6);
  });

  it("2 blok bertumpuk → wajah yang menempel hilang (6+6-2=10)", () => {
    const faces = mesherFaces({
      cells: [
        { coord: { x: 1, y: 1, z: 1 }, runtimeId: 1 },
        { coord: { x: 1, y: 2, z: 1 }, runtimeId: 1 },
      ],
      isSolid: solid([{ x: 1, y: 1, z: 1 }, { x: 1, y: 2, z: 1 }]),
      nameOf: () => "minecraft:stone",
    });
    expect(faces.length).toBe(10);
  });

  it("blok padat 2x2x2 = 24 wajah (dalam tidak terekspos)", () => {
    const cells = [];
    for (let x = 0; x < 2; x++) for (let y = 0; y < 2; y++) for (let z = 0; z < 2; z++) cells.push({ coord: { x, y, z }, runtimeId: 1 });
    const faces = mesherFaces({
      cells,
      isSolid: solid(cells.map((c) => c.coord)),
      nameOf: () => "minecraft:stone",
    });
    expect(faces.length).toBe(24);
  });

  it("air tidak menghasilkan wajah", () => {
    const faces = mesherFaces({
      cells: [{ coord: { x: 0, y: 0, z: 0 }, runtimeId: 0 }],
      isSolid: solid([]),
      nameOf: () => "minecraft:air",
    });
    expect(faces.length).toBe(0);
  });

  it("warna blok: palet dasar + fallback deterministik", () => {
    expect(blockColor("minecraft:stone")).toEqual([0.5, 0.5, 0.5]);
    const a = blockColor("minecraft:future_blok");
    const b = blockColor("minecraft:future_blok");
    expect(a).toEqual(b);
    expect(a.every((v) => v >= 0 && v <= 1)).toBe(true);
  });
});
