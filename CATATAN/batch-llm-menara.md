# Batch uji LLM asli — MENARA (10 run, model hb/deepseek-v4-flash:free via gateway lokal)

Protokol: server HTTP fresh per run; system prompt = docs/agent-prompt.md apa adanya;
tools plan/apply/verify/grid_slice (JSON Schema dari Zod); temperature 0.2;
max 8 turn/run; acceptance = orchestrator config (constraints dari kalimat user,
model tidak melihat); openings = deklarasi model sendiri.

## Hasil final (v4, setelah 4 iterasi perbaikan harness)
- PASS 5/10 (run 03-07), avg 4.5 turn, total 499K token.
- MODEL_STOP 2, TURN_LIMIT 2, MODEL_ERROR 1 (gateway stall).
- Histogram error (unik per run): acc:constraints x9, acc:wall_continuous x9
  (noise build in-progress), tool:internal x3 (BUG SERVER — sudah difix),
  tool:bad-json-args x2, acc:door_reachable x2.

## Temuan & perbaikan berurutan
1. v1 (3 run, 0 PASS): model bangun di y0..11 (site tidak pernah disebut).
   → docs/agent-prompt.md bab "Site & koordinat" (ground y=64, tinggi = selisih y+1)
   + harness kirim site per tugas.
2. block:"minecraft:stone" string = alias palette, bukan id → invalid-plan.
   → docs eksplisit: id penuh dalam {id:...}.
3. v2 (1/10): openings acceptance hardcoded posisi pintu, model pilih sendiri →
   false wall/door fail (run 05 model bangun benar, verify sendiri 7/7).
   → acceptance openings = deklarasi MODEL (kontrak: agent deklarasi celah).
4. v3 (1/10): checkRegion.to.y dikunci 75/79 → sel di atas puncak menara = bolong
   palsu di SEMUA run; allowedRegion y80 memotong menara 18-20 blok.
   → checkRegion.to.y = 64 + minHeight; allowedRegion diturunkan dari footprint.
5. tool:internal x3: /verify tanpa Zod → constraints.footprint malformed crash
   normBox (reading 'x'). → VerifyRequestSchema + 422 invalid-verify + tes
   regresi. (Ini BUG SERVER nyata yang ditemukan batch, bukan artefak.)
6. v4 (5/10): sisa kegagalan = model berhenti (MODEL_STOP) di tengah perbaikan
   atau kena TURN_LIMIT pada 4 run; acc:constraints/wall_continuous pada run
   gagal menunjukkan model tidak kunjung menyelesaikan (bukan error tak jelas).

## Implikasi untuk orchestrator (dari data, bukan tebakan)
- Retry/turn: run PASS rata-rata 2-6 turn; TURN_LIMIT 8 masih kurang untuk
  tugas kompleks (run 09/10 menabrak 8). FIX_PER_FASE 3 → orchestrator perlu
  ambang lebih tinggi (5-6) atau pesan akar masalah tunggal yang lebih jelas.
- Error dominan model = constraints/wall_continuous yang dibiarkan gagal →
  indikasi agent kehilangan konteks tengah iterasi: prioritaskan tool grid_slice
  hasil + ringkasan per-op di tiap error, dan perbaiki deskripsi tool verify.
- MODEL_STOP (menyerah) muncul ketika acceptance terus gagal tanpa progres
  terlihat: orchestrator harus memberikan progress feedback eksplisit
  (acc checks terakhir) supaya model tahu perbaikannya efektif.
- Gateway: 1/10 run gagal infrastruktur (fetch stall) → retry sudah ditambah.

# Batch RUMAH + DINDING + temuan infrastruktur
## Rumah (10 run, model sama)
- PASS 3 (run 02, 04, 09; 2-4 turn), TURN_LIMIT 1 (run 01 macet constraints/wall),
  5 MODEL_ERROR (gateway stall 90s mulai terlihat), run 10 tak selesai (test timeout 1h).
- Pola sama: run macet mengulang acc:constraints + acc:wall_continuous di tiap turn
  (sinyal loop kuat); run PASS memperbaiki dalam 1-3 iterasi.

## Dinding (2 percobaan, keduanya INFRA DOWN)
- Percobaan 1 (timeout 90s): 3/3 abort.
- Percobaan 2 (timeout 240s): 3/3 abort.
- Diagnosa: request kecil (probe, tool-call konteks singkat) = 2 detik;
  SATU request batch-asli (system prompt + 4 tools + task, ~12K token) = hang >240s.
  Kesimpulan: gateway free tier men-throttle PAYLOAD BESAR setelah ~700K token
  terpakai hari ini (menara 500K + rumah ~180K). Bukan bug harness; bukan tools.

## Pelajaran harness
- OUT_DIR perlu subdir per batch (LLM_OUT_SUB=menara/rumah/dinding) — batch rumah
  MENIMPA transkrip menara v4 (run-01..10.jsonl). Angka menara aman di CATATAN +
  output konsol, tapi transkrip asli hilang. Sudah diperbaiki.
