'use strict';
// Behavior tests: real execution with fake objects, no source regex.
const R = require('../recorder/reliability.js');
let pass = 0, fail = 0;
function t(name, cond) { cond ? pass++ : fail++; console.log((cond ? 'PASS ' : 'FAIL ') + name); }
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // 1) cleanup: every step attempted even when each one throws/rejects
  {
    const calls = [];
    const boom = (n) => () => { calls.push(n); throw new Error(n); };
    const res = await R.cleanupResources({
      processor: { disconnect: boom('processor') },
      source: { disconnect: boom('source') },
      stream: { getTracks: () => [
        { stop: boom('track0') },
        { stop: () => calls.push('track1') }
      ] },
      audioCtx: { close: async () => { calls.push('close'); throw new Error('close'); } }
    });
    t('cleanup all steps attempted', calls.join(',') === 'processor,source,track0,track1,close');
    t('cleanup errors collected per step', res.errors.map((e) => e.step).join(',') ===
      'processor.disconnect,source.disconnect,track.stop[0],audioCtx.close');
  }
  {
    // getTracks itself throws: close still runs, no rejection escapes
    let closed = false;
    const res = await R.cleanupResources({
      stream: { getTracks: () => { throw new Error('gt'); } },
      audioCtx: { close: async () => { closed = true; } }
    });
    t('cleanup getTracks failure does not block close', closed && res.errors.length === 1);
    const empty = await R.cleanupResources({});
    t('cleanup empty deps ok', empty.errors.length === 0);
  }

  // 2) checkpoint queue: serialized, in order, failure does not break chain
  {
    const q = R.createCheckpointQueue();
    const order = []; let active = 0, maxActive = 0;
    const job = (n, ms, failIt) => q.enqueue(async () => {
      active++; maxActive = Math.max(maxActive, active);
      await delay(ms); active--; order.push(n);
      if (failIt) throw new Error('job' + n);
      return n;
    });
    const p1 = job(1, 30), p2 = job(2, 5, true), p3 = job(3, 1);
    t('queue first resolves', (await p1) === 1);
    let p2Err = null; try { await p2; } catch (e) { p2Err = e; }
    t('queue failed job rejects own promise', !!p2Err);
    t('queue later job still runs after failure', (await p3) === 3);
    await q.pending();
    t('queue order preserved', order.join(',') === '1,2,3');
    t('queue max concurrency 1', maxActive === 1);
  }
  {
    // stop-await pattern: pending() waits for in-flight checkpoint write
    const q = R.createCheckpointQueue();
    let written = false;
    const cp = q.enqueue(async () => { await delay(20); written = true; });
    cp.catch(() => {});
    t('checkpoint not written before await', !written);
    await q.pending();
    t('await pending waits for checkpoint write', written);
  }

  // 3) recover: put failure keeps checkpoint; delete failure warns; order
  {
    const calls = [];
    const cp = { id: 'checkpoint-current', checkpoint: true, durationSec: 2, quality: {} };
    const bad = await R.recoverCheckpoint({
      checkpointRec: cp, newId: 'rec-x',
      dbPut: async () => { calls.push('put'); throw Object.assign(new Error('q'), { name: 'QuotaExceededError' }); },
      dbDelete: async () => { calls.push('delete'); },
      verdict: () => ({ pass: true })
    });
    t('recover put failure not ok', !bad.ok && bad.stage === 'put');
    t('recover put failure keeps checkpoint (no delete)', calls.join(',') === 'put' && !bad.checkpointDeleted);
    t('recover put failure message says retained', /已保留/.test(bad.message));
  }
  {
    const calls = []; let putRec = null;
    const cp = { id: 'checkpoint-current', checkpoint: true, durationSec: 2, quality: {} };
    const res = await R.recoverCheckpoint({
      checkpointRec: cp, newId: 'rec-y',
      dbPut: async (r) => { calls.push('put'); putRec = r; },
      dbDelete: async (id) => { calls.push('delete:' + id); throw Object.assign(new Error('d'), { name: 'AbortError' }); },
      verdict: () => ({ pass: false })
    });
    t('recover delete failure: formal saved, warned', res.ok && res.stage === 'delete' && !res.checkpointDeleted);
    t('recover delete failure message explicit', /删除失败/.test(res.message) && /请勿再次点恢复/.test(res.message));
    t('recover put before delete, checkpoint flag stripped, new id',
      calls.join(',') === 'put,delete:checkpoint-current' && putRec.id === 'rec-y' && !('checkpoint' in putRec));
  }
  {
    const okRes = await R.recoverCheckpoint({
      checkpointRec: { id: 'checkpoint-current', checkpoint: true, durationSec: 1, quality: {} },
      newId: 'rec-z', dbPut: async () => {}, dbDelete: async () => {}, verdict: () => ({ pass: true })
    });
    t('recover success done + checkpoint deleted', okRes.ok && okRes.stage === 'done' && okRes.checkpointDeleted);
  }

  // 4) beforeunload condition
  t('beforeunload recording', R.shouldWarnBeforeUnload({ recording: true }));
  t('beforeunload stopping', R.shouldWarnBeforeUnload({ stopping: true }));
  t('beforeunload pendingRec', R.shouldWarnBeforeUnload({ pendingRec: { id: 'a' } }));
  t('beforeunload idle no warn', !R.shouldWarnBeforeUnload({ recording: false, stopping: false, pendingRec: null }));
  t('beforeunload empty state', !R.shouldWarnBeforeUnload(null));

  // 5) guards: duplicate stop/recover acquisition, start blocked while stopping
  {
    const g = R.createGuard();
    t('guard first acquire', g.tryAcquire() === true);
    t('guard duplicate acquire blocked', g.tryAcquire() === false && g.active());
    g.release();
    t('guard re-acquire after release', g.tryAcquire() === true);
  }
  t('canStart idle', R.canStart({ recording: false, stopping: false }));
  t('canStart blocked while stopping', !R.canStart({ recording: false, stopping: true }));
  t('canStart blocked while recording', !R.canStart({ recording: true, stopping: false }));

  console.log(`test10 ${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('test10 crashed', e); process.exit(1); });
