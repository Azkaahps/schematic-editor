import { describe, it, expect } from "vitest";
import { Grid } from "../../src/executor/grid";
import { verifyPhase, type PhaseChecks } from "../../src/executor/verify";
import type { BlockDef, BlockRegistry, Box } from "../../src/executor/types";

const REG: BlockRegistry = {
  version: "stub",
  sourceHash: "s",
  get(name: string): BlockDef | undefined {
    const map: Record<string, BlockDef> = {
      "minecraft:air": { name: "minecraft:air", runtimeId: 0, minStateId: 0, maxStateId: 0, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "empty", fullCube: false },
      "minecraft:stone": { name: "minecraft:stone", runtimeId: 1, minStateId: 1, maxStateId: 1, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "block", fullCube: true },
      "minecraft:stone_bricks": { name: "minecraft:stone_bricks", runtimeId: 2401, minStateId: 2401, maxStateId: 2401, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "block", fullCube: true },
      "minecraft:sand": { name: "minecraft:sand", runtimeId: 12, minStateId: 12, maxStateId: 12, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "block", fullCube: true },
      "minecraft:lantern": { name: "minecraft:lantern", runtimeId: 500, minStateId: 500, maxStateId: 500, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "block", fullCube: false },
      "minecraft:red_carpet": { name: "minecraft:red_carpet", runtimeId: 555, minStateId: 555, maxStateId: 555, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "block", fullCube: false },
      "minecraft:oak_slab": { name: "minecraft:oak_slab", runtimeId: 556, minStateId: 556, maxStateId: 556, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "block", fullCube: false },
      "minecraft:oak_door": { name: "minecraft:oak_door", runtimeId: 600, minStateId: 600, maxStateId: 600, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "block", fullCube: false },
      "minecraft:structure_void": { name: "minecraft:structure_void", runtimeId: 601, minStateId: 601, maxStateId: 601, states: {}, stateDecode: [], defaultProps: {}, boundingBox: "empty", fullCube: false },
    };
    return map[name];
  },
  idOf(rt: number): string | undefined {
    const m: Record<number, string> = { 0: "minecraft:air", 1: "minecraft:stone", 12: "minecraft:sand", 500: "minecraft:lantern", 555: "minecraft:red_carpet", 556: "minecraft:oak_slab", 600: "minecraft:oak_door", 601: "minecraft:structure_void", 2401: "minecraft:stone_bricks" };
    return m[rt];
  },
  decode: () => undefined,
  encode: () => undefined,
  suggest: () => [],
};

const grid = (setup: Array<[number, number, number, number]>): Grid => {
  const g = new Grid({ from: { x: -10, y: 0, z: -10 }, to: { x: 40, y: 40, z: 40 } });
  for (const [x, y, z, rt] of setup) g.set({ x, y, z }, rt);
  return g;
};
const SB = 2401;
const ST = 1;
const findCheck = (r: ReturnType<typeof verifyPhase>, name: string) => r.checks.find((c) => c.name === name)!;

describe("verify: expect (total kumulatif)", () => {
  it("pass saat jumlah dalam rentang; fail di luar", () => {
    const g = grid([[1, 1, 1, SB], [2, 2, 2, SB], [3, 3, 3, ST]]);
    const r = verifyPhase(g, REG, { checks: [], expect: { "minecraft:stone_bricks": [2, 2], "minecraft:stone": [1, 1] } });
    expect(r.ok).toBe(true);
    expect(findCheck(r, "expect").result).toBe("pass");

    const r2 = verifyPhase(g, REG, { checks: [], expect: { "minecraft:stone_bricks": [3, 4] } });
    expect(r2.ok).toBe(false);
    expect(findCheck(r2, "expect").result).toBe("fail");
    expect(findCheck(r2, "expect").detail).toContain("2");
  });

  it("blok absen (count 0) vs expect nol → pass", () => {
    const g = grid([[1, 1, 1, ST]]);
    const r = verifyPhase(g, REG, { checks: [], expect: { "minecraft:stone_bricks": [0, 0] } });
    expect(r.ok).toBe(true);
  });
});

