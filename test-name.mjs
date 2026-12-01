// Tes nama stiker (EXIF): layout byte, tempel ke webp diam & animasi, tidak merusak file.
import fsp from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { proto, prepareWAMessageMedia } from '@whiskeysockets/baileys';
import { createAudioSticker } from './lib/audio-sticker.js';
import { buildStickerExif, readStickerExif, setWebpExif, listChunks, getChunk, cleanName, parseNameCommand, cleanEmojis, webpSize, hasStickerMeta, resolveStickerMeta } from './lib/sticker-exif.js';

const exec = promisify(execFile);
const SA = createAudioSticker({
  proto, prepareWAMessageMedia,
  downloadMediaMessage: async () => Buffer.alloc(0),
  logger: { level: 'silent', child: () => ({ level: 'silent' }), trace() {}, debug() {}, info() {}, warn() {}, error() {} },
  tmpDir: './tmp-sticker',
});

let pass = 0, fail = 0;
const ok = (n, c, e = '') => { c ? (pass++, console.log(`✓ ${n}${e ? ` — ${e}` : ''}`)) : (fail++, console.log(`✗ ${n}${e ? ` — ${e}` : ''}`)); };

// ---------- 1. layout EXIF = layout yang dipakai WhatsApp / wa-sticker-formatter ----------
const exif = buildStickerExif({ pack: 'My Pack', author: 'Jonas', id: 'abc123' });
const known = '49492a00080000000100415707006700000016000000';
ok('header TIFF + tag "WA" persis', exif.subarray(0, 22).toString('hex') === known, exif.subarray(0, 22).toString('hex'));
const parsed = JSON.parse(exif.subarray(22).toString('utf8'));
ok('json pack name', parsed['sticker-pack-name'] === 'My Pack');
ok('json publisher', parsed['sticker-pack-publisher'] === 'Jonas');
ok('json pack id dipertahankan', parsed['sticker-pack-id'] === 'abc123');
ok('json ada emojis array', Array.isArray(parsed.emojis));
ok('panjang json ditulis di count', exif.readUInt32LE(14) === exif.length - 22, `${exif.readUInt32LE(14)}`);
ok('offset data = 22', exif.readUInt32LE(18) === 22);

// ---------- 2. cleanName ----------
ok('nama di-trim', cleanName('  Kucing  Lucu  ') === 'Kucing Lucu');
ok('karakter kontrol dibuang', cleanName('a\u0000b\u001fc') === 'a b c');
ok('kepanjangan dipotong 64', cleanName('x'.repeat(100)).length === 64);
ok('nama kosong ditolak', (() => { try { buildStickerExif({ pack: '   ' }); return false; } catch { return true; } })());

// ---------- 2b. parser perintah nama ----------
ok('.s nama X -> set pack', parseNameCommand(['.s', 'nama', 'Kucing', 'Lucu'])?.action === 'pack'
  && parseNameCommand(['.s', 'nama', 'Kucing', 'Lucu'])?.value === 'Kucing Lucu');
ok('.s pack X -> set pack', parseNameCommand(['.s', 'pack', 'MyLife'])?.action === 'pack');
ok('.s nama (tanpa arg) -> show', parseNameCommand(['.s', 'nama'])?.action === 'show');
ok('.s author X -> set author', parseNameCommand(['.s', 'author', 'Jonas'])?.action === 'author'
  && parseNameCommand(['.s', 'author', 'Jonas'])?.value === 'Jonas');
ok('.s author (tanpa arg) -> show author', parseNameCommand(['.s', 'author'])?.action === 'authorShow');
ok('.s reset -> reset', parseNameCommand(['.s', 'reset'])?.action === 'reset');
ok('.s crop bukan perintah nama', parseNameCommand(['.s', 'crop']) === null);
ok('.s doang bukan perintah nama', parseNameCommand(['.s']) === null);
ok('nama panjang dipotong di parser', parseNameCommand(['.s', 'nama', 'y'.repeat(90)])?.value.length === 64);

