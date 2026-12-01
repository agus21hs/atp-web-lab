// Uji offline: deteksi platform, guard URL, dan terjemahan error yt-dlp.
import { detectPlatform, isSafeUrl, friendlyYtDlpError, LIMITS, IG_COOKIES, GDL_PY } from './lib/downloader.js';
import fs from 'node:fs';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`✓ ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail++; console.log(`✗ ${name}${extra ? ' — ' + extra : ''}`); }
};

ok('tiktok terdeteksi', detectPlatform('https://www.tiktok.com/@a/video/1') === 'tiktok');
ok('tiktok short terdeteksi', detectPlatform('https://vt.tiktok.com/ZS123/') === 'tiktok');
ok('instagram reel terdeteksi', detectPlatform('https://www.instagram.com/reel/ABC/') === 'instagram');
ok('ig.me terdeteksi', detectPlatform('https://ig.me/m/x') === 'instagram');
ok('pinterest terdeteksi', detectPlatform('https://www.pinterest.com/pin/121175046212652238/') === 'pinterest');
ok('pin.it terdeteksi', detectPlatform('https://pin.it/abc') === 'pinterest');
ok('domain lain = lain', detectPlatform('https://example.com/v/1') === 'lain');
ok('bukan url = null', detectPlatform('halo') === null);

ok('tolak localhost', isSafeUrl('http://localhost:3000/x') === false);
ok('tolak 127.0.0.1', isSafeUrl('http://127.0.0.1/x') === false);
ok('tolak IP privat 192.168', isSafeUrl('http://192.168.1.5/x') === false);
ok('tolak IP privat 10.', isSafeUrl('http://10.1.2.3/x') === false);
ok('tolak IP privat 172.16', isSafeUrl('http://172.16.0.9/x') === false);
ok('tolak file://', isSafeUrl('file:///C:/Windows/win.ini') === false);
ok('terima https publik', isSafeUrl('https://www.tiktok.com/@a/video/1') === true);

const e1 = friendlyYtDlpError('ERROR: [Instagram] X: There is no video in this post', 1, 'https://www.instagram.com/p/X/');
ok('error foto IG tanpa cookie -> jelaskan cookies.txt', /cookies\.txt/.test(e1) && /password/.test(e1), e1);
const e1b = friendlyYtDlpError('ERROR: [TikTok] X: There is no video in this post', 1, 'https://www.tiktok.com/@a/video/1');
ok('error foto TikTok -> saran kirim video', /kirim link video/.test(e1b), e1b);
const e2 = friendlyYtDlpError('ERROR: [Instagram] X: Instagram sent an empty media response.', 1);
ok('error login diterjemahkan', /butuh login/.test(e2), e2);
const e3 = friendlyYtDlpError('ERROR: [TikTok] X: Video not available', 1);
ok('error privat diterjemahkan', /privat|dihapus/.test(e3), e3);
ok('batas item 10', LIMITS.MAX_ITEMS === 10);
ok('batas file 60MB', LIMITS.MAX_FILE_BYTES === 60 * 1024 * 1024);

ok('path cookie default di project', IG_COOKIES.replace(/\\/g, '/').endsWith('cookies/instagram.txt'), IG_COOKIES);
ok('cookie belum ada = mode tanpa login', !fs.existsSync(IG_COOKIES));
ok('fallback foto IG (gallery-dl) terpasang', fs.existsSync(GDL_PY), GDL_PY);

console.log(`\nhasil: ${pass} lulus, ${fail} gagal`);
process.exit(fail ? 1 : 0);
