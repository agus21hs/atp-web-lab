import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  downloadMediaMessage,
  prepareWAMessageMedia,
  fetchLatestBaileysVersion,
  proto,
} from '@whiskeysockets/baileys';
import qrcode from 'qrcode-terminal';
import qrcodeLib from 'qrcode';
import sharp from 'sharp';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import Pino from 'pino';
import { createAudioSticker } from './lib/audio-sticker.js';
import { sendDownloadedMedia } from './lib/downloader.js';
import { buildMediaTarget, mediaSizeHint } from './lib/media-target.js';
import { createHd, LIMITS as HD_LIMITS } from './lib/hd.js';
import { buildStickerExif, setWebpExif, cleanName, parseNameCommand, hasStickerMeta, resolveStickerMeta } from './lib/sticker-exif.js';

const AUTH_DIR = './auth-sticker';
const TMP_DIR = './tmp-sticker';
const LOCK_FILE = './.sticker-bot.lock';
const MAX_STICKER_BYTES = 900 * 1024;
const START_TIME = Date.now();
const VERSION = '2.1';
const SA_TTL_MS = 120 * 1000;
const SA_MAX_AUDIO_SEC = 30;
const MAX_VIDEO_BYTES = 64 * 1024 * 1024; // video yang mau dijadikan stiker

const QUOTES = [
  'Hidup itu bukan soal seberapa kuat kamu bertahan, tapi seberapa indah kamu menikmati perjalanan. ✨',
  'Jangan takut gagal, takutlah pada saat kamu berhenti mencoba. 💪',
  'Setiap hari adalah kesempatan baru untuk jadi versi terbaik dirimu. 🌅',
  'Bahagia itu sederhana: cukup bersyukur atas apa yang ada. 🙏',
  'Kerja keras hari ini adalah investasi untuk masa depan yang lebih baik. 🚀',
  'Jangan bandingkan dirimu dengan orang lain, bandingkan dengan dirimu kemarin. 📈',
  'Senyum adalah sedekah termurah yang paling berharga. 😊',
  'Mimpi tidak akan jadi kenyataan kalau kamu tidak bangun dan mengejarnya. 🎯',
  'Kesuksesan bukan akhir, kegagalan bukan kematian — yang penting keberanian untuk melanjutkan. 🔥',
  'Waktu adalah aset paling berharga; gunakan dengan bijak. ⏳',
  'Keberhasilan adalah jumlah dari usaha kecil yang diulang setiap hari. 🌱',
  'Jangan tunggu motivasi datang, mulai dulu nanti motivasi menyusul. ⚡',
];

const JOKES = [
  'Kenapa programmer selalu bawa payung? Karena ada kemungkinan hujan bug. 🐛',
  'Apa bedanya kopi dan kode? Kopi bikin melek, kode bikin pusing. ☕',
  'Kenapa komputer ga bisa main gitar? Karena dia cuma punya keyboard. 🎸',
  'Apa yang dilakukan WiFi kalau lagi sedih? Dia disconnect. 📶',
  'Kenapa matematika sedih? Karena dia punya banyak masalah. ➗',
  'Kenapa ghosting itu jahat? Karena dia ga kasih error message. 👻',
  'Apa yang dilakukan server kalau capek? Dia restart. 🔄',
  'Kenapa bug ga pernah sendirian? Karena dia selalu bawa teman-temannya. 🐞',
  'Apa bedanya deadline dan diet? Dua-duanya sering dilanggar. 📅',
  'Kenapa programmer ga suka alam? Karena di luar ga ada Ctrl+Z. 🌳',
  'Apa bedanya typo dan bug? Typo bikin malu, bug bikin pusing. 🤯',
  'Kenapa WiFi disebut WiFi? Karena kalau disebut Hiii, orang ga konek. 😂',
];

const MENU_TEXT = `✨ *STICKER BOT — MENU* ✨
─────────────────────

📌 *CARA PAKAI*
• Reply foto/video → ketik *.s*
• Kirim foto/video + caption *.s*
• *.s <link gambar/video>*

🎨 *MODE STIKER*
• *.s* — pertahankan isi (default)
• *.s pad* / *.s fit* — padding transparan
• *.s crop* / *.s cover* — potong penuh 512×512
• video → stiker gerak *tanpa audio* (maks 6 detik)

🏷️ *NAMA STIKER*
• *.s nama <teks>* — nama pack
• *.s author <teks>* — nama pembuat
• *.s emoji 😹 😻* — emoji buat saran stiker
• *.s nama* — lihat · *.s reset* — hapus

🔊 *STIKER BER-AUDIO*
• *.sa* — reply video → stiker gerak + suara asli
• *.sa* — reply foto → kirim voice note → stiker bersuara
• *.sa cancel* — batalkan sesi foto

💬 *FUN & INFO*
• *.menu* / *.help* — menu ini
• *.ping* — cek bot hidup
• *.quote* — quote random
• *.joke* — joke random
• *.info* — info bot
• *.owner* — info pemilik

📥 *DOWNLOAD*
• *.dl <link>* — TikTok / IG / Pinterest
• *.hd* — reply foto/video → hasil lebih tajam (upscale + HD)
• *.tt* / *.ig* / *.pin* — sama, langsung
• carousel IG ikut ke-download (maks 10)

🧮 *TOOLS*
• *.calc <expr>* — kalkulator
• *.qr <teks>* — generate QR code
• *.wiki <kata>* — ringkasan Wikipedia ID
• *.cuaca <kota>* — cuaca sekarang

💡 *TIPS*
• Format output: WebP 512×512 (stiker WA)
• Auto-compress kalau >900KB
• Tidak respon di grup/broadcast (hanya chat pribadi)
• Rate limit: 8 cmd / 15 detik per user

─────────────────────
 dibuat dengan ❤️ by Hermes`;

