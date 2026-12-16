import { describe, it, expect } from "vitest";
import { Grid, packKey, chunkOfCoord } from "../../src/executor/grid";
import type { Vec3 } from "../../src/executor/types";

const g = (bounds?: { from: Vec3; to: Vec3 }): Grid => new Grid(bounds);

describe("grid: bulkSet (langkah 9 — bulk-load importer, 1M blok harus batch)", () => {
  it("bulkSet kosong / semua air → tidak ada perubahan (rev tetap)", () => {
    const gr = g();
    gr.bulkSet([]);
    expect(gr.rev).toBe(0);
    gr.bulkSet([{ coord: { x: 0, y: 0, z: 0 }, runtimeId: 0 }]);
    expect(gr.rev).toBe(0);
    expect(gr.size).toBe(0);
  });

  it("bulkSet pada grid kosong: bounds dari data, size benar, rev naik SATU (bukan per-sel)", () => {
    const gr = g();
    const cells = [
      { coord: { x: 1, y: 0, z: 2 }, runtimeId: 5 },
      { coord: { x: 3, y: 4, z: 1 }, runtimeId: 7 },
      { coord: { x: 1, y: 0, z: 2 }, runtimeId: 5 }, // duplikat
      { coord: { x: 2, y: 2, z: 0 }, runtimeId: 0 }, // air di-abaikan
    ];
    gr.bulkSet(cells);
    expect(gr.size).toBe(2);
    expect(gr.rev).toBe(1);
    expect(gr.bounds).toEqual({ from: { x: 1, y: 0, z: 1 }, to: { x: 3, y: 4, z: 2 } });
    expect(gr.get({ x: 3, y: 4, z: 1 })).toBe(7);
  });

  it("bulkSet hasil identik dengan set per-sel (size/bounds/rev/hash)", () => {
    const a = g();
    const b = g();
    const cells = [];
    for (let x = 0; x < 12; x++)
      for (let y = 0; y < 8; y++)
        for (let z = 0; z < 6; z++) cells.push({ coord: { x, y: y + 60, z }, runtimeId: ((x + y + z) % 3) + 1 });
    // a: bulk; b: per-sel
    a.bulkSet(cells as any);
    for (const c of cells as any) b.set(c.coord, c.runtimeId);
    expect(a.size).toBe(b.size);
    expect(a.bounds).toEqual(b.bounds);
    // rev BULK = 1 (batch semantics), per-sel = per-sel rev — beda by design
    expect(a.rev).toBe(1);
    expect(b.rev).toBeGreaterThan(1);
    expect(a.regionHash({ from: { x: 0, y: 60, z: 0 }, to: { x: 11, y: 67, z: 5 } })).toBe(b.regionHash({ from: { x: 0, y: 60, z: 0 }, to: { x: 11, y: 67, z: 5 } }));
  });

  it("bulkSet melampaui bounds existing → satu rekey (bukan per-sel grow)", () => {
    const gr = g({ from: { x: 0, y: 0, z: 0 }, to: { x: 5, y: 5, z: 5 } });
    gr.set({ x: 0, y: 0, z: 0 }, 1);
    const before = gr.rev;
    gr.bulkSet([
      { coord: { x: 10, y: 10, z: 10 }, runtimeId: 2 },
      { coord: { x: 11, y: 11, z: 11 }, runtimeId: 3 },
    ]);
    expect(gr.bounds).toEqual({ from: { x: 0, y: 0, z: 0 }, to: { x: 11, y: 11, z: 11 } });
    expect(gr.size).toBe(3);
    expect(gr.rev).toBe(before + 1); // SATU rev untuk seluruh batch
    expect(gr.get({ x: 0, y: 0, z: 0 })).toBe(1); // sel lama tetap
  });

  it("bulkSet 1M sel selesai dalam batas wajar (< 3s) — benchmark kasus importer", () => {
    const gr = g();
    const cells = [];
    for (let i = 0; i < 1_000_000; i++) cells.push({ coord: { x: i % 100, y: Math.floor(i / 100) % 100, z: Math.floor(i / 10000) }, runtimeId: (i % 5) + 1 });
    const t0 = performance.now();
    gr.bulkSet(cells as any);
    const dt = performance.now() - t0;
    expect(gr.size).toBe(1_000_000);
    expect(dt).toBeLessThan(3000);
    // eslint-disable-next-line no-console
    console.log(`bulkSet 1M: ${dt.toFixed(0)} ms`);
  });

  it("bulkSet menghormati sel yang sudah ada (timpa, bukan duplikat)", () => {
    const gr = g({ from: { x: 0, y: 0, z: 0 }, to: { x: 3, y: 3, z: 3 } });
    gr.set({ x: 1, y: 1, z: 1 }, 9);
    gr.bulkSet([{ coord: { x: 1, y: 1, z: 1 }, runtimeId: 4 }]);
    expect(gr.size).toBe(1);
    expect(gr.get({ x: 1, y: 1, z: 1 })).toBe(4);
    expect(gr.rev).toBe(2);
  });

  it("packKey/chunkOfCoord ekspor untuk importer", () => {
    const k = packKey({ from: { x: 0, y: 0, z: 0 }, to: { x: 10, y: 10, z: 10 } }, { x: 3, y: 4, z: 5 });
    expect(typeof k).toBe("number");
    expect(chunkOfCoord({ x: 31, y: 32, z: 33 })).toEqual([0, 1, 1]);
  });
});
