// test-send.mjs — simulasi jalur kirim .sa tanpa konek WhatsApp
// prepareWAMessageMedia asli + upload palsu, lalu relayMessage ditangkap
// dan hasil encode-nya diperiksa.
import { proto, prepareWAMessageMedia } from '@whiskeysockets/baileys';
import { createAudioSticker } from './lib/audio-sticker.js';
import pbjs from 'protobufjs/minimal.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const { Reader } = pbjs;

let pass = 0, fail = 0;
const ok = (n, c, e = '') => { c ? (pass++, console.log(`  ✓ ${n}${e ? ' — ' + e : ''}`)) : (fail++, console.log(`  ✗ ${n}${e ? ' — ' + e : ''}`)); };

const SA = createAudioSticker({
  proto,
  prepareWAMessageMedia,
  downloadMediaMessage: async () => Buffer.alloc(0),
  logger: { level: 'silent', child: () => ({ level: 'silent' }), trace(){}, debug(){}, info(){}, warn(){}, error(){} },
  tmpDir: './tmp-sticker',
});

// upload palsu: tidak benar-benar kirim, cuma balas URL
let uploadCalls = 0;
const upload = async () => { uploadCalls++; return { url: `https://mmg.whatsapp.net/d/fake${uploadCalls}`, directPath: `/v/t62.7118-24/fake${uploadCalls}` }; };

let captured = null;
const sock = {
  waUploadToServer: upload,
  relayMessage: async (jid, message, opts) => { captured = { jid, message, opts }; return 'FAKE_MSG_ID'; },
};

fs.mkdirSync('./tmp-sticker', { recursive: true });
const vid = './tmp-sticker/test-send-src.mp4';
execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=size=480x480:rate=20', '-f', 'lavfi', '-i', 'sine=frequency=600:sample_rate=48000', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', vid], { stdio: 'ignore' });

console.log('\n[1] prepareWAMessageMedia (stiker + audio)');
const webp = await SA.videoToStickerWebp(vid);
const opus = await SA.audioToOpus(vid, 2);
ok('webp siap', webp.buffer.length > 0, `${Math.round(webp.buffer.length / 1024)} KB`);
ok('opus siap', opus.buffer.length > 0, `${Math.round(opus.buffer.length / 1024)} KB`);

console.log('\n[2] sendAudioSticker lewat sock palsu');
const id = await SA.sendAudioSticker(sock, '628111@s.whatsapp.net', webp.buffer, opus.buffer);
ok('relayMessage dipanggil', captured !== null);
ok('dapat message id', id === 'FAKE_MSG_ID');
ok('upload dipakai 2x (stiker + audio)', uploadCalls === 2, `${uploadCalls} panggilan`);

const content = captured.message;
ok('content punya audioStickerMessage', !!content.audioStickerMessage);
ok('content punya messageContextInfo.messageSecret', Buffer.isBuffer(content.messageContextInfo?.messageSecret) && content.messageContextInfo.messageSecret.length === 32);
ok('stickerMessage terlihat (via prototype) buat baileys', !!content.stickerMessage, `mimetype=${content.stickerMessage?.mimetype}`);
ok('audioMessage nempel di stickerMessage', !!content.stickerMessage?.audioMessage, `seconds=${content.stickerMessage?.audioMessage?.seconds}`);
ok('audioMessage punya mediaKey 32 byte', content.stickerMessage?.audioMessage?.mediaKey?.length === 32);
ok('audioMessage punya directPath hasil upload', !!content.stickerMessage?.audioMessage?.directPath, String(content.stickerMessage?.audioMessage?.directPath));
ok('audioMessage ptt', content.stickerMessage?.audioMessage?.ptt === true, String(content.stickerMessage?.audioMessage?.ptt));
ok('audioMessage waveform 64 titik', content.stickerMessage?.audioMessage?.waveform?.length === 64, `${content.stickerMessage?.audioMessage?.waveform?.length} titik`);
ok('audioMessage seconds terisi', Number(content.stickerMessage?.audioMessage?.seconds) >= 1, `${content.stickerMessage?.audioMessage?.seconds} detik`);
ok('stickerMessage.isAnimated (video)', content.stickerMessage?.isAnimated === true, String(content.stickerMessage?.isAnimated));

console.log('\n[3] hasil encode = yang dikirim ke server WA');
const bytes = proto.Message.encode(content).finish();
ok('ada field 134', bytes.includes(Buffer.from([0xb2, 0x08])), `${bytes.length} byte`);
ok('ada field 26 (audio di StickerMessage)', bytes.includes(Buffer.from([0xd2, 0x01])));

// pastikan bisa dibaca balik sebagai struktur yang benar
const r = Reader.create(bytes);
const found = [];
while (r.pos < r.len) {
  const tag = r.uint32();
  const field = tag >>> 3, wire = tag & 7;
  if (wire === 2) { const len = r.uint32(); found.push({ field, start: r.pos, len }); r.pos += len; }
  else if (wire === 0) r.uint64();
  else break;
}
const f134 = found.find((f) => f.field === 134);
ok('field 134 bisa diparse ulang', !!f134);
const fpm = proto.Message.FutureProofMessage.decode(bytes.subarray(f134.start, f134.start + f134.len));
const sm = fpm.message?.stickerMessage;
ok('sticker terbaca dari hasil encode', !!sm, `fileLength=${sm?.fileLength}`);
ok('stiker hasil encode berupa webp', String(sm?.mimetype).includes('webp'), String(sm?.mimetype));
// field 26 = oneof audio: harus bisa dibaca balik sebagai AudioMessage
{
  const st = Reader.create(bytes.subarray(f134.start, f134.start + f134.len));
  let audio = null;
  try {
    const inner = proto.Message.FutureProofMessage.decode(bytes.subarray(f134.start, f134.start + f134.len)).message;
    const smBuf = proto.Message.StickerMessage.encode(inner.stickerMessage).finish();
    const rr = Reader.create(smBuf);
    while (rr.pos < rr.len) {
      const tag = rr.uint32(); const f = tag >>> 3; const w = tag & 7;
      if (w === 2) { const len = rr.uint32(); if (f === 26) audio = proto.Message.AudioMessage.decode(rr, len); else rr.pos += len; }
      else if (w === 0) rr.uint64(); else break;
    }
  } catch { /* diabaikan */ }
  ok('audio (field 26) terbaca balik', !!audio && audio.mimetype === content.stickerMessage.audioMessage.mimetype, audio ? `${audio.mimetype} ${audio.seconds}s` : 'tidak ada');
}

fs.rmSync(vid, { force: true });
fs.rmSync(webp.path, { force: true });
fs.rmSync(opus.path, { force: true });

console.log(`\nhasil: ${pass} lulus, ${fail} gagal`);
process.exit(fail ? 1 : 0);
