// Tes .hd: rencana skala, foto (Real-ESRGAN + fallback ffmpeg), video (denoise/upscale/audio tetap).
import fsp from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { createHd, pickPhotoPlan, pickVideoPlan, evenHeight, LIMITS } from './lib/hd.js';

const exec = promisify(execFile);
const hd = createHd({ log: (m) => console.log(m) });
await fsp.mkdir('./tmp-sticker', { recursive: true });

let pass = 0, fail = 0;
const ok = (n, c, e = '') => { c ? (pass++, console.log(`✓ ${n}${e ? ` — ${e}` : ''}`)) : (fail++, console.log(`✗ ${n}${e ? ` — ${e}` : ''}`)); };

// ketajaman: variansi laplacian pada gambar grayscale
// dibandingkan pada ukuran yang sama: variansi laplacian bergantung resolusi,
// jadi gambar hasil diperkecil dulu ke ukuran asli sebelum diukur
async function sharpness(buf, w, h) {
  let img = sharp(buf);
  if (w && h) img = img.resize(w, h, { fit: 'fill' });
  const { data, info } = await img.greyscale().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  let sum = 0, sum2 = 0, n = 0;
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const v = 4 * data[i] - data[i - 1] - data[i + 1] - data[i - W] - data[i + W];
      sum += v; sum2 += v * v; n++;
    }
  }
  const mean = sum / n;
  return sum2 / n - mean * mean;
}

// ---------- 1. rencana skala ----------
ok('foto 800x600 -> naik 2x', pickPhotoPlan(800, 600).scale === 2 && pickPhotoPlan(800, 600).upscale);
ok('foto 2000x1500 -> nggak di-upscale', pickPhotoPlan(2000, 1500).scale === 1 && !pickPhotoPlan(2000, 1500).upscale);
ok('foto tanpa ukuran -> anggap kecil', pickPhotoPlan(0, 0).scale === 2);
ok('video 480p -> 720p', pickVideoPlan(480).targetHeight === 720);
ok('video 720p -> 1080p', pickVideoPlan(720).targetHeight === 1080);
ok('video 1080p -> biarkan', pickVideoPlan(1080).targetHeight === null);
ok('tinggi ganjil dibuletin genap', evenHeight(721) === 722 && evenHeight(1081) === 1082);

// ---------- 2. foto: Real-ESRGAN ----------
const srcPhoto = './tmp-sticker/hd-in.jpg';
await exec('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=400x300:duration=1',
  '-frames:v', '1', '-q:v', '6', '-vf', 'gblur=sigma=1.2', srcPhoto]);
const srcBuf = await fsp.readFile(srcPhoto);
const before = await sharpness(srcBuf);

const photo = await hd.enhancePhoto(srcPhoto);
ok('foto: metode realesrgan kepakai', String(photo.method).startsWith('realesrgan'), photo.method);
ok('foto: resolusi naik 2x', photo.width === 800 && photo.height === 600, `${photo.original.width}x${photo.original.height} -> ${photo.width}x${photo.height}`);
ok('foto: lebih tajam dari aslinya', (await sharpness(photo.buffer, 400, 300)) > before * 1.2,
  `${before.toFixed(1)} -> ${(await sharpness(photo.buffer, 400, 300)).toFixed(1)}`);
ok('foto: hasil jpeg valid', (await sharp(photo.buffer).metadata()).format === 'jpeg');
ok('foto: ukuran file wajar (<8MB)', photo.buffer.length < 8 * 1024 * 1024, `${Math.round(photo.buffer.length / 1024)}KB`);

// ---------- 3. foto: fallback ffmpeg kalau binary nggak ada ----------
const hdFallback = createHd({ esrganPath: './tools/nggak-ada.exe', log: () => {} });
const photoFb = await hdFallback.enhancePhoto(srcPhoto);
ok('foto fallback: metode ffmpeg', photoFb.method === 'ffmpeg');
ok('foto fallback: tetap 2x', photoFb.width === 800, `${photoFb.width}x${photoFb.height}`);
ok('foto fallback: tetap lebih tajam', (await sharpness(photoFb.buffer, 400, 300)) > before, `${before.toFixed(1)} -> ${(await sharpness(photoFb.buffer, 400, 300)).toFixed(1)}`);

// ---------- 4. foto besar nggak di-upscale (biar nggak jadi 8000px) ----------
const bigIn = './tmp-sticker/hd-big.jpg';
await exec('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1800x1200:duration=1', '-frames:v', '1', '-q:v', '4', bigIn]);
const big = await hdFallback.enhancePhoto(bigIn);
ok('foto 1800px: nggak diperbesar', big.width === 1800, `${big.width}x${big.height}`);
ok('foto 1800px: tetap dipertegas', (await sharpness(big.buffer)) > (await sharpness(await fsp.readFile(bigIn))));

// ---------- 5. video ----------
const srcVideo = './tmp-sticker/hd-in.mp4';
await exec('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=480x320:rate=25:duration=2',
  '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
  '-c:a', 'aac', '-shortest', srcVideo]);
const vid = await hd.enhanceVideo(srcVideo);
ok('video: naik ke 720p', vid.height === 720, `${vid.original.width}x${vid.original.height} -> ${vid.width}x${vid.height}`);
ok('video: audio tetap ada', vid.hasAudio);
const probeOut = './tmp-sticker/hd-out.mp4';
await fsp.writeFile(probeOut, vid.buffer);
const streams = JSON.parse((await exec('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'json', probeOut])).stdout).streams || [];
ok('video: file hasil punya video+audio', streams.filter((s) => s.codec_type === 'video').length === 1 && streams.filter((s) => s.codec_type === 'audio').length === 1);
ok('video: durasi tetap ~2 detik', Math.abs(vid.duration - 2) < 0.3, `${vid.duration.toFixed(2)}s`);
ok('video: ukuran wajar (<20MB)', vid.buffer.length < 20 * 1024 * 1024, `${Math.round(vid.buffer.length / 1024)}KB`);

// video 720p ke atas nggak diperbesar
const vidHd = await hd.enhanceVideo('./tmp-sticker/hd-720.mp4').catch(async () => {
  await exec('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=25:duration=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', './tmp-sticker/hd-720.mp4']);
  return hd.enhanceVideo('./tmp-sticker/hd-720.mp4');
});
ok('video 720p: dinaikkan ke 1080p', vidHd.height === 1080, `${vidHd.height}`);

// ---------- 6. batas durasi ----------
const old = LIMITS.maxVideoSeconds;
LIMITS.maxVideoSeconds = 1;
const tooLong = await hd.enhanceVideo(srcVideo).then(() => null).catch((e) => e.message);
LIMITS.maxVideoSeconds = old;
ok('video kepanjangan ditolak dengan pesan jelas', /kepanjangan/.test(tooLong || ''), tooLong || 'tidak error');

for (const f of [srcPhoto, bigIn, srcVideo, probeOut, './tmp-sticker/hd-720.mp4']) await fsp.unlink(f).catch(() => {});
console.log(`\nhasil: ${pass} lulus, ${fail} gagal`);
if (fail) process.exit(1);
