# Analisa rancangan v3 — Schematic Editor + AI Agent

Tanggal: 2026-12-14. Profile: dukun-fullstack. Status: REVIEW.
Objek: `CATATAN/2026-12-14_rancangan-schematic-editor-ai-agent-v3.md`.

## Verdict

V3 layak jadi kontrak acuan. Peningkatan kunci dari v2: primitif tingkat tinggi,
plan→planId→apply, idempotency, orchestrator state machine, plan.json machine-checkable,
event sourcing. Disiplin dipindah dari agent ke kode — arah yang benar.

Wajib ditutup sebelum build: 6 celah semantik + 5 keputusan belum didefinisikan.

## Yang solid (jangan diganggu)

- Primitif `box/walls/line/cylinder/replace/remove`; executor yang expand.
- `apply(planId)`; plan() murni; dry-run tidak bisa dilewati.
- IdempotencyKey + apply atomik (retry/SSE putus aman).
- `touchedHash` + guards menggantikan per-cell checkRef v2 — lebih kuat (plan terikat state).
- Validasi block state (bukan cuma nama) + `suggest()`.
- Event sourcing + checkpoint per apply.
- Chaos agent + golden builds.
- `strictObject` (key asing ditolak).

## Celah semantik (harus ditutup — kalau tidak → bug diam-diam)

1. **`walls` tanpa definisi tinggi.** from.y..to.y seperti box, atau default? Usulan:
   extent Y = from.y..to.y; dinding 1 lapis = from.y == to.y. Tulis eksplisit di tabel Op.
2. **Guards hanya di plan, tidak di apply.** `guard-mismatch` ada di PlanError tapi tidak
   di ApplyError. apply() wajib re-check guards — itu inti read-before-write.
3. **Semantik `remove` di sel air / `replace` tanpa match tidak didefinisikan.** Usulan:
   remove di air = no-op (masuk `skipped`); replace tanpa match = 0 sel, plan ok, verifier menilai.
4. **`planId` canonical request harus mencakup SEMUA field yang mempengaruhi expand**
   (anchors, palette, allowedRegion, guards, ops). Tulis aturan kanonik: JSON kunci terurut,
   number deterministik. Plan cache in-memory → restart = semua plan invalid (acceptable, catat).
5. **`no_floating` butuh predicate support; ini bagian tersulit verifier.** v1: support =
   full-cube + daftar pengecualian eksplisit (`allow_floating: ["minecraft:lantern", ...]`).
   Jangan pakai collision-shape penuh di v1.
6. **`wall_continuous`/`door_reachable` butuh definisi walkable.** v1: blocking = boundingBox
   full; sisanya passable. Simplifikasi didokumentasikan.

## Keputusan belum didefinisikan

7. **Hash region wajib 64-bit kuat** (xxhash64 / dua 32-bit) — `touchedHash` yang lemah =
   plan bisa apply ke state keliru. Hash runtimeId-only (deterministik dalam satu build).
8. **Renderer ↔ executor sinkronisasi belum ada.** SSE per apply bawa daftar chunk dirty →
   renderer rebuild chunk itu (bukan seluruh mesh untuk build besar).
9. **plan.json (fase) ↔ PlanRequest (per plan): orkestrator yang memetakan**, satu fase bisa
   beberapa plan; `expect` diverifikasi di akhir fase.
10. **`replace` match semantics**: subset BlockSpec; props yang tidak disebut = any.
11. **Expand harus early-abort saat limit** (cylinder 64r×256h = 3,3 jt sel — jangan
    materialize dulu baru cek).
12. **`expect` keyed by name** (bukan runtimeId) biar plan.json kebaca manusia. Verifier v1
    dibatasi dalam bounds build (BFS grid besar mahal).

## Minor

- Error dedup: unknown-block sama di 40 op → 1 error + count (hemat token).
- Anchors flat (satu level transform: mirrorX → rotateY CW → translate); anchor-of-anchor dilarang.
- Palette terkunci per build: alias baru butuh persetujuan orkestrator.
- API bind 127.0.0.1 + token lokal tipis untuk /apply.
- SSE event schema (plan/apply/verify/note/progress) perlu didefinisikan.

## Rekomendasi build

Tambahkan langkah 0: `executor/SPEC.md` singkat yang menjawab 12 poin di atas + 1 test per
keputusan. Property test `walls`/`box hollow`/rotasi 4× paling cepat nangkep error semantik.

## Status

