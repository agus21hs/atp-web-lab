// test-history.mjs — tarik riwayat chat dari HP (history sync on demand),
// lalu cari pesan stiker dan dump struktur mentahnya. Tanpa perlu user kirim apa-apa.
import makeWASocket, { useMultiFileAuthState, proto } from '@whiskeysockets/baileys';
import { createAudioSticker } from './lib/audio-sticker.js';
import Pino from 'pino';

const TARGET = process.argv[2] || '86633936351377@lid';
const COUNT = Number(process.argv[3] || 50);

createAudioSticker({ proto, prepareWAMessageMedia: null, downloadMediaMessage: null, logger: console, tmpDir: './tmp-sticker' });

const { state, saveCreds } = await useMultiFileAuthState('./auth-sticker');
const sock = makeWASocket({
  auth: state, logger: Pino({ level: 'silent' }), printQRInTerminal: false,
  markOnlineOnConnect: true, syncFullHistory: false, browser: ['MyLife Sticker', 'Chrome', '1.0.0'],
});
sock.ev.on('creds.update', saveCreds);

const collected = [];
sock.ev.on('messaging-history.set', ({ messages, isLatest, progress, syncType }) => {
  console.log(`[hist] ${messages?.length || 0} pesan (latest=${isLatest} sync=${syncType ?? '-'} progress=${progress ?? '-'})`);
  if (messages) collected.push(...messages);
});

await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('timeout konek')), 60000);
  sock.ev.on('connection.update', ({ connection, lastDisconnect }) => {
    if (connection === 'open') { clearTimeout(t); resolve(); }
    if (connection === 'close') { clearTimeout(t); reject(new Error('tutup: ' + (lastDisconnect?.error?.message || '?'))); }
  });
});
console.log('tersambung, anchor dikirim...');

const anchor = await sock.sendMessage(TARGET, { text: '🔄 sync riwayat buat diagnosis' });
console.log('anchor id:', anchor.key.id, 'ts:', Number(anchor.messageTimestamp));

try {
  const r = await sock.fetchMessageHistory(COUNT, anchor.key, Number(anchor.messageTimestamp));
  console.log('permintaan terkirim:', r?.message ? Object.keys(r.message).join(',') : JSON.stringify(r)?.slice(0, 200));
} catch (e) {
  console.log('fetchMessageHistory gagal:', e.message);
}

const deadline = Date.now() + 90000;
while (Date.now() < deadline && collected.length === 0) {
  await new Promise((res) => setTimeout(res, 2000));
}
await new Promise((res) => setTimeout(res, 3000));

console.log(`\n=== ${collected.length} pesan terkumpul ===`);
const interesting = [];
for (const msg of collected) {
  const m = msg.message || {};
  const keys = Object.keys(m).filter((k) => !k.startsWith('__'));
  const isStickerish = keys.includes('stickerMessage') || m.__audioSticker || keys.length === 0 || keys.includes('messageContextInfo');
  if (!isStickerish) continue;
  interesting.push(msg);
  console.log(`\n- id=${msg.key.id} fromMe=${msg.key.fromMe} keys=[${keys.join(',')}]`);
  console.log(`  topFields=[${(m.__fields || []).join(' ')}]`);
  if (m.__raw) console.log(`  hex=${m.__raw.subarray(0, 96).toString('hex')}`);
  const inner = m.__audioSticker?.message;
  if (inner) {
    const sm = inner.stickerMessage || {};
    console.log(`  [134] inner keys=[${Object.keys(inner).filter((k) => !k.startsWith('__')).join(',')}]`);
    console.log(`  [134] sticker fields=[${(sm.__fields || []).join(' ')}]`);
    const au = sm.audioMessage || {};
    console.log(`  [134] audio keys=[${Object.keys(au).join(',')}] mimetype=${au.mimetype} ptt=${au.ptt} seconds=${au.seconds} wave=${au.waveform?.length} len=${au.fileLength}`);
  }
  const sm2 = m.stickerMessage;
  if (sm2) {
    console.log(`  [26] sticker fields=[${(sm2.__fields || []).join(' ')}] animated=${sm2.isAnimated} w=${sm2.width} h=${sm2.height} len=${sm2.fileLength}`);
    if (sm2.audioMessage) {
      const au = sm2.audioMessage;
      console.log(`  [26] audio keys=[${Object.keys(au).join(',')}] mimetype=${au.mimetype} ptt=${au.ptt} seconds=${au.seconds} wave=${au.waveform?.length} len=${au.fileLength}`);
    }
  }
}
console.log(`\nringkas: ${interesting.length} pesan menarik dari ${collected.length}`);

try { sock.end(undefined); } catch {}
setTimeout(() => process.exit(0), 1500);
