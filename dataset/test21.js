'use strict';
// test21: start entry race while retrying. coordinateRetrySave clears
// pending, then asynchronously deletes the checkpoint while
// state.retrying is still true; startBlockReason must block start in
// that window (GPT round), recorder.js must pass retrying + show the
// retrying prompt, and start must be allowed again only after the
// mutex is released and no other blocker remains. Gated dbDelete
// holds the cleanup window open deterministically.
const fs = require('fs');
const path = require('path');
const R = require('../recorder/reliability.js');
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name); } };
const err = (n) => Object.assign(new Error(n), { name: n });
const tick = () => new Promise((r) => setImmediate(r));
function fakeDb() {
  const store = new Map(); const log = [];
  const db = { store, log, failPut: 0, deleteGate: null,
    dbPut: async (r) => { log.push('put:' + r.id);
      if (db.failPut > 0) { db.failPut--; throw err('QuotaExceededError'); }
      store.set(r.id, r); },
    dbDelete: async (id) => { log.push('delete:' + id);
      if (db.deleteGate) await db.deleteGate.promise;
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
const formal = (db) => R.filterFormal([...db.store.values()]);
// Exactly the state shape recorder.js startRecording passes in.
const startState = (st) => ({ recording: false, starting: false, stopping: st.stopping,
  retrying: st.retrying, pendingRec: st.pendingRec, pendingRaw: st.pendingRaw,
  checkpointRec: null, initialized: true });

(async () => {
  // A retrying alone blocks, with its own reason (not busy/pending).
  ok('A reason retrying', R.startBlockReason({ initialized: true, retrying: true }) === 'retrying');
  ok('A canStart false while retrying', R.canStart({ initialized: true, retrying: true }) === false);
  ok('A retrying wins over pending (accurate prompt during retry)',
    R.startBlockReason({ initialized: true, retrying: true, pendingRec: {} }) === 'retrying');
  ok('A idle still null / canStart', R.startBlockReason({ initialized: true }) === null &&
    R.canStart({ initialized: true }) === true);

  // B pendingRec retry: pending cleared, checkpoint delete gated open.
  {
    const db = fakeDb(); await db.dbPut(ckRec('b'));
    const st = { stopping: false, retrying: false, pendingRaw: null,
      pendingRec: { id: 'rec-b', recoveryId: 'b', createdAt: '2027-01-01T00:00:01.000Z',
        durationSec: 0.5, sampleRate: 48000, wav: { size: 48000, type: 'audio/wav' } } };
    db.deleteGate = makeGate();
    const p = R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    await tick(); await tick();
    ok('B pending cleared while delete pending, retrying held',
      !st.pendingRec && !st.pendingRaw && st.retrying === true &&
      db.log.includes('delete:' + R.CHECKPOINT_ID) && db.store.has(R.CHECKPOINT_ID));
    ok('B start blocked in delete window (reason retrying, canStart false)',
      R.startBlockReason(startState(st)) === 'retrying' && R.canStart(startState(st)) === false);
    db.deleteGate.release(); db.deleteGate = null;
    const r = await p;
    ok('B retry ok, ck deleted, one formal', r.ok && r.checkpointDeleted === true &&
      formal(db).length === 1 && !db.store.has(R.CHECKPOINT_ID));
    ok('B after release start allowed', st.retrying === false &&
      R.startBlockReason(startState(st)) === null && R.canStart(startState(st)) === true);
  }

  // C pendingRaw retry: same delete window after re-encode + save.
  {
    const db = fakeDb(); await db.dbPut(ckRec('c'));
    const st = { stopping: false, retrying: false, pendingRec: null,
      pendingRaw: { chunks, samples, sampleRate: 48000,
        meta: { id: 'rec-c', recoveryId: 'c', createdAt: '2027-01-01T00:00:01.000Z' } } };
    db.deleteGate = makeGate();
    const p = R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    await tick(); await tick(); await tick();
    ok('C pendingRaw cleared, retrying held during delete',
      !st.pendingRaw && !st.pendingRec && st.retrying === true && db.store.has(R.CHECKPOINT_ID));
    ok('C start blocked in delete window',
      R.startBlockReason(startState(st)) === 'retrying' && R.canStart(startState(st)) === false);
    db.deleteGate.release(); db.deleteGate = null;
    const r = await p;
    ok('C retry ok same id, one formal, start allowed after release',
      r.ok && r.rec.id === 'rec-c' && formal(db).length === 1 && st.retrying === false &&
      R.startBlockReason(startState(st)) === null && R.canStart(startState(st)) === true);
  }

  // D retry failure releases mutex but pending still blocks start.
  {
    const db = fakeDb(); await db.dbPut(ckRec('d')); db.failPut = 1;
    const st = { stopping: false, retrying: false, pendingRaw: null,
      pendingRec: { id: 'rec-d', recoveryId: 'd', durationSec: 0.5, sampleRate: 48000,
        wav: { size: 48000, type: 'audio/wav' } } };
    const r = await R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    ok('D put fails, mutex released, pending retained blocks start',
      !r.ok && st.retrying === false && !!st.pendingRec &&
      R.startBlockReason(startState(st)) === 'pending' && R.canStart(startState(st)) === false);
  }

  // E other blockers still win/remain after retrying clears.
  ok('E checkpoint still blocks after retry', R.startBlockReason(
    { initialized: true, retrying: false, checkpointRec: {} }) === 'checkpoint');
  ok('E init still first', R.startBlockReason(
    { initialized: false, retrying: true }) === 'init');

  // F production wiring: recorder.js passes retrying into
  // startBlockReason and has the retrying prompt (button/entry agree).
  const src = fs.readFileSync(path.join(__dirname, '..', 'recorder', 'recorder.js'), 'utf8');
  ok('F recorder passes retrying to startBlockReason',
    /startBlockReason\(\{[^}]*retrying:\s*saveState\.retrying/.test(src));
  ok('F recorder retrying prompt present',
    src.includes("reason === 'retrying'") && src.includes('正在重试保存上一条录音'));

  console.log('test21 ' + pass + '/' + (pass + fail));
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