**SPEC v1 SELESAI**: `/home/azka/schematic-editor/executor/SPEC.md` (kontrak semantik,
menjawab semua celah; daftar test wajib §12). Proyek schematic-editor dimulai di
`/home/azka/schematic-editor/`. Keputusan kunci yang diambil saat nulis SPEC: walls extent
Y = from.y..to.y; guards di-recheck saat apply; remove di air = no-op; planId = sha256 atas
hasil expand kanonik + baseRev + touchedHash; hash region xxhash64 per chunk 32³; support
predicate v1 = full-cube + allow_floating list; walkable v1 = full-cube minus door/trapdoor;
expect kumulatif di akhir fase; renderer rebuild chunk dirty via event apply.

**EKSEKUSI langkah 1–2 SELESAI (commit 603a433)**:
- `src/executor/types.ts` — kontrak Zod strictObject + error taxonomy + limits; 17 test skema lulus.
- `src/executor/expand.ts` — place/box/walls/line/cylinder + transform anchor
  (mirrorX→rotateY CW→translate), resolusi alias/palette + validasi block state,
  streaming early-abort limit 5000; 27 test (unit + property fast-check: rotasi 4×90,
  mirror∘mirror, determinisme, urutan z,y,x naik) → **44/44 lulus, tsc bersih**.
- TDD dijalankan sungguhan: RED (modul missing) → GREEN tiap langkah; 3 bug tes saya
  sendiri yang diperbaiki (expect outline 36→20, cincin r3 8→16, translate 4× menumpuk).
- `replace`/`remove` (grid-aware) ditunda ke plan.ts (langkah 5) — sesuai urutan build.
- Node v26, vitest 2.1, zod 3.24, fast-check 3.23. Test: `npm test`; typecheck: `npm run typecheck`.

**EKSEKUSI langkah 3 SELESAI (commit 26eb638)**:
- `src/executor/registry.ts` — createRegistry murni (Map O(1), suggest Levenshtein
  **tanpa penalti prefiks `minecraft:`** — bug nyata ditemukan TDD), states terurut;
  loadRegistryFromBundle (I/O edge, async).
- `BlockDef` + `boundingBox: "empty"|"block"` — dipakai verifier langkah 7.
- `scripts/gen-registry.mjs` (build-time) → `src/executor/registry.json`:
  **1168 blok, 220 KiB, runtimeId ≤ 29872**; state `bool` di data 26.1 tidak membawa
  `values` (hanya num_values) → diisi `["true","false"]`.
- **TEMUAN PENTING**: Java Edition `1.26.4` **TIDAK ADA** di minecraft-data (repo maks
  Java `26.1`; versi `1.26.x` yang ada adalah **Bedrock**). Bundle memakai `26.1`
  (terdekat), sesuai SPEC "cakupan dicek saat build"; delta blok 26.1→26.4 dicatat,
  fallback dump Paper SMP tersedia. Test: **55/55 lulus, tsc bersih**.

**EKSEKUSI langkah 4 SELESAI (commit 31de231)**:
- `src/executor/grid.ts` — `xxhash64` BigInt murni (formula **v0.8 kanonik**; v0.7
  divergen untuk panjang bukan kelipatan 8 — ditangkap TDD, diverifikasi vs
  xxhash-wasm 7 kasus: 0/1/3/11/20/43 byte; test vector kanonik terkunci).
- `Grid`: `Map<number,number>` key terpaket bounds-relative, air tak disimpan,
  set idempoten (nilai sama → rev tak naik), bounds tumbuh + rekey O(n), `rev` naik
  hanya saat ada perubahan.
- `regionHash`: hash region = xxhash64 atas hash chunk 32³ terurut (cx,cy,cz),
  inkremental (dirty-chunk + cache); hash chunk menyertakan posisi chunk agar dua
  chunk kosong beda posisi → hash beda.
- `foldEvents`: replay event sourcing (GridEvent {rev, ops[{x,y,z,from,to}]}).
- Test: **70/70 lulus** (+15: vector, get/set/rev, rekey, regionHash inkremental,
  fold, 2 property test vs model referensi), tsc bersih.

**EKSEKUSI langkah 5 SELESAI (commit be38e04)** — inti protokol read-before-write:
- `plan.ts` (PURE): `planId = sha256(kanonik(placements) + allowedRegion + baseRev +
  touchedHash)`; kanonik = JSON kunci terurut; cache plan TTL 10 menit (in-memory).
  `replace`/`remove` grid-aware: replace match **by id** via `registry.idOf()`
  (inverse runtimeId→nama, binary search interval state-id — `minStateId`/
  `maxStateId` ditambahkan ke bundle, diregen 1168 blok 263 KiB); remove menarget
  state **pra-plan** (dalam satu plan, remove tidak menghapus blok yang baru
  dipasang oleh op sebelumnya — semantik snapshot, didokumentasikan).
