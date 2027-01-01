'use strict';
// NOVSKY-VOICE-LAB phase 1: record / play / re-record / delete, IndexedDB local storage, WAV export.
// Recordings never leave the device unless the user exports them manually.
(function () {
  const $ = (id) => document.getElementById(id);
  const statusEl = $('status'), listEl = $('list'), summaryEl = $('summary');
  const recordBtn = $('recordBtn'), stopBtn = $('stopBtn');

  // ---------- IndexedDB (shared implementation: recorder/db.js) ----------
  const _db = window.NovskyDb.createDb(indexedDB, () => {
    statusEl.textContent = '本地数据库被其他页面占用，请关闭其他页面后重试。';
  });
  const dbAll = _db.dbAll, dbPut = _db.dbPut, dbDelete = _db.dbDelete;

  // ---------- Recording ----------
  let audioCtx = null, stream = null, processor = null, source = null;
  let chunks = [], recording = false, startedAt = 0, timer = null;
  const saveState = { stopping: false, pendingRec: null, pendingRaw: null };
  let checkpointTimer = null, checkpointRec = null, currentRecoveryId = null;
  let initialized = false, currentSampleRate = null;
  const startState = { starting: false };
  recordBtn.disabled = true; // until initial DB checkpoint check completes
  const checkpointQueue = window.NovskyReliability.createCheckpointQueue();
  let checkpointPromise = Promise.resolve();
  const recoverGuard = window.NovskyReliability.createGuard();
  let checkpointDeleteFailed = false;
  const R = window.NovskyReliability;

  async function startRecording() {
    const reason = R.startBlockReason({ recording, starting: startState.starting, stopping: saveState.stopping, pendingRec: saveState.pendingRec, pendingRaw: saveState.pendingRaw, checkpointRec, initialized });
    if (reason) {
      statusEl.textContent = reason === 'init' ? '正在检查本地录音，请稍候再开始。'
        : reason === 'checkpoint' ? '有未完成录音检查点，请先在下方恢复或放弃检查点，再开始新录音。'
        : reason === 'pending' ? '上一条录音尚未保存成功，请先点「重试保存」，保存成功后再开始新录音。'
        : reason === 'starting' ? '正在启动录音，请勿重复点击。' : '正在停止/保存上一条录音，请稍候再开始。';
      return;
    }
    if (!R.tryBeginStart(startState)) { statusEl.textContent = '正在启动录音，请勿重复点击。'; return; }
    recordBtn.disabled = true;
    currentRecoveryId = (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2, 10));
    // Init pipeline: any step failure releases stream tracks / AudioContext
    // (each independently) so the user can retry immediately.
    let init;
    try { init = await R.initRecording({
      getStream: () => navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }),
      createContext: () => new (window.AudioContext || window.webkitAudioContext)(),
      resumeContext: async (ctx) => { if (ctx.state === 'suspended') await ctx.resume(); },
      createSource: (ctx, strm) => ctx.createMediaStreamSource(strm),
      createProcessor: (ctx) => ctx.createScriptProcessor(4096, 1, 1),
      setupProcessor: (proc) => {
        chunks = [];
        proc.onaudioprocess = (ev) => {
          const data = ev.inputBuffer.getChannelData(0);
          chunks.push(new Float32Array(data));
          let peak = 0;
          for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
          $('levelBar').style.width = Math.min(100, peak * 100) + '%'; $('levelVal').textContent = Math.round(Math.min(100, peak * 100));
        };
      },
      connectSource: (src, proc) => src.connect(proc),
      connectProcessor: (proc, ctx) => proc.connect(ctx.destination)
    }); } finally { R.endStart(startState); }
    if (!init.ok) {
      recordBtn.disabled = false;
      stream = null; audioCtx = null; source = null; processor = null; currentSampleRate = null;
      statusEl.textContent = R.initFailureMessage(init); // shows init.cleanupErrors; never claims full release on cleanup failure
      return;
    }
    stream = init.stream; audioCtx = init.audioCtx; source = init.source; processor = init.processor;
    currentSampleRate = init.sampleRate; // trusted, validated at init; used everywhere below
    recording = true;
    startedAt = Date.now();
    recordBtn.disabled = true; recordBtn.classList.add('recording');
    recordBtn.textContent = '● 录音中…';
    stopBtn.disabled = false;
    timer = setInterval(() => {
      const sec = (Date.now() - startedAt) / 1000;
      $('recTime').textContent = sec.toFixed(1);
      statusEl.textContent = '录音中 ' + sec.toFixed(1) + ' 秒，采样率 ' + currentSampleRate + ' Hz';
    }, 100);
    checkpointTimer = setInterval(saveCheckpoint, 5000);
  }

  function mergeChunks(){return R.mergeChunks(chunks);}
  function saveCheckpoint(){
    if(!recording||saveState.stopping||!audioCtx||!R.isValidSampleRate(currentSampleRate))return checkpointPromise;
    let rec;
    try{
      const {samples,total}=mergeChunks(); if(total<currentSampleRate*0.3)return checkpointPromise;
      const wav=AudioTools.encodeWav(samples,currentSampleRate);
      rec={id:R.CHECKPOINT_ID,checkpoint:true,recoveryId:currentRecoveryId,createdAt:new Date().toISOString(),text:$('promptText').value.trim(),textId:window.__currentText?window.__currentText.id:null,pinyin:window.__currentText?window.__currentText.pinyin:null,parsed:window.__currentText?PinyinParser.parsePinyinText(window.__currentText.pinyin).items:[],sampleRate:currentSampleRate,durationSec:+(total/currentSampleRate).toFixed(2),sizeBytes:wav.size,quality:AudioTools.quality(samples),parserVersion:'2.1',wav};
    }catch(e){statusEl.textContent='检查点写入失败：'+e.name+'。刷新/强制终止可能无法恢复当前录音。';return checkpointPromise;}
    // Serialized: writes never overlap; stopRecording awaits checkpointPromise.
    checkpointPromise=checkpointQueue.enqueue(async()=>{
      try{await dbPut(rec);}
      catch(e){statusEl.textContent='检查点写入失败：'+e.name+'。刷新/强制终止可能无法恢复当前录音。';throw e;}
    });
    checkpointPromise.catch(()=>{});
    return checkpointPromise;
  }
  async function stopRecording() {
    if (!recording || saveState.stopping) return;
    saveState.stopping = true;
    recording = false;
    clearInterval(timer); clearInterval(checkpointTimer);
    stopBtn.disabled = true;
    let meta;
    try {
      meta = {
        id: 'rec-' + (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2, 10)),
        createdAt: new Date().toISOString(),
        text: $('promptText').value.trim(),
        textId: window.__currentText ? window.__currentText.id : null,
        pinyin: window.__currentText ? window.__currentText.pinyin : null,
        parserVersion: '2.1'
      };
    } catch (e) {
      meta = { id: 'rec-' + Date.now(), createdAt: new Date().toISOString(), text: '', textId: null, pinyin: null, parserVersion: '2.1' };
    }
    // Full pipeline guarded in attemptStopFromChunks: sampleRate read,
    // checkpoint wait, resource cleanup, chunk merge / Float32Array alloc,
    // encode/quality/parse/dbPut. Any failure keeps pendingRaw (original
    // chunks + merged samples if available, same meta/id) for retry;
    // stopping is reset in its finally.
    let res;
    try {
      res = await R.attemptStopFromChunks({
        chunks, meta, state: saveState, dbPut,
        getSampleRate: () => currentSampleRate,
        waitCheckpoint: async () => { try { await checkpointPromise; } catch (e) {} },
        cleanup: async () => {
          const c = await R.cleanupResources({ processor, source, stream, audioCtx });
          processor = null; source = null; stream = null; audioCtx = null;
          return c;
        },
        encode: (smp, sr) => AudioTools.encodeWav(smp, sr),
        quality: (smp) => AudioTools.quality(smp),
        verdict: (q, d) => AudioTools.verdict(q, d),
        parse: () => window.__currentText ? PinyinParser.parsePinyinText(window.__currentText.pinyin).items : []
      });
    } catch (e) {
      // attemptStopFromChunks should not throw; belt-and-braces keep raw.
      saveState.pendingRaw = { chunks, samples: null, sampleRate: currentSampleRate, meta };
      saveState.stopping = false;
      res = { ok: false, message: '停止录音时处理失败：' + e.name + '。原始录音已保留，点「重试保存」再试，不要关闭页面。', cleanupErrors: [] };
    }
    currentSampleRate = null;
    $('levelBar').style.width = '0'; $('levelVal').textContent = '0'; $('recTime').textContent = '0.0';
    recordBtn.disabled = false; recordBtn.classList.remove('recording');
    recordBtn.textContent = '● 开始录音';
    const cleanupNote = R.cleanupWarning(res.cleanupErrors);
    if (res.ok) {
      $('retryBtn').hidden = true;
      let delNote = '';
      try { await dbDelete(R.CHECKPOINT_ID); } catch (e) { delNote = '但检查点删除失败：' + e.name + '，下次打开可能仍提示恢复，请勿重复恢复，可放弃检查点。'; }
      statusEl.textContent = '已保存到本机：' + res.rec.durationSec + ' 秒，' + Math.round(res.rec.sizeBytes / 1024) + ' KB。' + cleanupNote + delNote;
    } else if (res.tooShort) {
      statusEl.textContent = res.message + cleanupNote;
    } else {
      $('retryBtn').hidden = false;
      statusEl.textContent = res.message + cleanupNote;
    }
    render(); renderDataset();
  }

  function showCheckpoint(){
    const area=$('checkpointArea'); if(!area)return;
    if(checkpointRec){area.hidden=false;$('checkpointText').textContent='发现未完成录音检查点：'+checkpointRec.durationSec+' 秒（'+new Date(checkpointRec.createdAt).toLocaleString()+'）。只能恢复最后一次成功写入的检查点。点恢复转为正式录音，点放弃才删除。';}
    else area.hidden=true;
  }
  // ---------- List ----------
  function fmtSize(b) { return b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.round(b / 1024) + ' KB'; }
  async function render() {
    let recs = [];
    try { const all = await dbAll(); checkpointRec = R.findCheckpoint(all); showCheckpoint(); initialized = true; if (!recording && !saveState.stopping) recordBtn.disabled = false; recs = R.filterFormal(all).sort((a, b) => b.createdAt.localeCompare(a.createdAt)); }
    catch (e) { summaryEl.textContent = '读取本地录音失败：' + e.name + '。为保护未完成录音，开始录音暂不可用，请刷新重试。'; return; }
    summaryEl.textContent = '共 ' + recs.length + ' 条 · 总时长 ' +
      recs.reduce((n, r) => n + r.durationSec, 0).toFixed(1) + ' 秒 · ' +
      fmtSize(recs.reduce((n, r) => n + r.sizeBytes, 0));
    listEl.querySelectorAll('audio').forEach((a) => { if (a.src) URL.revokeObjectURL(a.src); });
    listEl.innerHTML = '';
    for (const rec of recs) {
      const li = document.createElement('li');
      li.className = 'item';
      const title = document.createElement('div');
      title.textContent = rec.text || '（无朗读文本）';
      const meta = document.createElement('div');
      meta.className = 'meta';
      meta.textContent = new Date(rec.createdAt).toLocaleString() + ' · ' + rec.durationSec + ' 秒 · ' +
        rec.sampleRate + ' Hz · ' + fmtSize(rec.sizeBytes) + ' · 已保存在本机';
      const audio = document.createElement('audio');
      audio.controls = true;
      audio.src = URL.createObjectURL(rec.wav);
      const row = document.createElement('div');
      row.className = 'row';
      const exp = document.createElement('button');
      exp.type = 'button'; exp.className = 'btn'; exp.textContent = '导出 WAV';
      exp.onclick = () => AudioTools.download(rec.wav, rec.id + '.wav');
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'btn'; del.textContent = '删除';
      del.onclick = async () => { if (confirm('删除这条录音？删后无法恢复。')) { await dbDelete(rec.id); render(); } };
      row.append(exp, del);
      li.append(title, meta, audio, row);
      listEl.appendChild(li);
    }
  }

  $('exportAllBtn').onclick = async () => {
    const recs = R.filterFormal(await dbAll()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    if (!recs.length) { statusEl.textContent = '没有可导出的录音。'; return; }
    const lines = [];
    recs.forEach((rec, i) => setTimeout(() => {
      const chk = R.exportCheck(rec);
      if (!chk.ok) { lines.push(rec.id + ' 失败：' + chk.reason + '（可在列表单条重试）'); }
      else { try { AudioTools.download(rec.wav, chk.filename); lines.push(chk.id + ' 已触发下载 ' + chk.size + 'B ' + chk.type + '（未确认落盘）'); } catch (e) { lines.push(chk.id + ' 失败：' + e.name + '（可在列表单条重试）'); } }
      $('exportStatus').textContent = lines.join('；');
    }, i * 400));
    statusEl.textContent = '正在批量导出 ' + recs.length + ' 个 WAV，下载触发不等于已保存到设备，请逐条确认。';
  };

  $('promptText').addEventListener('input', () => {
    if (window.__currentText && $('promptText').value.trim() !== window.__currentText.text) window.__currentText = null;
  });
  document.querySelectorAll('[data-sample]').forEach((btn) => {
    btn.onclick = () => { window.__currentText = null; $('promptText').value = btn.dataset.sample; };
  });
  recordBtn.onclick = startRecording;
  stopBtn.onclick = stopRecording;
  window.addEventListener('pagehide', () => { if (recording) stopRecording(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && recording) { statusEl.textContent = '页面切到后台，录音自动停止并保存。'; stopRecording(); }
  });
  $('retryBtn').onclick = async () => {
    if (saveState.pendingRaw) {
      // Invalid stored sampleRate is temporarily unrecoverable: no temp
      // AudioContext rate may impersonate the original; data kept untouched.
      const raw = saveState.pendingRaw;
      const res = await R.retryPendingRaw({
        state: saveState, dbPut,
        encode: (smp, sr) => AudioTools.encodeWav(smp, sr),
        quality: (smp) => AudioTools.quality(smp),
        verdict: (q, d) => AudioTools.verdict(q, d),
        parse: () => raw.meta.pinyin ? PinyinParser.parsePinyinText(raw.meta.pinyin).items : []
      });
      if (res.ok) { $('retryBtn').hidden = true; let delNote=''; try { await dbDelete(R.CHECKPOINT_ID); } catch (e) { delNote='但检查点删除失败：'+e.name+'，请勿重复恢复，可放弃检查点。'; } statusEl.textContent = '重试保存成功：' + res.rec.id + delNote; render(); renderDataset(); }
      else statusEl.textContent = res.message;
      return;
    }
    if (!saveState.pendingRec) return;
    try { await dbPut(saveState.pendingRec); const id = saveState.pendingRec.id; saveState.pendingRec = null; $('retryBtn').hidden = true; let delNote=''; try { await dbDelete(R.CHECKPOINT_ID); } catch (e) { delNote='但检查点删除失败：'+e.name+'，请勿重复恢复，可放弃检查点。'; } statusEl.textContent = '重试保存成功：' + id + delNote; render(); renderDataset(); }
    catch (e) { statusEl.textContent = '重试保存仍失败：' + e.name + '。录音仍保留，请勿关闭页面。'; }
  };
  $('recoverBtn').onclick = async () => {
    if (!checkpointRec || !recoverGuard.tryAcquire()) return;
    $('recoverBtn').disabled = true;
    try {
      const res = await R.recoverCheckpoint({
        checkpointRec, dbPut, dbDelete, dbAll,
        verdict: (q, d) => AudioTools.verdict(q, d)
      });
      statusEl.textContent = res.message;
      if (res.checkpointDeleted) { checkpointRec = null; checkpointDeleteFailed = false; showCheckpoint(); }
      if (res.ok && !res.checkpointDeleted) checkpointDeleteFailed = true;
      // put failure: checkpointRec kept for retry; delete failure: kept
      // visible with explicit warning, recover button stays disabled below
      // via render/showCheckpoint only after user discards.
      if (res.ok) { render(); renderDataset(); }
    } finally {
      recoverGuard.release();
      // After delete-failure the formal record exists; keep recover disabled
      // so a second click cannot create a duplicate. Discard remains usable.
      $('recoverBtn').disabled = checkpointDeleteFailed;
    }
  };
  $('discardCheckpointBtn').onclick = async () => {
    if (!checkpointRec || recoverGuard.active()) return;
    if (!confirm('放弃这个未完成录音检查点？')) return;
    await dbDelete(R.CHECKPOINT_ID); checkpointRec = null; checkpointDeleteFailed = false; $('recoverBtn').disabled = false; showCheckpoint();
    statusEl.textContent = '已放弃检查点，正式录音未受影响。';
  };
  window.addEventListener('beforeunload', (e) => { if (R.shouldWarnBeforeUnload({ recording, stopping: saveState.stopping, pendingRec: saveState.pendingRec, pendingRaw: saveState.pendingRaw })) { e.preventDefault(); e.returnValue = '有未保存录音，关闭可能丢失。'; } });
  render();
  renderDataset();

  // ---------- Dataset / coverage UI ----------
  let datasetView = 'recommended';
  async function renderDataset() {
    if (!window.TextLibrary) return;
    let recs;
    try { recs = R.filterFormal(await dbAll()); }
    catch (e) {
      const el = document.getElementById('coverage');
      if (el) el.textContent = '本地数据库读取失败（' + (e && e.name || e) + '），覆盖率暂不可用，已有录音未受影响。';
      return;
    }
    const doneIds = [...new Set(recs.map((r) => r.textId).filter(Boolean))];
    const doneItems = recs.flatMap((r) => r.parsed || []);
    const cov = Coverage.compute(doneItems);
    const qualifiedItems = recs.filter((r) => r.qualityResult && r.qualityResult.pass).flatMap((r) => r.parsed || []);
    const qcov = Coverage.compute(qualifiedItems);
    const libCov = Coverage.compute(TextLibrary.flatMap((t) => PinyinParser.parsePinyinText(t.pinyin).items));
    $('coverageSummary').textContent =
      '声母 ' + cov.initials.count + '/' + cov.initials.total + '（' + cov.initials.percent + '%）· ' +
      '韵母 ' + cov.finals.count + '/' + cov.finals.total + '（' + cov.finals.percent + '%）· ' +
      '声调 ' + cov.tones.count + '/' + cov.tones.total + '（' + cov.tones.percent + '%）· ' +
'音节 ' + cov.syllables.count + '/' + cov.syllables.total + '（' + cov.syllables.percent + '%）' +
      '；句库覆盖音节 ' + libCov.syllables.count + '，合格录音覆盖音节 ' + qcov.syllables.count +
      '；已录 ' + doneIds.length + '/' + TextLibrary.length + ' 句，合格录音 ' +
      recs.filter((r) => r.qualityResult && r.qualityResult.pass).length + ' 条';
    $('coverageDetail').textContent =
      '未覆盖声母：' + (cov.initials.missing.join(' ') || '无') +
      '；未覆盖韵母：' + (cov.finals.missing.join(' ') || '无') +
      '；未覆盖声调：' + (cov.tones.missing.join(' ') || '无') +
      '；已覆盖组合 ' + cov.combos.count + ' 个。';
    const coveredFeats = new Set(doneItems.flatMap((i) => Coverage.featuresOf(i)));
    const rec = Optimizer.recommend(TextLibrary, doneIds, coveredFeats).recommended;
    let rows = [];
    if (datasetView === 'recommended') rows = rec;
    else if (datasetView === 'all') rows = TextLibrary;
    else if (datasetView === 'done') rows = TextLibrary.filter((t) => doneIds.includes(t.id));
    else rows = TextLibrary.filter((t) => !doneIds.includes(t.id));
    const ul = $('textList'); ul.innerHTML = '';
    for (const row of rows) {
      const li = document.createElement('li'); li.className = 'item';
      const t = document.createElement('div'); t.textContent = row.text;
      const m = document.createElement('div'); m.className = 'meta';
      m.textContent = row.id + ' · ' + row.pinyin + (row.contribution ? ' · 覆盖贡献 ' + row.contribution : '') + (doneIds.includes(row.id) ? ' · 已完成' : '');
      const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'btn'; btn.textContent = '用这句录音';
      btn.onclick = () => {
        window.__currentText = TextLibrary.find((x) => x.id === row.id);
        $('promptText').value = row.text;
        window.scrollTo({ top: 0, behavior: 'smooth' });
      };
      li.append(t, m, btn); ul.appendChild(li);
    }
  }
  document.querySelectorAll('[data-view]').forEach((b) => { b.onclick = () => { datasetView = b.dataset.view; renderDataset(); }; });

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('service-worker.js').catch(() => {});
})();
