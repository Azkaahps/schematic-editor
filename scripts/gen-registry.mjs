// Build-time: generate src/executor/registry.json dari minecraft-data (pc/26.1).
// Cakupan dicek saat build: Java 1.26.4 TIDAK ada di minecraft-data (maks 26.1);
// bundle memakai 26.1 — delta blok 26.1→26.4 dicatat di CATATAN, fallback dump Paper SMP.
import { readFileSync, writeFileSync } from "node:fs";

const DIR = "node_modules/minecraft-data/minecraft-data/data/pc/26.1";
const blocks = JSON.parse(readFileSync(`${DIR}/blocks.json`, "utf8"));

// konvensi mixed-radix (diverifikasi vs prismarine-block):
// offset = defaultState - minStateId; state TERAKHIR = digit paling tidak signifikan
const decodeAt = (states, offset) => {
  const props = {};
  for (let i = states.length - 1; i >= 0; i--) {
    const s = states[i];
    const values = s.type === "bool" ? ["true", "false"] : s.values ?? [];
    const idx = offset % s.num_values;
    props[s.name] = values[idx] ?? String(idx);
    offset = Math.floor(offset / s.num_values);
  }
  return props;
};

const bundle = {
  version: "26.1",
  blocks: blocks.map((b) => {
    const statesOrdered = (b.states ?? []).map((s) => ({
      name: s.name,
      numValues: s.num_values,
    }));
    const states = {};
    const defaults = decodeAt(b.states ?? [], b.defaultState - (b.minStateId ?? b.defaultState));
    for (const s of b.states ?? []) {
      // state bool: values tidak dibawa data (hanya num_values:2) → ["true","false"]
      const values = s.type === "bool" ? ["true", "false"] : s.values ?? [];
      states[s.name] = values;
    }
    return {
      name: "minecraft:" + b.name,
      runtimeId: b.defaultState,
      minStateId: b.minStateId ?? b.defaultState,
      maxStateId: b.maxStateId ?? b.defaultState,
      states,
      stateDecode: statesOrdered,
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
