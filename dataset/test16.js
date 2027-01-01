'use strict';
// B-stage: normal-stop formal record persists recoveryId; if checkpoint
// deletion fails after that save, reload recovery must match the existing
// formal record BY recoveryId (its id is rec-<uuid>, not the recovered
// id) and only clean up the checkpoint -- never create a second record.
// Fake db, real execution of attemptStopFromChunks + recoverCheckpoint.
const fs = require('fs');
const path = require('path');
const R = require('../recorder/reliability.js');
let pass = 0, fail = 0;
function t(name, cond) { if (cond) { pass++; console.log('PASS ' + name); } else { fail++; console.log('FAIL ' + name); } }
const err = (name) => Object.assign(new Error(name), { name });
const chunks = [new Float32Array(24000).fill(0.1)];
const deps = {
  encode: (smp) => ({ size: 44 + smp.length * 2, type: 'audio/wav' }),
  quality: () => ({}), verdict: () => ({ pass: true }), parse: () => []
};

(async () => {
  // recorder.js wires currentRecoveryId into the normal-stop meta
  const recorderSrc = fs.readFileSync(path.join(__dirname, '..', 'recorder', 'recorder.js'), 'utf8');
  t('recorder normal-stop meta carries recoveryId: currentRecoveryId',
    /recoveryId: currentRecoveryId/.test(recorderSrc));

  // 1) checkpoint written during recording, then normal stop saves formal
  const store = new Map();
  const dbPut = async (r) => { store.set(r.id, r); };
  const dbAll = async () => [...store.values()];
  const ck = { id: R.CHECKPOINT_ID, checkpoint: true, recoveryId: 'uuid-1',
    createdAt: '2027-01-01T00:00:00.000Z', durationSec: 0.5, quality: {},
    wav: { size: 10, type: 'audio/wav' } };
  store.set(ck.id, ck);
  const st = { stopping: true, pendingRec: null, pendingRaw: null };
  const meta = { id: 'rec-uuid-2', recoveryId: 'uuid-1',
    createdAt: '2027-01-01T00:00:05.000Z', text: 'x', textId: null, pinyin: null, parserVersion: '2.1' };
  const stop = await R.attemptStopFromChunks({ chunks, sampleRate: 48000, meta, state: st, dbPut, ...deps });
  t('normal stop saves formal record', stop.ok && store.has('rec-uuid-2'));
  t('formal record persists recoveryId field', store.get('rec-uuid-2').recoveryId === 'uuid-1');

  // 2) checkpoint deletion after the save fails -> checkpoint remains
  const delFail = async () => { throw err('AbortError'); };
  let delErr = null;
  try { await delFail(R.CHECKPOINT_ID); } catch (e) { delErr = e; }
  t('checkpoint delete failed, checkpoint remains', !!delErr && store.has(R.CHECKPOINT_ID));

  // 3) simulate reload: checkpoint found, user clicks recover.
  //    Formal id rec-uuid-2 != recovered id rec-recovered-uuid-1, so only
  //    the recoveryId match can prevent a duplicate.
  const found = R.findCheckpoint(await dbAll());
  t('reload finds leftover checkpoint', !!found && found.recoveryId === 'uuid-1');
  let putCalls = 0;
  const countingPut = async (r) => { putCalls++; store.set(r.id, r); };
  const dbDelete = async (id) => { store.delete(id); };
  const r1 = await R.recoverCheckpoint({ checkpointRec: found, dbPut: countingPut, dbAll, dbDelete, verdict: deps.verdict });
  const formal1 = R.filterFormal(await dbAll());
  t('recovery matches existing formal by recoveryId, no new write',
    r1.ok && r1.alreadyRecovered === true && putCalls === 0);
  t('exactly one formal record after reload recovery',
    formal1.length === 1 && formal1[0].id === 'rec-uuid-2');
  t('checkpoint cleaned up by recovery', r1.checkpointDeleted && !store.has(R.CHECKPOINT_ID));

  // 4) same, but cleanup delete fails again during recovery: still no dup
  store.set(ck.id, ck);
  const r2 = await R.recoverCheckpoint({ checkpointRec: ck, dbPut: countingPut, dbAll,
    dbDelete: delFail, verdict: deps.verdict });
  t('recovery cleanup delete fails: alreadyRecovered, warned, no write',
    r2.ok && r2.alreadyRecovered === true && !r2.checkpointDeleted && putCalls === 0 &&
    /未重复创建/.test(r2.message));
  const r3 = await R.recoverCheckpoint({ checkpointRec: ck, dbPut: countingPut, dbAll, dbDelete, verdict: deps.verdict });
  t('third recovery attempt cleans up, still one formal record',
    r3.ok && r3.checkpointDeleted && putCalls === 0 &&
    R.filterFormal(await dbAll()).length === 1);

  // 5) a formal record with a DIFFERENT recoveryId does not block recovery
  const store2 = new Map();
  store2.set('rec-other', { id: 'rec-other', recoveryId: 'uuid-9', durationSec: 1, quality: {} });
  store2.set(ck.id, ck);
  const r4 = await R.recoverCheckpoint({ checkpointRec: ck,
    dbPut: async (r) => { store2.set(r.id, r); },
    dbAll: async () => [...store2.values()],
    dbDelete: async (id) => { store2.delete(id); }, verdict: deps.verdict });
  t('different recoveryId: checkpoint recovered as new formal record',
    r4.ok && !r4.alreadyRecovered && store2.has('rec-recovered-uuid-1') &&
    R.filterFormal([...store2.values()]).length === 2);
  t('recovered formal record itself persists recoveryId',
    store2.get('rec-recovered-uuid-1').recoveryId === 'uuid-1' &&
    !('checkpoint' in store2.get('rec-recovered-uuid-1')));

  console.log('test16 ' + pass + '/' + (pass + fail));
  process.exit(fail ? 1 : 0);
})();