describe("verify: diff_whitelist", () => {
  it("blok di luar allowedRegion → fail dengan finding", () => {
    const g = grid([[30, 0, 30, SB]]);
    const r = verifyPhase(g, REG, {
      checks: ["diff_whitelist"],
      allowedRegion: { from: { x: 0, y: 0, z: 0 }, to: { x: 9, y: 9, z: 9 } },
    });
    expect(r.ok).toBe(false);
    expect(findCheck(r, "diff_whitelist").result).toBe("fail");
    expect(findCheck(r, "diff_whitelist").findings?.[0]!.coord).toEqual({ x: 30, y: 0, z: 30 });
  });

  it("exemptRegions (region fase sebelumnya) tidak dianggap perubahan", () => {
    const g = grid([[30, 0, 30, SB]]);
    const r = verifyPhase(g, REG, {
      checks: ["diff_whitelist"],
      allowedRegion: { from: { x: 0, y: 0, z: 0 }, to: { x: 9, y: 9, z: 9 } },
      exemptRegions: [{ from: { x: 25, y: 0, z: 25 }, to: { x: 35, y: 5, z: 35 } }],
    });
    expect(r.ok).toBe(true);
  });
});

describe("verify: no_floating & no_gravity_floating", () => {
  it("blok melayang (komponen tak menyentuh tanah) → warning (soft); strict → fail", () => {
    const g = grid([[5, 5, 5, SB]]);
    const r = verifyPhase(g, REG, { checks: ["no_floating"] });
    expect(findCheck(r, "no_floating").result).toBe("warning");
    expect(r.ok).toBe(true); // soft: tidak menggagalkan fase tanpa strict
    const rs = verifyPhase(g, REG, { checks: ["no_floating"], strict: true });
    expect(findCheck(rs, "no_floating").result).toBe("fail");
    expect(rs.ok).toBe(false);
  });

  it("blok di atas full-cube → pass; di tanah (bounds.min.y) → pass", () => {
    // kolom: stone di tanah y=0 menyangga stone_bricks di y=1
    const g = grid([[5, 1, 5, SB], [5, 0, 5, ST], [7, 0, 7, SB]]);
    const r = verifyPhase(g, REG, { checks: ["no_floating"] });
    expect(r.ok).toBe(true);
  });

  it("lengkungan/jembatan tersambung ke tanah → pass (konektivitas, bukan full-cube di bawah)", () => {
    // lengkung: dua pilar di tanah + bentang di atas (tanpa dukungan langsung di bawah bentang)
    const g = grid([
      [5, 0, 5, ST], [5, 1, 5, ST], [5, 2, 5, ST], // pilar kiri
      [9, 0, 5, ST], [9, 1, 5, ST], [9, 2, 5, ST], // pilar kanan
      [5, 3, 5, SB], [6, 3, 5, SB], [7, 3, 5, SB], [8, 3, 5, SB], [9, 3, 5, SB], // bentang MENUMPU di pilar
    ]);
    const r = verifyPhase(g, REG, { checks: ["no_floating"] });
    expect(findCheck(r, "no_floating").result).toBe("pass");
  });

  it("lantai karpet di tanah → pass; karpet di atas slab → terhubung lewat slab → pass", () => {
    const g = grid([[5, 1, 5, 555], [5, 0, 5, 556]]); // carpet rt555, slab rt556 (non-full-cube, non-blok)
    const r = verifyPhase(g, REG, { checks: ["no_floating"] });
    expect(r.ok).toBe(true);
  });

  it("lantern gantung (allowFloating default) → pass meski melayang", () => {
    const g = grid([[5, 5, 5, 500]]); // lantern rt 500
    const r = verifyPhase(g, REG, { checks: ["no_floating"] });
    expect(r.ok).toBe(true);
  });

  it("gravity block (sand) melayang → fail no_gravity; di atas stone → pass", () => {
    // sand di atas tanah (y>groundY), bawah = air → fail
    const floating = grid([[5, 5, 5, 12], [4, 4, 4, ST]]); // groundY=4, sand y=5 tanpa stone di bawah
    expect(findCheck(verifyPhase(floating, REG, { checks: ["no_gravity_floating"] }), "no_gravity_floating").result).toBe("fail");
    const supported = grid([[5, 5, 5, 12], [5, 4, 5, ST]]);
    expect(verifyPhase(supported, REG, { checks: ["no_gravity_floating"] }).ok).toBe(true);
  });

  it("sand di atas slab (non-full-cube) → fail no_gravity (slab bukan penyangga gravitasi)", () => {
    const g = grid([[5, 5, 5, 12], [5, 4, 5, 556]]);
    expect(findCheck(verifyPhase(g, REG, { checks: ["no_gravity_floating"] }), "no_gravity_floating").result).toBe("fail");
  });
});

