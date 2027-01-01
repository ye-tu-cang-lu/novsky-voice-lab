'use strict';
// test23: batch export single ZIP. Android WebView blocks/throttles
// multiple programmatic downloads (9 WAVs triggered, only some landed),
// so production packs all recordings into ONE store-method ZIP via
// reliability.buildBatchZip/buildStoreZip and triggers one download.
// This test parses the ZIP independently (EOCD -> central directory ->
// local headers -> stored data) and checks CRC32 against known vectors.
const fs = require('fs');
const path = require('path');
const R = require('../recorder/reliability.js');
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name); } };
const enc = (s) => new TextEncoder().encode(s);
const dec = (b) => new TextDecoder().decode(b);

// Independent ZIP reader: trusts nothing from the builder.
function parseZip(zip) {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  // EOCD is the last 22 bytes (no comment).
  const eocd = zip.length - 22;
  const out = { eocdSig: v.getUint32(eocd, true), disk: v.getUint16(eocd + 4, true),
    cdDisk: v.getUint16(eocd + 6, true), countDisk: v.getUint16(eocd + 8, true),
    count: v.getUint16(eocd + 10, true), cdSize: v.getUint32(eocd + 12, true),
    cdOffset: v.getUint32(eocd + 16, true), commentLen: v.getUint16(eocd + 20, true),
    entries: [] };
  let off = out.cdOffset;
  for (let i = 0; i < out.count; i++) {
    const e = { cdSig: v.getUint32(off, true), flags: v.getUint16(off + 8, true),
      method: v.getUint16(off + 10, true), time: v.getUint16(off + 12, true),
      date: v.getUint16(off + 14, true), crc: v.getUint32(off + 16, true),
      compSize: v.getUint32(off + 20, true), size: v.getUint32(off + 24, true),
      nameLen: v.getUint16(off + 28, true), extraLen: v.getUint16(off + 30, true),
      commentLen: v.getUint16(off + 32, true), localOffset: v.getUint32(off + 42, true) };
    e.name = dec(zip.subarray(off + 46, off + 46 + e.nameLen));
    // Local header at the offset the central directory claims.
    const lo = e.localOffset;
    e.localSig = v.getUint32(lo, true);
    e.localFlags = v.getUint16(lo + 6, true);
    e.localMethod = v.getUint16(lo + 8, true);
    e.localCrc = v.getUint32(lo + 14, true);
    e.localCompSize = v.getUint32(lo + 18, true);
    e.localSize = v.getUint32(lo + 22, true);
    e.localNameLen = v.getUint16(lo + 26, true);
    e.localExtraLen = v.getUint16(lo + 28, true);
    e.localName = dec(zip.subarray(lo + 30, lo + 30 + e.localNameLen));
    const dataStart = lo + 30 + e.localNameLen + e.localExtraLen;
    e.data = zip.subarray(dataStart, dataStart + e.size);
    out.entries.push(e);
    off += 46 + e.nameLen + e.extraLen + e.commentLen;
  }
  out.cdEnd = off;
  return out;
}

