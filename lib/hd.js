// lib/hd.js — perbaiki kualitas foto/video (.hd)
//
// Foto : Real-ESRGAN (model x4plus, GPU Vulkan) kalau ada → naik 2x + detail balik.
//        Kalau binary-nya nggak ada, jatuh ke ffmpeg (lanczos + unsharp).
// Video: ffmpeg — denoise, upscale lanczos ke 720p/1080p, unsharp, x264 crf 19.
//        (Real-ESRGAN per frame terlalu lambat buat video, jadi video nggak pakai AI.)
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';

const execFileAsync = promisify(execFile);

export const LIMITS = {
  maxInputBytes: 100 * 1024 * 1024, // 100MB
  maxVideoSeconds: 120,
  maxPhotoSide: 3000,               // batas sisi terpanjang hasil foto
  maxAiInputSide: 1200,             // input Real-ESRGAN dikecilkan dulu kalau lebih dari ini
  minStructureCorr: 0.9,            // di bawah ini hasil AI dianggap rusak (blok teracak) → fallback
};

// ---------------- rencana (fungsi murni, gampang dites) ----------------

// foto: di bawah 1600px dianggap belum HD → naik 2x; di atas itu cuma dipertegas
export function pickPhotoPlan(width, height) {
  const maxSide = Math.max(width || 0, height || 0);
  if (!maxSide) return { scale: 2, upscale: true };
  if (maxSide < 1600) return { scale: 2, upscale: true };
  return { scale: 1, upscale: false };
}

// video: 720p ke bawah → 720p, 720–1080 → 1080p, di atas itu biarkan resolusi asli
export function pickVideoPlan(height) {
  const h = Number(height) || 0;
  if (h && h < 720) return { targetHeight: 720, upscale: true };
  if (h && h < 1080) return { targetHeight: 1080, upscale: true };
  return { targetHeight: null, upscale: false };
}

// tinggi genap, maksimal 1080 buat target upscale
export function evenHeight(h) {
  return Math.max(2, Math.round(h / 2) * 2);
}

// ---------------- helper proses ----------------

