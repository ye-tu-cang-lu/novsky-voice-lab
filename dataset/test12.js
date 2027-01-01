'use strict';
// B-stage round-3 behavior tests: checkpoint/init start guard, full stop
// pipeline failure retention (merge/alloc/sampleRate/cleanup/encode/put),
// init pipeline per-step failure cleanup. Fake injection, real execution.
const R = require('../recorder/reliability.js');
let pass = 0, fail = 0;
function t(name, cond) { if (cond) { pass++; console.log('PASS ' + name); } else { fail++; console.log('FAIL ' + name); } }
const err = (name) => Object.assign(new Error(name), { name });
const meta = { id: 'rec-y', createdAt: '2027-01-01T00:00:00.000Z', text: 'x', textId: null, pinyin: null, parserVersion: '2.1' };
const goodDeps = {
  dbPut: async () => {},
  encode: (smp) => ({ size: 44 + smp.length * 2, type: 'audio/wav' }),
  quality: () => ({}), verdict: () => ({ pass: true }), parse: () => []
};
const chunks = [new Float32Array(24000).fill(0.1), new Float32Array(24000).fill(0.2)];

(async () => {
  // 1) start guard: checkpoint + init
  t('canStart blocked by checkpointRec', !R.canStart({ checkpointRec: { id: 'checkpoint-current' } }));
  t('canStart blocked before init', !R.canStart({ initialized: false }));
  t('canStart ok after init no checkpoint', R.canStart({ initialized: true, checkpointRec: null }));
  t('reason checkpoint', R.startBlockReason({ initialized: true, checkpointRec: {} }) === 'checkpoint');
  t('reason init first', R.startBlockReason({ initialized: false, checkpointRec: {} }) === 'init');
  t('reason pending', R.startBlockReason({ initialized: true, pendingRaw: {} }) === 'pending');
  t('reason null idle', R.startBlockReason({ initialized: true }) === null);

  // 2) mergeChunks alloc failure is injectable / propagates
  let threw = false;
  try { R.mergeChunks(chunks, () => { throw err('RangeError'); }); } catch (e) { threw = e.name === 'RangeError'; }
  t('mergeChunks alloc failure throws', threw);
  const merged = R.mergeChunks(chunks);
  t('mergeChunks merges', merged.total === 48000 && merged.samples.length === 48000 && merged.samples[47999] > 0.19);

  // 3) stop pipeline: merge failure keeps chunks+meta, stopping reset, retry same id succeeds
  const st1 = { stopping: true, pendingRec: null, pendingRaw: null };
  const r1 = await R.attemptStopFromChunks({ chunks, meta, state: st1, sampleRate: 48000,
    merge: () => { throw err('RangeError'); }, ...goodDeps });
  t('merge failure stage prepare', !r1.ok && r1.stage === 'prepare');
  t('merge failure keeps chunks+meta same id', !!st1.pendingRaw && st1.pendingRaw.chunks === chunks && st1.pendingRaw.meta.id === 'rec-y' && st1.pendingRaw.samples === null);
  t('merge failure stopping reset', st1.stopping === false);
  st1.stopping = true;
  const r1b = await R.attemptStopFromChunks({ chunks: st1.pendingRaw.chunks, samples: st1.pendingRaw.samples,
    sampleRate: st1.pendingRaw.sampleRate, meta: st1.pendingRaw.meta, state: st1, ...goodDeps });
  t('retry after merge failure ok same id', r1b.ok && r1b.rec.id === 'rec-y' && !st1.pendingRaw && st1.stopping === false);

  // 4) sampleRate read failure keeps pendingRaw
  const st2 = { stopping: true, pendingRec: null, pendingRaw: null };
  const r2 = await R.attemptStopFromChunks({ chunks, meta, state: st2,
    getSampleRate: () => { throw err('InvalidStateError'); }, ...goodDeps });
  t('sampleRate failure keeps chunks', !r2.ok && !!st2.pendingRaw && st2.pendingRaw.chunks === chunks && st2.stopping === false);

  // 5) cleanup throwing (fake) keeps pendingRaw; cleanup errors reported on success path
  const st3 = { stopping: true, pendingRec: null, pendingRaw: null };
  const r3 = await R.attemptStopFromChunks({ chunks, meta, state: st3, sampleRate: 48000,
    cleanup: async () => { throw err('AbortError'); }, ...goodDeps });
  t('cleanup throw keeps pendingRaw', !r3.ok && !!st3.pendingRaw && st3.stopping === false);
  const st3b = { stopping: true, pendingRec: null, pendingRaw: null };
  const r3b = await R.attemptStopFromChunks({ chunks, meta, state: st3b, sampleRate: 48000,
    cleanup: async () => ({ errors: [{ step: 'audioCtx.close' }] }), ...goodDeps });
  t('cleanup partial errors still saves + reported', r3b.ok && r3b.cleanupErrors.length === 1);

  // 6) waitCheckpoint failure keeps pendingRaw
  const st4 = { stopping: true, pendingRec: null, pendingRaw: null };
  const r4 = await R.attemptStopFromChunks({ chunks, meta, state: st4, sampleRate: 48000,
    waitCheckpoint: async () => { throw err('AbortError'); }, ...goodDeps });
  t('checkpoint wait failure keeps pendingRaw', !r4.ok && !!st4.pendingRaw && st4.stopping === false);

  // 7) encode failure keeps chunks AND merged samples
  const st5 = { stopping: true, pendingRec: null, pendingRaw: null };
  const r5 = await R.attemptStopFromChunks({ chunks, meta, state: st5, sampleRate: 48000,
    ...goodDeps, encode: () => { throw err('EncodingError'); } });
  t('encode failure keeps chunks+samples', !r5.ok && r5.stage === 'build' && st5.pendingRaw.chunks === chunks && st5.pendingRaw.samples.length === 48000);

  // 8) too short: no pending, stopping reset
  const st6 = { stopping: true, pendingRec: null, pendingRaw: null };
  const r6 = await R.attemptStopFromChunks({ chunks: [new Float32Array(100)], meta, state: st6, sampleRate: 48000, ...goodDeps });
  t('tooShort no pending stopping reset', r6.tooShort === true && !st6.pendingRaw && st6.stopping === false);

  // 9) init pipeline: each step failure releases acquired resources
  function fakeSteps(failStage, log) {
    const track = { stop: () => log.push('track.stop') };
    return {
      getStream: async () => { if (failStage === 'getUserMedia') throw err('NotAllowedError'); return { getTracks: () => [track] }; },
      createContext: async () => { if (failStage === 'audioContext') throw err('NotSupportedError');
        return { state: 'running', sampleRate: 48000, close: async () => log.push('ctx.close') }; },
      resumeContext: async () => { if (failStage === 'audioContext.resume') throw err('InvalidStateError'); },
      createSource: () => { if (failStage === 'createSource') throw err('InvalidStateError');
        return { disconnect: () => log.push('source.disconnect') }; },
      createProcessor: () => { if (failStage === 'createProcessor') throw err('NotSupportedError');
        return { disconnect: () => log.push('processor.disconnect') }; },
      setupProcessor: () => { if (failStage === 'setupProcessor') throw err('TypeError'); },
      connectSource: () => { if (failStage === 'source.connect') throw err('InvalidAccessError'); },
      connectProcessor: () => { if (failStage === 'processor.connect') throw err('InvalidAccessError'); }
    };
  }
  const stages = ['getUserMedia', 'audioContext', 'audioContext.resume', 'createSource', 'createProcessor', 'setupProcessor', 'source.connect', 'processor.connect'];
  for (const stage of stages) {
    const log = [];
    const res = await R.initRecording(fakeSteps(stage, log));
    t('init fail at ' + stage + ' reported', !res.ok && res.stage === stage);
    if (stage !== 'getUserMedia') t('init fail at ' + stage + ' releases track', log.includes('track.stop'));
    if (['createSource', 'createProcessor', 'setupProcessor', 'source.connect', 'processor.connect'].includes(stage))
      t('init fail at ' + stage + ' closes ctx', log.includes('ctx.close'));
    if (['source.connect', 'processor.connect'].includes(stage))
      t('init fail at ' + stage + ' disconnects both', log.includes('source.disconnect') && log.includes('processor.disconnect'));
  }
  const okLog = [];
  const okInit = await R.initRecording(fakeSteps(null, okLog));
  t('init success returns resources, no cleanup', okInit.ok && !!okInit.stream && !!okInit.audioCtx && okLog.length === 0);

  console.log('test12 ' + pass + '/' + (pass + fail));
  process.exit(fail ? 1 : 0);
})();