describe("verify: wall_continuous", () => {
  const wallsBox: Box = { from: { x: 0, y: 0, z: 0 }, to: { x: 4, y: 3, z: 4 } };
  const buildWalls = (hole?: [number, number, number]): Grid => {
    const g = grid([]);
    for (let z = 0; z <= 4; z++)
      for (let y = 0; y <= 3; y++)
        for (let x = 0; x <= 4; x++) {
          if (x === 0 || x === 4 || z === 0 || z === 4) g.set({ x, y, z }, SB);
        }
    if (hole) g.set({ x: hole[0], y: hole[1], z: hole[2] }, 0); // bolong
    return g;
  };

  it("dinding solid → pass; ada bolong → fail", () => {
    expect(verifyPhase(buildWalls(), REG, { checks: ["wall_continuous"], allowedRegion: wallsBox }).ok).toBe(true);
    const hole = buildWalls([0, 1, 2]);
    const r = verifyPhase(hole, REG, { checks: ["wall_continuous"], allowedRegion: wallsBox });
    expect(findCheck(r, "wall_continuous").result).toBe("fail");
  });

  it("openings yang dideklarasikan tidak dianggap bolong", () => {
    const hole = buildWalls([0, 1, 2]);
    const r = verifyPhase(hole, REG, {
      checks: ["wall_continuous"],
      allowedRegion: wallsBox,
      openings: [{ coord: { x: 0, y: 1, z: 2 }, height: 2 }],
    });
    expect(r.ok).toBe(true);
  });

  it("opening yang tidak ada di perimeter → tetap fail", () => {
    const g = buildWalls([0, 1, 2]);
    const r = verifyPhase(g, REG, {
      checks: ["wall_continuous"],
      allowedRegion: wallsBox,
      openings: [{ coord: { x: 2, y: 1, z: 2 }, height: 2 }], // interior, bukan perimeter
    });
    expect(findCheck(r, "wall_continuous").result).toBe("fail");
  });
});

describe("verify: door_reachable (BFS dari luar, celah tinggi 2)", () => {
  // dinding di BATAS allowedRegion 0..5; interior 1..4 terbuka
  const room = (withDoor: boolean): Grid => {
    const g = grid([]);
    for (let z = 0; z <= 4; z++)
      for (let y = 0; y <= 3; y++)
        for (let x = 0; x <= 5; x++) {
          const wallX = x === 0 || x === 5;
          const wallZ = z === 0 || z === 4;
          const isDoorCell = withDoor && x === 0 && y >= 1 && y <= 2 && z === 2;
          if ((wallX || wallZ) && !isDoorCell) g.set({ x, y, z }, SB);
        }
    if (withDoor) {
      g.set({ x: 0, y: 1, z: 2 }, 600); // pintu
      g.set({ x: 0, y: 2, z: 2 }, 600);
    }
    return g;
  };

  it("ruang dengan pintu → reachable (pass)", () => {
    const r = verifyPhase(room(true), REG, {
      checks: ["door_reachable"],
      allowedRegion: { from: { x: 0, y: 0, z: 0 }, to: { x: 5, y: 3, z: 4 } },
      openings: [{ coord: { x: 0, y: 1, z: 2 }, height: 2 }],
    });
    expect(findCheck(r, "door_reachable").result).toBe("pass");
  });

  it("ruang tertutup rapat → unreachable (fail)", () => {
    const r = verifyPhase(room(false), REG, {
      checks: ["door_reachable"],
      allowedRegion: { from: { x: 0, y: 0, z: 0 }, to: { x: 5, y: 3, z: 4 } },
      openings: [{ coord: { x: 2, y: 1, z: 2 }, height: 2 }],
    });
    expect(findCheck(r, "door_reachable").result).toBe("fail");
  });

  it("volume > MAX_VERIFY_VOLUME → inconclusive (tidak hang)", () => {
    const g = grid([[200, 100, 200, SB]]);
    const r = verifyPhase(g, REG, {
      checks: ["door_reachable"],
      allowedRegion: { from: { x: 0, y: 0, z: 0 }, to: { x: 299, y: 199, z: 299 } }, // 300^3 = 27M > 4M
      openings: [{ coord: { x: 1, y: 1, z: 1 }, height: 2 }],
    });
    expect(findCheck(r, "door_reachable").result).toBe("inconclusive");
  });
});

