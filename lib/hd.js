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

const execFileAsync = promisify(execFile);

export const LIMITS = {
  maxInputBytes: 100 * 1024 * 1024, // 100MB
  maxVideoSeconds: 120,
  maxPhotoSide: 3000,               // batas sisi terpanjang hasil foto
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

  async function esrganAvailable() {
    try {
      await fsp.access(esrganPath);
      return true;
    } catch {
      return false;
    }
  }

  // foto: Real-ESRGAN kalau bisa, kalau gagal/missing → ffmpeg
  async function enhancePhoto(input, { scale } = {}) {
    const t0 = Date.now();
    await fsp.mkdir(tmpDir, { recursive: true });
    const info = await probe(input);
    const plan = pickPhotoPlan(info.width, info.height);
    const useScale = scale || plan.scale;

    let method = 'ffmpeg';
    let out = tmp('png');
    let outBuf = null;

    if (await esrganAvailable()) {
      const raw = tmp('png');
      try {
        await run(esrganPath, ['-i', input, '-o', raw, '-n', 'realesrgan-x4plus', '-s', String(useScale), '-f', 'png'], { timeout: 240000 });
        outBuf = await fsp.readFile(raw);
        method = `realesrgan-x${useScale}`;
        out = raw;
      } catch (e) {
        log(`[!] realesrgan gagal (${e.message.split('\n')[0]}), pakai ffmpeg`);
        await fsp.unlink(raw).catch(() => {});
      }
    }

    // jaga ukuran akhir biar nggak kebesaran (WA ngecilin kalau kirim sebagai foto)
    const finalPath = tmp('jpg');
    const filters = method === 'ffmpeg'
      ? [
        `scale=${useScale > 1 ? `iw*${useScale}:ih*${useScale}:flags=lanczos` : 'iw:ih'}`,
        'hqdn3d=1.2:1.2:5:5',
        'unsharp=5:5:0.9:3:3:0.35',
      ].join(',')
      : 'null'; // hasil realesrgan sudah tajam, jangan di-sharpen dua kali
    const vf = [
      filters === 'null' ? null : filters,
      `scale='min(iw,${LIMITS.maxPhotoSide})':'min(ih,${LIMITS.maxPhotoSide})':flags=lanczos`,
    ].filter(Boolean).join(',');

    await run(ffmpeg, ['-y', '-v', 'error', '-i', outBuf ? out : input, '-vf', vf, '-q:v', '2', finalPath], { timeout: 120000 });
    const buf = await fsp.readFile(finalPath);
    const outInfo = await probe(finalPath).catch(() => ({ width: 0, height: 0 }));
    for (const f of [out, finalPath]) await fsp.unlink(f).catch(() => {});
    return {
      buffer: buf,
      ext: 'jpg',
      width: outInfo.width,
      height: outInfo.height,
      method,
      ms: Date.now() - t0,
      upscaled: outInfo.width > info.width,
      original: { width: info.width, height: info.height },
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
