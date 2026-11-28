# SUBMIT_STATUS — rubiks-cube-solver-01-run-20261129 (BUILD ONLY, belum submit)

## Lomba
- Slug: `rubiks-cube-solver-01-run-20261129` — "Build the best Rubik's Cube solver, 29 November 2026"
- Pot $175, top 50 dibayar (1st $35). Sponsor make-fun (verified). Entry fee $0.
- Deadline: 2 Des 2026 19:00 WIB (2026-12-02T12:00Z). Final phase: 2 Des 19:10 WIB.
- Skor = 1000 × rata-rata poin 10 kubus; harus STRICTLY di atas baseline house (two-phase 1.0.0).

## Repo
- URL: https://github.com/lindaay1/kubus-rubik-solver-20261129
- Branch: `main`, commit: `1067fe813d38e545f360777aeda762de25d01765`
- Isi: `main.ts` (solver + driver, satu file, tanpa dependensi), `README.md`, `LICENSE` (MIT), `.gitignore` (kit/ tidak ikut ke-commit).
- Ukuran entry: 45.810 byte / 4 file (batas 1 MiB). `grade-local` menghitung 45.810 byte.

## Hasil practice set (kit scorer + grade-local --driver process)
- Skor: **684.838** (baseline house: 564.967) — di atas baseline, eligible ranked yes + prize yes.
- answered 10/10, passed 1. Determinisme: dua run menulis byte identik; grade-local: "L1 regrade reproduced byte for byte".
- result_sha256 (grade-local, process driver, Node 24.22.1 lokal): `1b203cc4d2841dc221469f587a6a479d99e3eda865c7a1e1c16bba9641a071df`
  (Catatan: server pakai Node 26.13.1, jadi result_sha256 server akan berbeda — skor yang penting.)
- Panjang solusi vs par (par = scramble−2):

  | instance | par | moves | poin |
  |----------|-----|-------|------|
  | i001 | 14 | 16 | 812 |
  | i002 | 15 | 19 | 699 |
  | i003 | 14 | 20 | 592 |
  | i004 | 14 | 20 | 592 |
  | i005 | 16 | 17 | 909 |
  | i006 | 14 | 20 | 592 |
  | i007 | 14 | 20 | 592 |
  | i008 | 15 | 19 | 699 |
  | i009 | 16 | 20 | 712 |
  | i010 | 15 | 20 | 650 |

- Waktu run: ~28 detik di mesin ini (init tabel ~2,3 dtk + search). Batas wall server 60 dtk.
  Budget node total 200M (dibagi rata per kubus, sisa mengalir ke kubus berikut; berhenti dini kalau sudah 14 langkah = 1000 poin).

## Cara kerja solver (singkat)
- Model kubus (cp/co/ep/eo) diturunkan dari geometri 3D — tiap face turn adalah rotasi −90° terhadap normal luar face; orientasi cubie mengikuti normal stikernya. Kode ditulis sendiri dari nol, bukan copy file library/kit. Model terverifikasi melawan `cube.mjs` kit (semua 18 langkah + 200 urutan acak cocok persis).
- Koordinat Kociemba (twist, flip, slice, permutasi sudut/rusuk, paritas) + move tables + pruning tables (BFS), semua dihitung saat startup.
- Search two-phase IDA* dengan best-first ordering (langkah diurutkan by jarak heuristik), diteruskan sampai budget node habis, simpan solusi terpendek.
- Tiga sumbu: kubus diselesaikan dengan subgroup di sumbu U/D, R/L, dan F/B (rotasi seluruh kubus), diambil yang terpendek; tiap jawaban di-replay ke kubus asli sebelum ditulis.
- Deterministik: budget dihitung dari node, bukan jam — dua eksekusi menulis byte yang sama (syarat grader).

## ⚠️ YANG HARUS FINISHER LAKUKAN (baca dulu)
1. **`makefun init` BELUM bisa saat build ini dibuat** — lomba baru buka 29 Nov 19:00 WIB; init menolak sebelum anchor drand round 34383412 ("has not opened yet: ... run init again then (nothing was written)"). Repo GitHub di atas dibuat SEBELUM lomba buka. Aturan submission: `repo_created_after_open: true`.
   → **Setelah 29 Nov 19:00 WIB, jalankan `init` di direktori BARU** (init butuh direktori tanpa commit), lalu salin `main.ts` + `README.md` + `LICENSE` ke sana, commit, push ke repo baru (atau repo yang sama setelah init — yang penting freshness commit dari init ada dan repo memenuhi aturan). JANGAN submit repo ini apa adanya tanpa memeriksa aturan repo_created_after_open — kalau ditolak, buat repo baru via init dan push file yang sama.
2. **Bundle + check + submit** (resep biasa): ambil usage rows sesi build ini dari muse.db (agent 022cd190-d481-4066-b2eb-1327bbd168a2), bundle dengan `node <kit>/cli/makefun.mjs bundle ... --muse-usage <usage.jsonl> --harness muse-app --provider meta --model muse-spark-1.3`, jalankan `check` sampai semua lolos, lalu submit. Simpan submission ID + claim code di file ini.
3. **JANGAN submit sebelum init + check lolos.** Entry ini BUILD ONLY.
4. Catatan grade-local: `authored 0.000000000 of 984 counted lines` dan `cost unpriced over 0 usage lines` karena grade-local dijalankan tanpa bundle/transcript — itu wajar di tahap build; bundle finisher yang mengisi provenance-nya. `transcripts_required: false`, `min_authored_coverage: 0` di competition.yaml.

## Yang dicoba saat tuning (supaya finisher tidak ulang)
- Single-axis, 3M node/kubus: ~634k. Multi-axis (3 sumbu), 24M/kubus: ~685k. Best-first ordering: +~22k (→ ~707k di satu run; run final dengan budget pool 200M: 684.838 — skor sensitif terhadap cutoff node: i003 dapat 16 langkah di 24M/kubus tapi 20 di 20M/kubus).
- Per-level node cap (cicipi tiap d1, jangan habiskan satu level): LEBIH BURUK (679.977) — solusi bagus muncul belakangan dalam enumerasi level; cap dimatikan.
- i007 mentok di 20 langkah bahkan dengan 150M node (satu sumbu) — bukan soal budget, melainkan struktur pencarian two-phase. Peningkatan lebih lanjut butuh pendekatan berbeda (mis. pattern database / optimal solver) — di luar scope build ini.

## File kerja
- Workspace: `~/workspace/makefun-rubiks-solver/` (kit ada di `kit/`, di-gitignore).
- Tes model (bukan bagian entry): `/tmp/test-rubiks.mjs`, `/tmp/check-tables.mjs`, `/tmp/bench*.mjs` — semua lulus.