- 90s timeout terlalu agresif untuk tool-call konteks panjang (menyala saat
  gateway melambat, bukan mati) → 240s.
- INFRA DOWN safeguard: berhenti setelah 3 MODEL_ERROR berturut (hemat waktu).

## Data untuk parameter orchestrator (menara + rumah, 20 run)
- PASS 8/20; rata-rata 2-6 turn untuk lulus; run macet mengulang error SAMA
  (constraints+wall_continuous) hingga TURN_LIMIT/MODEL_STOP → loop detection
  berbasis REPETISI lebih kuat daripada hitungan fix.
- MODEL_STOP (menyerah) muncul setelah kegagalan berulang tanpa progres terlihat
  → orchestrator harus kasih feedback progres eksplisit (acc checks terakhir).
- tool:internal (3x menara) = bug server /verify tanpa Zod — SUDAH DIFIX
  (VerifyRequestSchema + 422 + tes regresi).
- Infra: retry + backoff di lapisan model call (2 attempt, 2s/4s).

# DATASET LENGKAP (final)
## Menara (v4, harness lama): 5/10 PASS, avg 4.5 turn, ~500K token
## Rumah (harness lama): 3/10 PASS (5 run hilang gateway stall 90s — timeout prematur), ~180K token
## Dinding (harness final): 8/10 PASS, avg 5.2 turn, 552K token, 0 infra error

## Rantai perbaikan yang mengubah dinding 0/10 → 8/10 (semua dari data transkrip)
1. invalid-verify: model kirim constraints ke /verify (dilarang) → schema tool verify
   TANPA constraints/symmetry (ditolak Zod; docs: "jangan kirim constraints").
2. Site message kontradiksi: hardcode "area x0..8" vs kotak bangunan x0..20 → model
   membangun 9 blok. Fix: area izin PER TUGAS dari allowedRegion.
3. max_tokens 2500 → finish_reason=length (reasoning model habiskan budget) → 4000.
4. checkRegion off-by-one: to.y = 64+minH-1 (bukan 64+minH); dinding to.x = panjang-1.
5. checkRegion acceptance = deklarasi AGENT (model menaruh dinding di z2, acceptance
   kunci z1 → 84 bolong palsu). Orchestrator tetap tegakkan constraints user
   (extent grid, diff_whitelist, height/footprint) — tidak ada self-lowering.
6. Gateway lambat 37s–5m/request → timeout 600s + retry 2x + INFRA DOWN safeguard.

## Histogram error (30 run, unik per run)
acc:constraints ~19, acc:wall_continuous ~19 (mayoritas = build in-progress turn awal,
bukan loop), acc:door_reachable ~9, verify:wall_continuous ~6 (model self-check),
tool:invalid-plan ~3 (sebagian pesan 'Invalid' generik — sudah diperbaiki jadi path
Zod), tool:bad-json-args ~3, tool:internal 3 (BUG server /verify tanpa Zod — DIFIX),
infra 8 (stall 90s — diperbaiki timeout 600s → 0 infra di batch dinding).

## Parameter orchestrator (dari data, bukan tebakan)
- Turn budget: PASS 2-7 turn (dinding/rumah), menara 2-6; TURN_LIMIT 12 masih gagal
  untuk tugas multi-bagian terberat (tebal 2 + 2 menara + gerbang). Sarankan
  MAX_TURNS ~14 dengan loop detection berbasis REPETISI: 3x error kind yang sama
  beruntun (mis. acc:constraints) tanpa progress → HALT + ganti strategi, bukan
  terus retry.
- MODEL_STOP (menyerah setelah verify sendiri "pass"): model berhenti yakin selesai
  padahal acceptance belum ok → ORCHESTRATOR HARUS push-back: bila model berhenti
  tanpa tool call, jalankan acceptance sekali lagi; bila gagal, kirim hasil
  acceptance + minta lanjut. Ini pola yang paling sering mengubah FAIL→PASS.
- Openings & checkRegion = deklarasi AGENT (kotak bangunan + celah), orchestrator
  menegakkan constraints user (extent grid diukur dari blok terpasang). Ini kontrak
  final — membuka kunci dinding (posisi dinding pilihan model).
- Pesan error Zod wajib bawa PATH (palette:'stone' tidak memenuhi $X), bukan
  "Invalid" — model bisa memperbaiki bila tahu apa yang salah.
- Free tier: prompt 5.8K→4.0K, schema ringkas, max_tokens 4000 (2500 = terpotong),
  kompaksi history (hasil tool tua truncate 150 char), timeout 600s, retry 2x,
  INFRA DOWN stop 3x berturut. Pakai subdir per batch (LLM_OUT_SUB).

