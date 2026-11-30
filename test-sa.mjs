// test-sa.mjs — verifikasi stiker audio tanpa kirim ke WhatsApp
import { proto } from '@whiskeysockets/baileys';
import { createAudioSticker } from './lib/audio-sticker.js';
import crypto from 'node:crypto';
import pbjs from 'protobufjs/minimal.js';
const { Reader } = pbjs;
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const SA = createAudioSticker({
  proto,
  prepareWAMessageMedia: async () => ({}),
  downloadMediaMessage: async () => Buffer.alloc(0),
  logger: console,
  tmpDir: './tmp-sticker',
});

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail++; console.log(`  ✗ ${name}${extra ? ' — ' + extra : ''}`); }
};

function walk(buf) {
  const r = Reader.create(buf);
  const out = [];
  while (r.pos < r.len) {
    const tag = r.uint32();
    const field = tag >>> 3, wire = tag & 7;
    const item = { field, wire };
    if (wire === 2) { item.len = r.uint32(); item.start = r.pos; r.pos += item.len; }
    else if (wire === 0) r.uint64();
    else if (wire === 5) r.pos += 4;
    else if (wire === 1) r.pos += 8;
    else throw new Error('wire type aneh: ' + wire);
    out.push(item);
  }
  return out;
}
const find = (fields, n) => fields.find((f) => f.field === n);

console.log('\n[1] struktur protobuf stiker audio');
const sticker = {
  url: 'https://mmg.whatsapp.net/x', directPath: '/v/x', mediaKey: crypto.randomBytes(32),
  fileSha256: crypto.randomBytes(32), fileEncSha256: crypto.randomBytes(32),
  fileLength: 1234, height: 512, width: 512, mimetype: 'image/webp',
  isAnimated: true, isAvatar: false, stickerSentTs: 1700000000,
};
const audio = {
  url: 'https://mmg.whatsapp.net/y', directPath: '/v/y', mediaKey: crypto.randomBytes(32),
  fileSha256: crypto.randomBytes(32), fileEncSha256: crypto.randomBytes(32),
  fileLength: 4321, mimetype: 'audio/ogg; codecs=opus', seconds: 5, ptt: true,
};
const prepared = { stickerMessage: { ...sticker, audioMessage: audio } };
const content = {
  __proto__: prepared,
  audioStickerMessage: { message: prepared },
  messageContextInfo: { messageSecret: crypto.randomBytes(32) },
};

const bytes = proto.Message.encode(content).finish();
const top = walk(bytes);
console.log('  field top-level:', top.map((f) => f.field).join(','));

const f134 = find(top, 134);
ok('Message punya field 134 (audioStickerMessage)', !!f134);
ok('tidak ada stickerMessage di level atas (tidak dobel)', !find(top, 2));

const fpmBytes = bytes.subarray(f134.start, f134.start + f134.len);
const fpm = proto.Message.FutureProofMessage.decode(fpmBytes);
ok('FutureProofMessage.message.stickerMessage terbaca', !!fpm.message?.stickerMessage);
ok('lebar stiker = 512', fpm.message?.stickerMessage?.width === 512, `width=${fpm.message?.stickerMessage?.width}`);

const fpmFields = walk(fpmBytes);
const msgField = find(fpmFields, 1);
const msgBytes = fpmBytes.subarray(msgField.start, msgField.start + msgField.len);
const msgFields = walk(msgBytes);
console.log('  field di dalam Message:', msgFields.map((f) => f.field).join(','));
const stField = msgFields.find((f) => {
  if (f.wire !== 2) return false;
  try { return proto.Message.StickerMessage.decode(msgBytes.subarray(f.start, f.start + f.len)).width === 512; } catch { return false; }
});
ok('StickerMessage ada di dalam FutureProofMessage', !!stField, stField ? `field ${stField.field}` : '');

const stBytes = msgBytes.subarray(stField.start, stField.start + stField.len);
const stFields = walk(stBytes);
console.log('  field di dalam StickerMessage:', stFields.map((f) => f.field).join(','));
const f210 = stFields.find((f) => { if (f.wire !== 2) return false; try { const a = proto.Message.AudioMessage.decode(stBytes.subarray(f.start, f.start + f.len)); return Number(a.fileLength) === 4321; } catch { return false; } });
ok('StickerMessage punya audioMessage (field 210)', !!f210, f210 ? `field ${f210.field}` : '');

if (f210) {
  const aBytes = stBytes.subarray(f210.start, f210.start + f210.len);
  const decoded = proto.Message.AudioMessage.decode(aBytes);
  ok('AudioMessage: seconds = 5', decoded.seconds === 5, `seconds=${decoded.seconds}`);
  ok('AudioMessage: ptt = true', decoded.ptt === true);
  ok('AudioMessage: fileLength = 4321', Number(decoded.fileLength) === 4321, `fileLength=${decoded.fileLength}`);
  ok('AudioMessage: mimetype opus', String(decoded.mimetype).includes('opus'), String(decoded.mimetype));
}

// stiker biasa harus tetap utuh (tidak kena patch)
console.log('\n[2] stiker biasa tidak berubah');
const plain = proto.Message.encode({ stickerMessage: { ...sticker } }).finish();
const plainTop = walk(plain);
ok('stiker biasa tanpa field 134', !find(plainTop, 134) && plainTop.length === 1);
const plainDecoded = proto.Message.decode(plain);
ok('stiker biasa decode: width 512', plainDecoded.stickerMessage?.width === 512);

// pesan teks juga tidak boleh rusak
const txt = proto.Message.encode({ conversation: 'halo dunia' }).finish();
ok('teks tetap normal', proto.Message.decode(txt).conversation === 'halo dunia');

console.log('\n[3] pipeline media (ffmpeg asli)');
fs.mkdirSync('./tmp-sticker', { recursive: true });
const vid = './tmp-sticker/test-sa-src.mp4';
execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', vid], { stdio: 'ignore' });
ok('video uji dibuat', fs.existsSync(vid), `${Math.round(fs.statSync(vid).size / 1024)} KB`);

const info = await SA.ffprobeJson(vid);
ok('ffprobe baca video', !!info, `${info?.streams?.length} stream`);
ok('video uji punya audio', !!info?.streams?.some((s) => s.codec_type === 'audio'));

const webp = await SA.videoToStickerWebp(vid);
ok('webp animasi jadi', webp.buffer.length > 0, `${Math.round(webp.buffer.length / 1024)} KB`);
ok('webp <= 900KB', webp.buffer.length <= 900 * 1024);
ok('webp RIFF/WEBP', webp.buffer.subarray(0, 4).toString() === 'RIFF' && webp.buffer.subarray(8, 12).toString() === 'WEBP');
const animated = webp.buffer.includes(Buffer.from('ANIM'));
ok('webp animasi (ada chunk ANIM)', animated);

const opus = await SA.audioToOpus(vid, 3);
ok('audio opus jadi', opus.buffer.length > 0, `${Math.round(opus.buffer.length / 1024)} KB`);
ok('ogg/opus header', opus.buffer.subarray(0, 4).toString() === 'OggS');

// foto -> webp
const img = './tmp-sticker/test-sa-src.png';
execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=size=800x600', '-frames:v', '1', img], { stdio: 'ignore' });
const webpImg = await SA.imageToStickerWebp(fs.readFileSync(img));
ok('foto -> webp 512', webpImg.length > 0, `${Math.round(webpImg.length / 1024)} KB`);

for (const f of [vid, img, webp.path, opus.path]) fs.rmSync(f, { force: true });

console.log(`\nhasil: ${pass} lulus, ${fail} gagal`);
process.exit(fail ? 1 : 0);
