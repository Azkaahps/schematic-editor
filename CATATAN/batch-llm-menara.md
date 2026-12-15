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
