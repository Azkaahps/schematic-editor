# Rancangan: Schematic Editor + AI Agent (Hermes) — sistem anti-halusinasi (v3)

Tanggal: 2026-12-14. Profile: dukun-fullstack. Status: DESAIN v3 (belum build).
Stack (tetap): **Node/TypeScript (strict) + three.js + prismarine (minecraft-data)**.
Sumber: dokumen v3 dari user (rancangan-schematic-editor-ai-agent-v3.md).

Perubahan v2 → v3: primitif tingkat tinggi, anchor relatif, palette alias, validasi block
state, protokol `plan → planId → apply`, apply atomik + idempotency, state machine fase
oleh orchestrator, plan.json machine-checkable, verifikasi struktural, event sourcing.

---

## 1. Tujuan

Web app mirror mc-schematics.com/editor (parse .schem/.litematic/.schematic/.nbt/.mcstructure
client-side, voxel renderer 3D, editor tools, export) + integrasi AI agent (Hermes):
user ketik "build castle" → agent mengerjakan → proses terlihat live.

Wajib TANPA model vision, dan tahan terhadap failure mode LLM: context menyempit → lupa →
halusinasi.

## 2. Block registry (target 26.2-paper)

- Sumber utama: dump Paper SMP `26.2-paper` (server ground truth; minecraft-data
- Fallback / ground truth: dump registry dari server Paper SMP → generate `registry.json`.
- `registry.json` dibundle: `{version, blocks:[{name, runtimeId, defaultState, states, boundingBox}]}`;
  lookup runtimeId ⇄ name O(1). Tidak ada network saat runtime.
- Unknown block → REJECT oleh executor (dengan saran nama terdekat).
- Blok tak dikenal dari schematic lama → `minecraft:structure_void` + dicatat, tidak di-drop diam-diam.
- **Block state divalidasi**, bukan cuma nama: `oak_stairs` dengan `facing=up` ditolak
  dengan daftar nilai yang diizinkan.

## 3. Tiga pilar anti-halusinasi

1. **Memori eksternal:** semua fakta (grid, katalog, rencana, keputusan) di file, bukan di context LLM.
2. **Read-before-write:** tidak ada mutasi tanpa kondisi aktual dari app. App = sumber kebenaran.
   Diwujudkan lewat `guards` (hash region) + `touchedHash` pada plan.
3. **Eksekusi tervalidasi:** mutasi hanya lewat dry-run (`plan`) lalu `apply(planId)`.
   Executor yang menolak, bukan disiplin agent. `/apply` tidak menerima raw ops.

## 4. Prinsip desain stabilitas

| # | Prinsip | Alasan |
|---|---------|--------|
| 1 | Primitif tingkat tinggi (`box`, `walls`, `line`, `cylinder`, `replace`, `remove`) | LLM buruk di aritmatika koordinat; executor yang meng-expand |
| 2 | Koordinat relatif ke anchor | Hilangkan error offset setelah context menyempit |
| 3 | `apply` hanya menerima `planId` dari dry-run | Dry-run tidak bisa dilewati |
| 4 | Apply atomik + `idempotencyKey` | Retry/SSE putus tidak menerapkan batch dua kali |
| 5 | Validasi block state | Cegah state ngawur yang lolos regex nama |
| 6 | State machine fase dijalankan orchestrator | Agent tidak boleh memutuskan "fase selesai" |
| 7 | Rencana = data (`plan.json`) | Acceptance criteria bisa dicek mesin |
| 8 | State digest disuntik tiap turn | Tidak bergantung agent membaca file |
| 9 | Palette terkunci per build | Kosakata kecil → nama blok tidak dikarang |
| 10 | Event sourcing + checkpoint tiap apply | Undo/replay/debug gratis |

## 5. Executor = library murni (tanpa I/O, tanpa HTTP)

```
src/executor/
  types.ts     # Zod schemas + tipe + Result/Error + interface PlanEngine
  grid.ts      # Grid (Map terpaket) + region hash inkremental per chunk
  registry.ts  # loader registry.json, suggest(), normalisasi props
  expand.ts    # expand(op, anchors, palette) → ExpandedPlacement[]  ← deterministik
  plan.ts      # plan(req) → PlanResult   ← PURE (tidak memutasi grid)
  apply.ts     # apply(req) → ApplyResult ← satu-satunya titik mutasi, atomik
```

HTTP layer tipis (Hono + Zod) hanya memanggil `plan()` / `apply()`. Tidak ada logika
yang tidak dicover tes executor.

### 5.1 Konstanta

```ts
LIMITS = {
  MAX_OPS_PER_PLAN: 200,
  MAX_EXPANDED_BLOCKS_PER_PLAN: 5000,   // batas volume per fase (configurable)
  MAX_GUARDS: 50, MAX_ALIASES: 64, MAX_ANCHORS: 64,
  MAX_ERRORS_REPORTED: 25,              // hemat token agent
  MAX_COORD_ABS: 30_000_000,
}
AIR = "minecraft:air";  WORLD_ANCHOR = "world";  // anchor absolut, tidak boleh didefinisikan ulang
```

### 5.2 Blok, alias, anchor

```ts
BlockSpec = { id: "minecraft:xxx", props?: Record<string, string|number|boolean> }
BlockRef  = "$ALIAS" | BlockSpec            // string "minecraft:x" polos DITOLAK
Palette   = Record<"$ALIAS", BlockSpec>      // contoh: $WALL, $ROOF, $FLOOR
Anchor    = { origin: Vec3, rotationY: 0|90|180|270 = 0, mirrorX: boolean = false }
// transform lokal → dunia: mirrorX → rotateY (CW dari atas) → translate(origin)
```

### 5.3 Op (semua punya `anchor` default `"world"`)

| type | field | keterangan |
|------|-------|------------|
| `place` | `at, block, onExisting` | satu blok |
| `box` | `from, to, block, mode, onExisting` | `solid` / `hollow` (6 sisi) / `outline` (12 rusuk) |
| `walls` | `from, to, block, onExisting` | 4 dinding vertikal, tanpa lantai/atap |
| `line` | `from, to, block, onExisting` | Bresenham 3D inklusif |
| `cylinder` | `base, radius(1–64), height(1–256), block, mode, onExisting` | sumbu Y; `solid`/`hollow` |
| `replace` | `from, to, match, block` | ganti HANYA sel yang cocok `match` |
| `remove` | `from, to` | jadi air; satu blok: from == to |

- `onExisting`: `"only-air"` (**default**, lewati sel terisi) atau `"overwrite"`.
- `from`/`to` inklusif, boleh urutan apa pun (executor menormalkan).
- Belum ada: `stairs_run` (butuh aturan facing/half per segmen) — tambah setelah `expand` dasar teruji.

### 5.4 Request

```ts
PlanRequest = {
  buildId: string,
  baseRev: int,                       // rev yang dilihat agent
  anchors: Record<name, Anchor> = {},
  palette: Palette = {},
  ops: Op[],                          // 1..MAX_OPS_PER_PLAN
  allowedRegion?: Box,                // whitelist fase: sel di luar → ditolak
  guards: { region: Box, expectedHash: RegionHash }[] = [],
}
ApplyRequest = { planId: PlanId, idempotencyKey: string(8..64) }
```

Semua schema `strictObject`: key asing (mis. `checkRef` gaya v2) ditolak.

### 5.5 Protokol plan → apply

```
POST /plan/diff {PlanRequest}
  → {ok:true, planId, baseRev, touchedHash, stats}   // planId = sha256(request kanonik + baseRev + touchedHash)
  → {ok:false, errors[], truncated}                  // semua error terstruktur, maks 25

POST /apply {planId, idempotencyKey}
  → {ok:true, newRev, replayed, changed, checkpointId}
  → {ok:false, error}
```

Aturan:
- `plan()` murni: tidak memutasi grid; plan disimpan di cache ber-TTL.
- `apply()` menghitung ulang hash region yang disentuh. Beda dengan `touchedHash`
  → `touched-region-changed` (agent wajib plan ulang). Rev naik karena perubahan di
  tempat lain **tidak** membatalkan plan.
- Atomik: semua sel diterapkan atau tidak sama sekali. Checkpoint (undo-log) dibuat otomatis
  tepat sebelum setiap apply.
- Idempotensi: key sama + plan sama → hasil lama (`replayed:true`), tidak apply ulang.
  Key sama + plan beda → `idempotency-key-reuse`.
- Sukses apply → `rev++`, stream SSE, update `grid_state.json`.

### 5.6 Error terstruktur

Error dry-run (`PlanError`, tiap item punya `opIndex`, `null` untuk level-plan):

| kind | payload penting |
|------|-----------------|
| `unknown-block` | `name`, `suggestions[]` |
| `unknown-alias` / `unknown-anchor` | `alias` / `anchor` |
| `invalid-property` | `block, property, allowedProperties[]` |
| `invalid-property-value` | `block, property, value, allowedValues[]` |
| `out-of-bounds` | `coord` |
| `outside-allowed-region` | `coord` |
| `degenerate-shape` | `reason` |
| `guard-mismatch` | `guardIndex, expected, actual` |
| `limit-exceeded` | `limit: "ops"｜"expanded-blocks", max, actual` |

Error apply (`ApplyError`): `unknown-plan`, `plan-expired`, `touched-region-changed`
(`expectedHash, actualHash, currentRev`), `idempotency-key-reuse`.

### 5.7 Hasil

```ts
PlanStats = {
  opCount, expandedCells,   // sel hasil expand sebelum filter onExisting
  wouldChange, skipped,     // yang benar-benar berubah vs dilewati
  byBlock: Record<id, n>,   // dicocokkan dengan plan.json `expect`
  bounds: Box | null,
}
```

### 5.8 Registry & hasil expand

```ts
interface BlockRegistry { version; get(name): BlockDef|undefined; suggest(name, limit?): string[] }
BlockDef      = { name, states: Record<prop, string[]>, defaultProps }
ResolvedBlock = { name, props }   // semua state terisi default, key terurut (kanonik)
ExpandedPlacement = { coord, block: ResolvedBlock, opIndex, onExisting }  // urutan deterministik z,y,x naik
interface PlanEngine { plan(req): PlanResult; apply(req): ApplyResult }
```

Implementasi referensi kontrak: `executor-v3/src/executor/types.ts` (+ `types.test.ts`).

## 6. Zod = satu sumber tipe TS + kontrak agent

- Dua lapis: **sintaks** (Zod di boundary HTTP) → **semantik** (executor: registry, anchor,
  alias, bounds, state, guard).
- `zod-to-json-schema` → JSON Schema/OpenAPI untuk semua tool (`plan/diff`, `apply`,
  `grid/region-hash`, `grid/summary`) → diberikan ke Hermes sebagai spesifikasi tool
  (function calling strict), bukan sekadar prompt.

## 7. Grid terpaket

```ts
key = (x-minX) + (y-minY)*sx + (z-minZ)*sx*sy      // bukan string "x,y,z"
class Grid { blocks = new Map<number, number>(); rev = 0 }  // key → runtimeId; air tidak disimpan
```

- Executor: `Map<number, number>` sparse + **hash region inkremental per chunk** (untuk `touchedHash`/guard).
- Renderer: chunked typed arrays (`Uint32Array` per chunk 32³) dari snapshot grid →
  three.js `InstancedMesh`. Terpisah dari grid executor.
- Persistensi: **event sourcing**. Op log append-only; grid = hasil fold. Undo, replay,
  dan reproduksi bug dari log.

## 8. State eksternal (file = memori)

```
builds/<nama>/grid_state.json   # snapshot grid, bounds, rev, regions, checkpoints
builds/<nama>/oplog.jsonl       # op log append-only (sumber kebenaran untuk replay)
builds/<nama>/plan.json         # fase, anchors, palette, expect, checks (machine-checkable)
builds/<nama>/BLOCKS.md         # katalog blok tersortir (ritual init agent)
builds/<nama>/CATATAN.md        # intent, keputusan, konflik, hasil verifikasi (untuk manusia)
```

Ritual init agent: `block_catalog(all)` → sortir → tulis `BLOCKS.md` + `CATATAN.md`.
Semua lookup baca file, bukan context.

### 8.1 plan.json (acceptance criteria sebagai data)

```json
{
  "anchors": { "tower": { "origin": {"x":10,"y":64,"z":10}, "rotationY": 0 } },
  "palette": { "$WALL": {"id":"minecraft:stone_bricks"}, "$ROOF": {"id":"minecraft:dark_oak_stairs","props":{"half":"bottom"}} },
  "phases": [
    { "name": "walls",
      "allowedRegion": { "from": {...}, "to": {...} },
      "expect": { "minecraft:stone_bricks": [380, 420] },
      "checks": ["wall_continuous", "no_floating", "door_reachable"] }
  ]
}
```

Verifier membandingkan grid dengan `expect` + `checks`. Agent tidak bisa "merasa selesai"
kalau angkanya tidak cocok.

## 9. Tool surface (REST + SSE, kontrak dari Zod)

- `GET /blocks` · `GET /grid` (x,y,z | region) · `GET /grid/region-hash`
- `POST /plan/diff` · `POST /apply` · `GET /grid/summary`
- `POST /checkpoint` · `POST /undo` · `POST /note` · `SSE /events`
- Agent = planner/supervisor; app = executor. Agent tidak pernah menyentuh grid langsung.

## 10. Orkestrasi (disiplin dipindah dari agent ke kode)

State machine fase, dijalankan **orchestrator**:

```
INIT → per fase: DRAFT → DIFF(plan) → [error? revisi, maks N] → APPLY → VERIFY
         VERIFY lulus → fase berikutnya
         VERIFY gagal → FIX (maks 3×) → HALT + lapor
```

- Agent tidak boleh memutuskan "fase selesai"; transisi hanya jika VERIFY lulus.
- **Deteksi loop:** op yang sama ditolak dengan error yang sama 2× → HALT, jangan muter.
- **State digest** disuntik otomatis di setiap panggilan LLM (<500 token): fase aktif, rev,
  hasil apply terakhir, 3 error terakhir, palette, anchors.
- **Single writer + lease region:** kalau user edit manual saat agent bekerja, lock region
  sederhana mengurangi konflik (hash region tetap menangkap sisanya).
- Sisi LLM: temperature rendah, function-calling dengan JSON schema strict, tool sedikit dan
  sempit, hasil tool ringkas dan terpaginasi (bukan dump grid).

## 11. Verifikasi tanpa vision

Grid = ground truth (lebih kuat dari vision; vision bisa tertipu).

- Flood-fill kontinuitas dinding (bocor = gagal).
- Summary per fase vs `plan.json` (`byBlock` vs `expect`).
- Bounds/layer: tinggi seragam, gerbang ada celah, tidak ada blok di luar bounds.
- **Floating blocks:** blok tanpa jalur dukungan ke tanah (kecuali yang dikecualikan).
- **Gravity blocks** (sand/gravel) tanpa penyangga.
- **Reachability:** BFS dari luar ke dalam lewat pintu (ruang kosong tinggi 2).
- **Symmetry check** bila plan menyatakan simetris.
- **Diff whitelist:** blok berubah di luar `allowedRegion` fase = gagal.
- Diff antar rev: hanya blok yang direncanakan yang berubah.

## 12. Testing

- **Property tests** (fast-check + vitest):
  - grid hanya berisi runtimeId valid;
  - plan stale selalu tertangkap (`touched-region-changed`);
  - apply atomik: gagal = grid identik byte-per-byte dengan sebelumnya;
  - idempotency: apply dua kali dengan key sama = efek satu kali;
  - `expand`: `box solid` = volume; `hollow` = volume − interior; rotasi 4× kembali ke awal;
  - randomized plan vs model referensi naif (array 3D), diff state per batch.
- **Unit:** tiap varian `PlanError`/`ApplyError`, `onExisting`, `replace` tanpa match, anchor
  mirror+rotasi.
- **Chaos agent** (skrip tanpa LLM): kirim nama blok salah, state salah, plan basi, batch
  duplikat, koordinat di luar bounds, retry setelah sukses. Grid tidak boleh korup; error
  selalu terstruktur.
- **Golden builds** (menara, rumah, dinding) dengan kriteria lulus/gagal otomatis untuk
  mengukur success rate dengan LLM asli tiap ganti model atau prompt.

## 13. Recovery

Context reset → baca `grid_state` + `plan.json` + `BLOCKS.md` + `CATATAN.md` + state digest →
resume dari fase terakhir. Checkpoint otomatis sebelum setiap apply; undo ke checkpoint mana
pun jika fase kacau.

## 14. Keputusan tetap

- Stack: Node/TypeScript strict + three.js + prismarine.
- `MAX_EXPANDED_BLOCKS_PER_PLAN` default 5000, `MAX_OPS_PER_PLAN` 200 (keduanya configurable).
  Batas volume per build diatur bounds.
- Mode kerja: buka .schem dulu, agent lanjut bangun/rombak (dari nol maupun edit).
- Versi registry: 26.2-paper (Paper primary, minecraft-data 26.1 fallback).
- Rust/WASM: ditunda. Hanya dipertimbangkan untuk flood-fill/diff grid besar **setelah**
  profiling menunjukkan JS lambat (executor murni → mudah dipisah jadi modul WASM).

## 15. Urutan build

1. **Kontrak** (`types.ts`) — selesai, 12 test skema lulus.
2. `expand.ts` + property test.
3. `registry.ts` (loader, `suggest`, normalisasi props).
4. `grid.ts` dengan hash region inkremental + event sourcing.
5. `plan.ts` / `apply.ts` + test atomik/idempotency.
6. HTTP (Hono) + SSE + JSON Schema untuk agent.
7. Verifier (flood-fill, floating, reachability) + `plan.json` checker.
8. Orchestrator (state machine, state digest, loop detection).
9. Renderer three.js + importer (.schem/.litematic/.nbt/.mcstructure).
10. Chaos agent + golden builds.
