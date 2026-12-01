// Downloader untuk TikTok / Instagram / Pinterest (dan situs lain yang didukung yt-dlp).
// yt-dlp menangani TikTok & Instagram; Pinterest diambil lewat metadata halaman.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

export const YTDLP = process.env.YTDLP_PATH || 'C:/Users/USER/tools/yt-dlp.exe';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
// Cookie Instagram (opsional, opt-in). Post foto IG cuma bisa diambil kalau ada sesi
// login. File ini format Netscape cookies.txt — user yang export sendiri dari browser,
// bot nggak pernah minta password. Dibaca tiap panggilan, jadi nggak perlu restart.
export const IG_COOKIES = process.env.IG_COOKIES
  || path.join(process.cwd(), 'cookies', 'instagram.txt');

function cookieArgs(url) {
  if (detectPlatform(url) !== 'instagram') return [];
  return fs.existsSync(IG_COOKIES) ? ['--cookies', IG_COOKIES] : [];
}

const MAX_ITEMS = 10;          // carousel IG bisa banyak; batasi biar nggak spam
const MAX_FILE_BYTES = 60 * 1024 * 1024; // batas aman kirim WhatsApp
const TIMEOUT_MS = 150_000;

export function detectPlatform(url) {
  let host;
  try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { return null; }
  if (/(^|\.)tiktok\.com$/.test(host) || host === 'vt.tiktok.com' || host === 'vm.tiktok.com') return 'tiktok';
  if (/(^|\.)instagram\.com$/.test(host) || host === 'instagr.am' || host === 'ig.me') return 'instagram';
  if (/(^|\.)pinterest\.[a-z.]+$/.test(host) || host === 'pin.it') return 'pinterest';
  return 'lain';
}

// Tolak URL aneh: harus http(s) dan bukan alamat lokal/jaringan internal.
export function isSafeUrl(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (!/^https?:$/.test(u.protocol)) return false;
  const h = u.hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.local')) return false;
  if (/^127\.|^10\.|^192\.168\.|^169\.254\.|^0\./.test(h)) return false;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return false;
  if (h === '::1' || h === '[::1]') return false;
  return true;
}

function run(cmd, args, timeoutMs = TIMEOUT_MS) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let out = '', err = '';
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, timeoutMs);
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out, err: err + e.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

const VIDEO_EXT = new Set(['.mp4', '.mkv', '.webm', '.mov', '.m4v']);
const AUDIO_EXT = new Set(['.m4a', '.mp3', '.opus', '.ogg', '.aac', '.wav']);
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.heic']);

function classify(file) {
  const ext = path.extname(file).toLowerCase();
  const type = VIDEO_EXT.has(ext) ? 'video' : AUDIO_EXT.has(ext) ? 'audio' : IMAGE_EXT.has(ext) ? 'image' : 'file';
  return { path: file, ext, type, size: fs.statSync(file).size };
}

