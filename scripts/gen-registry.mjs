// Build-time: generate src/executor/registry.json dari SERVER Paper (ground truth,
// sesuai review Manuel #2). Sumber:
//   1. laporan data generator Paper: generated/reports/blocks.json (dari
//      `java -DbundlerMainClass=net.minecraft.data.Main -jar paper.jar --reports`,
//      butuh Java 25+; tiap state membawa {id, properties} eksplisit)
//   2. minecraft-data pc/26.1 (HANYA untuk boundingBox — tidak ada di reports)
// Jalankan: node scripts/gen-registry.mjs <path-to-reports-blocks.json> [mcdata-dir]
import { readFileSync, writeFileSync } from "node:fs";

const reportsPath = process.argv[2] ?? "reports/blocks.json";
const mcdataDir = process.argv[3] ?? "node_modules/minecraft-data/minecraft-data/data/pc/26.1";

const reports = JSON.parse(readFileSync(reportsPath, "utf8"));
const mcdataBlocks = JSON.parse(readFileSync(`${mcdataDir}/blocks.json`, "utf8"));
const shapes = JSON.parse(readFileSync(`${mcdataDir}/blockCollisionShapes.json`, "utf8"));
const boundingBoxOf = new Map();
const fullCubeOf = new Map();
for (const b of mcdataBlocks) boundingBoxOf.set("minecraft:" + b.name, b.boundingBox === "block" ? "block" : "empty");
// fullCube per STATE (review Manuel #3.1): slab[type=double] full padahal bottom tidak,
// snow 8 layer penuh, dst. Urutan array collision = mixed-radix mcdata (prop terakhir LSB,
// sama dengan konvensi decode prismarine yang sudah diverifikasi).
const fullCubeStatesOf = new Map(); // name → boolean[] per state
const blockMovementStatesOf = new Map(); // name → boolean[] per state
const mcdataStateDecl = new Map(); // name → states declaration (untuk mapping Paper state → index)
for (const b of mcdataBlocks) mcdataStateDecl.set("minecraft:" + b.name, b.states);
const STEP_UP = 0.6; // tinggi langkah pemain MC: blok dengan top <= 0.6 bisa dilewati
const isFullShape = (shape) => shape && shape.length === 1 && shape[0][0] === 0 && shape[0][1] === 0 && shape[0][2] === 0 && shape[0][3] === 1 && shape[0][4] === 1 && shape[0][5] === 1;
for (const [name, sidRaw] of Object.entries(shapes.blocks)) {
  const ids = Array.isArray(sidRaw) ? sidRaw : [sidRaw];
  fullCubeOf.set("minecraft:" + name, ids.every((id) => isFullShape(shapes.shapes[String(id)])));
  fullCubeStatesOf.set(
    "minecraft:" + name,
    ids.map((id) => isFullShape(shapes.shapes[String(id)])),
  );
  blockMovementStatesOf.set(
    "minecraft:" + name,
    ids.map((id) => {
      const shape = shapes.shapes[String(id)];
      return shape ? shape.some((a) => a[4] > STEP_UP) : false; // top AABB > 0.6 → menghalangi gerak
    }),
  );
}
// mapping props Paper → index mixed-radix mcdata (prop terakhir = LSB; weight dihitung mundur)
function stateIndexFromProps(props, decl) {
  const weights = [];
  let w = 1;
  for (let i = decl.length - 1; i >= 0; i--) {
    weights[i] = w;
    w *= decl[i].num_values ?? 1;
  }
  let idx = 0;
  for (let i = 0; i < decl.length; i++) {
    const v = props[decl[i].name];
    if (v === undefined) return -1;
    // nilai props dari laporan Paper adalah STRING — cari posisi enum via values[],
    // atau inferensi untuk bool/int (mcdata bool TIDAK punya values)
    const values = decl[i].values;
    let pos;
    if (values) pos = values.indexOf(String(v));
    else if (decl[i].type === "bool") pos = v === "true" ? 1 : 0;
    else pos = Number(v);
    if (!Number.isFinite(pos) || pos < 0) return -1;
    idx += pos * weights[i];
  }
  return idx;
}

const blocks = [];
for (const [name, entry] of Object.entries(reports)) {
  const statesList = entry.states
    .map((s) => ({ id: s.id, props: s.properties ?? {} }))
    .sort((a, b) => a.id - b.id);
  const minStateId = Math.min(...statesList.map((s) => s.id));
  const maxStateId = Math.max(...statesList.map((s) => s.id));
  const defId = entry.states.find((x) => x.default === true)?.id;
  const def = statesList.find((s) => s.id === defId) ?? statesList[0];
  const properties = entry.properties ?? {}; // urutan kunci = urutan radix (terakhir = LSB)
  const states = {};
  for (const [k, v] of Object.entries(properties)) states[k] = [...v];
  // per-state predicates dari collision mcdata (via mapping props → index mixed-radix)
  const decl = mcdataStateDecl.get(name) ?? null;
  let fullCubeStates;
  let blocksMovementStates;
  if (decl) {
    const fc = fullCubeStatesOf.get(name);
    const bm = blockMovementStatesOf.get(name);
    if (fc && bm) {
      const total = decl.reduce((acc, s) => acc * (s.num_values ?? 1), 1);
      if (fc.length === total && bm.length === total) {
        // indeks per state Paper (urutan id) — state id server vs indeks mcdata bisa
        // beda urutan, jadi petakan LEWAT props, bukan posisi.
        const byProps = new Map();
        for (const s of statesList) {
          const idx = stateIndexFromProps(s.props, decl);
          if (idx >= 0) byProps.set(idx, { fullCube: fc[idx], blocksMovement: bm[idx] });
        }
        fullCubeStates = statesList.map((s) => {
          const hit = byProps.get(stateIndexFromProps(s.props, decl));
          return hit ? hit.fullCube : false;
        });
        blocksMovementStates = statesList.map((s) => {
          const hit = byProps.get(stateIndexFromProps(s.props, decl));
          return hit ? hit.blocksMovement : false;
        });
      }
    }
  }
  blocks.push({
    name,
    runtimeId: def.id,
    minStateId,
    maxStateId,
    states,
    stateDecode: Object.keys(properties).map((k) => ({ name: k, numValues: properties[k].length })),
    statesList,
    defaultProps: def.props,
    boundingBox: boundingBoxOf.get(name) ?? "block",
    fullCube: fullCubeOf.get(name) ?? boundingBoxOf.get(name) === "block",
    ...(fullCubeStates ? { fullCubeStates } : {}),
    ...(blocksMovementStates ? { blocksMovementStates } : {}),
  });
}

const bundle = { version: "26.2-paper", blocks };
const out = "src/executor/registry.json";
writeFileSync(out, JSON.stringify(bundle));
const bytes = readFileSync(out).length;
console.log(
  `blocks: ${blocks.length} | runtimeId max: ${Math.max(...blocks.map((b) => b.maxStateId))} | ukuran: ${(bytes / 1024).toFixed(0)} KiB | sumber: ${reportsPath}`,
);
