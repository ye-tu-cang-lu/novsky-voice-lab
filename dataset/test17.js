'use strict';
// B-stage integration-level behaviour test (GPT round: production stop
// sequence, not hand-simulated delete failure).
// A fake IndexedDB with fault injection drives the SAME call sequence
// recorder.js uses in production:
//   saveCheckpoint (serialized queue -> dbPut checkpoint-current)
//   stopRecording: attemptStopFromChunks(waitCheckpoint, cleanup, dbPut)
//                  -> on ok, dbDelete(CHECKPOINT_ID) [delNote on failure]
//   reload: fresh in-memory state, checkpointRec = findCheckpoint(dbAll())
//   recoverBtn: recoverCheckpoint({checkpointRec, dbPut, dbDelete, dbAll})
//   retryBtn: pendingRec re-dbPut (same id) -> dbDelete(CHECKPOINT_ID)
// Faults are injected into the fake db itself, so every failure below is
// hit by the real production call path, in order.
const R = require('../recorder/reliability.js');
let pass = 0, fail = 0;
function t(name, cond) { if (cond) { pass++; console.log('PASS ' + name); } else { fail++; console.log('FAIL ' + name); } }
const err = (name) => Object.assign(new Error(name), { name });
const chunks = [new Float32Array(24000).fill(0.1)]; // 0.5s @48k
const deps = {
  encode: (smp) => ({ size: 44 + smp.length * 2, type: 'audio/wav' }),
  quality: () => ({}), verdict: () => ({ pass: true }), parse: () => []
};

// Fake IndexedDB: Map store + per-operation fault counters + call log.
function fakeDb() {
  const store = new Map();
  const log = [];
  const faults = { put: 0, del: 0, all: 0 }; // remaining injected failures
  const db = {
    store, log, faults,
    async dbPut(rec) {
      log.push('put:' + rec.id);
      if (faults.put > 0) { faults.put--; throw err('QuotaExceededError'); }
      store.set(rec.id, rec);
    },
    async dbDelete(id) {
      log.push('delete:' + id);
      if (faults.del > 0) { faults.del--; throw err('AbortError'); }
      store.delete(id);
    },
    async dbAll() {
      log.push('all');
      if (faults.all > 0) { faults.all--; throw err('UnknownError'); }
      return [...store.values()];
    },
    formal() { return R.filterFormal([...store.values()]); },
    hasCheckpoint() { return store.has(R.CHECKPOINT_ID); }
  };
  return db;
}

// One page session, mirroring recorder.js wiring/state.
function session(db, recoveryId) {
  const s = {
    saveState: { stopping: false, pendingRec: null, pendingRaw: null },
    checkpointRec: null, checkpointDeleteFailed: false,
    queue: R.createCheckpointQueue(), checkpointPromise: Promise.resolve(),
    currentRecoveryId: recoveryId, delNote: '', status: ''
  };
  // recorder.js saveCheckpoint: build rec, enqueue serialized dbPut.
  s.saveCheckpoint = () => {
    const rec = { id: R.CHECKPOINT_ID, checkpoint: true, recoveryId: s.currentRecoveryId,
      createdAt: '2027-01-01T00:00:00.000Z', text: 'x', textId: null, pinyin: null,
      parsed: [], sampleRate: 48000, durationSec: 0.5, sizeBytes: 48044,
      quality: {}, parserVersion: '2.1', wav: { size: 48044, type: 'audio/wav' } };
    s.checkpointPromise = s.queue.enqueue(async () => { await db.dbPut(rec); });
    s.checkpointPromise.catch(() => {});
    return s.checkpointPromise;
  };
  // recorder.js stopRecording: full pipeline, then checkpoint delete.
  s.stopRecording = async (formalId) => {
    s.saveState.stopping = true;
    const meta = { id: formalId, recoveryId: s.currentRecoveryId,
      createdAt: '2027-01-01T00:00:05.000Z', text: 'x', textId: null,
      pinyin: null, parserVersion: '2.1' };
    const res = await R.attemptStopFromChunks({ chunks, meta, state: s.saveState,
      dbPut: db.dbPut, getSampleRate: () => 48000,
      waitCheckpoint: async () => { try { await s.checkpointPromise; } catch (e) {} },
      cleanup: async () => ({ errors: [] }), ...deps });
    if (res.ok) {
      s.delNote = '';
      try { await db.dbDelete(R.CHECKPOINT_ID); }
      catch (e) { s.delNote = '但检查点删除失败：' + e.name + '，下次打开可能仍提示恢复，请勿重复恢复，可放弃检查点。'; }
      s.status = '已保存到本机' + s.delNote;
    } else s.status = res.message;
    return res;
  };
  // recorder.js retryBtn (pendingRec branch): same-id re-put, then delete.
  s.retryPending = async () => {
    if (!s.saveState.pendingRec) return null;
    await db.dbPut(s.saveState.pendingRec);
    const id = s.saveState.pendingRec.id;
    s.saveState.pendingRec = null;
    s.delNote = '';
    try { await db.dbDelete(R.CHECKPOINT_ID); }
    catch (e) { s.delNote = '但检查点删除失败：' + e.name + '，请勿重复恢复，可放弃检查点。'; }
    return id;
  };
  // Page load / reload: fresh memory, checkpoint rediscovered from db.
  s.reload = async () => {
    const fresh = session(db, null);
    fresh.checkpointRec = R.findCheckpoint(await db.dbAll());
    return fresh;
  };
  // recorder.js recoverBtn.
  s.recover = async () => {
    const res = await R.recoverCheckpoint({ checkpointRec: s.checkpointRec,
      dbPut: db.dbPut, dbDelete: db.dbDelete, dbAll: db.dbAll, verdict: deps.verdict });
    if (res.checkpointDeleted) { s.checkpointRec = null; s.checkpointDeleteFailed = false; }
    if (res.ok && !res.checkpointDeleted) s.checkpointDeleteFailed = true;
    s.status = res.message;
    return res;
  };
  return s;
}

