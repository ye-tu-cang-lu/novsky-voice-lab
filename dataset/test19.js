'use strict';
// test19: coordinateRetrySave pendingRaw branch (success / encode failure /
// put failure / invalid sampleRate retention), checkpoint-write failure
// followed by stop (never reported as checkpoint-saved), and state
// consistency (stopping / pendingRec / pendingRaw / checkpoint) across
// stop, retry and recover failure paths. All via the production
// coordination functions in recorder/reliability.js.
const R = require('../recorder/reliability.js');
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name); } };
const err = (n) => Object.assign(new Error(n), { name: n });
function fakeDb() {
  const store = new Map(); const log = [];
  const db = { store, log, failPut: 0, failDelete: 0, failAll: 0,
    dbPut: async (r) => { log.push('put:' + r.id); if (db.failPut > 0) { db.failPut--; throw err('QuotaExceededError'); } store.set(r.id, r); },
    dbDelete: async (id) => { log.push('delete:' + id); if (db.failDelete > 0) { db.failDelete--; throw err('AbortError'); } store.delete(id); },
    dbAll: async () => { if (db.failAll > 0) { db.failAll--; throw err('UnknownError'); } return [...store.values()]; } };
  return db;
}
const deps = { encode: (s) => ({ size: s.length * 2, type: 'audio/wav' }),
  quality: () => ({ peak: 0.5 }), verdict: () => ({ pass: true }), parse: () => [] };
const chunks = [new Float32Array(24000).fill(0.1)];
const samples = new Float32Array(24000).fill(0.1);
const ckRec = (rid) => ({ id: R.CHECKPOINT_ID, checkpoint: true, recoveryId: rid,
  createdAt: '2027-01-01T00:00:00.000Z', durationSec: 0.5, sampleRate: 48000,
  quality: { peak: 0.5 }, wav: { size: 48000, type: 'audio/wav' } });
const meta = (rid) => ({ id: 'rec-' + rid, recoveryId: rid, createdAt: '2027-01-01T00:00:01.000Z' });
const formal = (db) => R.filterFormal([...db.store.values()]);
function rawState(rid, sr) { return { stopping: false, pendingRec: null,
  pendingRaw: { chunks, samples, sampleRate: arguments.length > 1 ? sr : 48000, meta: meta(rid) } }; }

