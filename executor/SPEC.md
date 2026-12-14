# SPEC — executor schematic editor (kontrak semantik)

Referensi: rancangan v3 (`CATATAN/2026-12-14_rancangan-schematic-editor-ai-agent-v3.md`).
Dokumen ini menjawab semua celah semantik dan keputusan yang belum didefinisikan.
Satu test per keputusan wajib ada (daftar di §12).

---

## 1. Ruang koordinat & transform anchor

- Semua koordinat integer. `Vec3 = {x:int, y:int, z:int}`.
- Semua koordinat op adalah **lokal terhadap anchor** (kecuali `anchor: "world"`).
- Transform lokal → dunia, urutan tetap:
  `p → mirrorX? (x := -x) → rotateY(rotationY) → translate(origin)`
- Tabel rotasi (derajat, searah jarum jam dilihat dari atas / +y):

| rotationY | (x, z) → |
|-----------|-----------|
| 0   | ( x,  z) |
| 90  | (-z,  x) |
| 180 | (-x, -z) |
| 270 | ( z, -x) |

- Anchor flat: **tidak ada anchor-of-anchor**. `WORLD_ANCHOR = "world"` tidak boleh
  didefinisikan ulang.
- Property test: rotasi 4×90 = identitas; mirror∘mirror = identitas;
  transform konsisten untuk semua op shape (box tetap box, walls tetap 4 sisi).

## 2. Semantik op & edge case

`from`/`to` inklusif; executor menormalkan (min..max per sumbu) SEBELUM expand.
`onExisting` default `"only-air"` kecuali `replace`/`remove`.

| Op | Aturan tepi |
|----|-------------|
| `place` | satu sel. `only-air` di sel terisi → skip (masuk `skipped`). `overwrite` → set. |
| `box` | `solid` = seluruh volume. `hollow` = 6 sisi (min/max per sumbu), interior air. `outline` = 12 rusuk (tepi tepi). `from==to` = 1 sel (bukan degenerate). |
| `walls` | **extent Y = `from.y..to.y`** (sama seperti box). Footprint = rect (x,z). 1 lapis = `from.y == to.y`. `from.x==to.x && from.z==to.z` → `degenerate-shape` (tidak ada perimeter). Hanya 4 sisi vertikal; lantai/atap tidak disentuh. |
| `line` | Bresenham 3D inklusif. `from==to` = 1 sel. |
| `cylinder` | `base` = pusat alas (y = dasar). Radius 1..64, height 1..256 (dipaksa Zod). `hollow` = kulit silinder (tebal 1), interior air. |
| `replace` | match by id + props (decode via statesList/radix); props tak disebut = any. |
| `remove` | sel terisi → air; sel sudah air → skip. Menarget state PRA-plan (snapshot). |
| `place`/`box`/`walls`/`line`/`cylinder` + `replace`/`remove` | **Overlap antar-op dalam satu plan: op BERINDEKS LEBIH BESAR menang** (dedupe di plan); `overlappedCells` di PlanStats = sinyal agent (overlap tak sengaja = tanda salah hitung). |

`degenerate-shape` juga untuk: cylinder height/radius 0 (dicek Zod), walls footprint 1×1.

## 3. Guard & read-before-write

- `guards: {region, expectedHash}[]` (max 50) — region yang "tidak boleh berubah".
- **Guards diperiksa DUA KALI: di `plan()` (dry-run) DAN di `apply()` (sebelum mutasi).**
  Kegagalan di apply → `ApplyError guard-mismatch {guardIndex, expected, actual, currentRev}`.
- `touchedHash` = hash region gabungan semua sel hasil expand (lihat §5). Selalu
  diperiksa ulang di apply: beda → `touched-region-changed {expectedHash, actualHash, currentRev}`.
- Rev naik karena perubahan di LUAR touched region → plan tetap berlaku (tidak membatalkan).
- `baseRev` = rev yang dilihat agent saat plan; tidak wajib sama dengan rev saat apply
  (hanya hash region/guard yang menentukan).

## 4. `planId` — canonical request

`planId = sha256(kanonik(expandedPlacements) + kanonik(allowedRegion) + baseRev + touchedHash)`.

Karena expand deterministik, planId berbasis **hasil expand**, bukan request mentah:
- alias sudah di-resolve, anchor sudah diterapkan, koordinat sudah dunia.
- kanonik: JSON kunci terurut leksikografis (rekursif), number integer apa adanya
  (tanpa eksponen), array terurut sesuai urutan deterministik expand (z,y,x naik).
- `allowedRegion` dinormalisasi (min..max) sebelum masuk hash.
- Cache plan: in-memory, TTL 10 menit. Restart → `plan-expired` (agent plan ulang).
- Konstanta: `touchedHash` region kosong = `sha256("")` (plan tanpa sel yang mengubah apa pun).