- WAIVER v1: props pada `match` replace divalidasi struktural tapi TIDAK dipakai
  untuk filter sel (grid hanya simpan runtimeId, tanpa map runtimeId→props).
- `apply.ts` (satu-satunya titik mutasi, atomik): urutan verifikasi
  unknown-plan → plan-expired (di-inject `now`) → idempotency (replayed/
  idempotency-key-reuse) → **guards re-check** (bukan cuma dry-run) →
  touchedHash re-check → mutasi. Semua kegagalan = grid tak tersentuh (rev tetap).
  `onExisting` dihormati (only-air skip, overwrite); `changed` riil; checkpointId
  `rev-N`.
- Test: **91/91 lulus** (+21: determinisme planId, replace/remove+anchor, batas,
  guards di plan DAN apply, atomik, idempotency, TTL, fold≡apply end-to-end),
  tsc bersih.

**EKSEKUSI review Manuel (semua 5 poin, commit 2952ab1 + f2b58bd)**:
- **#1 decode**: `registry.decode/encode` mixed-radix (state TERAKHIR = LSB,
  diverifikasi ke sumber prismarine-block/index.js, bukan ingatan). DUA bug nyata
  ketangkap: (a) createRegistry meng-SORT array values state → urutan enum = makna
  radix, sorting mengacaukan decode; (b) generator defaultProps pakai values[0]
  (salah: half:top) → kini decode(defaultState) = vanilla benar. **Waiver replace
  match.props dicabut** — props kini difilter via decode.
- **#4 overlap**: op BERINDEKS LEBIH BESAR menang (dedupe di plan) + `overlappedCells`
  di PlanStats. **#5 touchedHash granular**: hash sparse atas HANYA chunk yang memuat
  placement (GridLike.hashChunks), bukan bbox — chunk kosong di antara dua op tidak
  menyeret plan (dibuktikan tes).
- **#2 persistensi**: GridEvent kini `{rev, planId, idempotencyKey, ops[{x,y,z,
  from,to}]}` dengan from/to = **{name,props}** (bukan runtimeId) — replay selamat dari
  perubahan registry; `fingerprint = version#sourceHash` + `assertFingerprint` untuk
  header grid_state/oplog. **#3 durability**: apply = PREPARE event → PERSIST sinkron
  (fsync; gagal → `persist-failed`, grid tak berubah) → COMMIT; `hydrateIdempotency`
  untuk restart; tes membuktikan **setelah restart TIDAK pernah dobel-apply**.
- **#Paper primary (temuan penting)**: server laptop2 SUDAH pindah ke **Paper 26.2**
  (`/home/azkahps/server-earth-26.2`, BUKAN 1.21.11 seperti catatan lama) — lebih baru
  dari minecraft-data (Java maks 26.1) → dump Paper jadi sumber utama. Data generator
  butuh Java 25+ (laptop2 cuma 21) → dijalankan di laptop1 dengan Microsoft JDK
  25.0.5.1 (`~/.../cache/scratch/tools/jdk-25.0.5.1+2`). Format reports: tiap state
  `{id, properties}` eksplisit → `statesList` di bundle (**decode TRUTH server, tanpa
  radix math**; radix tetap fallback); boundingBox di-merge dari minecraft-data.
  Bundle baru: **26.2-paper, 1196 blok, 3.4 MiB**. gen-registry.mjs dual-source
  (Paper primary, args CLI).
- **Chaos model-based** (chaos.test.ts): fc array 25 run × 40 command acak
  (plan/apply/edit eksternal/reapply/clear-cache/stale-plan) — invariant parity
  grid≡model, rev≡model, fold(oplog)≡grid, id valid. Desain invariant pertama
  SALAH (edit eksternal harus dicatat di oplog — persis tugas lapisan app) →
  diperbaiki.
- Test: **102/102 lulus, tsc bersih**. Berikutnya: **verifier (langkah 7) SEBELUM
  HTTP** (per urutan Manuel) — expect/checks di plan.json baru bisa menolak fase
  yang salah setelah verifier ada.

