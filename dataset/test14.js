'use strict';
// B-stage round-5: init validates audioCtx.sampleRate (finite positive),
// invalid forbids recording + releases resources, trusted value returned for
// whole-session use (so invalid pendingRaw should theoretically never
// occur); if it does, it is temporarily unrecoverable -- a temporary
// AudioContext rate must never impersonate the original, data kept. Fake injection, real
// execution (no regex-only assertions).
const R = require('../recorder/reliability.js');
let pass = 0, fail = 0;
function t(name, cond) { if (cond) { pass++; console.log('PASS ' + name); } else { fail++; console.log('FAIL ' + name); } }
const err = (name) => Object.assign(new Error(name), { name });
const meta = { id: 'rec-r5', createdAt: '2027-01-01T00:00:00.000Z', text: 'x', textId: null, pinyin: null, parserVersion: '2.1' };
const chunks = [new Float32Array(22050).fill(0.1)]; // 0.5s @44100
const goodDeps = (log) => ({
  encode: (smp, sr) => { log.encodeSr = sr; return { size: 44 + smp.length * 2, type: 'audio/wav' }; },
  quality: () => ({}), verdict: () => ({ pass: true }), parse: () => [],
  dbPut: async (rec) => { log.put = (log.put || 0) + 1; log.putRec = rec; }
});
function initSteps(sampleRate, log) {
  return {
    getStream: async () => ({ getTracks: () => [{ stop: () => log.push('track.stop') },
                                               { stop: () => log.push('track2.stop') }] }),
    createContext: async () => ({ state: 'suspended', sampleRate,
      close: async () => log.push('ctx.close') }),
    resumeContext: async (ctx) => { log.push('ctx.resume'); ctx.state = 'running'; },
    createSource: () => { log.push('createSource'); return { disconnect: () => log.push('source.disconnect') }; },
    createProcessor: () => { log.push('createProcessor'); return { disconnect: () => log.push('processor.disconnect') }; },
    setupProcessor: () => log.push('setupProcessor'),
    connectSource: () => log.push('source.connect'),
    connectProcessor: () => log.push('processor.connect')
  };
}

(async () => {
  // 1) init valid: trusted sampleRate returned, pipeline completes, no cleanup
  const log1 = [];
  const ok = await R.initRecording(initSteps(48000, log1));
  t('init valid ok + trusted sampleRate returned', ok.ok && ok.sampleRate === 48000 && !!ok.stream && !!ok.audioCtx);
  t('init valid no resource released', !log1.includes('track.stop') && !log1.includes('ctx.close'));
  t('init valid full pipeline ran', log1.join(',') ===
    'ctx.resume,createSource,createProcessor,setupProcessor,source.connect,processor.connect');

  // 2) init invalid sampleRates: forbidden, stage=sampleRate, value reported,
  //    mic tracks + ctx released, source/processor never created
  for (const bad of [null, 0, NaN, Infinity, -48000, undefined, '48000']) {
    const log = [];
    const r = await R.initRecording(initSteps(bad, log));
    t('init invalid ' + String(bad) + ' stage+error',
      !r.ok && r.stage === 'sampleRate' && r.error.name === 'InvalidSampleRateError' &&
      (Object.is(r.sampleRate, bad) || String(r.sampleRate) === String(bad)));
    t('init invalid ' + String(bad) + ' releases tracks+ctx',
      log.includes('track.stop') && log.includes('track2.stop') && log.includes('ctx.close') &&
      r.cleanupErrors.length === 0);
    t('init invalid ' + String(bad) + ' never creates source/processor',
      !log.includes('createSource') && !log.includes('createProcessor'));
  }
  // cleanup failure during invalid-init does not mask stage
  const log2 = [];
  const steps2 = initSteps(0, log2);
  steps2.createContext = async () => ({ state: 'running', sampleRate: 0,
    close: async () => { throw err('InvalidStateError'); } });
  const r2 = await R.initRecording(steps2);
  t('init invalid + ctx.close fails: stage kept, tracks still stopped, cleanup error listed',
    !r2.ok && r2.stage === 'sampleRate' && log2.includes('track.stop') &&
    r2.cleanupErrors.length === 1 && r2.cleanupErrors[0].step === 'audioCtx.close');

  // 3) probe recovery path removed entirely
  t('probeSampleRate not exported', R.probeSampleRate === undefined);

  // 4) pendingRaw invalid: temporarily unrecoverable, createContext spy
  //    (if passed) never called, no encode/put, raw same object kept
  for (const bad of [null, 0, NaN, Infinity, '48000']) {
    const log = {}; let created = 0, encodeCalls = 0;
    const raw = { chunks, samples: chunks[0], sampleRate: bad, meta };
    const st = { stopping: true, pendingRec: null, pendingRaw: raw };
    const deps = goodDeps(log); const enc = deps.encode;
    deps.encode = (...a) => { encodeCalls++; return enc(...a); };
    const r = await R.retryPendingRaw({ state: st, ...deps,
      createContext: async () => { created++; return { sampleRate: 44100, close: async () => {} }; } });
    t('retry invalid ' + String(bad) + ': unrecoverable, no context/encode/put',
      !r.ok && r.stage === 'sampleRateUnrecoverable' && created === 0 && encodeCalls === 0 && !log.put);
    t('retry invalid ' + String(bad) + ': raw kept same object, stopping reset',
      st.pendingRaw === raw && st.pendingRaw.chunks === chunks && st.pendingRaw.meta.id === 'rec-r5' &&
      st.stopping === false && !st.pendingRec);
    t('retry invalid ' + String(bad) + ': explicit message',
      /暂不可恢复/.test(r.message) && /未编码、未保存/.test(r.message) &&
      /已保留、未删除/.test(r.message) && /请勿关闭页面/.test(r.message));
  }

  // 5) pendingRaw valid rate: stored rate used as-is, no context created
  const log6 = {}; let created6 = 0;
  const st6 = { stopping: false, pendingRec: null,
    pendingRaw: { chunks, samples: null, sampleRate: 44100, meta } };
  const r6 = await R.retryPendingRaw({ state: st6, ...goodDeps(log6),
    createContext: async () => { created6++; return { sampleRate: 48000, close: async () => {} }; } });
  t('retry valid raw uses stored rate, no context',
    r6.ok && r6.rec.sampleRate === 44100 && created6 === 0 && !st6.pendingRaw);

  // 6) valid rate but dbPut fails: built record kept as pendingRec same id
  const st7 = { stopping: false, pendingRec: null,
    pendingRaw: { chunks, samples: null, sampleRate: 44100, meta } };
  const deps7 = goodDeps({}); deps7.dbPut = async () => { throw err('QuotaExceededError'); };
  const r7 = await R.retryPendingRaw({ state: st7, ...deps7 });
  t('retry valid + put fails: pendingRec same id/rate kept',
    !r7.ok && r7.stage === 'put' && !!st7.pendingRec && st7.pendingRec.id === 'rec-r5' &&
    st7.pendingRec.sampleRate === 44100 && !st7.pendingRaw && st7.stopping === false);

  // 7) no pendingRaw: explicit no-op
  const r8 = await R.retryPendingRaw({ state: { stopping: false, pendingRec: null, pendingRaw: null },
    ...goodDeps({}) });
  t('retry with no pendingRaw explicit', !r8.ok && r8.stage === 'noPendingRaw');

  console.log('test14 ' + pass + '/' + (pass + fail));
  process.exit(fail ? 1 : 0);
})();