## 5. Hash region (64-bit, inkremental per chunk)

- Chunk = 32³, sejajar origin grid (align floor).
- Isi chunk: daftar `[key, runtimeId]` terurut ascending → kanonik → **xxhash64** (hex).
- Hash chunk kosong = xxhash64 dari representasi kosong (bukan hash kosong global).
- Region hash = xxhash64 atas gabungan hash chunk yang beririsan, chunk terurut
  (cx, cy, cz) ascending.
- Hanya runtimeId yang di-hash (nama/props tidak) — deterministik dalam satu build.
- Implementasi xxhash64 pure-JS; test: hash berubah jika satu sel berubah; hash sama
  jika konten sama (kanonik); region = gabungan chunk konsisten.

## 6. Registry & block state

- **Sumber utama: laporan data generator server Paper** (`java
  -DbundlerMainClass=net.minecraft.data.Main -jar paper.jar --reports`, butuh Java 25+;
  `generated/reports/blocks.json`). Tiap state membawa `{id, properties}` eksplisit →
  `statesList` di bundle; decode TANPA radix math. Server 26.2 > minecraft-data
  (Java maks 26.1). `boundingBox` diambil dari minecraft-data (tidak ada di reports).
- `BlockDef = {name, runtimeId, minStateId, maxStateId, states, stateDecode,
  statesList?, defaultProps, boundingBox}`.
- **Stempel persistensi**: `fingerprint = version#sourceHash` (hash isi bundle) —
  wajib ditulis di header `grid_state.json`/`oplog.jsonl`; load ditolak bila tidak cocok
  (runtimeId bergeser antar versi registry; oplog menyimpan `{name, props}`, bukan
  runtimeId mentah).
- Props dinormalisasi: semua nilai jadi string sebelum dibandingkan; props yang tidak
  disebut di `BlockSpec` diisi `defaultProps`; `ResolvedBlock` = name + props kanonik
  (kunci terurut).
- Validasi state: property tidak dikenal → `invalid-property {allowedProperties[]}`;
  nilai tidak diizinkan → `invalid-property-value {allowedValues[]}`.
- `suggest(name, limit=5)`: Levenshtein (case-insensitive) atas nama registry.
- String `"minecraft:x"` polos sebagai `block` → ditolak (harus `$ALIAS` atau `BlockSpec`).

## 7. Verifier (tanpa vision) — v1

Verifier v1 dibatasi ke dalam build bounds; jika volume build > `MAX_VERIFY_VOLUME`
(4.000.000 sel) → check BFS dikembalikan `inconclusive` + alasan (count tetap dihitung).

- **Blocking predicate (walkable)**: blok dengan boundingBox `full` = blocking,
  KECUALI `door`/`trapdoor` (dianggap terbuka/passable). Sisanya passable.
  Simplifikasi ini didokumentasikan di CATANAT per build.
- **`wall_continuous`**: perimeter 4 sisi fase (dari `allowedRegion` + range Y fase)
  harus solid, kecuali sel yang terdaftar di `openings` pada phase di plan.json.
- **`no_floating`**: sel di (x,y,z) didukung jika: `y == bounds.min.y`, ATAU blok di
  bawahnya full-cube, ATAU bloknya ada di `allow_floating` (default:
  lantern, chain, torch, wall_torch, vine, ladder, lever, button, sign, wall_sign,
  banner, wall_banner, flower_pot). `allow_floating` bisa ditambah per build di plan.json.
- **`door_reachable`**: BFS dari luar (sisi bounds min) ke dalam lewat sel passable
  (tinggi 2: (x,y,z) dan (x,y+1,z) keduanya passable) sampai mencapai posisi pintu yang
  dideklarasikan di `openings`. Gagal → fase `fail`.
- **`no_gravity_floating`**: sand/gravel tanpa support → fail.
- **`symmetry`**: hanya bila plan.json menyatakan; cermin X dan/atau Z, bandingkan
  runtimeId (dengan `structure_void` = wildcard).
- **Diff whitelist**: sel berubah di luar `allowedRegion` fase → fail.
- **`expect`**: **total absolut di akhir fase** (kumulatif seluruh build), keyed by
  nama blok, range `[min,max]` inklusif. Verifier map nama → runtimeId via registry.

## 8. Apply: atomik, idempotensi, & durability

- `apply()`: 1) cek plan ada & belum expired → 2) re-check touchedHash (hash sparse
  atas HANYA chunk yang memuat placement, bukan bbox) → 3) re-check guards → 4) semua
  lolos → **PREPARE event** (`{name, props}` + planId + idempotencyKey, bukan runtimeId
  mentah — selamat dari perubahan registry) → 5) **PERSIST sinkron** (fsync; gagal →
  `persist-failed`, tidak ada mutasi) → 6) **COMMIT** ke grid. Tidak ada await antara
  re-check hash dan mutasi.
