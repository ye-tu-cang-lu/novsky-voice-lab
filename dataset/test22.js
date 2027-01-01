'use strict';
// test22: beforeunload leave protection while retrying. coordinateRetrySave
// clears pending, then asynchronously deletes the checkpoint while
// state.retrying is still true; shouldWarnBeforeUnload must still warn in
// that window, must not warn when idle, and recorder.js production
// beforeunload must actually pass saveState.retrying (GPT round).
const fs = require('fs');
const path = require('path');
const R = require('../recorder/reliability.js');
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name); } };
const err = (n) => Object.assign(new Error(n), { name: n });
const tick = () => new Promise((r) => setImmediate(r));
function fakeDb() {
  const store = new Map(); const log = [];
  const db = { store, log, deleteGate: null,
    dbPut: async (r) => { log.push('put:' + r.id); store.set(r.id, r); },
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
const ckRec = (rid) => ({ id: R.CHECKPOINT_ID, checkpoint: true, recoveryId: rid,
  createdAt: '2027-01-01T00:00:00.000Z', durationSec: 0.5, sampleRate: 48000,
  quality: { peak: 0.5 }, wav: { size: 48000, type: 'audio/wav' } });
// Exactly the state shape recorder.js beforeunload passes in.
const unloadState = (st) => ({ recording: false, stopping: st.stopping,
  pendingRec: st.pendingRec, pendingRaw: st.pendingRaw, retrying: st.retrying });

(async () => {
  // A: pure logic — retrying alone warns even with pending cleared
  ok('retrying=true pending cleared warns', R.shouldWarnBeforeUnload(
    { recording: false, stopping: false, pendingRec: null, pendingRaw: null, retrying: true }) === true);
  ok('retrying=false idle no warn', R.shouldWarnBeforeUnload(
    { recording: false, stopping: false, pendingRec: null, pendingRaw: null, retrying: false }) === false);
  ok('empty state no warn', R.shouldWarnBeforeUnload({}) === false);
  ok('null state no warn', R.shouldWarnBeforeUnload(null) === false);
  ok('recording still warns', R.shouldWarnBeforeUnload({ recording: true }) === true);
  ok('stopping still warns', R.shouldWarnBeforeUnload({ stopping: true }) === true);
  ok('pendingRec still warns', R.shouldWarnBeforeUnload({ pendingRec: {} }) === true);
  ok('pendingRaw still warns', R.shouldWarnBeforeUnload({ pendingRaw: {} }) === true);

  // B: real window — pendingRec retry, checkpoint delete gated open:
  // pending cleared + retrying held => beforeunload state must warn.
  {
    const db = fakeDb(); db.store.set(R.CHECKPOINT_ID, ckRec('rid-b'));
    const rec = { id: 'rec-b', recoveryId: 'rid-b', createdAt: '2027-01-01T00:00:00.000Z',
      durationSec: 0.5, sampleRate: 48000, wav: { size: 48000, type: 'audio/wav' } };
    const st = { stopping: false, pendingRec: rec, pendingRaw: null, retrying: false };
    db.deleteGate = makeGate();
    const p = R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    await tick(); await tick();
    ok('B pending cleared in delete window', st.pendingRec === null && st.pendingRaw === null);
    ok('B retrying held in delete window', st.retrying === true);
    ok('B beforeunload warns in delete window', R.shouldWarnBeforeUnload(unloadState(st)) === true);
    db.deleteGate.release();
    const r = await p;
    ok('B retry ok, checkpoint cleaned', r.ok === true && !db.store.has(R.CHECKPOINT_ID));
    ok('B no warn after retry done', st.retrying === false && R.shouldWarnBeforeUnload(unloadState(st)) === false);
  }

  // C: same window via pendingRaw retry path
  {
    const db = fakeDb(); db.store.set(R.CHECKPOINT_ID, ckRec('rid-c'));
    const meta = { id: 'rec-c', recoveryId: 'rid-c', createdAt: '2027-01-01T00:00:00.000Z' };
    const st = { stopping: false, pendingRec: null,
      pendingRaw: { chunks, samples: chunks[0], sampleRate: 48000, meta }, retrying: false };
    db.deleteGate = makeGate();
    const p = R.coordinateRetrySave({ state: st, dbPut: db.dbPut, dbDelete: db.dbDelete, ...deps });
    await tick(); await tick();
    ok('C pendingRaw cleared in delete window', st.pendingRaw === null && st.pendingRec === null);
    ok('C beforeunload warns in delete window', st.retrying === true &&
      R.shouldWarnBeforeUnload(unloadState(st)) === true);
    db.deleteGate.release();
    const r = await p;
    ok('C retry ok, no warn after', r.ok === true && st.retrying === false &&
      R.shouldWarnBeforeUnload(unloadState(st)) === false);
  }

  // D: retry failure releases mutex; pending retained still warns
  {
    const db = fakeDb(); db.store.set(R.CHECKPOINT_ID, ckRec('rid-d'));
    const rec = { id: 'rec-d', recoveryId: 'rid-d', wav: { size: 1, type: 'audio/wav' } };
    const st = { stopping: false, pendingRec: rec, pendingRaw: null, retrying: false };
    const failPut = async () => { throw err('QuotaExceededError'); };
    const r = await R.coordinateRetrySave({ state: st, dbPut: failPut, dbDelete: db.dbDelete, ...deps });
    ok('D retry failed, mutex released', r.ok === false && st.retrying === false);
    ok('D pending retained warns', st.pendingRec === rec &&
      R.shouldWarnBeforeUnload(unloadState(st)) === true);
  }

  // E: production wiring — recorder.js beforeunload passes saveState.retrying
  const src = fs.readFileSync(path.join(__dirname, '..', 'recorder', 'recorder.js'), 'utf8');
  const line = src.split('\n').find((l) => l.includes("addEventListener('beforeunload'")) || '';
  ok('E recorder beforeunload passes retrying', /retrying:\s*saveState\.retrying/.test(line));
  ok('E recorder beforeunload uses shouldWarnBeforeUnload', /shouldWarnBeforeUnload\(/.test(line));
  ok('E recorder beforeunload keeps pending fields',
    /pendingRec:\s*saveState\.pendingRec/.test(line) && /pendingRaw:\s*saveState\.pendingRaw/.test(line));

  console.log(`test22 ${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
