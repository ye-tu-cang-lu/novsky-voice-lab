'use strict';
// B-stage round-6: pendingRaw with invalid sampleRate is temporarily
// unrecoverable -- a temporary AudioContext rate must never impersonate
// the original recording rate (probe recovery path removed): no context
// created, no encode, no save, data retained untouched. Init validates a
// trusted sampleRate before recording starts, so this should theoretically
// never occur. Init cleanupErrors are displayed; release is never claimed
// complete when cleanup failed. Fake injection, real execution.
const fs = require('fs');
const path = require('path');
const R = require('../recorder/reliability.js');
let pass = 0, fail = 0;
function t(name, cond) { if (cond) { pass++; console.log('PASS ' + name); } else { fail++; console.log('FAIL ' + name); } }
const err = (name) => Object.assign(new Error(name), { name });
const meta = { id: 'rec-r6', createdAt: '2027-01-01T00:00:00.000Z', text: 'x', textId: null, pinyin: null, parserVersion: '2.1' };
const chunks = [new Float32Array(24000).fill(0.1)];

(async () => {
  // 1) probe path gone; recorder.js passes no createContext to retry
  t('probeSampleRate not exported', R.probeSampleRate === undefined);
  const recorderSrc = fs.readFileSync(path.join(__dirname, '..', 'recorder', 'recorder.js'), 'utf8');
  t('recorder retry creates no temp AudioContext for rate recovery',
    !/probe/.test(recorderSrc) && !/retryPendingRaw\(\{[^}]*createContext/s.test(recorderSrc));
  t('recorder displays init failure via initFailureMessage(init)',
    recorderSrc.includes('R.initFailureMessage(init)'));

  // 2) retryPendingRaw invalid rate: no context/encode/put, raw retained
  for (const bad of [null, undefined, 0, NaN, Infinity, -48000, '48000']) {
    let created = 0, encodeCalls = 0, putCalls = 0;
    const raw = { chunks, samples: chunks[0], sampleRate: bad, meta };
    const st = { stopping: true, pendingRec: null, pendingRaw: raw };
    const r = await R.retryPendingRaw({ state: st,
      createContext: async () => { created++; return { sampleRate: 48000, close: async () => {} }; },
      encode: () => { encodeCalls++; return { size: 1, type: 'audio/wav' }; },
      quality: () => ({}), verdict: () => ({ pass: true }), parse: () => [],
      dbPut: async () => { putCalls++; } });
    t('invalid ' + String(bad) + ': unrecoverable, nothing created/encoded/saved',
      !r.ok && r.stage === 'sampleRateUnrecoverable' && created === 0 && encodeCalls === 0 && putCalls === 0);
    t('invalid ' + String(bad) + ': pendingRaw same object/chunks/meta retained, stopping reset',
      st.pendingRaw === raw && st.pendingRaw.chunks === chunks && st.pendingRaw.samples === chunks[0] &&
      st.pendingRaw.meta === meta && !st.pendingRec && st.stopping === false);
    t('invalid ' + String(bad) + ': message explicit, no impersonation',
      /暂不可恢复/.test(r.message) && /未编码、未保存/.test(r.message) &&
      /已保留、未删除/.test(r.message) && /不得用临时 AudioContext 采样率冒充原始采样率/.test(r.message));
  }

  // 3) stop pipelines with invalid rate: same guarantee at first failure
  for (const [label, fn] of [
    ['attemptStopSave', (st, deps) => R.attemptStopSave({ samples: chunks[0], sampleRate: NaN, chunks, meta, state: st, ...deps })],
    ['attemptStopFromChunks', (st, deps) => R.attemptStopFromChunks({ chunks, sampleRate: 0, meta, state: st, ...deps })]
  ]) {
    let encodeCalls = 0, putCalls = 0;
    const st = { stopping: true, pendingRec: null, pendingRaw: null };
    const r = await fn(st, {
      encode: () => { encodeCalls++; return { size: 1, type: 'audio/wav' }; },
      quality: () => ({}), verdict: () => ({ pass: true }), parse: () => [],
      dbPut: async () => { putCalls++; } });
    t(label + ' invalid rate: no encode/save, raw retained, stopping reset',
      !r.ok && r.stage === 'sampleRate' && encodeCalls === 0 && putCalls === 0 &&
      !!st.pendingRaw && st.pendingRaw.chunks === chunks && st.pendingRaw.meta === meta &&
      st.stopping === false && /暂不可恢复/.test(r.message));
  }

  // 4) valid stored rate still retries normally at that exact rate
  let encodeSr = null, putRec = null;
  const stOk = { stopping: false, pendingRec: null,
    pendingRaw: { chunks, samples: null, sampleRate: 48000, meta } };
  const rOk = await R.retryPendingRaw({ state: stOk,
    encode: (smp, sr) => { encodeSr = sr; return { size: 44 + smp.length * 2, type: 'audio/wav' }; },
    quality: () => ({}), verdict: () => ({ pass: true }), parse: () => [],
    dbPut: async (rec) => { putRec = rec; } });
  t('valid stored rate retries at original rate, pendings cleared',
    rOk.ok && encodeSr === 48000 && putRec.id === 'rec-r6' && putRec.sampleRate === 48000 &&
    !stOk.pendingRaw && !stOk.pendingRec && stOk.stopping === false);

  // 5) init cleanup-error wording: steps shown, full release never claimed
  const withErr = R.initFailureMessage({ stage: 'sampleRate', sampleRate: 0,
    error: err('InvalidSampleRateError'),
    cleanupErrors: [{ step: 'audioCtx.close' }, { step: 'track.stop[1]' }] });
  t('init sampleRate + cleanup errors: steps listed, not fully released',
    /采样率无效（0）/.test(withErr) && /部分资源释放失败：audioCtx\.close、track\.stop\[1\]/.test(withErr) &&
    /未全部释放/.test(withErr) && !/已释放麦克风和音频资源/.test(withErr));
  const otherErr = R.initFailureMessage({ stage: 'createSource', error: err('TypeError'),
    cleanupErrors: [{ step: 'stream.getTracks' }] });
  t('init other stage + cleanup errors: no full-release claim',
    /createSource/.test(otherErr) && /stream\.getTracks/.test(otherErr) &&
    /未全部释放/.test(otherErr) && !/已释放/.test(otherErr));
  const micErr = R.initFailureMessage({ stage: 'getUserMedia', error: err('NotAllowedError'),
    cleanupErrors: [{ step: 'audioCtx.close' }] });
  t('init mic error + cleanup errors: both shown',
    /麦克风权限被拒绝/.test(micErr) && /audioCtx\.close/.test(micErr) && /未全部释放/.test(micErr));

  // 6) no cleanup errors: full release may be claimed, no warning
  const clean = R.initFailureMessage({ stage: 'sampleRate', sampleRate: NaN,
    error: err('InvalidSampleRateError'), cleanupErrors: [] });
  t('init clean cleanup: released wording, no failure warning',
    /已释放麦克风和音频资源，可重试/.test(clean) && !/释放失败/.test(clean) && !/未全部释放/.test(clean));
  const cleanMic = R.initFailureMessage({ stage: 'getUserMedia', error: err('NotFoundError'), cleanupErrors: [] });
  t('init mic clean: mic message only', /未找到麦克风/.test(cleanMic) && !/释放/.test(cleanMic));

  // 7) end-to-end: init invalid rate + close fails -> message from real init
  const log = [];
  const init = await R.initRecording({
    getStream: async () => ({ getTracks: () => [{ stop: () => log.push('track.stop') }] }),
    createContext: async () => ({ state: 'running', sampleRate: 0,
      close: async () => { throw err('InvalidStateError'); } }),
    createSource: () => { throw new Error('must not create'); },
    createProcessor: () => { throw new Error('must not create'); },
    connectSource: () => {}, connectProcessor: () => {} });
  const msg = R.initFailureMessage(init);
  t('real init invalid + close fails: cleanupErrors carried into wording',
    !init.ok && init.stage === 'sampleRate' && init.cleanupErrors.length === 1 &&
    log.includes('track.stop') && /audioCtx\.close/.test(msg) && /未全部释放/.test(msg) &&
    !/已释放麦克风和音频资源/.test(msg));

  console.log('test15 ' + pass + '/' + (pass + fail));
  process.exit(fail ? 1 : 0);
})();
