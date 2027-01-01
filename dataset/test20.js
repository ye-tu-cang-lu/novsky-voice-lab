'use strict';
// test20: coordinateRetrySave shared mutex (state.retrying) under
// concurrent retries. GPT round: retryBtn disabling alone is not
// enough; the shared coordination function itself must reject a
// concurrent second retry without touching pending state, and must
// release the mutex on success, failure and unexpected exception.
// Covers: two simultaneous pendingRaw retries, interleaved
// success/failure completion, two pendingRec retries, triple click,
// invalid sampleRate concurrency, unexpected throw, and
// canStart/beforeunload while retrying. Gated (deferred) dbPut
// controls the interleaving deterministically.
const R = require('../recorder/reliability.js');
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name); } };
const err = (n) => Object.assign(new Error(n), { name: n });
const tick = () => new Promise((r) => setImmediate(r));
function fakeDb() {
  const store = new Map(); const log = [];
  const db = { store, log, failPut: 0, failDelete: 0, gate: null,
    dbPut: async (r) => { log.push('put:' + r.id);
      if (db.gate) await db.gate.promise;
      if (db.failPut > 0) { db.failPut--; throw err('QuotaExceededError'); }
      store.set(r.id, r); },
    dbDelete: async (id) => { log.push('delete:' + id);
      if (db.failDelete > 0) { db.failDelete--; throw err('AbortError'); }
      store.delete(id); },
    dbAll: async () => [...store.values()] };
  return db;
}
function makeGate() { let release; const promise = new Promise((r) => { release = r; }); return { promise, release }; }
const deps = { encode: (s) => ({ size: s.length * 2, type: 'audio/wav' }),
  quality: () => ({ peak: 0.5 }), verdict: () => ({ pass: true }), parse: () => [] };
const chunks = [new Float32Array(24000).fill(0.1)];
const samples = new Float32Array(24000).fill(0.1);
const ckRec = (rid) => ({ id: R.CHECKPOINT_ID, checkpoint: true, recoveryId: rid,
  createdAt: '2027-01-01T00:00:00.000Z', durationSec: 0.5, sampleRate: 48000,
  quality: { peak: 0.5 }, wav: { size: 48000, type: 'audio/wav' } });
const meta = (rid) => ({ id: 'rec-' + rid, recoveryId: rid, createdAt: '2027-01-01T00:00:01.000Z' });
const formal = (db) => R.filterFormal([...db.store.values()]);
function rawState(rid, sr) { return { stopping: false, retrying: false, pendingRec: null,
  pendingRaw: { chunks, samples, sampleRate: arguments.length > 1 ? sr : 48000, meta: meta(rid) } }; }
const recState = (rid) => ({ stopping: false, retrying: false, pendingRaw: null,
  pendingRec: { id: 'rec-' + rid, recoveryId: rid, createdAt: '2027-01-01T00:00:01.000Z',
    durationSec: 0.5, sampleRate: 48000, wav: { size: 48000, type: 'audio/wav' } } });