function tmpDir() {
  const dir = path.join(os.tmpdir(), `dl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const SKIP_EXT = new Set(['.part', '.ytdl', '.json', '.txt', '.description', '.vtt', '.srt']);

async function listFiles(dir) {
  const out = [];
  const walk = async (d) => {
    for (const ent of await fsp.readdir(d, { withFileTypes: true })) {
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) await walk(full);
      else if (!SKIP_EXT.has(path.extname(ent.name).toLowerCase()) && !ent.name.startsWith('.')) out.push(full);
    }
  };
  await walk(dir);
  return out.sort();
}

// Terjemahkan error yt-dlp jadi kalimat yang berguna buat user.
export function friendlyYtDlpError(err, code, url = '') {
  const e = String(err || '');
  if (/no video formats|no video in this post/i.test(e)) {
    if (detectPlatform(url) === 'instagram' && !fs.existsSync(IG_COOKIES)) {
      return 'post IG ini isinya foto. buat bisa ambil foto IG, taruh cookies.txt di cookies/instagram.txt '
        + '(export sendiri dari browser pakai extension "Get cookies.txt LOCALLY") — bot nggak minta password';
    }
    return 'post ini isinya foto doang dan belum bisa diambil tanpa login. kirim link video/reel aja';
  }
  if (/empty media response|login required|checkpoint|rate.?limit|429/i.test(e)) {
    return 'post-nya butuh login atau lagi dibatasi Instagram/TikTok (privat / rate limit)';
  }
  if (/private|not available|404|does not exist/i.test(e)) {
    return 'post-nya privat atau sudah dihapus';
  }
  if (/unsupported url/i.test(e)) return 'link ini belum didukung (cuma TikTok, IG, Pinterest)';
  const line = e.split('\n').map((x) => x.trim()).filter((x) => x.startsWith('ERROR')).pop();
  return `gagal ambil media${line ? `: ${line.replace(/^ERROR:\s*/, '').slice(0, 180)}` : ` (exit ${code})`}`;
}

// TikTok & Instagram: satu panggilan yt-dlp, lalu baca file hasilnya.
async function downloadViaYtDlp(url) {
  const dir = tmpDir();
  const args = [
    '--no-warnings', '--no-progress', '--no-call-home',
    '--restrict-filenames', '--no-mtime',
    '--playlist-items', `1-${MAX_ITEMS}`,
    '--retries', '3', '--socket-timeout', '20',
    '-f', 'bv*+ba/b',
    '--merge-output-format', 'mp4',
    ...cookieArgs(url),
    '-o', path.join(dir, '%(autonumber)02d.%(ext)s'),
    url,
  ];
  const { code, err } = await run(YTDLP, args);
  const files = (await listFiles(dir)).map(classify).filter((f) => f.size > 1024);
  if (!files.length) {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    throw new Error(friendlyYtDlpError(err, code, url));
  }
  return { dir, files: files.slice(0, MAX_ITEMS) };
}

// Instagram foto / carousel: yt-dlp nggak bisa (image-only), gallery-dl bisa —
// tapi hanya dengan cookie login. Dipakai sebagai fallback, bukan jalur utama.
export const GDL_PY = process.env.GDL_PY || 'C:/Users/USER/tools/gdl-venv/Scripts/python.exe';

async function downloadViaGalleryDl(url) {
  if (!fs.existsSync(GDL_PY)) throw new Error('fallback foto IG belum terpasang (gallery-dl nggak ada)');
  const dir = tmpDir();
  const args = [
    '-m', 'gallery_dl', '-d', dir,
    '--range', `1-${MAX_ITEMS}`,
    '-o', 'filename={num:02d}.{extension}',
    '-o', 'directory=[]',
  ];
  if (fs.existsSync(IG_COOKIES)) args.push('--cookies', IG_COOKIES);
  args.push(url);

  const { code, err } = await run(GDL_PY, args, 120_000);
  const files = (await listFiles(dir)).map(classify).filter((f) => f.size > 1024);
  if (!files.length) {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    if (/401|Unauthorized|login/i.test(err)) {
      throw new Error('post IG ini isinya foto dan butuh login. taruh cookies.txt di cookies/instagram.txt '
        + '(export sendiri dari browser pakai extension "Get cookies.txt LOCALLY") — bot nggak minta password');
    }
    throw new Error(`gagal ambil foto IG${code ? ` (exit ${code})` : ''}`);
  }
  return { dir, files: files.slice(0, MAX_ITEMS) };
}

// Pinterest: halaman pin menyimpan url asli di og:video / og:image / JSON.
async function downloadPinterest(url) {
  const res = await fetch(url, { redirect: 'follow', headers: { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9' } });
  if (!res.ok) throw new Error(`Pinterest menolak (HTTP ${res.status})`);
  const html = await res.text();

  const unescape = (s) => s.replace(/\\u002F/gi, '/').replace(/\\\//g, '/').replace(/&amp;/g, '&');
  const grab = (re) => { const m = html.match(re); return m ? unescape(m[1]) : null; };

  let mediaUrl = grab(/<meta[^>]+property=["']og:video["'][^>]+content=["']([^"']+)["']/i)
    || grab(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:video["']/i);
  let kind = 'video';

  if (!mediaUrl) {
    mediaUrl = grab(/"url":"(https:\/\/v1\.pinimg\.com\/[^"]+\.mp4[^"]*)"/i);
  }
  if (!mediaUrl) {
    mediaUrl = grab(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)
      || grab(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
    kind = 'image';
  }
  if (!mediaUrl) throw new Error('media Pinterest tidak ketemu di halaman');

  // naikkan resolusi gambar: /236x/ dan /474x/ -> /originals/
  if (kind === 'image') mediaUrl = mediaUrl.replace(/\/(236x|474x|564x|736x)\//, '/originals/');

  const dir = tmpDir();
  const ext = (mediaUrl.match(/\.(mp4|jpg|jpeg|png|webp)(\?|$)/i)?.[1] || (kind === 'video' ? 'mp4' : 'jpg')).toLowerCase();
  const file = path.join(dir, `01.${ext}`);
  const r2 = await fetch(mediaUrl, { headers: { 'user-agent': UA, referer: 'https://www.pinterest.com/' } });
  if (!r2.ok) throw new Error(`gagal ambil media Pinterest (HTTP ${r2.status})`);
  const buf = Buffer.from(await r2.arrayBuffer());
  if (!buf.length) throw new Error('media Pinterest kosong');
  await fsp.writeFile(file, buf);
  return { dir, files: [classify(file)] };
}

// Titik masuk: kembalikan daftar file siap kirim.
export async function downloadMedia(url) {
  if (!isSafeUrl(url)) throw new Error('link tidak valid');
  const platform = detectPlatform(url);
  if (platform === 'pinterest') return { platform, ...(await downloadPinterest(url)) };
  if (platform === 'instagram') {
    try {
      return { platform, ...(await downloadViaYtDlp(url)) };
    } catch (e) {
      if (!/isinya foto|no video/i.test(e.message)) throw e;
      // yt-dlp cuma kenal video; foto/carousel IG diambil gallery-dl (butuh cookie)
      return { platform, ...(await downloadViaGalleryDl(url)) };
    }
  }
  if (platform === 'tiktok' || platform === 'lain') {
    return { platform, ...(await downloadViaYtDlp(url)) };
  }
  throw new Error('platform belum didukung');
}

export async function cleanup(dir) {
  if (dir) await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
}

export function tooBig(file) {
  return file.size > MAX_FILE_BYTES;
}

export const LIMITS = { MAX_ITEMS, MAX_FILE_BYTES };

// Jalur kirim lengkap: download lalu kirim ke chat. Dipakai bot dan skrip tes.
export async function sendDownloadedMedia(sock, jid, url, { onStatus } = {}) {
  if (!isSafeUrl(url)) throw new Error('link tidak valid');
  const platform = detectPlatform(url);
  if (onStatus) await onStatus(`⏳ ambil media ${platform}...`);

  const { dir, files } = await downloadMedia(url);
  let sent = 0;
  try {
    for (const f of files) {
      if (f.size > MAX_FILE_BYTES) {
        if (onStatus) await onStatus(`⚠️ ${path.basename(f.path)} ${(f.size / 1048576).toFixed(1)}MB — kelewat besar buat WhatsApp, dilewati`);
        continue;
      }
      const buf = await fsp.readFile(f.path);
      const cap = sent === 0 ? `📥 ${platform} · ${(f.size / 1048576).toFixed(1)}MB` : undefined;
      if (f.type === 'video') await sock.sendMessage(jid, { video: buf, caption: cap, mimetype: 'video/mp4' });
      else if (f.type === 'image') await sock.sendMessage(jid, { image: buf, caption: cap });
      else if (f.type === 'audio') await sock.sendMessage(jid, { audio: buf, mimetype: 'audio/mp4' });
      else await sock.sendMessage(jid, { document: buf, fileName: path.basename(f.path), mimetype: 'application/octet-stream' });
      sent++;
    }
  } finally {
    await cleanup(dir);
  }
  return { platform, sent, total: files.length };
}
