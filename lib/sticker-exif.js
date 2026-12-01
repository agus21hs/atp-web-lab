// EXIF nama stiker WhatsApp.
// WhatsApp baca nama pack dari chunk EXIF di WebP: TIFF header dengan satu entri
// tag 0x5741 ("WA"), type UNDEFINED (7), isinya JSON:
//   {"sticker-pack-id":"...","sticker-pack-name":"...","sticker-pack-publisher":"...","emojis":[]}
// Layout header ini yang dipakai WhatsApp sendiri dan app pembuat stiker.
import crypto from 'node:crypto';

export const WA_TAG = 0x5741; // "WA" little-endian
const TIFF_HEADER = [
  0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, // II, 42, IFD0 @ 8
  0x01, 0x00,                                     // 1 entri
  0x41, 0x57, 0x07, 0x00,                         // tag "WA", type UNDEFINED
  0x00, 0x00, 0x00, 0x00,                         // count (diisi panjang json)
  0x16, 0x00, 0x00, 0x00,                         // offset data = 22
];

// nama kepanjangan dipotong: WhatsApp cuma muat ~64 char di UI
export function cleanName(raw, max = 64) {
  return String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

// ambil emoji dari teks (buang spasi/kata), maks 3 — dipakai WhatsApp buat saran stiker
export function cleanEmojis(raw, max = 3) {
  const found = String(raw ?? '').match(/\p{Extended_Pictographic}(?:\u200d\p{Extended_Pictographic})*/gu) || [];
  return [...new Set(found)].slice(0, max);
}

// parser perintah nama: `.s nama X` / `.s author X` / `.s reset` / `.s nama`
export function parseNameCommand(parts) {
  const sub = String(parts?.[1] ?? '').toLowerCase();
  const rest = (parts || []).slice(2).join(' ').trim();
  if (['nama', 'name', 'pack'].includes(sub)) {
    return rest ? { action: 'pack', value: cleanName(rest) } : { action: 'show' };
  }
  if (['author', 'pembuat', 'publisher'].includes(sub)) {
    return rest ? { action: 'author', value: cleanName(rest) } : { action: 'authorShow' };
  }
  if (['emoji', 'emote', 'emot'].includes(sub)) return { action: 'emoji', value: cleanEmojis(rest) };
  if (['reset', 'off', 'hapus'].includes(sub)) return { action: 'reset' };
  return null;
}

export function buildStickerExif({ pack, author = '', id, emojis = [] } = {}) {
  const name = cleanName(pack);
  if (!name) throw new Error('nama pack kosong');
  const data = {
    'sticker-pack-id': id || crypto.randomBytes(16).toString('hex'),
    'sticker-pack-name': name,
    'sticker-pack-publisher': cleanName(author),
    emojis: Array.isArray(emojis) ? emojis.slice(0, 3) : [],
  };
  const json = Buffer.from(JSON.stringify(data), 'utf-8');
  const header = Buffer.from(TIFF_HEADER);
  header.writeUInt32LE(json.length, 14);
  return Buffer.concat([header, json]);
}

// baca balik EXIF (buat tes / debug)
export function readStickerExif(webp) {
  const exif = getChunk(webp, 'EXIF');
  if (!exif) return null;
  const base = exif.subarray(0, 6).toString('latin1') === 'Exif\0\0' ? 6 : 0;
  if (exif.toString('latin1', base, base + 2) !== 'II') return null;
  const ifd = exif.readUInt32LE(base + 4);
  const entries = exif.readUInt16LE(base + ifd);
  for (let i = 0; i < entries; i++) {
    const entry = base + ifd + 2 + i * 12;
    if (exif.readUInt16LE(entry) !== WA_TAG) continue;
    const count = exif.readUInt32LE(entry + 4);
    const start = base + (count <= 4 ? entry + 8 : exif.readUInt32LE(entry + 8));
    try {
      return JSON.parse(exif.toString('utf-8', start, start + count));
    } catch {
      return null;
    }
  }
  return null;
}

export function listChunks(webp) {
  const out = [];
  let pos = 12;
  while (pos + 8 <= webp.length) {
    const fourcc = webp.toString('latin1', pos, pos + 4);
    const size = webp.readUInt32LE(pos + 4);
    out.push({ fourcc, size, pos });
    pos += 8 + size + (size % 2);
  }
  return out;
}

export function getChunk(webp, fourcc) {
  const c = listChunks(webp).find((x) => x.fourcc === fourcc);
  if (!c) return null;
  return webp.subarray(c.pos + 8, c.pos + 8 + c.size);
}

// tulis/ganti chunk EXIF. Chunk lama dibuang dulu biar nggak dobel.
export function setWebpExif(webp, exifBuffer) {
  if (webp.toString('latin1', 0, 4) !== 'RIFF' || webp.toString('latin1', 8, 12) !== 'WEBP') {
    throw new Error('bukan file webp');
  }
  const keep = [];
  let pos = 12;
  while (pos + 8 <= webp.length) {
    const fourcc = webp.toString('latin1', pos, pos + 4);
    const size = webp.readUInt32LE(pos + 4);
    const end = pos + 8 + size + (size % 2);
    if (fourcc !== 'EXIF' && fourcc !== 'XMP ') {
      keep.push(webp.subarray(pos, Math.min(end, webp.length)));
    }
    pos = end;
  }

  const chunk = Buffer.alloc(8 + exifBuffer.length + (exifBuffer.length % 2));
  chunk.write('EXIF', 0, 'latin1');
  chunk.writeUInt32LE(exifBuffer.length, 4);
  exifBuffer.copy(chunk, 8);

  // urutan RIFF: VP8X dulu, baru chunk tambahan (EXIF), baru data gambar.
  // Jangan pernah menyelipkan EXIF di antara ALPH dan VP8 — libwebp langsung nolak.
  const firstFourcc = keep[0]?.toString('latin1', 0, 4);
  const insertAt = firstFourcc === 'VP8X' ? 1 : 0;
  const body = Buffer.concat([...keep.slice(0, insertAt), chunk, ...keep.slice(insertAt)]);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length + 4, 4);
  head.write('WEBP', 8, 'latin1');
  return Buffer.concat([head, body]);
}
