// Tes fitur .s untuk video: stiker gerak, tanpa audio.
// Bikin video uji (ada audionya) pakai ffmpeg, konversi, lalu cek hasilnya.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { buildMediaTarget, mediaSizeHint } from './lib/media-target.js';
import { proto, prepareWAMessageMedia } from '@whiskeysockets/baileys';
import { createAudioSticker } from './lib/audio-sticker.js';

const exec = promisify(execFile);
const SA = createAudioSticker({
  proto,
  prepareWAMessageMedia,
  downloadMediaMessage: async () => Buffer.alloc(0),
  logger: { level: 'silent', child: () => ({ level: 'silent' }), trace() {}, debug() {}, info() {}, warn() {}, error() {} },
  tmpDir: './tmp-sticker',
});
const TMP = './tmp-sticker';
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`✓ ${name}${extra ? ` — ${extra}` : ''}`); }
  else { fail++; console.log(`✗ ${name}${extra ? ` — ${extra}` : ''}`); }
};

// ---------- buildMediaTarget ----------
const imgMsg = { key: { remoteJid: 'a@s.whatsapp.net' }, message: { imageMessage: { fileLength: 1234 } } };
const vidMsg = { key: { remoteJid: 'a@s.whatsapp.net' }, message: { videoMessage: { fileLength: 5_000_000, caption: '.s' } } };
const replyVid = {
  key: { remoteJid: 'a@s.whatsapp.net' },
  message: {
    extendedTextMessage: {
      text: '.s',
      contextInfo: { stanzaId: 'ABC', participant: 'b@s.whatsapp.net', quotedMessage: { videoMessage: { fileLength: 900 } } },
    },
  },
};
const replyImg = {
  key: { remoteJid: 'a@s.whatsapp.net' },
  message: {
    extendedTextMessage: {
      text: '.s',
      contextInfo: { stanzaId: 'DEF', quotedMessage: { imageMessage: { fileLength: 100 } } },
    },
  },
};

ok('foto langsung terdeteksi', buildMediaTarget(imgMsg)?.type === 'image');
ok('video dengan caption .s terdeteksi', buildMediaTarget(vidMsg)?.type === 'video');
ok('reply video terdeteksi', buildMediaTarget(replyVid)?.type === 'video');
ok('reply foto terdeteksi', buildMediaTarget(replyImg)?.type === 'image');
ok('target reply pakai stanzaId', buildMediaTarget(replyVid)?.target.key.id === 'ABC');
ok('teks biasa bukan media', buildMediaTarget({ key: {}, message: { conversation: '.s' } }) === null);
ok('hint ukuran video', mediaSizeHint(buildMediaTarget(vidMsg).target) === 5_000_000);
ok('hint ukuran kosong = 0', mediaSizeHint({ message: {} }) === 0);

// ---------- konversi video -> webp tanpa audio ----------
await fsp.mkdir(TMP, { recursive: true }).catch(() => {});
const src = `${TMP}/test-src.mp4`;
await exec('ffmpeg', [
  '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=15:duration=2',
  '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src,
]);
const srcStat = await fsp.stat(src);
ok('video uji punya audio', srcStat.size > 0, `${Math.round(srcStat.size / 1024)} KB`);

const probeSrc = await SA.ffprobeJson(src);
const srcAudio = (probeSrc.streams || []).filter((s) => s.codec_type === 'audio').length;
ok('ffprobe: video uji ada 1 stream audio', srcAudio === 1);

const out = await SA.videoToStickerWebp(src);
// animated webp: ffprobe biasa nggak kasih nb_frames/duration -> hitung frame manual
const { stdout: framesJson } = await exec('ffprobe', [
  '-v', 'error', '-count_frames', '-select_streams', 'v:0',
  '-show_entries', 'stream=nb_read_frames,width,height,codec_name',
  '-of', 'json', out.path,
]);
const frameInfo = JSON.parse(framesJson).streams?.[0] || {};
const probe = await SA.ffprobeJson(out.path);
const streams = probe.streams || [];
const audioStreams = streams.filter((s) => s.codec_type === 'audio').length;
const videoStream = streams.find((s) => s.codec_type === 'video');

ok('hasil webp terbentuk', out.buffer.length > 1000, `${Math.round(out.buffer.length / 1024)} KB`);
ok('hasil <= 900KB (batas stiker WA)', out.buffer.length <= 900 * 1024);
ok('hasil TANPA stream audio', audioStreams === 0, `${audioStreams} audio stream`);
ok('hasil pakai codec webp', /webp/i.test(videoStream?.codec_name || ''), videoStream?.codec_name);
ok('animasi (lebih dari 1 frame)', Number(frameInfo.nb_read_frames || 0) > 1, `${frameInfo.nb_read_frames} frame`);
ok('ukuran kanvas 512x512', videoStream?.width === 512 && videoStream?.height === 512,
  `${videoStream?.width}x${videoStream?.height}`);
ok('frame <= 6 detik @10-15fps (maks 90)', Number(frameInfo.nb_read_frames || 0) <= 90, `${frameInfo.nb_read_frames} frame`);
ok('header file RIFF/WEBP', out.buffer.subarray(0, 4).toString() === 'RIFF' && out.buffer.subarray(8, 12).toString() === 'WEBP');

await fsp.unlink(src).catch(() => {});
await fsp.unlink(out.path).catch(() => {});
console.log(`\nhasil: ${pass} lulus, ${fail} gagal`);
if (fail) process.exit(1);