(async () => {
  // A two simultaneous pendingRaw retries: second rejected by mutex,
  // encode/dbPut run once, one formal record, state fully cleared.
  {
    const db = fakeDb(); await db.dbPut(ckRec('a'));
    const st = rawState('a'); let encodeCalls = 0;
    const counting = { ...deps, encode: (s) => { encodeCalls++; return deps.encode(s); } };
    db.gate = makeGate();
    const p1 = R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...counting });
    const p2 = R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...counting });
    await tick();
    ok('A retrying held during first retry', st.retrying === true);
    ok('A canStart blocked + beforeunload warns while retrying',
      R.canStart(st) === false && R.shouldWarnBeforeUnload(st) === true);
    const r2 = await p2;
    ok('A second concurrent retry rejected retryInProgress, no encode yet duplicated',
      !r2.ok && r2.stage === 'retryInProgress' && encodeCalls === 1);
    ok('A pendingRaw untouched by rejected retry', !!st.pendingRaw && st.pendingRaw.meta.id === 'rec-a');
    db.gate.release(); db.gate = null;
    const r1 = await p1;
    ok('A first retry ok same id, one formal, ck deleted once',
      r1.ok && r1.rec.id === 'rec-a' && formal(db).length === 1 &&
      db.log.filter((l) => l === 'put:rec-a').length === 1 &&
      db.log.filter((l) => l === 'delete:' + R.CHECKPOINT_ID).length === 1 &&
      !db.store.has(R.CHECKPOINT_ID));
    ok('A mutex released, pending cleared, stopping false',
      st.retrying === false && !st.pendingRaw && !st.pendingRec && st.stopping === false);
  }
  // B interleaved: first retry fails (put) after second was rejected;
  // pending transitions to pendingRec (not restored raw, not lost),
  // mutex released, follow-up retry succeeds with exactly one formal.
  {
    const db = fakeDb(); await db.dbPut(ckRec('b'));
    const st = rawState('b');
    db.gate = makeGate(); db.failPut = 1;
    const p1 = R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    const p2 = R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    const r2 = await p2;
    db.gate.release(); db.gate = null;
    const r1 = await p1;
    ok('B second rejected, first put-fails', r2.stage === 'retryInProgress' && !r1.ok && r1.stage === 'put');
    ok('B pendingRec retained same id, pendingRaw null, ck kept, mutex released',
      !!st.pendingRec && st.pendingRec.id === 'rec-b' && !st.pendingRaw &&
      db.store.has(R.CHECKPOINT_ID) && formal(db).length === 0 &&
      st.retrying === false && st.stopping === false);
    const r3 = await R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    ok('B follow-up retry ok, exactly one formal, ck cleaned',
      r3.ok && formal(db).length === 1 && formal(db)[0].id === 'rec-b' &&
      !db.store.has(R.CHECKPOINT_ID) && !st.pendingRec && st.retrying === false);
  }
  // B2 encode failure under concurrency: raw retained, mutex released.
  {
    const db = fakeDb(); await db.dbPut(ckRec('b2'));
    const st = rawState('b2'); const rawBefore = st.pendingRaw;
    const bad = { ...deps, encode: () => { throw err('EncodingError'); } };
    const [r1, r2] = await Promise.all([
      R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...bad }),
      R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...bad })]);
    ok('B2 one build-fails, other rejected; raw meta/chunks retained',
      [r1.stage, r2.stage].sort().join(',') === 'build,retryInProgress' &&
      st.pendingRaw.meta === rawBefore.meta && st.pendingRaw.chunks === chunks && formal(db).length === 0 &&
      st.retrying === false && st.stopping === false);
  }
  // C two pendingRec retries concurrent: dbPut once, one formal.
  {
    const db = fakeDb(); await db.dbPut(ckRec('c'));
    const st = recState('c');
    db.gate = makeGate();
    const p1 = R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    const p2 = R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    const p3 = R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    const [r2, r3] = await Promise.all([p2, p3]);
    ok('C triple click: 2nd and 3rd rejected', r2.stage === 'retryInProgress' && r3.stage === 'retryInProgress');
    db.gate.release(); db.gate = null;
    const r1 = await p1;
    ok('C first ok, put once, one formal same id, ck deleted',
      r1.ok && db.log.filter((l) => l === 'put:rec-c').length === 1 &&
      formal(db).length === 1 && formal(db)[0].id === 'rec-c' && !db.store.has(R.CHECKPOINT_ID));
    ok('C mutex released, pending cleared', st.retrying === false && !st.pendingRec && st.stopping === false);
  }
  // D pendingRec retry put-fails under concurrency: same object kept.
  {
    const db = fakeDb(); await db.dbPut(ckRec('d'));
    const st = recState('d'); const recBefore = st.pendingRec;
    db.gate = makeGate(); db.failPut = 1;
    const p1 = R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    const r2 = await R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    db.gate.release(); db.gate = null;
    const r1 = await p1;
    ok('D second rejected, first put-fails, pendingRec same object retained',
      r2.stage === 'retryInProgress' && !r1.ok && r1.stage === 'put' &&
      st.pendingRec === recBefore && formal(db).length === 0 &&
      db.store.has(R.CHECKPOINT_ID) && st.retrying === false);
    const r3 = await R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    ok('D retry after failure ok, one formal', r3.ok && formal(db).length === 1 && !st.pendingRec);
  }
  // E invalid sampleRate concurrent: no encode/put/delete, raw kept,
  // mutex released so a later (still invalid) retry is answered, not hung.
  {
    const db = fakeDb(); await db.dbPut(ckRec('e'));
    const st = rawState('e', null); const rawBefore = st.pendingRaw;
    let encodeCalls = 0;
    const counting = { ...deps, encode: (s) => { encodeCalls++; return deps.encode(s); } };
    const [r1, r2] = await Promise.all([
      R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...counting }),
      R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...counting })]);
    ok('E invalid sr: one unrecoverable, one rejected, zero encode/put/delete',
      [r1.stage, r2.stage].sort().join(',') === 'retryInProgress,sampleRateUnrecoverable' &&
      encodeCalls === 0 && formal(db).length === 0 &&
      !db.log.some((l) => l.startsWith('delete:')));
    ok('E raw same object retained, mutex released, stopping false',
      st.pendingRaw === rawBefore && st.retrying === false && st.stopping === false);
    const r3 = await R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...counting });
    ok('E later retry answered unrecoverable (not stuck)', r3.stage === 'sampleRateUnrecoverable' && st.retrying === false);
  }
  // F unexpected throw inside retry: retryError, mutex released.
  {
    const db = fakeDb();
    let accesses = 0;
    const st = { stopping: false, retrying: false, pendingRec: null };
    Object.defineProperty(st, 'pendingRaw', { get() {
      accesses++; if (accesses > 1) throw err('BoomError');
      return { chunks, samples, sampleRate: 48000, meta: meta('f') };
    } });
    const r1 = await R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    ok('F unexpected throw -> retryError, mutex+stopping released',
      !r1.ok && r1.stage === 'retryError' && st.retrying === false && st.stopping === false);
  }
  // G checkpoint delete failure during concurrent retry: saved once,
  // delNote warning, pending not restored, mutex released; recovery
  // dedupe then cleans checkpoint without a second formal record.
  {
    const db = fakeDb(); await db.dbPut(ckRec('g'));
    const st = rawState('g');
    db.gate = makeGate(); db.failDelete = 1;
    const p1 = R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    const r2 = await R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    db.gate.release(); db.gate = null;
    const r1 = await p1;
    ok('G saved once with delNote, pending not restored, mutex released',
      r2.stage === 'retryInProgress' && r1.ok && r1.checkpointDeleted === false && !!r1.delNote &&
      formal(db).length === 1 && !st.pendingRaw && !st.pendingRec && st.retrying === false);
    const rec = await R.coordinateRecover({ checkpointRec: db.store.get(R.CHECKPOINT_ID),
      dbPut: db.dbPut, dbDelete: db.dbDelete, dbAll: db.dbAll, verdict: deps.verdict });
    ok('G recovery dedupes by recoveryId, ck cleaned, still one formal',
      rec.alreadyRecovered === true && formal(db).length === 1 && !db.store.has(R.CHECKPOINT_ID));
  }
  console.log('test20 ' + pass + '/' + (pass + fail));
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