- Gagal di 1–4 → tidak ada mutasi sama sekali (grid identik byte-per-byte).
- `idempotencyKey` (8..64 char): key sama + planId sama → `{replayed:true, hasil lama}`.
  Key sama + planId beda → `idempotency-key-reuse`. `hydrateIdempotency(oplog)` rebuild
  tabel idempotensi setelah restart — setelah crash tidak pernah dobel-apply.
- Event oplog per apply: `{rev, planId, idempotencyKey, ops:[{x,y,z, from, to}]}` —
  grid = fold oplog (blok di-resolve via registry saat fold); undo = checkpoint atau
  fold ulang sampai rev target.

## 9. plan.json ↔ PlanRequest (orkestrasi)

- Orkestrator membaca plan.json; **satu fase bisa dipecah jadi beberapa PlanRequest**
  (kalau estimasi expanded > MAX_EXPANDED_BLOCKS_PER_PLAN, split per op/primitif).
- VERIFY dijalankan di **akhir fase** (state sebelum fase berikutnya).
- Fase `name` unik; `checks` hanya string dari registry check resmi:
  `wall_continuous | no_floating | door_reachable | no_gravity_floating | symmetry | diff_whitelist`.
  String lain → error plan.json saat load.

## 10. Orkestrator & anti-loop

- State machine: `INIT → DRAFT → DIFF → [revisi ≤ 4×] → APPLY → VERIFY →
  [lulus → next] / [gagal → FIX ≤ 3× → HALT]`.
- **Deteksi loop**: signature op (type + koordinat dunia + blok resolve) ditolak dengan
  error kind yang sama 2× berturut-turut dalam satu fase → HALT + lapor.
- **State digest** (<500 token, disuntik tiap turn LLM): build, fase aktif, rev,
  apply terakhir `{rev, changed}`, 3 error terakhir, palette aliases, anchors,
  sisa fase. Di-cache, bukan di-generate dari dump grid.
- **Single writer + lease region**: saat agent aktif, region lease (box) dilock;
  edit manual di luar lease bebas (hash tetap menangkap konflik).

## 11. Boundary HTTP (Hono + Zod) & SSE

- Bind `127.0.0.1` saja. `POST /apply` wajib header `x-build-token` (token lokal dari
  config; SSE dan endpoint baca tanpa token).
- Zod `strictObject` di semua body; key asing → 400 terstruktur.
- SSE event: `phase`, `plan`, `apply`, `verify`, `note`, `state`.
  - `apply`: `{type, newRev, changed, replayed, changedChunks:[{cx,cy,cz}]}`
  - Renderer rebuild HANYA chunk yang dirty (bukan seluruh mesh).
- Error dedup: `unknown-block` sama di banyak op → 1 error + `count` (max 25 error,
  `truncated:true`).

## 12. Daftar test wajib (1 per keputusan)

1. `walls` extent Y = from.y..to.y; 1 lapis dari.y==to.y; footprint 1×1 → degenerate.
2. Guards di-recheck saat apply → `guard-mismatch`.
3. `remove` di air → no-op skipped; `replace` tanpa match → ok, 0 change.
4. `planId` beda bila palette/anchor/allowedRegion/ops beda (canonicalization property).
5. xxhash64: satu sel berubah → hash berubah; kanonik → hash stabil.
6. Rotasi 4×90 = identitas; mirror∘mirror = identitas; walls tetap walls setelah rotasi.
7. `invalid-property` / `invalid-property-value` dengan allowed list yang benar.
8. Apply gagal (touched/guard) → grid identik byte-per-byte.
9. Idempotency: key sama × 2 → 1 efek; key sama + plan beda → `idempotency-key-reuse`.
10. `no_floating`: full-cube support, ground support, allow_floating list.
11. `wall_continuous` + `openings`; `door_reachable` tinggi 2.
12. Verifier volume > 4M → `inconclusive` (tidak hang).
13. Chaos agent: nama salah, state salah, plan basi, batch duplikat, out-of-bounds,
    retry setelah sukses → grid tidak korup, error selalu terstruktur.
14. Oplog fold → grid identik; undo ke checkpoint → grid kembali.

## 13. Konstanta (configurable)

```
MAX_OPS_PER_PLAN = 200
MAX_EXPANDED_BLOCKS_PER_PLAN = 5000   // expand early-abort (streaming, bukan materialize dulu)
MAX_GUARDS = 50 · MAX_ALIASES = 64 · MAX_ANCHORS = 64 · MAX_ERRORS_REPORTED = 25
MAX_COORD_ABS = 30_000_000 · MAX_VERIFY_VOLUME = 4_000_000
PLAN_TTL = 10 menit · CHUNK = 32³
REVISI_PER_FASE = 4 · FIX_PER_FASE = 3 · LOOP_SAME_ERROR = 2
```