(async () => {
  // A: CRC32 known vectors (IEEE, same as ZIP/PNG)
  ok('crc32 empty = 0', R.crc32(new Uint8Array(0)) === 0);
  ok('crc32 "123456789" = 0xCBF43926', R.crc32(enc('123456789')) === 0xCBF43926);
  ok('crc32 "hello" = 0x3610A686', R.crc32(enc('hello')) === 0x3610A686);

  // B: buildStoreZip structure, 3 entries incl. binary + non-ASCII name
  const bin = new Uint8Array(1000); for (let i = 0; i < bin.length; i++) bin[i] = i & 0xFF;
  const zip = R.buildStoreZip([
    { name: 'rec-a.wav', data: enc('RIFF-fake-wav-a'), date: new Date(2027, 0, 1, 16, 48, 30) },
    { name: 'rec-b.wav', data: bin },
    { name: '录音-c.wav', data: enc('x') }
  ]);
  const p = parseZip(zip);
  ok('EOCD signature', p.eocdSig === 0x06054b50);
  ok('EOCD counts 3/3', p.count === 3 && p.countDisk === 3);
  ok('EOCD disk fields 0', p.disk === 0 && p.cdDisk === 0 && p.commentLen === 0);
  ok('central directory ends where EOCD starts', p.cdEnd === zip.length - 22);
  ok('cdSize/cdOffset consistent', p.cdOffset + p.cdSize === zip.length - 22);
  ok('central signatures', p.entries.every((e) => e.cdSig === 0x02014b50));
  ok('local signatures', p.entries.every((e) => e.localSig === 0x04034b50));
  ok('method store (0) everywhere', p.entries.every((e) => e.method === 0 && e.localMethod === 0));
  ok('UTF-8 flag set', p.entries.every((e) => (e.flags & 0x0800) !== 0 && (e.localFlags & 0x0800) !== 0));
  ok('names round-trip incl non-ASCII',
    p.entries.map((e) => e.name).join('|') === 'rec-a.wav|rec-b.wav|录音-c.wav' &&
    p.entries.every((e) => e.localName === e.name));
  ok('stored data byte-identical', dec(p.entries[0].data) === 'RIFF-fake-wav-a' &&
    p.entries[1].data.length === 1000 && p.entries[1].data.every((b, i) => b === (i & 0xFF)) &&
    dec(p.entries[2].data) === 'x');
  ok('sizes comp==uncomp==data', p.entries.every((e) =>
    e.compSize === e.size && e.localCompSize === e.size && e.localSize === e.size && e.size === e.data.length));
  ok('crc in both headers matches data', p.entries.every((e) =>
    e.crc === R.crc32(e.data) && e.localCrc === e.crc));
  ok('local offsets increasing, first at 0', p.entries[0].localOffset === 0 &&
    p.entries[1].localOffset > p.entries[0].localOffset &&
    p.entries[2].localOffset > p.entries[1].localOffset);
  ok('DOS date/time from entry date (2027-01-01 16:48:30)',
    p.entries[0].date === (((2027 - 1980) << 9) | (1 << 5) | 1) &&
    p.entries[0].time === ((16 << 11) | (48 << 5) | 15));
  ok('exact total size', zip.length ===
    [30 + enc('rec-a.wav').length + 15, 30 + enc('rec-b.wav').length + 1000,
     30 + enc('录音-c.wav').length + 1].reduce((a, b) => a + b, 0) +
    [46 + enc('rec-a.wav').length, 46 + enc('rec-b.wav').length,
     46 + enc('录音-c.wav').length].reduce((a, b) => a + b, 0) + 22);

  // C: empty zip is a bare EOCD
  const empty = parseZip(R.buildStoreZip([]));
  ok('empty zip: 22B EOCD count 0', empty.count === 0 && empty.cdSize === 0 && empty.cdOffset === 0);

  // D: production buildBatchZip — valid + invalid + unreadable + dup id
  const wav = (s) => ({ size: enc(s).length, type: 'audio/wav', _s: s });
  const recs = [
    { id: 'rec-1', createdAt: '2027-01-01T08:00:00.000Z', wav: wav('AAAA') },
    { id: 'rec-empty', createdAt: '2027-01-01T08:01:00.000Z', wav: { size: 0, type: 'audio/wav' } },
    { id: 'rec-badtype', createdAt: '2027-01-01T08:02:00.000Z', wav: { size: 3, type: 'text/plain' } },
    { id: 'rec-unreadable', createdAt: '2027-01-01T08:03:00.000Z', wav: wav('BBBB') },
    { id: 'rec-short', createdAt: '2027-01-01T08:04:00.000Z', wav: wav('CCCCCC') },
    { id: 'rec-1', createdAt: '2027-01-01T08:05:00.000Z', wav: wav('DDDD') }
  ];
  const res = await R.buildBatchZip(recs, async (rec) => {
    if (rec.id === 'rec-unreadable') throw Object.assign(new Error('x'), { name: 'NotReadableError' });
    if (rec.id === 'rec-short') return enc('CC'); // fewer bytes than Blob size
    return enc(rec.wav._s);
  });
  ok('batch ok with failures present', res.ok === true);
  ok('batch packs only valid 2', res.entries.length === 2);
  ok('batch failures reported, none silent', res.failures.length === 4 &&
    res.failures.map((f) => f.id).join(',') === 'rec-empty,rec-badtype,rec-unreadable,rec-short');
  ok('duplicate filename suffixed', res.entries[0].name === 'rec-1.wav' && res.entries[1].name === 'rec-1-2.wav');
  const bp = parseZip(res.zip);
  ok('batch zip parses, 2 entries', bp.count === 2 &&
    bp.entries.map((e) => e.name).join('|') === 'rec-1.wav|rec-1-2.wav');
  ok('batch zip contents intact', dec(bp.entries[0].data) === 'AAAA' && dec(bp.entries[1].data) === 'DDDD');
  ok('batch entries carry size+crc, no raw data retained', res.entries.every((e) =>
    e.size === 4 && typeof e.crc === 'number' && e.data === undefined));
  ok('zipSize matches bytes', res.zipSize === res.zip.length);

  // E: all invalid -> not ok, no zip (caller must not download)
  const none = await R.buildBatchZip(
    [{ id: 'rec-x', wav: { size: 0, type: 'audio/wav' } }], async () => enc(''));
  ok('all invalid: ok=false zip=null', none.ok === false && none.zip === null && none.failures.length === 1);
  const noRecs = await R.buildBatchZip([], async () => enc(''));
  ok('no recs: ok=false', noRecs.ok === false && noRecs.entries.length === 0);

  // F: production wiring — recorder.js single ZIP download, no loop
  const src = fs.readFileSync(path.join(__dirname, '..', 'recorder', 'recorder.js'), 'utf8');
  const handler = src.slice(src.indexOf("$('exportAllBtn').onclick"),
    src.indexOf("$('promptText').addEventListener"));
  ok('F handler uses buildBatchZip', /R\.buildBatchZip\(/.test(handler));
  ok('F handler reads wav.arrayBuffer', /rec\.wav\.arrayBuffer\(\)/.test(handler));
  ok('F exactly one download in batch handler',
    (handler.match(/AudioTools\.download\(/g) || []).length === 1);
  ok('F download is application/zip blob', /application\/zip/.test(handler) && /\.zip'/.test(handler));
  ok('F no staggered multi-download loop', !/setTimeout/.test(handler) && !/i \* 400/.test(handler));
  ok('F re-entry guard + button disabled', /if \(exporting\) return;/.test(handler) &&
    /\$\('exportAllBtn'\)\.disabled = true;/.test(handler) &&
    /\$\('exportAllBtn'\)\.disabled = false;/.test(handler));
  ok('F unconfirmed-landing wording kept', /未确认落盘/.test(handler));
  ok('F single-item export unchanged', /exp\.onclick = \(\) => AudioTools\.download\(rec\.wav, rec\.id \+ '\.wav'\);/.test(src));
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  ok('F button label says ZIP', /id="exportAllBtn"[^>]*>批量导出 ZIP</.test(html));

  console.log(`test23 ${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