fs.mkdirSync(TMP_DIR, { recursive: true });

// ---------- lock single instance ----------
if (fs.existsSync(LOCK_FILE)) {
  const pid = Number(fs.readFileSync(LOCK_FILE, 'utf8').trim());
  let alive = false;
  try { process.kill(pid, 0); alive = true; } catch { alive = false; }
  if (alive) {
    console.error(`bot sudah jalan (pid ${pid}). matikan dulu: taskkill /F /PID ${pid}`);
    process.exit(1);
  }
  fs.unlinkSync(LOCK_FILE);
}
fs.writeFileSync(LOCK_FILE, String(process.pid));
const cleanup = () => { try { fs.unlinkSync(LOCK_FILE); } catch {} };
process.on('exit', cleanup);
process.on('SIGINT', () => { cleanup(); process.exit(0); });
process.on('SIGTERM', () => { cleanup(); process.exit(0); });

// ---------- rate limit per user ----------
const rateMap = new Map();
function rateLimited(jid) {
  const now = Date.now();
  const entry = rateMap.get(jid);
  if (!entry || now > entry.reset) {
    rateMap.set(jid, { count: 1, reset: now + 15000 });
    return false;
  }
  entry.count++;
  if (entry.count > 8) return true;
  return false;
}

// ---------- sesi stiker audio (foto nunggu audio) ----------
const saSessions = new Map(); // jid -> { webp: Buffer, ts: number }

// ---------- sticker ----------
async function makeSticker(buffer, mode = 'pad') {
  const base = sharp(buffer, { failOn: 'none' }).rotate();
  const fit = mode === 'pad' ? 'contain' : 'cover';
  const bg = mode === 'pad' ? { r: 0, g: 0, b: 0, alpha: 0 } : { r: 0, g: 0, b: 0, alpha: 1 };
  let quality = 80;
  let out = await base
    .clone()
    .resize(512, 512, { fit, position: 'centre', background: bg })
    .webp({ quality })
    .toBuffer();

  while (out.length > MAX_STICKER_BYTES && quality > 30) {
    quality -= 15;
    out = await base
      .clone()
      .resize(512, 512, { fit, position: 'centre', background: bg })
      .webp({ quality })
      .toBuffer();
  }
  return out;
}

// ---------- stiker ber-audio (modul terpisah, protobuf di-patch di sana) ----------
const SA = createAudioSticker({
  proto,
  prepareWAMessageMedia,
  downloadMediaMessage,
  logger: Pino({ level: 'silent' }),
  tmpDir: TMP_DIR,
  maxStickerBytes: MAX_STICKER_BYTES,
  maxAudioSec: SA_MAX_AUDIO_SEC,
});
const { collectMedia, imageToStickerWebp, videoToStickerWebp, audioToOpus, sendAudioSticker, ffprobeJson, tmpFile } = SA;

const SA_USAGE = `🎵 *STIKER BER-AUDIO (.sa)*
─────────────
• reply *video* + *.sa* → stiker gerak + suara asli video
• reply *foto* + *.sa* → lalu kirim voice note / audio (maks 2 menit) → jadi stiker bersuara
• *.sa cancel* — batalkan sesi foto

Audio dipotong maks ${SA_MAX_AUDIO_SEC} detik, stiker 512×512.`;

const S_USAGE = `🎨 *STIKER (.s)*
─────────────
• reply *foto* + *.s* → stiker diam
• reply *video* + *.s* → stiker gerak, *tanpa audio*
• kirim foto/video + caption *.s*
• *.s <link gambar/video>*
• *.s pad* (default, isi utuh) / *.s crop* (potong penuh)
• *.s nama <teks>* — kasih nama pack stiker
• *.s author <teks>* — nama pembuat · *.s emoji 😹 😻* — emoji stiker
• *.s reset* — hapus nama/emoji
Nama & emoji juga kepakai di *.sa* (stiker bersuara).

Video dipotong maks 6 detik, maks ${MAX_VIDEO_BYTES / 1048576}MB.`;

const DL_USAGE = `📥 *DOWNLOAD MEDIA*
─────────────
• *.dl <link>* — TikTok, Instagram, Pinterest
• *.tt <link>* / *.ig <link>* / *.pin <link>* — langsung

Carousel IG ikut semua (maks 10 file). Maks 60MB per file.`;

const downloading = new Set(); // satu proses download per chat
const enhancing = new Set();   // satu proses .hd per chat
const hd = createHd({ log: (m) => console.log(m) });