describe("verify: symmetry", () => {
  // bounds grid = bounds build (0..4) → sumbu cermin X di x=2
  const symGrid = (setup: Array<[number, number, number, number]>): Grid => {
    const g = new Grid({ from: { x: 0, y: 0, z: 0 }, to: { x: 4, y: 4, z: 4 } });
    for (const [x, y, z, rt] of setup) g.set({ x, y, z }, rt);
    return g;
  };

  it("simetris sumbu X → pass; asimetris → warning (soft); strict → fail", () => {
    const r = verifyPhase(symGrid([[1, 0, 1, SB], [2, 0, 1, SB], [3, 0, 1, SB]]), REG, { checks: ["symmetry"], symmetry: { x: true } });
    expect(r.ok).toBe(true);

    const r2 = verifyPhase(symGrid([[1, 0, 1, SB], [2, 0, 1, SB], [3, 0, 1, SB], [3, 0, 2, SB]]), REG, { checks: ["symmetry"], symmetry: { x: true } });
    expect(findCheck(r2, "symmetry").result).toBe("warning");
    expect(r2.ok).toBe(true);
    const r3 = verifyPhase(symGrid([[1, 0, 1, SB], [2, 0, 1, SB], [3, 0, 1, SB], [3, 0, 2, SB]]), REG, { checks: ["symmetry"], symmetry: { x: true }, strict: true });
    expect(findCheck(r3, "symmetry").result).toBe("fail");
    expect(r3.ok).toBe(false);
  });

  it("axis eksplisit: cermin di x=2 meski bounds asimetris", () => {
    // bounds 0..4 tapi blok hanya di 1..3 dengan axis eksplisit x=2 → simetris
    const r = verifyPhase(symGrid([[1, 0, 1, SB], [3, 0, 1, SB]]), REG, { checks: ["symmetry"], symmetry: { x: true, axis: { x: 2 } } });
    expect(r.ok).toBe(true);
    // axis bergeser ke x=3 → (1,0,1) pasangannya (5,0,1) kosong → asimetris (warning)
    const r2 = verifyPhase(symGrid([[1, 0, 1, SB], [3, 0, 1, SB]]), REG, { checks: ["symmetry"], symmetry: { x: true, axis: { x: 3 } } });
    expect(findCheck(r2, "symmetry").result).toBe("warning");
  });

  it("structure_void = wildcard (boleh tak berpasangan)", () => {
    const r = verifyPhase(symGrid([[1, 0, 1, SB], [3, 0, 1, 601]]), REG, { checks: ["symmetry"], symmetry: { x: true } });
    expect(r.ok).toBe(true);
  });
});

describe("verify: check tak dikenal & kombinasi", () => {
  it("nama check di luar registry → error saat verifikasi (bukan diam-diam)", () => {
    const g = grid([]);
    expect(() => verifyPhase(g, REG, { checks: ["meltdown"] as never })).toThrow();
  });

  it("semua check lulus → ok; satu gagal → ok=false", () => {
    const g = grid([[5, 1, 5, SB], [5, 0, 5, ST]]);
    const r = verifyPhase(g, REG, { checks: ["no_floating", "diff_whitelist"], allowedRegion: { from: { x: 0, y: 0, z: 0 }, to: { x: 9, y: 9, z: 9 } } });
    expect(r.ok).toBe(true);
    expect(r.checks.length).toBe(2);
  });
});

