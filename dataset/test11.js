'use strict';
// B-stage round-2 behavior tests: pending guard, deterministic recovery id
// across refresh (fake db, recover twice -> one formal record), encode
// failure state machine (fake encode throws -> pendingRaw kept, stopping reset).
const R = require('../recorder/reliability.js');
let pass = 0, fail = 0;
function t(name, cond) { if (cond) { pass++; console.log('PASS ' + name); } else { fail++; console.log('FAIL ' + name); } }

(async () => {
  // 1) pending guard
  t('canStart blocked by pendingRec', !R.canStart({ pendingRec: { id: 'a' } }));
  t('canStart blocked by pendingRaw', !R.canStart({ pendingRaw: { samples: [] } }));
  t('canStart idle with null pendings', R.canStart({ recording: false, stopping: false, pendingRec: null, pendingRaw: null }));
  t('beforeunload warns pendingRaw', R.shouldWarnBeforeUnload({ pendingRaw: {} }));

  // 2) deterministic recovery id + cross-refresh idempotence with fake db
  const store = new Map();
  const dbPut = async (r) => { store.set(r.id, r); };
  const dbDelete = async (id) => { store.delete(id); };
  const dbAll = async () => [...store.values()];
  const ck = { id: 'checkpoint-current', checkpoint: true, recoveryId: 'abc-123', createdAt: '2027-01-01T00:00:00.000Z', durationSec: 5, quality: {}, wav: { size: 10, type: 'audio/wav' } };
  t('recovered id deterministic', R.recoveredIdFor(ck) === 'rec-recovered-abc-123');
  t('legacy checkpoint derives from createdAt', R.recoveredIdFor({ createdAt: '2027-01-01T00:00:00.000Z' }) === 'rec-recovered-legacy-2027-01-01T00-00-00-000Z');
  store.set(ck.id, ck);
  // First recovery: formal write succeeds, checkpoint delete fails (simulated)
  const r1 = await R.recoverCheckpoint({ checkpointRec: ck, dbPut, dbAll, dbDelete: async () => { throw Object.assign(new Error('x'), { name: 'AbortError' }); } });
  t('first recovery ok, delete failed', r1.ok && !r1.checkpointDeleted);
  // Simulate refresh: fresh call, checkpoint still present, same checkpointRec
  const r2 = await R.recoverCheckpoint({ checkpointRec: ck, dbPut, dbAll, dbDelete });
  const formal = [...store.values()].filter((r) => !R.isCheckpoint(r));
  t('second recovery alreadyRecovered', r2.ok && r2.alreadyRecovered === true);
  t('only one formal record after two recoveries', formal.length === 1 && formal[0].id === 'rec-recovered-abc-123');
  t('checkpoint cleaned on second recovery', !store.has('checkpoint-current'));
  // Even without dbAll check, same deterministic id overwrites, no duplicate
  const store2 = new Map(); const put2 = async (r) => store2.set(r.id, r);
  await R.recoverCheckpoint({ checkpointRec: ck, dbPut: put2, dbDelete: async () => {} });
  await R.recoverCheckpoint({ checkpointRec: ck, dbPut: put2, dbDelete: async () => {} });
  t('deterministic id overwrite no duplicate (no dbAll)', store2.size === 1);

  // 3) encode failure state machine
  const samples = new Float32Array(4800);
  const meta = { id: 'rec-x', createdAt: '2027-01-01T00:00:00.000Z', text: 'hi' };
  const state = { stopping: true, pendingRec: null, pendingRaw: null };
  const bad = await R.attemptStopSave({
    samples, sampleRate: 48000, meta, state,
    encode: () => { throw Object.assign(new Error('boom'), { name: 'EncodingError' }); },
    quality: () => ({}), verdict: () => ({ pass: true }), parse: () => [],
    dbPut: async () => { throw new Error('should not be called'); }
  });
  t('encode failure stage build', !bad.ok && bad.stage === 'build');
  t('encode failure keeps pendingRaw samples+meta', !!state.pendingRaw && state.pendingRaw.samples === samples && state.pendingRaw.meta.id === 'rec-x');
  t('encode failure stopping reset', state.stopping === false);
  t('encode failure message mentions retry', /重试保存/.test(bad.message));
  // Retry re-encode succeeds, same id, pendings cleared
  state.stopping = true;
  const saved = [];
  const good = await R.attemptStopSave({
    samples: state.pendingRaw.samples, sampleRate: 48000, meta: state.pendingRaw.meta, state,
    encode: () => ({ size: 100, type: 'audio/wav' }),
    quality: () => ({}), verdict: () => ({ pass: true }), parse: () => [{ a: 1 }],
    dbPut: async (r) => saved.push(r)
  });
  t('retry encode+save ok same id', good.ok && saved.length === 1 && saved[0].id === 'rec-x' && saved[0].durationSec === 0.1);
  t('retry success clears pendings, stopping reset', !state.pendingRaw && !state.pendingRec && state.stopping === false);
  // Put failure keeps pendingRec, stopping reset
  const state2 = { stopping: true, pendingRec: null, pendingRaw: null };
  const putFail = await R.attemptStopSave({
    samples, sampleRate: 48000, meta, state: state2,
    encode: () => ({ size: 100, type: 'audio/wav' }),
    quality: () => ({}), verdict: () => ({ pass: true }), parse: () => [],
    dbPut: async () => { throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); }
  });
  t('put failure keeps pendingRec', !putFail.ok && putFail.stage === 'put' && state2.pendingRec && state2.pendingRec.id === 'rec-x' && !state2.pendingRaw);
  t('put failure stopping reset', state2.stopping === false);
  // quality/parse throw also build stage
  const state3 = { stopping: true, pendingRec: null, pendingRaw: null };
  const qFail = await R.attemptStopSave({
    samples, sampleRate: 48000, meta, state: state3,
    encode: () => ({ size: 1, type: 'audio/wav' }),
    quality: () => { throw new Error('q'); }, verdict: () => ({}), parse: () => [],
    dbPut: async () => {}
  });
  t('quality failure build stage pendingRaw', !qFail.ok && qFail.stage === 'build' && !!state3.pendingRaw && state3.stopping === false);

  console.log('test11 ' + pass + '/' + (pass + fail));
  process.exit(fail ? 1 : 0);
})();
