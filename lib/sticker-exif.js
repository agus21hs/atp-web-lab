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

// ada metadata yang perlu ditempel? author doang pun harus ikut — kalau nggak,
// orang set `.s author` tapi stikernya keluar tanpa nama pembuat.
export function hasStickerMeta(meta) {
  return !!meta && !!(meta.pack || meta.author || (Array.isArray(meta.emojis) && meta.emojis.length));
}

// lengkapi metadata: pack kosong tapi ada author/emoji → pakai nama default biar EXIF sah
export function resolveStickerMeta(meta = {}) {
  return {
    pack: meta.pack || 'Stiker Vio',
    author: meta.author || '',
    emojis: Array.isArray(meta.emojis) ? meta.emojis.slice(0, 3) : [],
  };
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

// ukuran kanvas: dari VP8X kalau ada, kalau nggak dari header gambar
export function webpSize(webp) {
  const vp8x = getChunk(webp, 'VP8X');
  if (vp8x && vp8x.length >= 10) {
    return { width: vp8x.readUIntLE(4, 3) + 1, height: vp8x.readUIntLE(7, 3) + 1, hasVp8x: true };
  }
  const vp8 = getChunk(webp, 'VP8 ');
  if (vp8 && vp8.length >= 10 && vp8[3] === 0x9d && vp8[4] === 0x01 && vp8[5] === 0x2a) {
    return { width: vp8.readUInt16LE(6) & 0x3fff, height: vp8.readUInt16LE(8) & 0x3fff, hasVp8x: false };
  }
  const vp8l = getChunk(webp, 'VP8L');
  if (vp8l && vp8l.length >= 5 && vp8l[0] === 0x2f) {
    const b = vp8l.readUInt32LE(1);
    return {
      width: (b & 0x3fff) + 1,
      height: ((b >>> 14) & 0x3fff) + 1,
      hasAlpha: ((b >>> 28) & 1) === 1,
      hasVp8x: false,
    };
  }
  return null;
}

// flag byte VP8X: 0x20 ICC · 0x10 alpha · 0x08 EXIF · 0x04 XMP · 0x02 animasi
const FLAG_ALPHA = 0x10;
const FLAG_EXIF = 0x08;

function vp8xChunk(width, height, flags) {
  const c = Buffer.alloc(8 + 10);
  c.write('VP8X', 0, 'latin1');
  c.writeUInt32LE(10, 4);
  c[8] = flags;
  c.writeUIntLE(width - 1, 12, 3);
  c.writeUIntLE(height - 1, 15, 3);
  return c;
}

// tulis/ganti chunk EXIF. Chunk lama dibuang dulu biar nggak dobel.
//
// Penting: file webp "simple format" (cuma VP8/VP8L, tanpa VP8X) TIDAK boleh
// ditempeli chunk tambahan — hasilnya bukan webp valid dan WhatsApp diam-diam
// nggak nampilin stikernya. Jadi kalau belum ada VP8X, bikin dulu header VP8X
// (flag EXIF + alpha sesuai isi) lalu EXIF ditaruh tepat setelahnya.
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

  let body;
  const vp8xIdx = keep.findIndex((c) => c.toString('latin1', 0, 4) === 'VP8X');
  if (vp8xIdx !== -1) {
    // VP8X sudah ada: nyalakan flag EXIF di byte pertama payload-nya
    const vp8x = Buffer.from(keep[vp8xIdx]);
    vp8x[8] |= FLAG_EXIF;
    keep[vp8xIdx] = vp8x;
    // urutan RIFF: VP8X dulu, baru EXIF, baru chunk lain. Jangan pernah
    // menyelipkan EXIF di antara ALPH dan VP8 — libwebp nolak.
    body = Buffer.concat([...keep.slice(0, vp8xIdx + 1), chunk, ...keep.slice(vp8xIdx + 1)]);
  } else {
    const size = webpSize(webp);
    if (!size) throw new Error('ukuran webp nggak kebaca');
    const flags = FLAG_EXIF | (size.hasAlpha ? FLAG_ALPHA : 0);
    body = Buffer.concat([vp8xChunk(size.width, size.height, flags), chunk, ...keep]);
  }

  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length + 4, 4);
  head.write('WEBP', 8, 'latin1');
  return Buffer.concat([head, body]);
}
