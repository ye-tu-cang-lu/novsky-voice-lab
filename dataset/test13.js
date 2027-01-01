'use strict';
// B-stage round-4: invalid sampleRate never encodes/puts, raw retained for
// temporarily unrecoverable (round-6: no temp-context rate impersonation); cleanup failure is an independent warning that
// never blocks save; double-click start guard. Fake injection, real execution.
const R = require('../recorder/reliability.js');
let pass = 0, fail = 0;
function t(name, cond) { if (cond) { pass++; console.log('PASS ' + name); } else { fail++; console.log('FAIL ' + name); } }
const err = (name) => Object.assign(new Error(name), { name });
const meta = { id: 'rec-z', createdAt: '2027-01-01T00:00:00.000Z', text: 'x', textId: null, pinyin: null, parserVersion: '2.1' };
const chunks = [new Float32Array(24000).fill(0.1), new Float32Array(24000).fill(0.2)];

(async () => {
  // 1) isValidSampleRate
  t('valid 48000', R.isValidSampleRate(48000));
  for (const bad of [null, 0, NaN, Infinity, -48000, undefined, '48000'])
    t('invalid sampleRate ' + String(bad), !R.isValidSampleRate(bad));

  // 2) four invalid sampleRates: encode/dbPut never called, raw+meta/id kept
  for (const bad of [null, 0, NaN, Infinity]) {
    let encodeCalls = 0, putCalls = 0;
    const st = { stopping: true, pendingRec: null, pendingRaw: null };
    const r = await R.attemptStopFromChunks({ chunks, meta, state: st, sampleRate: bad,
      encode: () => { encodeCalls++; return { size: 1, type: 'audio/wav' }; },
      quality: () => ({}), verdict: () => ({ pass: true }), parse: () => [],
      dbPut: async () => { putCalls++; } });
    t('sampleRate ' + String(bad) + ' stage+no encode/put',
      !r.ok && r.stage === 'sampleRate' && encodeCalls === 0 && putCalls === 0);
    t('sampleRate ' + String(bad) + ' keeps chunks/meta/id, stopping reset',
      !!st.pendingRaw && st.pendingRaw.chunks === chunks && st.pendingRaw.meta.id === 'rec-z' &&
      st.pendingRaw.samples.length === 48000 && st.stopping === false && !st.pendingRec);
    t('sampleRate ' + String(bad) + ' explicit message',
      /采样率无效/.test(r.message) && /暂不可恢复/.test(r.message) && /未编码、未保存/.test(r.message) && /已保留、未删除/.test(r.message));
    // pipeline unit check only (production retry never substitutes a rate):
    st.stopping = true;
    const r2 = await R.attemptStopFromChunks({ chunks: st.pendingRaw.chunks,
      samples: st.pendingRaw.samples, sampleRate: 48000, meta: st.pendingRaw.meta, state: st,
      encode: (smp) => ({ size: 44 + smp.length * 2, type: 'audio/wav' }),
      quality: () => ({}), verdict: () => ({ pass: true }), parse: () => [],
      dbPut: async () => { putCalls++; } });
    t('retry valid after ' + String(bad) + ' same id ok',
      r2.ok && r2.rec.id === 'rec-z' && r2.rec.sampleRate === 48000 && putCalls === 1 &&
      !st.pendingRaw && !st.pendingRec && st.stopping === false);
  }

  // 3) cleanup: every item fails, save still succeeds, warning distinct
  const st3 = { stopping: true, pendingRec: null, pendingRaw: null };
  const r3 = await R.attemptStopFromChunks({ chunks, meta, state: st3, sampleRate: 48000,
    cleanup: () => R.cleanupResources({
      processor: { disconnect: () => { throw err('InvalidStateError'); } },
      source: { disconnect: () => { throw err('InvalidStateError'); } },
      stream: { getTracks: () => [{ stop: () => { throw err('AbortError'); } },
                                  { stop: () => { throw err('AbortError'); } }] },
      audioCtx: { close: async () => { throw err('InvalidStateError'); } } }),
    encode: (smp) => ({ size: 44 + smp.length * 2, type: 'audio/wav' }),
    quality: () => ({}), verdict: () => ({ pass: true }), parse: () => [],
    dbPut: async () => {} });
  t('all cleanup items fail, still saved', r3.ok && r3.rec.id === 'rec-z' && !st3.pendingRaw && !st3.pendingRec);
  t('cleanup errors per item', r3.cleanupErrors.map((e) => e.step).join(',') ===
    'processor.disconnect,source.disconnect,track.stop[0],track.stop[1],audioCtx.close');
  const warn = R.cleanupWarning(r3.cleanupErrors);
  t('cleanup warning wording distinct from save failure',
    /警告/.test(warn) && /资源释放失败/.test(warn) && /不影响保存/.test(warn) && !/保存失败/.test(warn));
  t('cleanupWarning empty when no errors', R.cleanupWarning([]) === '' && R.cleanupWarning(null) === '');

  // 4) double-click start guard
  const startState = { starting: false };
  t('first beginStart acquires', R.tryBeginStart(startState) === true && startState.starting === true);
  t('second beginStart (double click) rejected', R.tryBeginStart(startState) === false);
  t('canStart blocked while starting', !R.canStart({ initialized: true, starting: true }));
  t('reason starting', R.startBlockReason({ initialized: true, starting: true }) === 'starting');
  R.endStart(startState);
  t('after endStart can begin again', startState.starting === false && R.tryBeginStart(startState) === true);
  R.endStart(startState);
  // parallel init simulation: only one of two concurrent begins proceeds
  let initRuns = 0;
  async function fakeStart() {
    if (!R.tryBeginStart(startState)) return 'rejected';
    try { initRuns++; await new Promise((res) => setTimeout(res, 10)); return 'started'; }
    finally { R.endStart(startState); }
  }
  const both = await Promise.all([fakeStart(), fakeStart()]);
  t('concurrent double start: one init only', initRuns === 1 && both.filter((x) => x === 'started').length === 1 &&
    both.filter((x) => x === 'rejected').length === 1 && startState.starting === false);

  console.log('test13 ' + pass + '/' + (pass + fail));
  process.exit(fail ? 1 : 0);
})();