**EKSEKUSI langkah 7 — VERIFIER SELESAI (commit 62a9d55)**:
- `verify.ts`: expect (total kumulatif by nama), diff_whitelist (+exemptRegions
  fase sebelumnya), no_floating (support = tanah/full-cube di bawah/allowFloating),
  no_gravity_floating (sand/gravel/anvil/concrete_powder), wall_continuous
  (perimeter solid + openings), door_reachable (BFS luar→dalam; passable =
  full-cube minus door/trapdoor; celah tinggi 2; **y dibatasi y0..y1** — bug
  ketangkap tes: BFS bisa memanjat di atas dinding ruang tanpa atap lalu jatuh
  ke dalam), symmetry (mirror X/Z; structure_void = wildcard; axis = pusat
  bounds build — implementasi awal salah membandingkan sel dengan dirinya
  sendiri, ditulis ulang). Volume > MAX_VERIFY_VOLUME → door_reachable
  `inconclusive` (tidak hang). Findings terstruktur maks 8. `Grid.entries()`.
- `planfile.ts`: PlanFileSchema + parsePlanFile — check names divalidasi ke
  registry resmi, expect non-negatif & min≤max (refine), openings height 1..3,
  allowFloating prefiks minecraft:.
- Test: **126/126 lulus, tsc bersih** (+25). Catatan v1: support predicate
  full-cube saja (door tidak dianggap penyangga walau boundingBox block — jarang);
  door/trapdoor selalu passable (props open tidak dibedakan — bisa dinaikkan via
  decode di v2). Berikutnya: HTTP (langkah 6) — kontrak tool agent — lalu
  orchestrator (8), renderer (9), golden builds + chaos CLI (10).

**REVIEW MANUEL PUTARAN 2 (18:27) — SELESAI (commit c09796c), 143/143, tsc bersih**:
- #1 planfile anti-self-lowering: tipe fase + REQUIRED_CHECKS per tipe (walls
  wajib wall_continuous+diff_whitelist), span expect ≤ 1024, hashPlanFile
  (sha256 kanonik) untuk kunci pasca persetujuan user/orchestrator.
- #2 tri-state: orchestrator.ts — classify (inconclusive = verdict sendiri),
  phaseOutcome (pass→next; inconclusive→HALT bukan next/fix; fail→fix maks 3).
- #3 no_floating → KONEKTIVITAS (flood-fill 6-arah dari tanah lewat non-air);
  lengkung/jembatan/jorok valid. Severity: hard = expect/whitelist/
  wall_continuous/no_gravity_floating; soft = no_floating/symmetry (warning,
  gating kalau strict).
- #4 BUKTI EMPIRIS: boundingBox "block" BUKAN full cube (karpet/slab/stairs/
  door/peti semua "block"). Fix: fullCube per blok dari blockCollisionShapes
  (gen-registry dual-source); fixture karpet/slab/stairs; BFS pakai fullCube →
  lantai karpet tak memblokir, slab bukan penyangga gravitasi.
- #5 symmetry axis eksplisit di config (fallback pusat bounds).
- #6 door_reachable per-lantai: region+openings per fase di plan.json
  (bangunan bertingkat deklarasikan lantai per fase; stairs passable alami
  karena non-full-cube).
- #7 metamorphic (translasi/rotasi 90°/lubang ekstra membalik wall_continuous/
  karpet non-blocking) + Stryker: 73% (752 killed; survivor = string pesan +
  mutan ekuivalen fallback fullCube yang tak diexercise).
- Sinkron: target registry CATATAN v3 → 26.2-paper.
- NOTE importer (langkah 9): blok berganti nama antar versi (grass →
  short_grass) dipetakan lewat tabel alias, bukan jadi structure_void.
- Berikutnya (urutan Manuel): **6 HTTP tipis** (kontrak tool agent + SSE +
  grid/slice?y= peta teks per lapisan) → 8 orchestrator → 10 golden builds
  dengan Hermes asli → 9 renderer.

**REVIEW MANUEL PUTARAN 3 (03:11) — SELESAI (commit ef00d25), 151/151, tsc bersih**:
- #1 per-state fullCube: gen-registry per-state dari collision mcdata
  (mixed-radix, LSB=prop terakhir); mapping Paper state → mcdata lewat props
  bukan posisi state-id. Dua bug mapping nyata: nilai props Paper string →
  butuh posisi enum via values[]; prop bool mcdata tanpa values → inferensi.
  Bukti: slab double fullCube=true, bottom=false; sand di double → didukung,
  di bottom → melayang (fixture 26.2-paper asli).