(async () => {
  // A pendingRaw retry success: same id, pending cleared, ck cleaned
  {
    const db = fakeDb(); await db.dbPut(ckRec('a'));
    const st = rawState('a');
    const res = await R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    ok('A pendingRaw retry ok same id', res.ok && res.rec.id === 'rec-a' && res.rec.recoveryId === 'a');
    ok('A state cleared, stopping false', !st.pendingRaw && !st.pendingRec && st.stopping === false);
    ok('A one formal, checkpoint deleted', formal(db).length === 1 && res.checkpointDeleted === true && !db.store.has(R.CHECKPOINT_ID));
  }
  // B pendingRaw retry encode failure: raw retained, then retry succeeds
  {
    const db = fakeDb(); await db.dbPut(ckRec('b'));
    const st = rawState('b'); const rawBefore = st.pendingRaw;
    let encodeCalls = 0;
    const flaky = { ...deps, encode: (s) => { encodeCalls++; if (encodeCalls === 1) throw err('EncodingError'); return deps.encode(s); } };
    const res = await R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...flaky });
    ok('B encode fail stage=build, no formal', !res.ok && res.stage === 'build' && formal(db).length === 0);
    ok('B pendingRaw retained same meta/id/sr, pendingRec null, stopping false',
      st.pendingRaw && st.pendingRaw.meta === rawBefore.meta && st.pendingRaw.meta.id === 'rec-b' &&
      st.pendingRaw.sampleRate === 48000 && st.pendingRaw.chunks === chunks && !st.pendingRec && st.stopping === false);
    ok('B checkpoint kept, delete not attempted', db.store.has(R.CHECKPOINT_ID) && !db.log.some((l) => l.startsWith('delete:')));
    const res2 = await R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...flaky });
    ok('B second retry ok same id, one formal, ck cleaned',
      res2.ok && res2.rec.id === 'rec-b' && formal(db).length === 1 && !db.store.has(R.CHECKPOINT_ID) && !st.pendingRaw && st.stopping === false);
  }
  // C pendingRaw retry put failure -> pendingRec transition -> retry ok
  {
    const db = fakeDb(); await db.dbPut(ckRec('c')); db.failPut = 1;
    const st = rawState('c');
    const res = await R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    ok('C put fail stage=put, pendingRec same id, pendingRaw null',
      !res.ok && res.stage === 'put' && st.pendingRec && st.pendingRec.id === 'rec-c' && !st.pendingRaw && st.stopping === false);
    ok('C checkpoint kept, no formal yet', db.store.has(R.CHECKPOINT_ID) && formal(db).length === 0);
    const res2 = await R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    ok('C pendingRec retry ok, one formal, ck cleaned, state cleared',
      res2.ok && res2.rec.id === 'rec-c' && formal(db).length === 1 && !db.store.has(R.CHECKPOINT_ID) && !st.pendingRec && !st.pendingRaw);
  }
  // D invalid sampleRate: never encode/put/delete, raw object untouched
  for (const sr of [null, 0, NaN, Infinity, -48000, '48000', undefined]) {
    const db = fakeDb(); await db.dbPut(ckRec('d'));
    const st = rawState('d', sr); const rawBefore = st.pendingRaw;
    let encodeCalls = 0;
    const counting = { ...deps, encode: (s) => { encodeCalls++; return deps.encode(s); } };
    const logBefore = db.log.length;
    const res = await R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...counting });
    ok('D invalid sr ' + String(sr) + ' unrecoverable, zero encode/put/delete, raw same object, ck kept',
      !res.ok && res.stage === 'sampleRateUnrecoverable' && /暂不可恢复/.test(res.message) &&
      encodeCalls === 0 && db.log.length === logBefore && st.pendingRaw === rawBefore &&
      st.pendingRaw.chunks === chunks && st.pendingRaw.meta.id === 'rec-d' &&
      !st.pendingRec && st.stopping === false && db.store.has(R.CHECKPOINT_ID) && formal(db).length === 0);
  }
  // E checkpoint write failure, then stop: failure reported, checkpoint
  // never claimed saved; formal save still succeeds on its own merits.
  {
    const db = fakeDb(); const q = R.createCheckpointQueue(); let reported = null;
    db.failPut = 1; // checkpoint put fails
    const p = R.coordinateCheckpointWrite({ queue: q, dbPut: db.dbPut, rec: ckRec('e'),
      onError: (e) => { reported = e.name; } });
    await p.catch(() => {});
    ok('E ck write failure reported via onError, no ck in store',
      reported === 'QuotaExceededError' && !db.store.has(R.CHECKPOINT_ID));
    const st = { stopping: true, pendingRec: null, pendingRaw: null };
    const res = await R.coordinateStopSave({ chunks, meta: meta('e'), state: st, sampleRate: 48000,
      // recorder.js waitCheckpoint swallows the already-reported failure
      waitCheckpoint: async () => { try { await p; } catch (e) {} },
      dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    ok('E stop formal saved despite ck failure, one formal, state clean',
      res.ok && res.rec.id === 'rec-e' && formal(db).length === 1 &&
      !st.pendingRaw && !st.pendingRec && st.stopping === false && !db.store.has(R.CHECKPOINT_ID));
    ok('E result carries no checkpoint-saved claim', !('checkpointSaved' in res) && !/检查点已保存|检查点保存成功/.test(res.message || ''));
  }
  // E2 checkpoint write failure + formal put failure: pendingRec, no ck,
  // retry saves; nothing falsely reported along the way.
  {
    const db = fakeDb(); const q = R.createCheckpointQueue(); let reported = null;
    db.failPut = 2; // checkpoint put AND formal put fail
    const p = R.coordinateCheckpointWrite({ queue: q, dbPut: db.dbPut, rec: ckRec('e2'),
      onError: (e) => { reported = e.name; } });
    await p.catch(() => {});
    const st = { stopping: true, pendingRec: null, pendingRaw: null };
    const res = await R.coordinateStopSave({ chunks, meta: meta('e2'), state: st, sampleRate: 48000,
      waitCheckpoint: async () => { try { await p; } catch (e) {} },
      dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    ok('E2 both fail: reported, pendingRec kept, no ck, no formal, stopping false',
      reported === 'QuotaExceededError' && !res.ok && res.stage === 'put' &&
      st.pendingRec && st.pendingRec.id === 'rec-e2' && !st.pendingRaw && st.stopping === false &&
      !db.store.has(R.CHECKPOINT_ID) && formal(db).length === 0 && res.checkpointDeleted === undefined);
    const res2 = await R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    ok('E2 retry ok one formal state cleared', res2.ok && formal(db).length === 1 && !st.pendingRec && st.stopping === false);
  }
  // F stop failure paths: state consistency
  {
    // F1 encode failure at stop
    const db = fakeDb(); await db.dbPut(ckRec('f1'));
    const st = { stopping: true, pendingRec: null, pendingRaw: null };
    const bad = { ...deps, encode: () => { throw err('EncodingError'); } };
    const res = await R.coordinateStopSave({ chunks, meta: meta('f1'), state: st, sampleRate: 48000,
      dbPut: db.dbPut, dbDelete: db.dbDelete, ...bad });
    ok('F1 stop encode fail: pendingRaw kept, pendingRec null, stopping false, ck kept',
      !res.ok && res.stage === 'build' && st.pendingRaw && st.pendingRaw.meta.id === 'rec-f1' &&
      !st.pendingRec && st.stopping === false && db.store.has(R.CHECKPOINT_ID) && formal(db).length === 0);
    // F2 put failure at stop
    const db2 = fakeDb(); await db2.dbPut(ckRec('f2')); db2.failPut = 1;
    const st2 = { stopping: true, pendingRec: null, pendingRaw: null };
    const res2 = await R.coordinateStopSave({ chunks, meta: meta('f2'), state: st2, sampleRate: 48000,
      dbPut: db2.dbPut, dbDelete: db2.dbDelete, ...deps });
    ok('F2 stop put fail: pendingRec kept, pendingRaw null, stopping false, ck kept',
      !res2.ok && res2.stage === 'put' && st2.pendingRec && st2.pendingRec.id === 'rec-f2' &&
      !st2.pendingRaw && st2.stopping === false && db2.store.has(R.CHECKPOINT_ID) && formal(db2).length === 0);
    // F3 prepare failure (cleanup throws): pendingRaw with original chunks
    const db3 = fakeDb(); await db3.dbPut(ckRec('f3'));
    const st3 = { stopping: true, pendingRec: null, pendingRaw: null };
    const res3 = await R.coordinateStopSave({ chunks, meta: meta('f3'), state: st3, sampleRate: 48000,
      cleanup: async () => { throw err('InvalidStateError'); },
      dbPut: db3.dbPut, dbDelete: db3.dbDelete, ...deps });
    ok('F3 stop prepare fail: pendingRaw chunks kept, stopping false, ck kept, no formal',
      !res3.ok && res3.stage === 'prepare' && st3.pendingRaw && st3.pendingRaw.chunks === chunks &&
      !st3.pendingRec && st3.stopping === false && db3.store.has(R.CHECKPOINT_ID) && formal(db3).length === 0);
  }
  // G recover failure paths: checkpoint/data consistency
  {
    // G1 dbAll (check) failure: zero put/delete, ck kept, retry recovers
    const db = fakeDb(); await db.dbPut(ckRec('g1')); db.failAll = 1;
    const logBefore = db.log.length;
    const res = await R.coordinateRecover({ checkpointRec: ckRec('g1'), dbPut: db.dbPut, dbDelete: db.dbDelete, dbAll: db.dbAll, verdict: deps.verdict });
    ok('G1 recover check fail: stage=check, zero put/delete, ck kept',
      !res.ok && res.stage === 'check' && res.checkpointDeleted === false &&
      db.log.length === logBefore && db.store.has(R.CHECKPOINT_ID) && formal(db).length === 0);
    const res2 = await R.coordinateRecover({ checkpointRec: R.findCheckpoint(await db.dbAll()),
      dbPut: db.dbPut, dbDelete: db.dbDelete, dbAll: db.dbAll, verdict: deps.verdict });
    ok('G1 retry recover ok one formal ck cleaned', res2.ok && formal(db).length === 1 && !db.store.has(R.CHECKPOINT_ID));
    // G2 recover put failure: delete not attempted, ck kept
    const db2 = fakeDb(); await db2.dbPut(ckRec('g2')); db2.failPut = 1;
    const r2 = await R.coordinateRecover({ checkpointRec: ckRec('g2'), dbPut: db2.dbPut, dbDelete: db2.dbDelete, dbAll: db2.dbAll, verdict: deps.verdict });
    ok('G2 recover put fail: stage=put, ck kept, no delete, no formal',
      !r2.ok && r2.stage === 'put' && r2.checkpointDeleted === false && db2.store.has(R.CHECKPOINT_ID) &&
      !db2.log.some((l) => l.startsWith('delete:')) && formal(db2).length === 0);
    // G3 recover delete failure: formal saved, ck kept, re-recover dedupes
    const db3 = fakeDb(); await db3.dbPut(ckRec('g3')); db3.failDelete = 1;
    const r3 = await R.coordinateRecover({ checkpointRec: ckRec('g3'), dbPut: db3.dbPut, dbDelete: db3.dbDelete, dbAll: db3.dbAll, verdict: deps.verdict });
    ok('G3 recover delete fail: ok but ck kept, one formal',
      r3.ok && r3.stage === 'delete' && r3.checkpointDeleted === false && db3.store.has(R.CHECKPOINT_ID) && formal(db3).length === 1);
    const r4 = await R.coordinateRecover({ checkpointRec: R.findCheckpoint(await db3.dbAll()),
      dbPut: db3.dbPut, dbDelete: db3.dbDelete, dbAll: db3.dbAll, verdict: deps.verdict });
    ok('G3 re-recover alreadyRecovered, still one formal, ck cleaned',
      r4.alreadyRecovered === true && formal(db3).length === 1 && !db3.store.has(R.CHECKPOINT_ID));
  }
  // H retry with nothing pending: explicit no-op, state untouched
  {
    const db = fakeDb();
    const st = { stopping: false, pendingRec: null, pendingRaw: null };
    const res = await R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    ok('H no pending retry no-op', !res.ok && res.stage === 'noPending' && db.log.length === 0 && st.stopping === false);
  }
  // I pendingRaw retry ok but checkpoint delete fails -> recover dedupes
  {
    const db = fakeDb(); await db.dbPut(ckRec('i')); db.failDelete = 1;
    const st = rawState('i');
    const res = await R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    ok('I retry saved, ck delete failed warned, pending cleared, stopping false',
      res.ok && res.checkpointDeleted === false && /检查点删除失败/.test(res.delNote) &&
      db.store.has(R.CHECKPOINT_ID) && !st.pendingRaw && !st.pendingRec && st.stopping === false && formal(db).length === 1);
    const rec = await R.coordinateRecover({ checkpointRec: R.findCheckpoint(await db.dbAll()),
      dbPut: db.dbPut, dbDelete: db.dbDelete, dbAll: db.dbAll, verdict: deps.verdict });
    ok('I recover dedupe by recoveryId, one formal, ck cleaned',
      rec.alreadyRecovered === true && formal(db).length === 1 && formal(db)[0].id === 'rec-i' && !db.store.has(R.CHECKPOINT_ID));
  }
  console.log(`test19 ${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
})();