describe("verify: constraints (Manuel #2 — maksud user, bukan konsistensi)", () => {
  it("tinggi di bawah minHeight → hard fail", () => {
    const g = grid([[5, 1, 5, SB], [5, 0, 5, ST]]); // tinggi 2
    const r = verifyPhase(g, REG, { checks: ["constraints"], constraints: { minHeight: 5 } });
    expect(findCheck(r, "constraints").result).toBe("fail");
    expect(r.ok).toBe(false);
  });

  it("footprint terlampaui → hard fail; floors & symmetry wajib → fail bila tak terpenuhi", () => {
    const g = grid([[9, 0, 9, SB]]);
    const outFootprint = verifyPhase(g, REG, { checks: ["constraints"], constraints: { footprint: { from: { x: 0, y: 0, z: 0 }, to: { x: 5, y: 5, z: 5 } } } });
    expect(findCheck(outFootprint, "constraints").result).toBe("fail");
    const kurangLantai = verifyPhase(g, REG, { checks: ["constraints"], constraints: { floors: 3 } });
    expect(findCheck(kurangLantai, "constraints").result).toBe("fail");
    const butuhSimetri = verifyPhase(g, REG, { checks: ["constraints"], constraints: { symmetry: "x" } });
    expect(findCheck(butuhSimetri, "constraints").result).toBe("fail");
  });

  it("memenuhi semua → pass; tanpa constraints → fail (orchestrator wajib isi)", () => {
    const g = grid([[5, 0, 5, ST], [5, 1, 5, SB]]);
    const ok = verifyPhase(g, REG, {
      checks: ["constraints"],
      constraints: { minHeight: 1, maxHeight: 2, floors: 2, symmetry: "x" },
      symmetry: { x: true },
    });
    expect(findCheck(ok, "constraints").result).toBe("pass");
    const tanpa = verifyPhase(g, REG, { checks: ["constraints"] });
    expect(findCheck(tanpa, "constraints").result).toBe("fail");
  });
});

describe("verify: checkRegion vs allowedRegion (Manuel #5)", () => {
  const build = (): Grid => {
    const g = new Grid();
    for (let y = 64; y <= 66; y++)
      for (let x = 1; x <= 3; x++)
        for (let z = 1; z <= 3; z++) {
          if (x === 1 || x === 3 || z === 1 || z === 3) g.set({ x, y, z }, 2401);
        }
    return g;
  };

  it("menara inset (1..3) dengan allowedRegion 0..8 → wall_continuous FAIL pesan 'region lebih besar'", () => {
    const r = verifyPhase(build(), REG, {
      checks: ["wall_continuous"],
      allowedRegion: { from: { x: 0, y: 64, z: 0 }, to: { x: 8, y: 66, z: 8 } },
    });
    expect(findCheck(r, "wall_continuous").result).toBe("fail");
    expect(findCheck(r, "wall_continuous").detail).toContain("lebih besar dari bangunan");
  });

  it("checkRegion = kotak bangunan (1..3) → wall_continuous PASS meski allowedRegion besar", () => {
    const r = verifyPhase(build(), REG, {
      checks: ["wall_continuous"],
      allowedRegion: { from: { x: 0, y: 64, z: 0 }, to: { x: 8, y: 66, z: 8 } },
      checkRegion: { from: { x: 1, y: 64, z: 1 }, to: { x: 3, y: 66, z: 3 } },
    });
    expect(findCheck(r, "wall_continuous").result).toBe("pass");
  });

  it("diff_whitelist gagal → wall/door DEFERRED (akar dulu), ok=false", () => {
    const g = build();
    g.set({ x: 9, y: 64, z: 9 }, 2401); // sel di luar allowedRegion
    const r = verifyPhase(g, REG, {
      checks: ["diff_whitelist", "wall_continuous", "door_reachable"],
      allowedRegion: { from: { x: 0, y: 64, z: 0 }, to: { x: 8, y: 66, z: 8 } },
      checkRegion: { from: { x: 1, y: 64, z: 1 }, to: { x: 3, y: 66, z: 3 } },
      openings: [{ coord: { x: 1, y: 65, z: 2 }, height: 2 }],
    });
    expect(findCheck(r, "diff_whitelist").result).toBe("fail");
    expect(findCheck(r, "wall_continuous").result).toBe("deferred");
    expect(findCheck(r, "door_reachable").result).toBe("deferred");
    expect(r.ok).toBe(false);
  });
});

describe("PhaseChecks shape", () => {
  it("expect dengan rentang terbalik → ditolak di konstruksi", () => {
    const g = grid([[1, 1, 1, SB]]);
    const cfg: PhaseChecks = { checks: [], expect: { "minecraft:stone_bricks": [3, 1] } }; // min > max
    const r = verifyPhase(g, REG, cfg);
    expect(r.ok).toBe(false);
  });
});