// ---------- 2c. emoji stiker ----------
ok('emoji tunggal kebaca', cleanEmojis('😹').join('') === '😹');
ok('emoji dari kalimat diambil', cleanEmojis('kucing lucu 😹 imut 😻').join('') === '😹😻');
ok('emoji dobel dibuang', cleanEmojis('😹 😹 😻').length === 2);
ok('maksimal 3 emoji', cleanEmojis('😹😻😼😽😾').length === 3);
ok('teks tanpa emoji -> kosong', cleanEmojis('kucing lucu').length === 0);
ok('emoji keluarga (ZWJ) utuh', cleanEmojis('👨‍👩‍👧').join('') === '👨‍👩‍👧');
ok('.s emoji 😹 -> set emoji', parseNameCommand(['.s', 'emoji', '😹'])?.action === 'emoji'
  && parseNameCommand(['.s', 'emoji', '😹'])?.value.join('') === '😹');
ok('.s emoji tanpa emoji -> value kosong', parseNameCommand(['.s', 'emoji', 'abc'])?.value.length === 0);
const exifEmoji = buildStickerExif({ pack: 'Pack Emoji', emojis: ['😹', '😻'] });
ok('emojis masuk ke json EXIF', JSON.stringify(JSON.parse(exifEmoji.subarray(22).toString('utf8')).emojis) === '["😹","😻"]');
ok('json emoji tetap ditulis benar (UTF-8)', exifEmoji.readUInt32LE(14) === exifEmoji.length - 22);

// ---------- 3. tempel ke webp diam ----------
const png = await sharp({ create: { width: 300, height: 200, channels: 4, background: { r: 200, g: 40, b: 90, alpha: 1 } } })
  .png().toBuffer();
const staticWebp = await sharp(png).resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).webp({ quality: 80 }).toBuffer();
ok('webp diam awalnya tanpa EXIF', getChunk(staticWebp, 'EXIF') === null);

const named = setWebpExif(staticWebp, exif);
const chunks = listChunks(named);
ok('chunk EXIF ditambahkan', chunks.filter((c) => c.fourcc === 'EXIF').length === 1);
const dataIdx = chunks.findIndex((c) => ['VP8 ', 'VP8L', 'ANIM'].includes(c.fourcc));
ok('EXIF sebelum data gambar', chunks.findIndex((c) => c.fourcc === 'EXIF') < dataIdx,
  chunks.map((c) => c.fourcc).join(','));
ok('ukuran RIFF benar', named.readUInt32LE(4) === named.length - 8, `${named.readUInt32LE(4)} vs ${named.length - 8}`);
ok('nama terbaca balik', readStickerExif(named)?.['sticker-pack-name'] === 'My Pack');
const meta = await sharp(named).metadata();
ok('sharp masih bisa baca webp-nya', meta.format === 'webp' && meta.width === 512 && meta.height === 512, `${meta.format} ${meta.width}x${meta.height}`);
// file "simple format" (tanpa VP8X) harus dapat header VP8X dulu, kalau nggak
// hasilnya bukan webp valid dan WhatsApp nggak nampilin stikernya sama sekali
ok('webp simple format dapat header VP8X', chunks[0].fourcc === 'VP8X', chunks.map((c) => c.fourcc).join(','));
ok('flag EXIF dinyalakan di VP8X', (getChunk(named, 'VP8X')[0] & 0x08) === 0x08, `flag=0x${getChunk(named, 'VP8X')[0].toString(16)}`);
ok('ukuran kanvas ditulis di VP8X', (() => { const v = getChunk(named, 'VP8X'); return v.readUIntLE(4, 3) + 1 === 512 && v.readUIntLE(7, 3) + 1 === 512; })());
ok('ukuran cuma nambah sedikit', named.length - staticWebp.length <= exif.length + 8 + (exif.length % 2) + 18, `+${named.length - staticWebp.length}B`);

