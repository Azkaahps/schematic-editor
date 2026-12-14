// Build-time: generate src/executor/registry.json dari minecraft-data (pc/26.1).
// Cakupan dicek saat build: Java 1.26.4 TIDAK ada di minecraft-data (maks 26.1);
// bundle memakai 26.1 — delta blok 26.1→26.4 dicatat di CATATAN, fallback dump Paper SMP.
import { readFileSync, writeFileSync } from "node:fs";

const DIR = "node_modules/minecraft-data/minecraft-data/data/pc/26.1";
const blocks = JSON.parse(readFileSync(`${DIR}/blocks.json`, "utf8"));

const bundle = {
  version: "26.1",
  blocks: blocks.map((b) => {
    const states = {};
    const defaults = {};
    for (const s of b.states ?? []) {
      // state bool: values tidak dibawa data (hanya num_values:2) → ["true","false"]
      const values = s.type === "bool" ? ["true", "false"] : s.values ?? [];
      states[s.name] = values;
      defaults[s.name] = s.type === "bool" ? "false" : values[0] ?? "0";
    }
    return {
      name: "minecraft:" + b.name,
      runtimeId: b.defaultState,
      minStateId: b.minStateId ?? b.defaultState,
      maxStateId: b.maxStateId ?? b.defaultState,
      states,
      defaultProps: defaults,
      boundingBox: b.boundingBox === "block" ? "block" : "empty",
    };
  }),
};

const out = "src/executor/registry.json";
writeFileSync(out, JSON.stringify(bundle));
const bytes = readFileSync(out).length;
console.log(
  `blocks: ${bundle.blocks.length} | runtimeId max: ${Math.max(...bundle.blocks.map((b) => b.runtimeId))} | ukuran: ${(bytes / 1024).toFixed(0)} KiB`,
);
