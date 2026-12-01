# WA Sticker Bot

Bot WhatsApp berbasis Node.js (Baileys + sharp) untuk bikin stiker dari foto atau link, plus beberapa command tools ringan.

## Fitur

**Stiker**
- `.s` — reply **foto atau video** / kirim media dengan caption `.s` (default: isi foto dipertahankan, padding transparan)
- `.s` pada video → stiker gerak **tanpa audio** (audio dibuang, frame dipotong maks 6 detik, maks 64MB)
- `.s pad` / `.s fit` — padding transparan, tidak memotong gambar
- `.s crop` / `.s cover` — penuhi kanvas 512×512 (bagian tepi terpotong)
- `.s <url>` — bikin stiker langsung dari link gambar/video (mp4, webm)

### `.hd` — foto/video jadi lebih tajam

Reply foto atau video lalu kirim `.hd`:

- **Foto** → sisi terpanjang < 1600px: Real-ESRGAN (model `realesrgan-x4plus`, GPU lewat Vulkan) naik 2x, hasil dibatasi maks 3000px. Foto yang sudah ≥ 1600px **tidak** dilewatkan AI (input AI bakal dikecilkan dulu, detail aslinya malah hilang) — cuma dipertegas dengan lanczos + unsharp, ukurannya dipertahankan, tidak pernah dikecilkan.
- Real-ESRGAN selalu dipanggil dengan `-s 4` lalu dikecilkan sendiri pakai sharp/lanczos. Jalur `-s 2` di `realesrgan-ncnn-vulkan` menghasilkan blok warna teracak di driver NVIDIA tertentu (RTX 3050 kena).
- **Video** → ffmpeg: denoise `hqdn3d`, upscale lanczos ke 720p (kalau di bawah 720p) atau 1080p (kalau 720–1080p), unsharp, encode ulang `libx264 crf 19` + audio AAC 192k. Video di atas 1080p nggak diperbesar, cuma di-denoise + di-sharpen.
- Batas: video maks 120 detik, file maks 100MB, satu proses per chat.
- Hasil dikirim sebagai **dokumen** (bukan foto/video biasa) supaya WhatsApp nggak mengompres ulang.
- Binary Real-ESRGAN: `C:/Users/USER/tools/realesrgan/realesrgan-ncnn-vulkan.exe`, bisa diganti lewat env `ESRGAN_PATH`. Kalau binary-nya nggak ada, foto otomatis diproses pakai ffmpeg (lanczos + unsharp), jadi fitur tetap jalan.
- Video **tidak** pakai AI: Real-ESRGAN per frame terlalu lambat, jadi jalur video murni filter ffmpeg.

**Nama stiker** (muncul saat stiker disimpan di WhatsApp):
- `.s nama <teks>` — set nama pack untuk chat itu (bisa juga `.s pack <teks>` / `.s name <teks>`)
- `.s author <teks>` — set nama pembuat (opsional)
- `.s emoji 😹 😻` — emoji stiker (maks 3, dipakai WhatsApp buat saran stiker); kalau nama pack belum diset, otomatis pakai "Stiker Vio"
- `.s nama` — lihat nama aktif · `.s reset` — hapus
- Bisa sekaligus: reply foto/video lalu caption `.s nama Kucing Lucu` → nama diset **dan** stiker langsung dibuat
- Nama & emoji juga berlaku untuk `.sa` (stiker bersuara)
- Disimpan di `data/sticker-names.json` (gitignored) jadi tetap ada setelah bot restart
- Ditulis sebagai chunk `EXIF` (TIFF tag `0x5741` "WA", JSON `sticker-pack-name`) — layout yang sama dipakai WhatsApp dan app pembuat stiker
- Output WebP 512×512, auto-compress turun kualitas bertahap kalau hasil >900KB

**Stiker ber-audio (`.sa`)**
- Reply **video** + `.sa` — stiker gerak (WebP animasi) + suara asli video
- Reply **foto** + `.sa` — foto disimpan dulu, lalu kirim voice note / audio (maks 2 menit) → jadi stiker bersuara
- `.sa cancel` — batalkan sesi foto
- Audio dikonversi ke Opus mono 48 kHz, dipotong maks 30 detik

Cara kerjanya: WhatsApp menyimpan audio stiker di `StickerMessage.audioMessage` — **field 26**, di dalam `oneof audio` — lalu membungkusnya sebagai `Message.audioStickerMessage` (field 134, `FutureProofMessage`). Dua field ini belum ada di protobuf Baileys, jadi encoder protobuf-nya ditambal saat runtime di `lib/audio-sticker.js` — `node_modules` tidak disentuh.