- #2 blocksMovement per-state (AABB top > 0.6 = step-up MC): karpet/slab
  bawah/snow<=4 layer walkable; pagar/pane/wall/iron_bars block walau bukan
  full-cube (fixture: pane/pagar BUKAN celah wall_continuous, BFS tak
  menembusnya); trapdoor open di lantai walkable (data sudah benar); door
  terbuka = walkable (exception props open via decode); snow 5+ block.
  wall_continuous: kolom opening (height) dikecualikan UTUH (bug: dulu cuma
  1 sel → pintu 2-blok selalu "bolong").
- #3 deriveExpect: orchestrator menurunkan expect dari byBlock dry-run +
  toleransi 5% (min 1) — agent konfirmasi, bukan menulis angka. plan.json tak
  bisa ditulis agent → dipaksakan di lapisan tool HTTP (langkah 6).
- #4 benchmark: plan 5000 sel spread 1/10/100 chunk di grid 1M = 5.8-19.9ms —
  BigInt xxhash64 CUKUP, tidak ditukar WASM (vector kanonik tetap).
- #5 inconclusive: pesan membawa petunjuk "persempit allowedRegion fase (per
  lantai) atau naikkan batas"; volume memang per-region check (bukan bounds
  grid) — sudah benar dari awal.
- #6 fullCube WAJIB (BlockDef + loadRegistryFromBundle menolak blok tanpa
  data); stryker difokuskan plan/grid + exclude mutasi string; CATATAN jujur:
  run penuh pertama (73%) sudah mencakup plan/apply/expand/verify, run
  terfokus terhambat chaos suite (~1 menit/mutan → ~5 jam); mitigasi = tes
  metamorfik + chaos model-based.
- Urutan berikut (per user): HTTP tipis → golden build MENARA dengan Hermes
  asli (sebelum orchestrator penuh) → orchestrator → renderer.

**REVIEW MANUEL PUTARAN 4 (04:06) — SELESAI (commit d39b6bb), 168/168, tsc bersih**:
- #1 JALUR DI LUAR HTTP — solusi arsitektur (bukan sekadar HTTP): SEMUA tulis
  ke builds/ dilakukan proses executor (Session): apply→oplog.jsonl (fsync),
  approve→approval.json, note→CATATAN.md path TETAP. Agent HANYA baca via
  HTTP; tidak ada endpoint tulis plan.json (tes: 4 method → 404). Approve
  mengunci hash plan di memori executor — agent edit plan.json langsung pun
  terbaca sebagai hash mismatch saat verify. Golden build: sesi agent pakai
  tool HTTP saja (Hermes self-limited + executor read-only via token).
  CATATAN.md append-only path tetap (body tidak bisa pilih path — tes).
- #2 constraints channel: PhaseChecks.constraints (hard check 'constraints'):
  minHeight/maxHeight/footprint/floors/symmetry diisi ORCHESTRATOR
  (deriveConstraints dari request user), bukan agent; diukur dari EXTENT blok
  terpasang (bukan box deklarasi grid — bug ketangkap: helper tes grid
  ber-bounds 0..40 bikin minHeight lolos). Tanpa constraints → fail.
- #3 pintu: door_reachable = passable bila BISA DIBUKA pemain tanpa alat:
  door kayu/bambu (bukan iron/copper), semua trapdoor, fence_gate. Fixture:
  oak door tertutup passable; iron_door tertutup FAIL (butuh tombol/plate);
  trapdoor lantai tertutup passable (celah tinggi 2 — BFS butuh 2-high).
- #4 cold bench (angka): hash semua chunk grid 1M = 289ms; grow+rekey bounds
  = 449ms (cache chunk dibuang → re-hash 252ms, hash berubah = benar);
  xxhash64 1 MiB = 10ms. Startup TIDAK bermasalah. CATATAN: build 1M blok =
  21,9s → importer (langkah 9) perlu batch-set/optimasi, bukan per-plan.
- #5 Stryker: config perTest + shrink chaos lewat env var dicatat; jalan
  semalam kalau sempat (bukan prioritas).
- Langkah 6 SELESAI: /plan /apply /grid/bounds /grid/blocks /grid/slice?y=
  /planfile (baca) /plan/approve /verify /note /plan/diff (byBlock, bounds,
  overlappedCells, sampleCoords 5) + FIX_HINT satu kalimat per error kind.
