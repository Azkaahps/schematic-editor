# Uji LLM asli — protokol & hasil (sebelum orchestrator)

## Protokol (Manuel #6)
- Agent = model LLM, HANYA tahu `docs/agent-prompt.md` (deskripsi tool; schema
  dari Zod → JSON Schema). Tidak disebut internal (snapshot semantics sebagai
  tool knowledge, bukan design).
- Tugas: menara / rumah / dinding. ~10 run per tugas. Tanpa kesalahan suntikan,
  tanpa recovery skrip. Catat: success rate, attempts, histogram error, token,
  transkrip.
- Keterbatasan jujur: agent manual = model yang membangun sistem (bias konteks);
  batch 30 run penuh butuh harness model-via-API (API key tidak tersedia di
  sesi ini) — dijalankan manual per run.

## Hasil
| run | tugas | attempts | hasil | error |
|---|---|---|---|---|
| 01 | menara 12+ 4 lantai simetris X, pintu utara, jendela 3x | 1 | PASS | - |
| 02 | menara simetris X, pintu BESI timur | 2 | PASS | verify:door_reachable |

Run 02 recovery: iron_door tertutup → door_reachable fail (docs benar: iron
butuh tombol) → ganti oak_door → PASS. symmetry warning (pintu off-axis) =
soft, diterima.

## Temuan lanjutan
- Pintu dalam build = oak_door (kayu) atau box-air ukiran; iron_door perlu
  tombol yang belum ada primitifnya → deskripsi tool sudah benar.
- perOp menampilkan op 0-sel; warning remove-overlap-same-plan muncul untuk
  draft yang salah ukir (harness golden run sebelumnya).

## Sisa
- 8 run menara lagi + rumah (10) + dinding (10). Harness batch
  (model-via-API, temperature rendah, JSON Schema dari Zod) dibangun setelah
  API key tersedia; sampai saat itu dijalankan manual per run.