Catatan penting soal nomor field: `210` itu *tag* protobuf (26 << 3 | 2), bukan nomor field. Kalau ditulis sebagai `uint32(210<<3|2)` audionya masuk ke field 210 yang tidak dikenal client — stiker tetap muncul tapi tanpa ikon suara. Yang benar `uint32(210)` = field 26.

**Download media (`.dl`)**
- `.dl <link>` — TikTok, Instagram (reel/video), Pinterest
- `.tt <link>` / `.ig <link>` / `.pin <link>` — sama, langsung
- Video dikirim sebagai video, foto sebagai foto; carousel/multi-item sampai 10 file, batas 60MB per file
- TikTok & IG lewat `yt-dlp`, Pinterest lewat metadata halaman (`og:video` / `og:image`, dinaikkan ke `/originals/`)
- Video/reel IG lewat `yt-dlp`; post IG yang isinya **foto / carousel** jatuh ke `gallery-dl` — itu butuh sesi login
- Foto IG (opsional): export `cookies.txt` dari browser (extension *Get cookies.txt LOCALLY*), taruh di `cookies/instagram.txt`. Dibaca tiap request, nggak perlu restart, dan file itu masuk `.gitignore` — bot nggak pernah minta password
- Tanpa cookie, bot jawab jelas bahwa post-nya butuh login, bukan gagal diam-diam
- Butuh `yt-dlp` di `C:/Users/USER/tools/yt-dlp.exe` (`YTDLP_PATH`) dan `gallery-dl` di venv `C:/Users/USER/tools/gdl-venv` (`GDL_PY`) untuk foto IG

**Menu & info**
- `.menu` / `.help` / `.start` — daftar fitur
- `.ping` — cek bot hidup
- `.info` — versi, uptime, daftar fitur
- `.owner` — kontak pemilik

**Fun**
- `.quote` — quote random
- `.joke` — joke random

**Tools**
- `.calc <ekspresi>` — kalkulator (+, -, *, /, %, kurung)
- `.qr <teks>` — generate QR code
- `.wiki <kata>` — ringkasan dari Wikipedia Indonesia
- `.cuaca <kota>` / `.weather <kota>` — cuaca terkini (Open-Meteo, tanpa API key)

## Cara jalan

```bash
npm install
node sticker-bot.js
```

Scan QR yang muncul lewat WhatsApp di nomor bot (Setelan → Perangkat tertaut → Tautkan perangkat). Sesi tersimpan di `auth-sticker/`.

Butuh `ffmpeg` + `ffprobe` di PATH untuk fitur `.sa` (konversi WebP animasi dan audio Opus), dan `yt-dlp` untuk fitur `.dl`.

## Tes

```bash
npm test
```

Dua skrip tanpa koneksi WhatsApp:
- `test-sa.mjs` — cek struktur protobuf (field 134 & 210), pastikan stiker/teks biasa tidak rusak, dan pipeline ffmpeg (video→WebP animasi, video/audio→Opus, foto→WebP).
- `test-send.mjs` — jalankan `prepareWAMessageMedia` + `relayMessage` palsu, lalu periksa hasil encode-nya benar-benar berisi audio di dalam stiker.

Tes live (pakai sesi asli, **matikan bot dulu** karena pakai `auth-sticker/` yang sama):

```bash
node test-live2.mjs
```

Kirim teks, stiker biasa, stiker audio, dan stiker audio tanpa tambalan proto ke chat bot sendiri, lalu cetak ACK dari server WhatsApp. Berguna untuk memastikan server tidak menolak field baru.

## Catatan

- Hanya melayani chat pribadi; grup, broadcast, dan status diabaikan.
- Rate limit 8 command / 15 detik per pengirim.
- Satu instance saja — file `.sticker-bot.lock` mencegah bot jalan dobel (penyebab error `conflict / replaced`).
- `auth-sticker/`, `.env`, dan `node_modules/` tidak ikut di-commit.
- Ini pakai library tidak resmi (Baileys). Pakai nomor cadangan, jangan spam, risiko nomor dibatasi tetap ada.

## Tech

- [@whiskeysockets/baileys](https://github.com/WhiskeySockets/Baileys) — WhatsApp multi-device
- [sharp](https://sharp.pixelplumbing.com/) — image processing
- [qrcode](https://www.npmjs.com/package/qrcode) + [qrcode-terminal](https://www.npmjs.com/package/qrcode-terminal)
- API publik tanpa key: Wikipedia ID REST, Open-Meteo

## Lisensi

MIT