const HD_USAGE = `✨ *HD — foto/video jadi lebih tajam*
─────────────
• reply *foto* + *.hd* → di-upscale 2x + detail dibalikin (Real-ESRGAN di GPU)
• reply *video* + *.hd* → denoise + naik ke 720p/1080p, encode ulang
• foto di atas 1600px nggak diperbesar, cuma dipertegas
• video maks ${HD_LIMITS.maxVideoSeconds} detik, file maks ${Math.round(HD_LIMITS.maxInputBytes / 1048576)}MB
hasil dikirim sebagai *file* biar nggak dikompres WhatsApp lagi.`;

// ---------- nama stiker per chat ----------
// disimpan di file biar nggak hilang saat bot restart
const NAMES_FILE = './data/sticker-names.json';
let stickerNames = {};
try {
  stickerNames = JSON.parse(fs.readFileSync(NAMES_FILE, 'utf8')) || {};
} catch { stickerNames = {}; }

function saveNames() {
  try {
    fs.mkdirSync('./data', { recursive: true });
    fs.writeFileSync(NAMES_FILE, JSON.stringify(stickerNames, null, 2));
  } catch (e) {
    console.error('[!] gagal simpan nama stiker:', e.message);
  }
}

// tempel nama pack ke webp (foto maupun video). kalau gagal, stiker tetap dikirim.
function applyStickerName(buf, jid) {
  const meta = stickerNames[jid];
  if (!hasStickerMeta(meta)) return buf;
  try {
    // author/emoji doang tanpa nama pack tetap jalan: pakai nama default biar metadata-nya sah
    return setWebpExif(buf, buildStickerExif(resolveStickerMeta(meta)));
  } catch (e) {
    console.error('[!] exif nama gagal:', e.message);
    return buf;
  }
}

const NAME_USAGE = `🏷️ *NAMA STIKER*
─────────────
• *.s nama <teks>* — nama pack (muncul saat stiker disimpan)
• *.s author <teks>* — nama pembuat (opsional)
• *.s emoji 😹 😻* — emoji stiker (maks 3, buat saran stiker)
• *.s nama* — lihat nama aktif
• *.s reset* — hapus nama/emoji
Berlaku untuk stiker berikutnya di chat ini, termasuk *.sa* (stiker bersuara).`;


// gabungkan audio baru dengan foto yang sudah disimpan di sesi
async function mergeAudioWithSession(sock, jid, audioTarget, session) {
  const tmpPaths = [];
  try {
    const buf = await downloadMediaMessage(audioTarget, 'buffer', {}, {
      logger: Pino({ level: 'silent' }),
      reuploadRequest: sock.updateMediaMessage,
    });
    const inPath = tmpFile('bin');
    tmpPaths.push(inPath);
    await fsp.writeFile(inPath, buf);

    const { buffer: opus, path: oPath, seconds } = await audioToOpus(inPath);
    tmpPaths.push(oPath);

    await sendAudioSticker(sock, jid, applyStickerName(session.webp, jid), opus, { seconds, isAnimated: false });
    saSessions.delete(jid);
    return { size: session.webp.length, audio: opus.length };
  } finally {
    for (const p of tmpPaths) fsp.unlink(p).catch(() => {});
  }
}

// link langsung boleh gambar atau video (mp4/webm/gif)
async function fetchUrlMedia(url) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`url balas ${res.status}`);
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const isImage = /image/.test(ct) || /octet-stream/.test(ct);
  const isVideo = /video/.test(ct);
  if (!isImage && !isVideo) throw new Error(`bukan gambar/video (${ct || 'unknown'})`);
  return { buffer: Buffer.from(await res.arrayBuffer()), type: isVideo ? 'video' : 'image' };
}

// ---------- safe calculator ----------
function safeCalc(expr) {
  if (!/^[0-9+\-*/().\s]+$/.test(expr)) throw new Error('ekspresi tidak valid');
  const fn = new Function(`return (${expr});`);
  const r = fn();
  if (!Number.isFinite(r)) throw new Error('hasil tidak valid');
  return r;
}