// ---------- 3b. semua varian webp harus tetap bisa di-decode decoder lain ----------
const alphaWebp = await sharp({ create: { width: 300, height: 300, channels: 4, background: { r: 200, g: 40, b: 90, alpha: 0.4 } } })
  .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).webp({ quality: 80 }).toBuffer();
const losslessWebp = await sharp({ create: { width: 200, height: 200, channels: 4, background: { r: 10, g: 200, b: 90, alpha: 0.5 } } })
  .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).webp({ lossless: true }).toBuffer();
const variants = { opaque: staticWebp, alpha: alphaWebp, lossless: losslessWebp };
const variantFiles = [];
for (const [name, buf] of Object.entries(variants)) {
  const out = setWebpExif(buf, exif);
  ok(`varian ${name}: diawali VP8X`, listChunks(out)[0].fourcc === 'VP8X', listChunks(out).map((c) => c.fourcc).join(','));
  ok(`varian ${name}: nama kebaca`, readStickerExif(out)?.['sticker-pack-name'] === 'My Pack');
  ok(`varian ${name}: ukuran kanvas 512x512`, JSON.stringify([webpSize(out).width, webpSize(out).height]) === '[512,512]');
  const p = `./tmp-sticker/variant-${name}.webp`;
  await fsp.mkdir('./tmp-sticker', { recursive: true }).catch(() => {});
  await fsp.writeFile(p, out);
  variantFiles.push(p);
}
ok('varian alpha: chunk ALPH masih ada', getChunk(setWebpExif(alphaWebp, exif), 'ALPH') !== null);

// decode pakai Pillow (decoder independen — sharp terlalu toleran, pernah lolos padahal file rusak)
try {
  const py = `
from PIL import Image
import glob
bad = []
for f in sorted(glob.glob('tmp-sticker/variant-*.webp')):
    try:
        im = Image.open(f); im.load()
        if im.size != (512, 512): bad.append(f + ' ukuran ' + str(im.size))
    except Exception as e:
        bad.append(f + ' ' + type(e).__name__ + ': ' + str(e))
print(';'.join(bad) if bad else 'semua ok')
`;
  await fsp.writeFile('./tmp-sticker/check_variants.py', py);
  const r = await exec('python', ['./tmp-sticker/check_variants.py']).catch((e) => ({ stdout: 'python error: ' + (e.stdout || e.message) }));
  ok('Pillow bisa decode semua varian bernama', r.stdout.trim() === 'semua ok', r.stdout.trim());
} catch (e) {
  ok('Pillow bisa decode semua varian bernama', false, e.message);
}

// ---------- 4. ganti nama = tetap satu chunk ----------
const renamed = setWebpExif(named, buildStickerExif({ pack: 'Pack Baru', author: 'Vio' }));
ok('nama lama diganti, bukan dobel', listChunks(renamed).filter((c) => c.fourcc === 'EXIF').length === 1);
ok('nama baru terbaca', readStickerExif(renamed)?.['sticker-pack-name'] === 'Pack Baru');
ok('ukuran tetap valid setelah ganti', renamed.readUInt32LE(4) === renamed.length - 8);