export function createHd({
  ffmpeg = 'ffmpeg',
  ffprobe = 'ffprobe',
  esrganPath = process.env.ESRGAN_PATH || 'C:/Users/USER/tools/realesrgan/realesrgan-ncnn-vulkan.exe',
  tmpDir = './tmp-sticker',
  run = execFileAsync,
  log = () => {},
} = {}) {
  const tmp = (ext) => path.join(tmpDir, `hd-${Date.now()}-${Math.random().toString(16).slice(2)}.${ext}`);

  async function probe(file) {
    const { stdout } = await run(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { maxBuffer: 8 * 1024 * 1024 });
    const info = JSON.parse(stdout);
    const v = (info.streams || []).find((s) => s.codec_type === 'video');
    const a = (info.streams || []).find((s) => s.codec_type === 'audio');
    return {
      width: Number(v?.width) || 0,
      height: Number(v?.height) || 0,
      fps: Number(String(v?.avg_frame_rate || '0/1').split('/')[0]) / (Number(String(v?.avg_frame_rate || '0/1').split('/')[1]) || 1),
      hasAudio: !!a,
      duration: Number(info.format?.duration) || 0,
      size: Number(info.format?.size) || 0,
      isAnimatedWebp: String(v?.codec_name || '').includes('webp'),
    };
  }

  // korelasi struktur dua gambar pada ukuran sama — deteksi hasil AI yang blok-nya teracak
  async function structureCorr(aBuf, bBuf, side = 256) {
    const grab = async (b) => sharp(b).resize(side, side, { fit: 'fill' }).greyscale().raw().toBuffer();
    const [a, b] = await Promise.all([grab(aBuf), grab(bBuf)]);
    const n = a.length;
    let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
    for (let i = 0; i < n; i++) {
      sa += a[i]; sb += b[i]; saa += a[i] * a[i]; sbb += b[i] * b[i]; sab += a[i] * b[i];
    }
    const den = Math.sqrt((n * saa - sa * sa) * (n * sbb - sb * sb));
    return den ? (n * sab - sa * sb) / den : 0;
  }

  async function esrganAvailable() {
    try {
      await fsp.access(esrganPath);
      return true;
    } catch {
      return false;
    }
  }

  // foto: Real-ESRGAN kalau ada → sharp buat ukuran akhir. Gagal/missing → sharp (lanczos + sharpen).
  async function enhancePhoto(input, { scale } = {}) {
    const t0 = Date.now();
    await fsp.mkdir(tmpDir, { recursive: true });

    // normalisasi: benerin orientasi EXIF + decode format aneh (webp/heic) sekali di awal
    const norm = await sharp(input, { failOn: 'none' }).rotate().toBuffer({ resolveWithObject: true });
    const w0 = norm.info.width, h0 = norm.info.height;
    if (!w0 || !h0) throw new Error('foto nggak kebaca');
    const plan = pickPhotoPlan(w0, h0);
    const useScale = scale || plan.scale;

    // ukuran akhir: naik 2x kalau kecil (dibatasi maxPhotoSide); foto yang sudah besar
    // dibiarkan seukuran aslinya — jangan pernah dikecilin, itu malah nurunin kualitas
    let tw = Math.round(w0 * useScale), th = Math.round(h0 * useScale);
    if (useScale > 1) {
      const over = Math.max(tw, th) / LIMITS.maxPhotoSide;
      if (over > 1) { tw = Math.round(tw / over); th = Math.round(th / over); }
    }

    let method = 'sharp';
    let aiBuf = null;
    const files = [];

    // AI cuma dipakai kalau memang perlu diperbesar. Foto yang sudah >=1600px nggak
    // dilewatkan AI: input-nya bakal dikecilin dulu, jadi detail asli malah hilang.
    if (plan.upscale && await esrganAvailable()) {
      const aiIn = tmp('png');
      const aiOut = tmp('png');
      files.push(aiIn, aiOut);
      try {
        // input AI dibatasi: 4x dari 4000px = 16000px, kebanyakan buat GPU 4GB
        const longest = Math.max(w0, h0);
        const pre = longest > LIMITS.maxAiInputSide
          ? await sharp(norm.data).resize({ width: LIMITS.maxAiInputSide, height: LIMITS.maxAiInputSide, fit: 'inside', kernel: 'lanczos3' }).png().toBuffer()
          : await sharp(norm.data).png().toBuffer();
        await fsp.writeFile(aiIn, pre);

        // PENTING: selalu -s 4. Jalur -s 2 di realesrgan-ncnn-vulkan bikin blok warna
        // teracak di driver NVIDIA ini; pengecilan ke ukuran akhir kita kerjakan sendiri.
        await run(esrganPath, ['-i', aiIn, '-o', aiOut, '-n', 'realesrgan-x4plus', '-s', '4', '-f', 'png'], { timeout: 300000 });
        const raw = await fsp.readFile(aiOut);

        // jaring pengaman: kalau hasil AI nggak nyambung sama aslinya (blok teracak), buang
        const corr = await structureCorr(norm.data, raw);
        if (corr >= LIMITS.minStructureCorr) {
          aiBuf = await sharp(raw).resize(tw, th, { kernel: 'lanczos3' }).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
          method = 'realesrgan-x4plus';
        } else {
          log(`[!] hasil realesrgan rusak (corr ${corr.toFixed(3)}), pakai sharp`);
        }
      } catch (e) {
        log(`[!] realesrgan gagal (${String(e.message).split('\n')[0]}), pakai sharp`);
      }
    }

    if (!aiBuf) {
      aiBuf = await sharp(norm.data)
        .resize(tw, th, { kernel: 'lanczos3' })
        .sharpen({ sigma: 1.1, m1: 1.0, m2: 1.6 })
        .jpeg({ quality: 92, mozjpeg: true })
        .toBuffer();
    }

    for (const f of files) await fsp.unlink(f).catch(() => {});
    return {
      buffer: aiBuf,
      ext: 'jpg',
      width: tw,
      height: th,
      method,
      ms: Date.now() - t0,
      upscaled: tw > w0,
      original: { width: w0, height: h0 },
    };
  }

  // video: denoise + upscale + sharpen + encode ulang
  async function enhanceVideo(input, { targetHeight } = {}) {
    const t0 = Date.now();
    await fsp.mkdir(tmpDir, { recursive: true });
    const info = await probe(input);
    if (!info.height) throw new Error('video nggak kebaca');
    if (info.duration > LIMITS.maxVideoSeconds + 0.5) {
      throw new Error(`video kepanjangan (${Math.round(info.duration)}s, maks ${LIMITS.maxVideoSeconds}s)`);
    }
    const plan = pickVideoPlan(info.height);
    const h = targetHeight ? evenHeight(targetHeight) : (plan.targetHeight ? evenHeight(plan.targetHeight) : null);

    const vf = [
      'hqdn3d=1.5:1.5:6:6',
      h ? `scale=-2:${h}:flags=lanczos` : null,
      'unsharp=5:5:0.7:3:3:0.3',
      'format=yuv420p',
    ].filter(Boolean).join(',');

    const out = tmp('mp4');
    const args = ['-y', '-v', 'error', '-i', input, '-vf', vf,
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '19', '-profile:v', 'high',
      '-c:a', info.hasAudio ? 'aac' : 'copy', ...(info.hasAudio ? ['-b:a', '192k'] : []),
      '-movflags', '+faststart', out];
    await run(ffmpeg, args, { timeout: 600000 });
    const buf = await fsp.readFile(out);
    const outInfo = await probe(out).catch(() => ({ width: 0, height: 0 }));
    await fsp.unlink(out).catch(() => {});
    return {
      buffer: buf,
      ext: 'mp4',
      width: outInfo.width,
      height: outInfo.height,
      duration: info.duration,
      hasAudio: info.hasAudio,
      upscaled: outInfo.height > info.height,
      ms: Date.now() - t0,
      original: { width: info.width, height: info.height },
    };
  }

  return { probe, enhancePhoto, enhanceVideo, esrganAvailable };
}
