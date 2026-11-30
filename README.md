# WA Sticker Bot

Bot WhatsApp berbasis Node.js (Baileys + sharp) untuk bikin stiker dari foto atau link, plus beberapa command tools ringan.

## Fitur

**Stiker**
- `.s` — reply foto / kirim foto dengan caption `.s` (default: isi foto dipertahankan, padding transparan)
- `.s pad` / `.s fit` — padding transparan, tidak memotong gambar
- `.s crop` / `.s cover` — penuhi kanvas 512×512 (bagian tepi terpotong)
- `.s <url>` — bikin stiker langsung dari link gambar
- Output WebP 512×512, auto-compress turun kualitas bertahap kalau hasil >900KB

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
