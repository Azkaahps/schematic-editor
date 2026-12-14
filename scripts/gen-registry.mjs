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
const boundingBoxOf = new Map();
for (const b of mcdataBlocks) boundingBoxOf.set("minecraft:" + b.name, b.boundingBox === "block" ? "block" : "empty");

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
  });
}

const bundle = { version: "26.2-paper", blocks };
const out = "src/executor/registry.json";
writeFileSync(out, JSON.stringify(bundle));
const bytes = readFileSync(out).length;
console.log(
  `blocks: ${blocks.length} | runtimeId max: ${Math.max(...blocks.map((b) => b.maxStateId))} | ukuran: ${(bytes / 1024).toFixed(0)} KiB | sumber: ${reportsPath}`,
);