# LANGKAH 8 — ORCHESTRATOR (parameter dari data, bukan tebakan)
## Bangunan baru
- src/executor/orchestrator.ts: stepLoop state machine MURNI — action:
  halt_done / push_back / halt_loop / halt_turns / halt_inconclusive.
  DEFAULT_ORCH_CONFIG: maxTurns 14, loopRepetition 3, progressRepetition 3,
  pushBackLimit 2 (semua dari data 30 run: PASS 2-7 turn; MODEL_STOP menyerah →
  push-back; macet = repetisi).
  buildFeedback: SATU akar paling atas (urut constraints→diff_whitelist→wall/
  door→lain) + detail; 'TIDAK ADA PERUBAHAN' bila identik turn sebelumnya.
- src/http/agentloop.ts: driver I/O injectable (modelCall/api/acceptance
  di-inject → tes tanpa jaringan); compactMessages DROP pasangan lama;
  transkrip + errorKinds; push-back mengirim feedback + "LANJUTKAN".
- scripts/agentloop-live.spec.ts: bukti end-to-end model nyata.

## TEMUAN LIVE yang menyempurnakan loop detection
- Run live pertama halt_loop di turn 3 — SALAH: data batch menunjukkan run PASS
  punya fingerprint acceptance SAMA beruntun di turn awal (masih ngebangun:
  lantai dulu, baru dinding). Detector fingerprint-only membunuh run sehat.
- Fix: LoopTurnEvent.rev (grid rev dari apply terakhir). rev NAIK = progress →
  jangan halangi; rev DIAM + fingerprint/kind sama 3x = macet sungguhan → halt.
- Hasil rerun: halt_done PASS menara task 1 dalam 4 turn / 40K token
  (tugas sama di batch v4 = MODEL_STOP gagal). Feedback root-cause bekerja:
  constraints → wall_continuous → door_reachable diperbaiki berurutan.

## Status tes: 198/198 hijau + tsc bersih (30 tes baru orchestrator/agentloop).

# LANGKAH 9 — RENDERER + IMPORTER (SELESAI)
## Grid.bulkSet (core perf)
- bounds sekali + rekey sekali (UNION existing, bukan replace) + insert batch + rev SATU.
- Benchmark: 1M sel = 868 ms (per-sel 21,9 s = 23x lebih cepat) — tes benchmark di
  tests/executor/grid-bulk.test.ts.

## Importer (src/importer/, browser-clean, TANPA prismarine-nbt)
- nbt-read.ts + nbt-write.ts: parser/writer NBT minimal sendiri (big-endian,
  compound/list/string/byte/int/long arrays) — prismarine-nbt bergantung node
  builtins (zlib/assert) yang gagal di bundle browser; diganti sendiri + gzip via
  CompressionStream/DecompressionStream (Node 18+ juga).
- Format: Sponge .schem v2 (byte per blok) & v3 (varint), MCEdit .schematic
  (legacy id → tabel 32 id umum), Litematica .litematic (bitpacked LSB-first,
  longArray simplify = [high,low] pasangan!), Bedrock .mcstructure (uncompressed,
  urut x,z,y). Alias grass→short_grass (bukan void); unknown → structure_void +
  tercatat.
- exportSchematicV3: round-trip bersih (tes).
- 10 tes importer + 7 bulk + 5 mesher = 22 hijau.

## Renderer (web/)
- web/mesher.ts: culling wajah ekspos MURNI (tetangga tidak solid → wajah) +
  palet warna; 5 tes.
- web/app.ts + index.html: three.js, OrbitControls, file input 5 format, export
  .schem v3 download, stats DOM (#stats), status DOM (#status), demo menara.
- Build: npm run build:web (esbuild) → web/app.bundle.js 3.7MB (three+registry).
- VERIFIKASI DOM (tanpa vision): preview pane desktop render file:// — status
  "Demo menara dimuat", stats "blok: 169 | wajah: 358 | render: 10 ms".
  Catatan: browser daemon (browser_exec) blokir bundle >2MB; file:// + pane
  desktop jalan. computer_use tanpa display (headless) — screenshot desktop
  tidak tersedia, DOM adalah bukti.

# LANGKAH 10 — CHAOS CLI (SELESAI)
## scripts/chaos-cli.spec.ts (npm run chaos; env CHAOS_SCEN/OPS/FUZZ/SEED)
- Server fresh per skenario; ops acak 7 tipe (strictObject Zod — walls TANPA mode,
  place TANPA from/to — key ekstra = invalid-plan; ini pelajaran generator).
- Invariants per apply: rev monoton (implisit), fold(oplog) == /grid/blocks
  (event sourcing), idempotency replay (497×), guard stale (25/25 tertangkap
  guard-mismatch di plan / touched-region-changed di apply), fuzz payload
  malformed (3000 request) — TIDAK PERNAH 5xx/HTML.
- Hasil final: 25 skenario, 497 replay, 25 guard, 0 invariant break, 3
  degenerate-shape (rejeksi sah: walls 1x1 dsb).

## BUG SERVER #2 ditemukan chaos (selain /verify crash):
- JSON.parse gagal (body malformed/null) → catch umum server = 500 internal.
  Fix: SyntaxError → 400 invalid-json; body null di /note & /plan/diff → guard
  objek + 400. Tes regresi 400 invalid-json. (Dari fuzz: '', '{"a":', null, dsb.)
