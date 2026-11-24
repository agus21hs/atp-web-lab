# WA Agent Vio

Bot WhatsApp yang jalan di nomor cadangan, modelnya lewat 9Router, personanya vio.

## Cara jalanin (di laptop kamu)

1. Ekstrak zip ini, buka foldernya di terminal
2. `npm install`
3. Salin `.env.example` jadi `.env`, lalu isi:
   - `NOMOR_KAMU` = nomor WA utamamu (bot cuma melayani nomor ini)
   - `API_BASE` = alamat API 9Router, samakan dengan yang dipakai Hermes
   - `MODEL` = nama model yang mau dipakai
4. Pastikan 9Router lagi jalan di laptop
5. `npm start`
6. Scan QR yang muncul pakai WhatsApp di **nomor cadangan** (Setelan > Perangkat tertaut > Tautkan perangkat)
7. Chat nomor cadangan itu dari nomor utamamu. Bot akan membalas

## Catatan

- Bot jalan selama laptop nyala dan `npm start` nggak dimatikan
- Ini pakai library tidak resmi (Baileys), ada risiko nomor dibatasi WhatsApp kalau keseringan spam. Makanya pakai nomor cadangan itu pilihan yang tepat, dan bot ini diset cuma membalas nomor kamu saja
- Ingatan chat tersimpan di `memory.json`, hapus file itu kalau mau reset ingatan
- Ganti sifat/gaya bot lewat `persona.md`
- Folder `auth` berisi sesi login WA, jangan dibagikan ke siapa pun