// ---------- 5. tempel ke webp animasi (hasil video) ----------
await fsp.mkdir('./tmp-sticker', { recursive: true }).catch(() => {});
const src = './tmp-sticker/test-name-src.mp4';
await exec('ffmpeg', [
  '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=15:duration=2',
  '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src,
]);
const anim = await SA.videoToStickerWebp(src);
const animNamed = setWebpExif(anim.buffer, buildStickerExif({ pack: 'Video Pack', author: 'Jonas' }));
const framesOf = async (buf) => {
  const p = `./tmp-sticker/frames-${Date.now()}-${Math.random().toString(16).slice(2)}.webp`;
  await fsp.writeFile(p, buf);
  try {
    const r = await exec('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0',
      '-show_entries', 'stream=nb_read_frames,codec_name', '-of', 'json', p]);
    return JSON.parse(r.stdout).streams?.[0] || {};
  } finally { await fsp.unlink(p).catch(() => {}); }
};
const before = await framesOf(anim.buffer);
const after = await framesOf(animNamed);
ok('animasi tetap webp_anim', after.codec_name === 'webp_anim', after.codec_name);
ok('jumlah frame tidak berubah', before.nb_read_frames === after.nb_read_frames, `${before.nb_read_frames} -> ${after.nb_read_frames}`);
ok('nama di webp animasi terbaca', readStickerExif(animNamed)?.['sticker-pack-name'] === 'Video Pack');
const animStreams = JSON.parse((await exec('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'json',
  await (async () => { const p = './tmp-sticker/anim-check.webp'; await fsp.writeFile(p, animNamed); return p; })()])).stdout).streams || [];
ok('tetap tanpa audio', animStreams.filter((s) => s.codec_type === 'audio').length === 0);
// Pillow juga harus bisa buka animasi bernama (WhatsApp pakai decoder serupa)
{
  const p = './tmp-sticker/anim-named.webp';
  await fsp.writeFile(p, animNamed);
  const py = `
from PIL import Image
im = Image.open('tmp-sticker/anim-named.webp'); im.load()
print(im.size, getattr(im, 'n_frames', 1))
`;
  await fsp.writeFile('./tmp-sticker/check_anim.py', py);
  const r = await exec('python', ['./tmp-sticker/check_anim.py']).catch((e) => ({ stdout: 'gagal: ' + (e.stdout || e.message) }));
  const out = r.stdout.trim();
  ok('Pillow buka animasi bernama (512x512, >1 frame)', /^\(512, 512\) [2-9]|^\(512, 512\) \d{2,}/.test(out), out);
  await fsp.unlink(p).catch(() => {});
}
ok('ukuran animasi + nama masih < 1MB', animNamed.length < 1024 * 1024, `${Math.round(animNamed.length / 1024)}KB`);

for (const f of variantFiles) await fsp.unlink(f).catch(() => {});
await fsp.unlink(src).catch(() => {});
await fsp.unlink(anim.path).catch(() => {});
await fsp.unlink('./tmp-sticker/anim-check.webp').catch(() => {});
// ---------- author doang (tanpa nama pack) harus tetap nempel ----------
ok('author doang dianggap metadata', hasStickerMeta({ author: 'xndr bot' }) === true);
ok('objek kosong nggak dianggap metadata', hasStickerMeta({}) === false && hasStickerMeta(null) === false);
ok('emoji doang dianggap metadata', hasStickerMeta({ emojis: ['😹'] }) === true);
const onlyAuthor = resolveStickerMeta({ author: 'xndr bot' });
ok('author doang: pack pakai default', onlyAuthor.pack === 'Stiker Vio', onlyAuthor.pack);
ok('author doang: author kebawa', onlyAuthor.author === 'xndr bot');
{
  const exif = buildStickerExif(onlyAuthor);
  const json = JSON.parse(exif.subarray(22).toString('utf-8'));
  ok('author doang: publisher ada di JSON EXIF', json['sticker-pack-publisher'] === 'xndr bot', JSON.stringify(json));
  ok('author doang: pack name tetap terisi', json['sticker-pack-name'] === 'Stiker Vio');
  const webp = await sharp({ create: { width: 512, height: 512, channels: 4, background: { r: 20, g: 180, b: 120, alpha: 1 } } }).webp().toBuffer();
  const named = setWebpExif(webp, exif);
  const back = readStickerExif(named);
  ok('author doang: kebaca balik dari webp', back?.['sticker-pack-publisher'] === 'xndr bot', JSON.stringify(back));
}

console.log(`\nhasil: ${pass} lulus, ${fail} gagal`);
if (fail) process.exit(1);