// ---------- wikipedia ID summary ----------
async function wikiSummary(query) {
  const title = encodeURIComponent(query.trim().replace(/\s+/g, '_'));
  const url = `https://id.wikipedia.org/api/rest_v1/page/summary/${title}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'StickerBot/2.0' } });
  if (!res.ok) throw new Error('artikel tidak ditemukan');
  const j = await res.json();
  const extract = (j.extract || '').slice(0, 600);
  if (!extract) throw new Error('ringkasan kosong');
  return { title: j.title, extract, url: j.content_urls?.desktop?.page };
}

// ---------- weather (open-meteo, no key) ----------
async function weather(city) {
  const geoRes = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=id&format=json`);
  const geo = await geoRes.json();
  if (!geo.results || !geo.results.length) throw new Error('kota tidak ditemukan');
  const { latitude, longitude, name, country } = geo.results[0];
  const wRes = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current_weather=true`);
  const w = await wRes.json();
  const cw = w.current_weather;
  if (!cw) throw new Error('data cuaca kosong');
  const codeMap = {
    0: 'Cerah ☀️', 1: 'Cerah berawan ⛅', 2: 'Berawan ☁️', 3: 'Mendung ☁️',
    45: 'Kabut 🌫️', 48: 'Kabut beku 🌫️', 51: 'Gerimis 🌦️', 53: 'Gerimis 🌦️',
    55: 'Gerimis lebat 🌧️', 61: 'Hujan 🌧️', 63: 'Hujan 🌧️', 65: 'Hujan lebat 🌧️',
    71: 'Salju 🌨️', 73: 'Salju 🌨️', 75: 'Salju lebat 🌨️', 80: 'Hujan lokal 🌦️',
    81: 'Hujan lokal 🌦️', 82: 'Hujan lebat lokal ⛈️', 95: 'Badai petir ⛈️',
    96: 'Badai petir + hujan es ⛈️', 99: 'Badai petir + hujan es ⛈️',
  };
  const desc = codeMap[cw.weathercode] || `Kode ${cw.weathercode}`;
  return { name, country, temp: cw.temperature, wind: cw.windspeed, desc };
}

// ---------- koneksi ----------
async function start() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  // Versi protokol WA berubah dari sisi server. Versi lama bikin server menutup
  // stream dengan 405 (loop "koneksi putus"), jadi ambil versi terbaru tiap start.
  let version;
  try {
    ({ version } = await fetchLatestBaileysVersion());
  } catch (e) {
    console.log('[!] gagal ambil versi WA terbaru, pakai default Baileys:', e.message);
  }
  if (version) console.log(`[ok] versi protokol WA: ${version.join('.')}`);

  const sock = makeWASocket({
    version,
    auth: state,
    printQRInTerminal: false,
    logger: Pino({ level: 'silent' }),
    browser: ['MyLife Sticker', 'Chrome', '1.0.0'],
    syncFullHistory: false,
    markOnlineOnConnect: false,
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      console.log('\n=== SCAN QR (WhatsApp > Perangkat tertaut) ===');
      qrcode.generate(qr, { small: true });
    }
    if (connection === 'open') {
      console.log(`[ok] bot aktif sebagai ${sock.user?.id || '?'}`);
      console.log('[ok] kirim .menu untuk daftar fitur');
      console.log('[ok] pembaca payload stiker audio aktif');
    }
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        console.log('[x] logout. hapus folder auth-sticker lalu jalankan ulang untuk scan QR.');
        cleanup();
        process.exit(1);
      }
      if (code === DisconnectReason.connectionReplaced) {
        console.log('[x] sesi dipakai proses lain (conflict). pastikan cuma 1 bot jalan.');
        cleanup();
        process.exit(1);
      }
      console.log(`[!] koneksi putus (${code ?? '?'}), nyambung ulang 3 detik...`);
      setTimeout(() => start().catch((e) => console.error('[x] gagal reconnect:', e.message)), 3000);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      try {
        if (!msg.message || msg.key.fromMe) continue;

        const jid = msg.key.remoteJid || '';
        if (jid === 'status@broadcast') continue;
        if (jid.endsWith('@g.us')) continue;
        if (jid.endsWith('@broadcast')) continue;

        const m = msg.message;
        // log semua pesan masuk (ringkas) — biar kelihatan tipe & field mentahnya
        try {
          if (!process.env.SA_DEBUG) throw 0; // log detail cuma saat diagnosis
          const kind = Object.keys(m).filter((k) => k !== '__fields' && k !== '__audioSticker').join(',') || '?';
          const smf = m.stickerMessage?.__fields || m.__audioSticker?.message?.stickerMessage?.__fields;
          console.log(`[in] ${jid} ${kind} top=[${(m.__fields || []).join(' ')}]${smf ? ` sm=[${smf.join(' ')}]` : ''} raw=${m.__raw ? `len=${m.__raw.length} ${m.__raw.subarray(0, 96).toString('hex')}` : '-'}`);
        } catch {
          /* log jangan sampai ganggu handler */
        }
        // ---------- diagnosis: struktur stiker (audio) yang masuk ----------
        {
          const inner134 = m.__audioSticker?.message;
          const sm = inner134?.stickerMessage || m.stickerMessage;
          if (m.__audioSticker || sm?.audioMessage) {
            const au = sm?.audioMessage || {};
            console.log('[dump] stiker audio masuk:', JSON.stringify({
              topFields: m.__fields,
              topKeys: Object.keys(m),
              wrapped: !!m.__audioSticker,
              inner134Keys: inner134 ? Object.keys(inner134) : null,
              smFields: sm?.__fields,
              smKeys: sm ? Object.keys(sm) : null,
              animated: sm?.isAnimated, w: sm?.width, h: sm?.height,
              fileLength: sm?.fileLength, directPath: !!sm?.directPath,
              audio: {
                keys: Object.keys(au),
                mimetype: au.mimetype, ptt: au.PTT ?? au.ptt,
                seconds: au.seconds, waveform: au.waveform?.length,
                fileLength: au.fileLength, directPath: !!au.directPath,
                mediaKey: au.mediaKey?.length,
              },
            }));
            await sock.sendMessage(jid, { text: '🔍 stiker kebaca, struktur tersimpan. makasih' }, { quoted: msg });
          }
        }
        const caption = m.imageMessage?.caption || m.videoMessage?.caption || '';
        const text = m.conversation || m.extendedTextMessage?.text || '';
        const body = (text || caption).trim();
        const lower = body.toLowerCase();

        // ---------- rate limit ----------
        if (rateLimited(jid)) {
          await sock.sendMessage(jid, { text: 'sabar dulu, jangan spam ya (max 8 cmd/15 detik). 🙏' }, { quoted: msg });
          continue;
        }

        // ---------- lanjutan .sa: audio untuk foto yang sudah dikirim ----------
        {
          const sess = saSessions.get(jid);
          if (sess && Date.now() - sess.ts > SA_TTL_MS) saSessions.delete(jid);
          const active = saSessions.get(jid);
          if (active && !lower.startsWith('.sa')) {
            const mm = collectMedia(msg);
            if (mm && mm.kind === 'audio') {
              try {
                const r = await mergeAudioWithSession(sock, jid, mm.target, active);
                console.log(`[ok] stiker audio (foto+audio) ke ${jid.split('@')[0]} ${Math.round(r.size / 1024)}KB`);
              } catch (e) {
                await sock.sendMessage(jid, { text: `gagal bikin stiker audio: ${e.message}` }, { quoted: msg });
              }
              continue;
            }
          }
        }

        // ---------- menu ----------
        if (lower === '.menu' || lower === '.help' || lower === '.start') {
          await sock.sendMessage(jid, { text: MENU_TEXT }, { quoted: msg });
          continue;
        }

        // ---------- ping ----------
        if (lower === '.ping') {
          const latency = Date.now() - (msg.messageTimestamp ? msg.messageTimestamp * 1000 : Date.now());
          await sock.sendMessage(jid, { text: `pong! 🏓\nlatency: ${Math.max(0, latency)} ms` }, { quoted: msg });
          continue;
        }

        // ---------- quote ----------
        if (lower === '.quote') {
          await sock.sendMessage(jid, { text: `💭 ${QUOTES[Math.floor(Math.random() * QUOTES.length)]}` }, { quoted: msg });
          continue;
        }

        // ---------- joke ----------
        if (lower === '.joke') {
          await sock.sendMessage(jid, { text: `😂 ${JOKES[Math.floor(Math.random() * JOKES.length)]}` }, { quoted: msg });
          continue;
        }

        // ---------- info ----------
        if (lower === '.info') {
          const uptime = Math.floor((Date.now() - START_TIME) / 1000);
          const h = Math.floor(uptime / 3600);
          const mn = Math.floor((uptime % 3600) / 60);
          const s = uptime % 60;
          const txt = `🤖 *INFO BOT*\n─────────────\nVersi: ${VERSION}\nUptime: ${h}j ${mn}m ${s}s\nFitur: stiker, stiker audio (.sa), menu, ping, quote, joke, calc, qr, wiki, cuaca, info, owner\nMode: chat pribadi saja`;
          await sock.sendMessage(jid, { text: txt }, { quoted: msg });
          continue;
        }

        // ---------- owner ----------
        if (lower === '.owner') {
          await sock.sendMessage(jid, { text: '👤 *PEMILIK BOT*\n─────────────\nNama: Jonas Alexandro Leorohi\nBot ini dibuat untuk kebutuhan pribadi.\nHubungi langsung untuk kerja sama / request fitur. 🤝' }, { quoted: msg });
          continue;
        }

        // ---------- calc ----------
        if (lower.startsWith('.calc ')) {
          const expr = body.slice(6).trim();
          try {
            const r = safeCalc(expr);
            await sock.sendMessage(jid, { text: `🧮 ${expr} = *${r}*` }, { quoted: msg });
          } catch (e) {
            await sock.sendMessage(jid, { text: `gagal hitung: ${e.message}\ncontoh: .calc 2+2*3` }, { quoted: msg });
          }
          continue;
        }

        // ---------- qr ----------
        if (lower.startsWith('.qr ')) {
          const qrText = body.slice(4).trim();
          if (!qrText) {
            await sock.sendMessage(jid, { text: 'usage: .qr <teks>\ncontoh: .qr https://example.com' }, { quoted: msg });
            continue;
          }
          try {
            const buf = await qrcodeLib.toBuffer(qrText, { type: 'png', width: 512, margin: 2 });
            await sock.sendMessage(jid, { image: buf, caption: `QR: ${qrText.slice(0, 80)}` }, { quoted: msg });
          } catch (e) {
            await sock.sendMessage(jid, { text: `gagal generate QR: ${e.message}` }, { quoted: msg });
          }
          continue;
        }

        // ---------- download tiktok / ig / pinterest ----------
        if (/^\.(dl|download|tt|ig|pin|pinterest)(\s|$)/.test(lower)) {
          const urlMatch = body.match(/https?:\/\/[^\s]+/i);
          if (!urlMatch) {
            await sock.sendMessage(jid, { text: DL_USAGE }, { quoted: msg });
            continue;
          }
          const url = urlMatch[0].replace(/[)\].,]+$/, '');
          if (downloading.has(jid)) {
            await sock.sendMessage(jid, { text: '⏳ masih ada download yang jalan, tunggu bentar ya' }, { quoted: msg });
            continue;
          }
          downloading.add(jid);
          const t0 = Date.now();
          try {
            const res = await sendDownloadedMedia(sock, jid, url, {
              onStatus: (t) => sock.sendMessage(jid, { text: t }, { quoted: msg }),
            });
            console.log(`[ok] download ${res.platform} ${res.sent}/${res.total} file dalam ${Date.now() - t0}ms`);
            await sock.sendMessage(jid, {
              text: res.sent ? `✅ ${res.sent} file dari ${res.platform}` : '❌ nggak ada file yang bisa dikirim',
            }, { quoted: msg });
          } catch (e) {
            console.log('[x] download gagal:', e.message);
            await sock.sendMessage(jid, { text: `❌ ${e.message}` }, { quoted: msg });
          } finally {
            downloading.delete(jid);
          }
          continue;
        }

        // ---------- wiki ----------
        if (lower.startsWith('.wiki ')) {
          const q = body.slice(6).trim();
          if (!q) { await sock.sendMessage(jid, { text: 'usage: .wiki <kata>\ncontoh: .wiki Jakarta' }, { quoted: msg }); continue; }
          try {
            const r = await wikiSummary(q);
            const txt = `📖 *${r.title}*\n─────────────\n${r.extract}${r.url ? `\n\n🔗 ${r.url}` : ''}`;
            await sock.sendMessage(jid, { text: txt }, { quoted: msg });
          } catch (e) {
            await sock.sendMessage(jid, { text: `gagal wiki: ${e.message}` }, { quoted: msg });
          }
          continue;
        }

        // ---------- cuaca ----------
        if (lower.startsWith('.cuaca ') || lower.startsWith('.weather ')) {
          const city = body.split(/\s+/).slice(1).join(' ');
          if (!city) { await sock.sendMessage(jid, { text: 'usage: .cuaca <kota>\ncontoh: .cuaca Jakarta' }, { quoted: msg }); continue; }
          try {
            const r = await weather(city);
            const txt = `🌤️ *CUACA ${r.name.toUpperCase()}, ${r.country}*\n─────────────\n${r.desc}\n🌡️ Suhu: ${r.temp}°C\n💨 Angin: ${r.wind} km/h`;
            await sock.sendMessage(jid, { text: txt }, { quoted: msg });
          } catch (e) {
            await sock.sendMessage(jid, { text: `gagal cuaca: ${e.message}` }, { quoted: msg });
          }
          continue;
        }

        // ---------- .hd : foto / video jadi lebih tajam ----------
        if (/^\.hd(\s|$)/.test(lower)) {
          const media = buildMediaTarget(msg);
          if (!media || !['image', 'video'].includes(media.type)) {
            await sock.sendMessage(jid, { text: HD_USAGE }, { quoted: msg });
            continue;
          }
          const hint = mediaSizeHint(media.target);
          if (hint > HD_LIMITS.maxInputBytes) {
            await sock.sendMessage(jid, {
              text: `file-nya kegedean: ${Math.round(hint / 1048576)}MB (maks ${Math.round(HD_LIMITS.maxInputBytes / 1048576)}MB)`,
            }, { quoted: msg });
            continue;
          }
          if (enhancing.has(jid)) {
            await sock.sendMessage(jid, { text: '⏳ masih ada proses .hd yang jalan, tunggu bentar ya' }, { quoted: msg });
            continue;
          }
          enhancing.add(jid);
          const t0 = Date.now();
          let inPath = null;
          try {
            await sock.sendMessage(jid, {
              text: media.type === 'image'
                ? '⏳ diproses: upscale + pertajam (bisa 5–15 detik)…'
                : '⏳ diproses: denoise + upscale + encode ulang, jangan spam ya…',
            }, { quoted: msg });

            const raw = await downloadMediaMessage(media.target, 'buffer', {}, {
              logger: Pino({ level: 'silent' }),
              reuploadRequest: sock.updateMediaMessage,
            });
            inPath = tmpFile(media.type === 'image' ? 'jpg' : 'mp4');
            await fsp.writeFile(inPath, raw);

            if (media.type === 'image') {
              const r = await hd.enhancePhoto(inPath);
              await sock.sendMessage(jid, {
                document: r.buffer,
                mimetype: 'image/jpeg',
                fileName: `hd-${Date.now()}.jpg`,
                caption: `✨ *HD* ${r.width}×${r.height} (asli ${r.original.width}×${r.original.height}) · ${r.method} · ${Math.round(r.buffer.length / 1024)}KB · ${((Date.now() - t0) / 1000).toFixed(1)}s\n_dikirim sebagai file biar WhatsApp nggak ngompres lagi_`,
              }, { quoted: msg });
              console.log(`[ok] hd foto ${r.original.width}x${r.original.height} -> ${r.width}x${r.height} (${r.method}) ${Date.now() - t0}ms`);
            } else {
              const r = await hd.enhanceVideo(inPath);
              await sock.sendMessage(jid, {
                document: r.buffer,
                mimetype: 'video/mp4',
                fileName: `hd-${Date.now()}.mp4`,
                caption: `✨ *HD* ${r.width}×${r.height} (asli ${r.original.width}×${r.original.height}) · ${r.duration.toFixed(1)}s · ${Math.round(r.buffer.length / 1048576 * 10) / 10}MB · ${((Date.now() - t0) / 1000).toFixed(1)}s\n_dikirim sebagai file biar WhatsApp nggak ngompres lagi_`,
              }, { quoted: msg });
              console.log(`[ok] hd video ${r.original.width}x${r.original.height} -> ${r.width}x${r.height} ${Date.now() - t0}ms`);
            }
          } catch (e) {
            console.log('[x] .hd gagal:', e.message);
            await sock.sendMessage(jid, { text: `❌ gagal proses HD: ${e.message.split('\n')[0]}` }, { quoted: msg });
          } finally {
            if (inPath) fsp.unlink(inPath).catch(() => {});
            enhancing.delete(jid);
          }
          continue;
        }

        // ---------- .sa : stiker ber-audio ----------
        const isSA = lower === '.sa' || lower.startsWith('.sa ');
        if (isSA) {
          const arg = body.trim().split(/\s+/)[1]?.toLowerCase() || '';
          if (arg === 'cancel' || arg === 'batal') {
            saSessions.delete(jid);
            await sock.sendMessage(jid, { text: 'ok, sesi stiker audio dibatalkan. 👍' }, { quoted: msg });
            continue;
          }

          const media = collectMedia(msg);
          if (!media) {
            await sock.sendMessage(jid, { text: SA_USAGE }, { quoted: msg });
            continue;
          }

          const tmpPaths = [];
          const t0 = Date.now();
          try {
            if (media.kind === 'image' || media.kind === 'sticker') {
              const buf = await downloadMediaMessage(media.target, 'buffer', {}, {
                logger: Pino({ level: 'silent' }),
                reuploadRequest: sock.updateMediaMessage,
              });
              const webp = media.kind === 'image' ? await imageToStickerWebp(buf) : buf;
              saSessions.set(jid, { webp, ts: Date.now() });
              await sock.sendMessage(jid, {
                text: '🖼️ gambar disimpan. sekarang kirim *voice note* / *audio* (boleh sambil reply) dalam 2 menit, nanti langsung jadi stiker bersuara 🎵\n\nbatal: *.sa cancel*',
              }, { quoted: msg });
              continue;
            }

            if (media.kind === 'audio') {
              await sock.sendMessage(jid, { text: 'kirim / reply *foto* dengan caption *.sa* dulu ya, baru kirim audionya. 🖼️' }, { quoted: msg });
              continue;
            }

            if (media.kind === 'video') {
              const vBuf = await downloadMediaMessage(media.target, 'buffer', {}, {
                logger: Pino({ level: 'silent' }),
                reuploadRequest: sock.updateMediaMessage,
              });
              const vPath = tmpFile('mp4');
              tmpPaths.push(vPath);
              await fsp.writeFile(vPath, vBuf);

              const info = await ffprobeJson(vPath);
              const hasAudio = !!info?.streams?.some((s) => s.codec_type === 'audio');
              if (!hasAudio) {
                await sock.sendMessage(jid, { text: '⚠️ video ini nggak ada suaranya, jadi nggak bisa jadi stiker audio. pakai *.s* untuk stiker biasa.' }, { quoted: msg });
                continue;
              }

              const dur = Math.max(1, Math.min(SA_MAX_AUDIO_SEC, Math.round(Number(info?.format?.duration || 6))));
              const { buffer: webp, path: wPath } = await videoToStickerWebp(vPath);
              tmpPaths.push(wPath);
              const { buffer: opus, path: oPath, seconds } = await audioToOpus(vPath, dur);
              tmpPaths.push(oPath);

              await sendAudioSticker(sock, jid, applyStickerName(webp, jid), opus, { seconds, isAnimated: true });
              console.log(`[ok] stiker audio (video) ke ${jid.split('@')[0]} ${Math.round(webp.length / 1024)}KB + audio ${Math.round(opus.length / 1024)}KB dalam ${Date.now() - t0}ms`);
              await sock.sendMessage(jid, { text: '✅ stiker audio dikirim' }, { quoted: msg });
              continue;
            }
          } catch (e) {
            await sock.sendMessage(jid, { text: `gagal bikin stiker audio: ${e.message}` }, { quoted: msg });
            continue;
          } finally {
            for (const p of tmpPaths) fsp.unlink(p).catch(() => {});
          }
        }

        // ---------- sticker ----------
        const isCmd = lower === '.s' || lower.startsWith('.s ') || lower === '.sticker' || lower.startsWith('.sticker ');
        if (!isCmd) continue;

        // mode: .s pad (default, pertahankan isi) | .s crop (potong penuh)
        let mode = 'pad';
        const parts = body.split(/\s+/);
        if (parts[1] === 'crop' || parts[1] === 'cover') mode = 'cover';
        else if (parts[1] === 'pad' || parts[1] === 'fit') mode = 'pad';

        // ---------- nama stiker: .s nama <teks> / .s author <teks> / .s reset ----------
        const nameCmd = parseNameCommand(parts);
        // kalau ada media/link di pesan yang sama, nama diset lalu media itu langsung diproses
        const hasMediaNow = !!buildMediaTarget(msg) || /https?:\/\//i.test(body);

        if (nameCmd?.action === 'show' || nameCmd?.action === 'authorShow') {
          const cur = stickerNames[jid];
          const line = nameCmd.action === 'authorShow'
            ? (cur?.author ? `✍️ pembuat sekarang: *${cur.author}*` : '✍️ pembuat belum diset — *.s author <teks>*')
            : (cur?.pack
              ? `🏷️ nama pack sekarang: *${cur.pack}*${cur.author ? `\n✍️ pembuat: *${cur.author}*` : ''}${cur.emojis?.length ? `\n😹 emoji: ${cur.emojis.join(' ')}` : ''}\nubah: *.s nama <teks>* · *.s emoji 😹* · hapus: *.s reset*`
              : NAME_USAGE);
          await sock.sendMessage(jid, { text: line }, { quoted: msg });
          continue;
        }
        if (nameCmd?.action === 'pack') {
          if (!nameCmd.value) {
            await sock.sendMessage(jid, { text: 'namanya kosong / nggak valid' }, { quoted: msg });
            continue;
          }
          stickerNames[jid] = { ...(stickerNames[jid] || {}), pack: nameCmd.value };
          saveNames();
          await sock.sendMessage(jid, {
            text: `🏷️ nama pack diset: *${nameCmd.value}*${hasMediaNow ? '\nmedia di pesan ini langsung gue jadiin stiker ↓' : '\nstiker berikutnya di chat ini pakai nama itu'}`,
          }, { quoted: msg });
          if (!hasMediaNow) continue;
        }
        if (nameCmd?.action === 'emoji') {
          if (!nameCmd.value.length) {
            await sock.sendMessage(jid, { text: 'contoh: *.s emoji 😹 😻* (maks 3 emoji, dipakai WhatsApp buat saran stiker)' }, { quoted: msg });
            continue;
          }
          stickerNames[jid] = { ...(stickerNames[jid] || {}), emojis: nameCmd.value };
          saveNames();
          await sock.sendMessage(jid, { text: `😹 emoji stiker diset: ${nameCmd.value.join(' ')}` }, { quoted: msg });
          if (!hasMediaNow) continue;
        }
        if (nameCmd?.action === 'author') {
          stickerNames[jid] = { ...(stickerNames[jid] || {}), author: nameCmd.value };
          saveNames();
          await sock.sendMessage(jid, { text: `✍️ pembuat diset: *${nameCmd.value || '-'}*` }, { quoted: msg });
          if (!hasMediaNow) continue;
        }
        if (nameCmd?.action === 'reset') {
          delete stickerNames[jid];
          saveNames();
          await sock.sendMessage(jid, { text: '🏷️ nama stiker dihapus, stiker lagi tanpa nama pack' }, { quoted: msg });
          continue;
        }

        const media = buildMediaTarget(msg);
        let buffer = null;
        let mediaType = media?.type || null;

        // tolak video raksasa sebelum diunduh (biar RAM & kuota aman)
        const sizeHint = media ? mediaSizeHint(media.target) : 0;
        if (mediaType === 'video' && sizeHint > MAX_VIDEO_BYTES) {
          await sock.sendMessage(jid, {
            text: `videonya kegedean (${(sizeHint / 1048576).toFixed(0)}MB, maks ${MAX_VIDEO_BYTES / 1048576}MB). kirim versi lebih pendek ya`,
          }, { quoted: msg });
          continue;
        }

        if (media) {
          buffer = await downloadMediaMessage(media.target, 'buffer', {}, {
            logger: Pino({ level: 'silent' }),
            reuploadRequest: sock.updateMediaMessage,
          });
        } else {
          const url = parts.find((p) => /^https?:\/\//i.test(p));
          if (url) {
            const got = await fetchUrlMedia(url);
            buffer = got.buffer;
            mediaType = got.type;
          }
        }

        if (!buffer || !buffer.length) {
          await sock.sendMessage(jid, {
            text: S_USAGE,
          }, { quoted: msg });
          continue;
        }

        // video -> stiker gerak TANPA audio (frame video aja, audio dibuang)
        if (mediaType === 'video') {
          const vPath = tmpFile('mp4');
          let wPath = null;
          try {
            await fsp.writeFile(vPath, buffer);
            const out = await videoToStickerWebp(vPath);
            wPath = out.path;
            const named = applyStickerName(out.buffer, jid);
            await sock.sendMessage(jid, { sticker: named }, { quoted: msg });
            console.log(`[ok] stiker video terkirim ke ${jid.split('@')[0]} (${Math.round(named.length / 1024)} KB, tanpa audio${stickerNames[jid]?.pack ? `, nama: ${stickerNames[jid].pack}` : ''})`);
          } finally {
            fsp.unlink(vPath).catch(() => {});
            if (wPath) fsp.unlink(wPath).catch(() => {});
          }
          continue;
        }

        const sticker = applyStickerName(await makeSticker(buffer, mode), jid);
        await sock.sendMessage(jid, { sticker }, { quoted: msg });
        console.log(`[ok] stiker terkirim ke ${jid.split('@')[0]} (${Math.round(sticker.length / 1024)} KB)`);
      } catch (e) {
        console.error('[x] gagal proses:', e.message);
        try {
          await sock.sendMessage(msg.key.remoteJid, { text: `gagal: ${e.message}` }, { quoted: msg });
        } catch {}
      }
    }
  });
}

start().catch((e) => {
  console.error('[x] gagal start:', e.message);
  cleanup();
  process.exit(1);
});