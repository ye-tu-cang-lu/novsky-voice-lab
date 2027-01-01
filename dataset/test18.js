'use strict';
// test18: production coordination functions (same code recorder.js calls):
// coordinateCheckpointWrite / coordinateStopSave / coordinateRetrySave /
// coordinateRecover. No reimplemented session/stop logic in this test.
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
const ckRec = (rid) => ({ id: R.CHECKPOINT_ID, checkpoint: true, recoveryId: rid,
  createdAt: '2027-01-01T00:00:00.000Z', durationSec: 0.5, sampleRate: 48000,
  quality: { peak: 0.5 }, wav: { size: 48000, type: 'audio/wav' } });
const meta = (rid) => ({ id: 'rec-' + rid, recoveryId: rid, createdAt: '2027-01-01T00:00:01.000Z' });
const formal = (db) => R.filterFormal([...db.store.values()]);

(async () => {
  // A normal chain: checkpoint write -> stop save -> checkpoint cleaned
  {
    const db = fakeDb(); const q = R.createCheckpointQueue();
    const p = R.coordinateCheckpointWrite({ queue: q, dbPut: db.dbPut, rec: ckRec('a') });
    const st = { stopping: true, pendingRec: null, pendingRaw: null };
    const res = await R.coordinateStopSave({ chunks, meta: meta('a'), state: st, sampleRate: 48000,
      waitCheckpoint: () => p, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    ok('A stop ok + checkpoint deleted', res.ok && res.checkpointDeleted === true && !db.store.has(R.CHECKPOINT_ID));
    ok('A one formal, recoveryId consistent', formal(db).length === 1 && formal(db)[0].recoveryId === 'a');
    ok('A write order ck->formal->delete', db.log.join(',') === 'put:checkpoint-current,put:rec-a,delete:checkpoint-current');
  }
  // B delete failure -> reload -> recover dedupe -> cleanup
  {
    const db = fakeDb(); const q = R.createCheckpointQueue();
    await R.coordinateCheckpointWrite({ queue: q, dbPut: db.dbPut, rec: ckRec('b') });
    db.failDelete = 1;
    const st = { stopping: true, pendingRec: null, pendingRaw: null };
    const res = await R.coordinateStopSave({ chunks, meta: meta('b'), state: st, sampleRate: 48000,
      dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    ok('B saved, delete failed warned, ck kept', res.ok && res.checkpointDeleted === false && /检查点删除失败/.test(res.delNote) && db.store.has(R.CHECKPOINT_ID));
    // reload: fresh state, re-read checkpoint from db
    const found = R.findCheckpoint(await db.dbAll());
    const putsBefore = db.log.filter((l) => l.startsWith('put:')).length;
    const rec = await R.coordinateRecover({ checkpointRec: found, dbPut: db.dbPut, dbDelete: db.dbDelete, dbAll: db.dbAll, verdict: deps.verdict });
    ok('B recover alreadyRecovered zero new put', rec.alreadyRecovered === true && db.log.filter((l) => l.startsWith('put:')).length === putsBefore);
    ok('B exactly one formal, ck cleaned', formal(db).length === 1 && formal(db)[0].recoveryId === 'b' && !db.store.has(R.CHECKPOINT_ID));
  }
  // C consecutive delete failures x3 then cleanup, still one formal
  {
    const db = fakeDb(); await db.dbPut(ckRec('c')); db.failDelete = 3;
    const st = { stopping: true, pendingRec: null, pendingRaw: null };
    const res = await R.coordinateStopSave({ chunks, meta: meta('c'), state: st, sampleRate: 48000,
      dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    let last;
    for (let i = 0; i < 2; i++)
      last = await R.coordinateRecover({ checkpointRec: R.findCheckpoint(await db.dbAll()),
        dbPut: db.dbPut, dbDelete: db.dbDelete, dbAll: db.dbAll, verdict: deps.verdict });
    ok('C delete fails x3, one formal, ck kept', !res.checkpointDeleted && last.checkpointDeleted === false && formal(db).length === 1 && db.store.has(R.CHECKPOINT_ID));
    const fin = await R.coordinateRecover({ checkpointRec: R.findCheckpoint(await db.dbAll()),
      dbPut: db.dbPut, dbDelete: db.dbDelete, dbAll: db.dbAll, verdict: deps.verdict });
    ok('C eventual cleanup, still one formal', fin.checkpointDeleted === true && formal(db).length === 1 && !db.store.has(R.CHECKPOINT_ID));
  }
  // D formal put failure -> coordinateRetrySave same id + ck cleanup
  {
    const db = fakeDb(); await db.dbPut(ckRec('d')); db.failPut = 1;
    const st = { stopping: true, pendingRec: null, pendingRaw: null };
    const res = await R.coordinateStopSave({ chunks, meta: meta('d'), state: st, sampleRate: 48000,
      dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    ok('D put fail pendingRec kept, ck kept', !res.ok && st.pendingRec && st.pendingRec.id === 'rec-d' && db.store.has(R.CHECKPOINT_ID));
    const retry = await R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    ok('D retry same id saved, ck cleaned, one formal', retry.ok && retry.rec.id === 'rec-d' && formal(db).length === 1 && !db.store.has(R.CHECKPOINT_ID) && !st.pendingRec);
  }
  // E recover without prior formal (crash during recording)
  {
    const db = fakeDb(); await db.dbPut(ckRec('e'));
    const rec = await R.coordinateRecover({ checkpointRec: R.findCheckpoint(await db.dbAll()),
      dbPut: db.dbPut, dbDelete: db.dbDelete, dbAll: db.dbAll, verdict: deps.verdict });
    ok('E recovered deterministic id + recoveryId', rec.ok && rec.rec.id === 'rec-recovered-e' && rec.rec.recoveryId === 'e' && formal(db).length === 1 && !db.store.has(R.CHECKPOINT_ID));
  }
  // F checkpoint write failure reported via onError, queue not broken
  {
    const db = fakeDb(); const q = R.createCheckpointQueue(); let reported = null;
    db.failPut = 1;
    await R.coordinateCheckpointWrite({ queue: q, dbPut: db.dbPut, rec: ckRec('f'), onError: (e) => { reported = e.name; } }).catch(() => {});
    await R.coordinateCheckpointWrite({ queue: q, dbPut: db.dbPut, rec: ckRec('f') });
    ok('F ck write failure reported, next write succeeds', reported === 'QuotaExceededError' && db.store.has(R.CHECKPOINT_ID));
  }
  console.log(`test18 ${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
})();