- BERIKUTNYA: protokol golden build MENARA — kriteria lulus otomatis
  (constraints dari request user: minHeight/maxHeight/footprint/floors/
  simetri), ~10 run, catat per run: jumlah plan ditolak, jenis error,
  token, transkrip tool call. Tujuan: error mana yang bikin agent muter →
  perbaiki deskripsi tool + pesan error.

**GOLDEN BUILD MENARA — SELESAI (commit 4ff6f14), 9/10 PASS + run Hermes asli**:
- Harness `scripts/golden-agent.spec.ts`: 10 run, sesi FRESH per run, 1
  kesalahan khas LLM per run, recovery dipandu error kind+fix (bukan bebas).
- HASIL 10 RUN: 9 PASS, 1 FAIL by design (radius-raksasa → plan:limit-exceeded
  → HALT; agent harus mengecilkan radius — perilaku BENAR, bukan loop).
- Error paling bikin muter: run 7 overlap-dinding (walls dari x0) — cascade
  diff_whitelist+wall_continuous+door_reachable, 4 attempt, butuh recovery
  gabungan (shrink walls + cleanup air overwrite di luar region).
- RUN HERMES ASLI (2 attempt, transkrip di reports/golden-run-logs/): draft
  naif pakai REMOVE untuk pintu → /plan stats byBlock TANPA air (remove =
  snapshot pra-plan → berkontribusi 0 pada dinding plan SAMA; overlap tip
  aktif) → apply+verify → door_reachable fail → pulih: box {air} +
  onExisting:overwrite → PASS. Bukti empiris: error terstruktur menuntun
  perbaikan kontrak, bukan cuma lulus.
- TEMUAN KONTRAK AGENT (wajib masuk deskripsi tool): ukir celah di dinding
  yang dibangun plan SAMA = box {id:"minecraft:air"} + onExisting:
  "overwrite"; remove HANYA untuk blok yang SUDAH ada di grid (pra-plan).
  /plan tips overlap menangkap salah hitung (run 7/overlap 19 sel).
- Berikutnya: orchestrator penuh (state machine fase pakai tri-state yang
  sudah ada) → renderer (importer + batch-set: build 1M = 21,9s) → chaos CLI.

**REVIEW MANUEL #6 (04:59) — SELESAI (commit d7d366c + 2fe0a2f), 175/175, tsc bersih**:
- Klaim dikoreksi jujur: 9/10 golden = 'setiap error punya jalur keluar',
  BUKAN success rate agent; "Hermes asli" sebelumnya = sesi demo (AI yang
  membangun sistem), bukan bukti empiris.
- #2 Selidiki run 9 & 10: (9) remove di area kosong = NO-OP (blind spot 'op
  tak berefek' — perOp menangkapnya sekarang); (10) suntikan harness SALAH
  (alias $W malah didefinisikan → tak ada unknown-alias). Perbaikan kontrak:
  perOp {opIndex, expanded, wouldChange, skipped} via SIMULASI URUTAN op
  (seed grid pra-plan; air-carve pada dinding plan sama TETAP dihitung
  berubah). BUG NYATA ketangkap: expandAll per-op → opIndex selalu 0 →
  reassign p.opIndex=oi. Warning: remove-overlap-same-plan (hint box-air+
  overwrite) + op-no-effect.
- #3 wall_continuous: checkRegion TERPISAH dari allowedRegion (kotak bangunan
  vs whitelist); perimeter kosong → pesan spesifik 'region mungkin lebih
  besar dari bangunan; kecilkan checkRegion'.
- #5 urutan ROOT-CAUSE: constraints → expect → diff_whitelist → wall/door
  DEFERRED bila whitelist gagal → lainnya; classify(deferred)=fail.
- #6 UJI LLM ASLI dimulai: docs/agent-prompt.md (deskripsi tool, schema Zod →
  JSON Schema, tanpa internal) + scripts/llm-serve.spec.ts (server FRESH per
  run). Hasil awal: run 01 menara PASS 1 attempt; run 02 pintu besi →
  door_reachable fail → recovery HANYA dari docs (ganti oak_door) → PASS 2
  attempts; symmetry warning soft diterima. Transkrip reports/llm-runs/.
  Sisa batch: 8 menara + rumah 10 + dinding 10 (manual per run sampai harness
  model-via-API tersedia — butuh API key; keterbatasan jujur dicatat).
- LANJUTAN: selesaikan batch uji LLM → orchestrator (state machine fase,
  retry/HALT/loop detection — parameter dari data kegagalan nyata) → renderer
  (importer bulk-load: build 1M = 21,9s harus batch-set tanpa rev/bounds/hash
  per sel) → chaos CLI.
