// test-live2.mjs — kirim ke chat sendiri, baca ACK asli dari server WhatsApp
import makeWASocket, {
  useMultiFileAuthState,
  downloadMediaMessage,
  prepareWAMessageMedia,
  proto,
  jidNormalizedUser,
} from '@whiskeysockets/baileys';
import { createAudioSticker } from './lib/audio-sticker.js';
import Pino from 'pino';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const origEncode = proto.Message.encode;
const SA = createAudioSticker({
  proto, prepareWAMessageMedia, downloadMediaMessage,
  logger: Pino({ level: 'silent' }), tmpDir: './tmp-sticker',
});
fs.mkdirSync('./tmp-sticker', { recursive: true });

const vid = './tmp-sticker/live2.mp4';
execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=size=480x480:rate=20',
  '-f', 'lavfi', '-i', 'sine=frequency=600:sample_rate=48000',
  '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', vid], { stdio: 'ignore' });
const webp = await SA.videoToStickerWebp(vid);
const opus = await SA.audioToOpus(vid, 2);

const { state, saveCreds } = await useMultiFileAuthState('./auth-sticker');
const sock = makeWASocket({
  auth: state, logger: Pino({ level: 'warn' }), printQRInTerminal: false,
  markOnlineOnConnect: false, browser: ['MyLife Sticker', 'Chrome', '1.0.0'],
});
sock.ev.on('creds.update', saveCreds);

const acks = [];
sock.ws.on('CB:ack,class:message', (node) => {
  acks.push(node.attrs);
});

await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('timeout konek')), 60000);
  sock.ev.on('connection.update', ({ connection, lastDisconnect }) => {
    if (connection === 'open') { clearTimeout(t); resolve(); }
    if (connection === 'close') { clearTimeout(t); reject(new Error('tutup: ' + (lastDisconnect?.error?.message || '?'))); }
  });
});
const self = jidNormalizedUser(sock.user.id);
console.log('tersambung:', self);

const ids = {};
const send = async (label, fn) => {
  try {
    ids[label] = await fn();
    console.log(`  kirim ${label}: ${ids[label]}`);
  } catch (e) {
    console.log(`  kirim ${label} GAGAL: ${e.message}`);
  }
};

await send('teks', () => sock.sendMessage(self, { text: 'tes teks kontrol' }));
await send('stiker-biasa', () => sock.sendMessage(self, { sticker: webp.buffer }));
await send('stiker-audio', () => SA.sendAudioSticker(sock, self, webp.buffer, opus.buffer));

// kontrol negatif: stiker audio tanpa tambalan proto -> field 134 dibuang
proto.Message.encode = origEncode;
await send('stiker-audio-tanpa-patch', () => SA.sendAudioSticker(sock, self, webp.buffer, opus.buffer));
proto.Message.encode = SA.patchedEncode || proto.Message.encode;

console.log('tunggu ACK 25 detik...');
await new Promise((r) => setTimeout(r, 25000));

console.log('\n=== ACK dari server ===');
for (const [label, id] of Object.entries(ids)) {
  const hits = acks.filter((a) => a.id === id);
  if (!hits.length) { console.log(`${label.padEnd(26)} -> tidak ada ack`); continue; }
  for (const h of hits) {
    console.log(`${label.padEnd(26)} -> class=${h.class} type=${h.type || '-'} error=${h.error || 'tidak ada'} ${h.error ? '(' + h.error + ')' : ''}`);
  }
}

const extra = acks.filter((a) => !Object.values(ids).includes(a.id));
if (extra.length) console.log('\nack lain:', extra.map((a) => `${a.id}:${a.type || ''}${a.error ? '/' + a.error : ''}`).join(' '));

for (const f of [vid, webp.path, opus.path]) fs.rmSync(f, { force: true });
try { sock.end(undefined); } catch {}
setTimeout(() => process.exit(0), 1500);