(async () => {
  // ---- A. Main path: save ok -> checkpoint delete FAILS (injected in db,
  // hit by stopRecording's own dbDelete) -> reload -> recover -> one formal
  {
    const db = fakeDb();
    const s = session(db, 'uuid-A');
    await s.saveCheckpoint();
    t('A checkpoint persisted before stop', db.hasCheckpoint());
    db.faults.del = 1; // the delete inside stopRecording will fail
    const stop = await s.stopRecording('rec-uuid-A2');
    t('A formal record saved by stop', stop.ok && db.store.has('rec-uuid-A2'));
    t('A formal record persists recoveryId', db.store.get('rec-uuid-A2').recoveryId === 'uuid-A');
    t('A checkpoint delete failure surfaced as delNote, checkpoint remains',
      /检查点删除失败/.test(s.delNote) && db.hasCheckpoint());
    t('A call order: put checkpoint -> put formal -> delete checkpoint',
      db.log.join(',') === 'put:checkpoint-current,put:rec-uuid-A2,delete:checkpoint-current');
    const s2 = await s.reload(); // memory flags gone
    t('A reload rediscovers leftover checkpoint', !!s2.checkpointRec && s2.checkpointRec.recoveryId === 'uuid-A');
    const putsBefore = db.log.filter((x) => x.startsWith('put:')).length;
    const ckRecoveryId = s2.checkpointRec.recoveryId;
    const r = await s2.recover();
    t('A recovery alreadyRecovered, zero new puts',
      r.ok && r.alreadyRecovered === true &&
      db.log.filter((x) => x.startsWith('put:')).length === putsBefore);
    t('A exactly one formal record, recoveryId consistent',
      db.formal().length === 1 && db.formal()[0].id === 'rec-uuid-A2' &&
      db.formal()[0].recoveryId === ckRecoveryId);
    t('A checkpoint finally cleaned up', r.checkpointDeleted && !db.hasCheckpoint());
  }

  // ---- B. Formal put fails during stop: pendingRec kept, checkpoint kept;
  // retry same id succeeds; still exactly one formal record.
  {
    const db = fakeDb();
    const s = session(db, 'uuid-B');
    await s.saveCheckpoint();
    db.faults.put = 1; // formal dbPut inside stop fails
    const stop = await s.stopRecording('rec-uuid-B2');
    t('B stop put failure: not ok, pendingRec retained same id',
      !stop.ok && stop.stage === 'put' && s.saveState.pendingRec &&
      s.saveState.pendingRec.id === 'rec-uuid-B2' && s.saveState.pendingRec.recoveryId === 'uuid-B');
    t('B no formal record yet, checkpoint intact, stopping reset',
      db.formal().length === 0 && db.hasCheckpoint() && s.saveState.stopping === false);
    const id = await s.retryPending();
    t('B retry saves same id, checkpoint deleted, one formal record',
      id === 'rec-uuid-B2' && db.formal().length === 1 && !db.hasCheckpoint() &&
      s.saveState.pendingRec === null);
  }

  // ---- B2. Formal put fails, page reloads before retry (pendingRec lost
  // with memory): checkpoint recovery yields exactly one formal record.
  {
    const db = fakeDb();
    const s = session(db, 'uuid-B2');
    await s.saveCheckpoint();
    db.faults.put = 1;
    await s.stopRecording('rec-uuid-B22');
    const s2 = await s.reload();
    t('B2 reload: checkpoint found, no formal record', !!s2.checkpointRec && db.formal().length === 0);
    const r = await s2.recover();
    t('B2 recovery creates exactly one formal record with recoveryId, checkpoint gone',
      r.ok && !r.alreadyRecovered && db.formal().length === 1 &&
      db.formal()[0].id === 'rec-recovered-uuid-B2' &&
      db.formal()[0].recoveryId === 'uuid-B2' && !db.hasCheckpoint());
  }

  // ---- C. Recovery pre-check query (dbAll) fails: nothing written/deleted,
  // checkpoint retained; retry recovers cleanly, one formal record.
  {
    const db = fakeDb();
    const s = session(db, 'uuid-C');
    await s.saveCheckpoint();
    const s2 = await s.reload();
    db.faults.all = 1;
    const logBefore = db.log.length;
    const r1 = await s2.recover();
    t('C recovery query failure: stage=check, checkpoint retained',
      !r1.ok && r1.stage === 'check' && db.hasCheckpoint() && /检查点已保留/.test(r1.message));
    t('C query failure performed no put/delete',
      db.log.slice(logBefore).join(',') === 'all' && db.formal().length === 0);
    const r2 = await s2.recover();
    t('C retry after query failure: one formal record, checkpoint cleaned',
      r2.ok && db.formal().length === 1 && !db.hasCheckpoint());
  }

  // ---- D. Recovery put fails: checkpoint retained, no formal record;
  // retry succeeds with deterministic id, checkpoint deleted, one record.
  {
    const db = fakeDb();
    const s = session(db, 'uuid-D');
    await s.saveCheckpoint();
    const s2 = await s.reload();
    db.faults.put = 1;
    const r1 = await s2.recover();
    t('D recovery put failure: stage=put, checkpoint retained, no formal',
      !r1.ok && r1.stage === 'put' && db.hasCheckpoint() && db.formal().length === 0 &&
      /检查点已保留/.test(r1.message));
    t('D failed recovery did not attempt checkpoint delete',
      !db.log.some((x) => x.startsWith('delete:')));
    const r2 = await s2.recover();
    t('D retry: deterministic id, one formal record, checkpoint cleaned',
      r2.ok && db.formal().length === 1 && db.formal()[0].id === 'rec-recovered-uuid-D' &&
      r2.checkpointDeleted && !db.hasCheckpoint());
  }

  // ---- E. Consecutive delete failures across stop + two reload recoveries:
  // never a second formal record; third attempt finally cleans up.
  {
    const db = fakeDb();
    const s = session(db, 'uuid-E');
    await s.saveCheckpoint();
    db.faults.del = 3; // stop delete + recover delete + recover delete
    await s.stopRecording('rec-uuid-E2');
    t('E stop saved, delete failed #1, checkpoint remains',
      db.formal().length === 1 && db.hasCheckpoint());
    let sN = await s.reload();
    const r1 = await sN.recover();
    t('E reload recover delete failed #2: alreadyRecovered, warned, one formal',
      r1.ok && r1.alreadyRecovered && !r1.checkpointDeleted && db.formal().length === 1 &&
      db.hasCheckpoint());
    sN = await sN.reload();
    const r2 = await sN.recover();
    t('E reload recover delete failed #3: still one formal, checkpoint remains',
      r2.ok && r2.alreadyRecovered && !r2.checkpointDeleted && db.formal().length === 1 &&
      db.hasCheckpoint());
    sN = await sN.reload();
    const r3 = await sN.recover();
    t('E fourth attempt cleans checkpoint, exactly one formal record throughout',
      r3.ok && r3.checkpointDeleted && !db.hasCheckpoint() && db.formal().length === 1 &&
      db.formal()[0].recoveryId === 'uuid-E');
    t('E only two puts ever (checkpoint + formal), no recovery writes',
      db.log.filter((x) => x.startsWith('put:')).length === 2);
  }

  // ---- F. Checkpoint write still in flight when stop begins: stop waits
  // for the queue, checkpoint lands before formal save, order preserved.
  {
    const db = fakeDb();
    const s = session(db, 'uuid-F');
    const origPut = db.dbPut.bind(db);
    let releaseCk;
    db.dbPut = async (rec) => {
      if (rec.id === R.CHECKPOINT_ID)
        await new Promise((res) => { releaseCk = res; });
      return origPut(rec);
    };
    const ckP = s.saveCheckpoint(); // in flight, blocked
    const stopP = s.stopRecording('rec-uuid-F2');
    await new Promise((res) => setTimeout(res, 20));
    t('F stop waits for in-flight checkpoint (formal not yet written)',
      !db.store.has('rec-uuid-F2'));
    releaseCk();
    await ckP;
    const stop = await stopP;
    t('F after checkpoint lands: formal saved, checkpoint deleted, one formal',
      stop.ok && db.formal().length === 1 && !db.hasCheckpoint());
    t('F write order checkpoint before formal',
      db.log.indexOf('put:checkpoint-current') < db.log.indexOf('put:rec-uuid-F2'));
  }

  console.log('test17 ' + pass + '/' + (pass + fail));
  process.exit(fail ? 1 : 0);
})();
