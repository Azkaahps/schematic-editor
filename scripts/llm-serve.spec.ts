// llm-serve.spec: server build FRESH untuk satu run uji LLM asli.
// Jalankan background: npx vitest run scripts/llm-serve.spec.ts (server hang,
// proses tetap hidup). Port & dir dari env LLM_PORT / LLM_DIR.
import { it } from "vitest";
import { mkdirSync } from "node:fs";
import { createSession } from "../src/http/session.ts";
import { startServer } from "../src/http/server.ts";
import { loadRegistryFromBundle } from "../src/executor/registry.ts";

const port = Number(process.env.LLM_PORT ?? 3011);
const dataDir = process.env.LLM_DIR ?? "reports/llm-run-tmp";
const TOKEN = "llm-test";
mkdirSync(dataDir, { recursive: true });
const reg = await loadRegistryFromBundle(new URL("../src/executor/registry.json", import.meta.url).pathname);
const srv = startServer({ session: createSession({ dataDir, registry: reg }), token: TOKEN, port });
await new Promise<void>((r) => srv.on("listening", () => r()));
console.log(`READY port=${port} dir=${dataDir}`);

it("serve (hang)", { timeout: 0 }, async () => {
  await new Promise<void>(() => {});
});
