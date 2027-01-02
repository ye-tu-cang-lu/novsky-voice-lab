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
    const reason = R.startBlockReason({ recording, starting: startState.starting, stopping: saveState.stopping, retrying: saveState.retrying, pendingRec: saveState.pendingRec, pendingRaw: saveState.pendingRaw, checkpointRec, initialized });
    if (reason) {
      statusEl.textContent = reason === 'init' ? '正在检查本地录音，请稍候再开始。'
        : reason === 'checkpoint' ? '有未完成录音检查点，请先在下方恢复或放弃检查点，再开始新录音。'
        : reason === 'retrying' ? '正在重试保存上一条录音，请等保存完成后再开始新录音。'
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
      const wav=AudioTools.encodeWav(AudioTools.normalize(samples),currentSampleRate);
      rec={id:R.CHECKPOINT_ID,checkpoint:true,recoveryId:currentRecoveryId,createdAt:new Date().toISOString(),text:$('promptText').value.trim(),textId:window.__currentText?window.__currentText.id:null,pinyin:window.__currentText?window.__currentText.pinyin:null,parsed:window.__currentText?PinyinParser.parsePinyinText(window.__currentText.pinyin).items:[],sampleRate:currentSampleRate,durationSec:+(total/currentSampleRate).toFixed(2),sizeBytes:wav.size,quality:AudioTools.quality(samples),parserVersion:'2.1',wav};
    }catch(e){statusEl.textContent='检查点写入失败：'+e.name+'。刷新/强制终止可能无法恢复当前录音。';return checkpointPromise;}
    // Serialized via shared coordination; stopRecording awaits it.
    checkpointPromise=R.coordinateCheckpointWrite({queue:checkpointQueue,dbPut,rec,
      onError:(e)=>{statusEl.textContent='检查点写入失败：'+e.name+'。刷新/强制终止可能无法恢复当前录音。';}});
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
        // Persisted on the formal record: if checkpoint deletion fails
        // after this save, reload recovery matches by recoveryId and
        // must not create a second formal record from the checkpoint.
        recoveryId: currentRecoveryId,
        createdAt: new Date().toISOString(),
        text: $('promptText').value.trim(),
        textId: window.__currentText ? window.__currentText.id : null,
        pinyin: window.__currentText ? window.__currentText.pinyin : null,
        parserVersion: '2.1'
      };
    } catch (e) {
      meta = { id: 'rec-' + Date.now(), recoveryId: currentRecoveryId, createdAt: new Date().toISOString(), text: '', textId: null, pinyin: null, parserVersion: '2.1' };
    }
    // Full pipeline guarded in attemptStopFromChunks: sampleRate read,
    // checkpoint wait, resource cleanup, chunk merge / Float32Array alloc,
    // encode/quality/parse/dbPut. Any failure keeps pendingRaw (original
    // chunks + merged samples if available, same meta/id) for retry;
    // stopping is reset in its finally.
    let res;
    try {
      res = await R.coordinateStopSave({
        chunks, meta, state: saveState, dbPut, dbDelete,
        getSampleRate: () => currentSampleRate,
        waitCheckpoint: async () => { try { await checkpointPromise; } catch (e) {} },
        cleanup: async () => {
          const c = await R.cleanupResources({ processor, source, stream, audioCtx });
          processor = null; source = null; stream = null; audioCtx = null;
          return c;
        },
        encode: (smp, sr) => AudioTools.encodeWav(AudioTools.normalize(smp), sr),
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
      const qv = res.rec.qualityResult;
      statusEl.textContent = '已保存到本机：' + res.rec.durationSec + ' 秒，' + Math.round(res.rec.sizeBytes / 1024) + ' KB。' +
        (qv ? (qv.pass ? '✅ 合格录音。' : '⚠️ 不合格：' + qv.issues.join('、') + '。建议重录。') : '') + cleanupNote + (res.delNote || '');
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
        rec.sampleRate + ' Hz · ' + fmtSize(rec.sizeBytes) + ' · ' + (rec.qualityResult ? (rec.qualityResult.pass ? '✅ 合格' : '⚠️ 不合格：' + rec.qualityResult.issues.join('、')) : '质量未知') + ' · 已保存在本机';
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

  let exporting = false;
  $('exportAllBtn').onclick = async () => {
    // WebView blocks/throttles multiple programmatic downloads (only some
    // WAVs landed), so batch export packs everything into ONE ZIP and
    // triggers exactly one download. Single-item export is unchanged.
    if (exporting) return;
    exporting = true;
    $('exportAllBtn').disabled = true;
    try {
      let recs;
      try { recs = R.filterFormal(await dbAll()).sort((a, b) => a.createdAt.localeCompare(b.createdAt)); }
      catch (e) { statusEl.textContent = '批量导出失败：读取本地录音失败（' + e.name + '）。已有录音未受影响。'; return; }
      const totalRecs = recs.length;
      recs = recs.filter((r) => !(r.qualityResult && (r.qualityResult.pass === false || r.qualityResult.qualified === false)));
      const skipped = totalRecs - recs.length;
      if (!recs.length) { statusEl.textContent = '没有合格录音可导出（不合格 ' + skipped + ' 条未导出）。'; return; }
      statusEl.textContent = '正在打包 ' + recs.length + ' 条合格录音为单个 ZIP…' + (skipped ? '（不合格 ' + skipped + ' 条不导出）' : '');
      const res = await R.buildBatchZip(recs, async (rec) => new Uint8Array(await rec.wav.arrayBuffer()));
      const failLines = res.failures.map((f) => f.id + ' 未打包：' + f.reason + '（可在列表单条重试）');
      if (!res.ok) {
        $('exportStatus').textContent = failLines.join('；');
        statusEl.textContent = '批量导出失败：没有可打包的录音，未触发下载。';
        return;
      }
      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const zipName = 'novsky-recordings-' + res.entries.length + '-' +
        now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + '-' +
        pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds()) + '.zip';
      try { AudioTools.download(new Blob([res.zip], { type: 'application/zip' }), zipName); }
      catch (e) {
        statusEl.textContent = '批量导出失败：触发 ZIP 下载失败（' + e.name + '）。录音仍在本机，可重试或单条导出。';
        return;
      }
      const lines = res.entries.map((en) => en.name + ' ' + en.size + 'B 已打包');
      $('exportStatus').textContent = lines.concat(failLines).join('；');
      statusEl.textContent = '已打包 ' + res.entries.length + ' 条录音为 ' + zipName + '（' + res.zipSize +
        'B），单个 ZIP 已触发下载（未确认落盘），请到下载目录确认文件并解压核对条数。' +
        (res.failures.length ? '另有 ' + res.failures.length + ' 条未打包，见下方。' : '');
    } finally {
      exporting = false;
      $('exportAllBtn').disabled = false;
    }
  };

  $('promptText').addEventListener('input', () => {
    if (window.__currentText && $('promptText').value.trim() !== window.__currentText.text) window.__currentText = null;
  });
  document.querySelectorAll('[data-sample]').forEach((btn) => {
    btn.onclick = () => { window.__currentText = TextLibrary.find((x) => btn.dataset.sample.replace(/[，。、！？；：\s]/g,'').startsWith(x.text.replace(/[，。、！？；：\s]/g,''))) || null; $('promptText').value = btn.dataset.sample; };
  });
  recordBtn.onclick = startRecording;
  stopBtn.onclick = stopRecording;
  window.addEventListener('pagehide', () => { if (recording) stopRecording(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && recording) { statusEl.textContent = '页面切到后台，录音自动停止并保存。'; stopRecording(); }
  });
  $('retryBtn').onclick = async () => {
    // Disable immediately against double-click; the shared mutex in
    // coordinateRetrySave (state.retrying) is the real guard.
    if (saveState.retrying) return;
    $('retryBtn').disabled = true;
    try {
      // Shared coordination: pendingRaw re-encode / pendingRec same-id
      // rewrite + checkpoint cleanup. Invalid stored sampleRate stays
      // unrecoverable (no temp AudioContext rate impersonation).
      const raw = saveState.pendingRaw;
      const res = await R.coordinateRetrySave({
        state: saveState, dbPut, dbDelete,
        encode: (smp, sr) => AudioTools.encodeWav(AudioTools.normalize(smp), sr),
        quality: (smp) => AudioTools.quality(smp),
        verdict: (q, d) => AudioTools.verdict(q, d),
        parse: () => raw && raw.meta.pinyin ? PinyinParser.parsePinyinText(raw.meta.pinyin).items : []
      });
      if (res.ok) { $('retryBtn').hidden = true; statusEl.textContent = '重试保存成功：' + res.rec.id + (res.delNote || ''); render(); renderDataset(); }
      else statusEl.textContent = res.message;
    } finally {
      // Re-enable only if a pending recording still needs retrying.
      $('retryBtn').disabled = !(saveState.pendingRaw || saveState.pendingRec);
    }
  };
  $('recoverBtn').onclick = async () => {
    if (!checkpointRec || !recoverGuard.tryAcquire()) return;
    $('recoverBtn').disabled = true;
    try {
      const res = await R.coordinateRecover({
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
  window.addEventListener('beforeunload', (e) => { if (R.shouldWarnBeforeUnload({ recording, stopping: saveState.stopping, pendingRec: saveState.pendingRec, pendingRaw: saveState.pendingRaw, retrying: saveState.retrying })) { e.preventDefault(); e.returnValue = '有未保存录音，关闭可能丢失。'; } });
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
    const doneIds = [...new Set(recs.flatMap((r) => {
      if (r.textId) return [r.textId];
      const hit = r.text && TextLibrary.find((x) => r.text.replace(/[，。、！？；：\s]/g,'').startsWith(x.text.replace(/[，。、！？；：\s]/g,'')));
      return hit ? [hit.id] : [];
    }))];
    const doneItems = recs.flatMap((r) => {
      if (r.parsed && r.parsed.length) return r.parsed;
      const hit = r.text && TextLibrary.find((x) => r.text.replace(/[，。、！？；：\s]/g,'').startsWith(x.text.replace(/[，。、！？；：\s]/g,'')));
      return hit ? PinyinParser.parsePinyinText(hit.pinyin).items : [];
    });
    const cov = Coverage.compute(doneItems);
    const qualifiedItems = recs.filter((r) => r.qualityResult && r.qualityResult.pass).flatMap((r) => r.parsed || []);
    const qcov = Coverage.compute(qualifiedItems);
    const libCov = Coverage.compute(TextLibrary.flatMap((t) => PinyinParser.parsePinyinText(t.pinyin).items));
    const bar = (label, c) =>
      '<div class="covRow"><span class="covLabel">' + label + '</span>' +
      '<span class="covBar"><i style="width:' + c.percent + '%"></i></span>' +
      '<span class="covNum">' + c.count + '/' + c.total + ' · ' + c.percent + '%</span></div>';
    $('coverageSummary').innerHTML =
      bar('声母', cov.initials) + bar('韵母', cov.finals) + bar('声调', cov.tones) + bar('音节', cov.syllables) +
      '<p class="sub" style="margin:8px 0 0">已录 ' + doneIds.length + '/' + TextLibrary.length + ' 句 · 合格录音 ' +
      recs.filter((r) => r.qualityResult && r.qualityResult.pass).length + ' 条 · 合格覆盖音节 ' + qcov.syllables.count +
      ' · 句库覆盖 ' + libCov.syllables.count + '</p>';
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
    else if (datasetView === 'sentences') rows = TextLibrary.concat(window.LongTexts || []);
    else if (datasetView === 'full') rows = (window.FullPinyinTexts || []);
    else if (datasetView === 'simple') rows = (window.SimplePinyinTexts || []);
    else if (datasetView === 'long') {
      const covered = new Set(doneItems.map((i) => i.raw));
      rows = (window.LongTexts || []).map((t) => {
        const pys = t.pinyin.split(' ');
        return Object.assign({}, t, { contribution: pys.filter((p) => !covered.has(p)).length, totalSyllables: new Set(pys).size });
      }).sort((a, b) => b.contribution - a.contribution);
    }
    else rows = TextLibrary.filter((t) => !doneIds.includes(t.id));
    const onlyUn = document.getElementById('onlyUnrecorded');
    if (onlyUn && onlyUn.checked) rows = rows.filter((t) => !doneIds.includes(t.id));
    const tp = document.getElementById('topProgress');
    if (tp) tp.textContent = '已录 ' + doneIds.length + ' · 音节覆盖 ' + cov.syllables.count + '/401';
    const ul = $('textList'); ul.innerHTML = '';
    for (const row of rows) {
      const li = document.createElement('li'); li.className = 'item';
      const t = document.createElement('div'); t.textContent = row.text;
      if (datasetView === 'full' || datasetView === 'simple') { t.style.fontSize = '26px'; t.style.letterSpacing = '4px'; }
      const m = document.createElement('div'); m.className = 'meta';
      m.textContent = (doneIds.includes(row.id) ? '🟢 ' : '⚪ ') + row.id + ' · ' + ((datasetView === 'full' || datasetView === 'simple') ? toneMark(row.pinyin) : row.pinyin) + (row.contribution ? ' · 覆盖贡献 ' + row.contribution : '') + (row.totalSyllables ? ' · 共 ' + row.totalSyllables + ' 音节' : '') + (doneIds.includes(row.id) ? ' · 已完成' : '');
      const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'btn'; btn.textContent = (datasetView === 'full' || datasetView === 'simple') ? '逐字读这一行' : '用这句录音';
      btn.onclick = () => {
        window.__currentText = TextLibrary.find((x) => x.id === row.id) || (window.LongTexts || []).find((x) => x.id === row.id) || (window.FullPinyinTexts || []).find((x) => x.id === row.id) || (window.SimplePinyinTexts || []).find((x) => x.id === row.id);
        $('promptText').value = row.text;
        window.scrollTo({ top: 0, behavior: 'smooth' });
      };
      li.append(t, m, btn); ul.appendChild(li);
    }
  }

  function toneMark(py) {
    var marks = { a: 'āáǎà', e: 'ēéěè', i: 'īíǐì', o: 'ōóǒò', u: 'ūúǔù', v: 'ǖǘǚǜ' };
    return py.split(' ').map(function (s) {
      var tone = parseInt(s.slice(-1)) || 5, base = s.replace(/[1-5]$/, '');
      if (tone === 5) return base.replace('v', 'ü');
      var idx = base.search(/[aeo]/);
      if (idx < 0) idx = base.search(/[iu]/);
      if (idx < 0) idx = base.indexOf('v');
      if (idx < 0) return base;
      return (base.slice(0, idx) + marks[base[idx]][tone - 1] + base.slice(idx + 1)).replace('v', 'ü');
    }).join('  ');
  }
  document.querySelectorAll('[data-view]').forEach((b) => { b.onclick = () => { datasetView = b.dataset.view; renderDataset(); }; });
  const onlyUnEl = document.getElementById('onlyUnrecorded');
  if (onlyUnEl) onlyUnEl.onchange = () => renderDataset();


  const importBtn = $('importAllBtn'), importFile = $('importAllFile');
  if (importBtn && importFile) {
    importBtn.onclick = () => importFile.click();
    importFile.onchange = async () => {
      const file = importFile.files[0]; if (!file) return;
      try {
        const buf = new Uint8Array(await file.arrayBuffer());
        const files = {}; let manifest = null;
        let off = 0; const dv = new DataView(buf.buffer);
        while (off + 30 <= buf.length && dv.getUint32(off, true) === 0x04034b50) {
          const nameLen = dv.getUint16(off + 26, true), extraLen = dv.getUint16(off + 28, true);
          const size = dv.getUint32(off + 18, true);
          const name = new TextDecoder().decode(buf.slice(off + 30, off + 30 + nameLen));
          const data = buf.slice(off + 30 + nameLen + extraLen, off + 30 + nameLen + extraLen + size);
          files[name] = data;
          if (name === 'manifest.json') manifest = JSON.parse(new TextDecoder().decode(data));
          off += 30 + nameLen + extraLen + size;
        }
        let n = 0;
        const existing = new Set((await dbAll()).map((x) => x.id));
        if (manifest && manifest.records) {
          for (const m of manifest.records) {
            if (!files[m.file] || existing.has(m.id)) continue;
            await dbPut({ id: m.id, text: m.text, textId: m.textId, pinyin: m.pinyin,
              createdAt: m.createdAt || new Date().toISOString(), durationSec: m.durationSec,
              sizeBytes: files[m.file].length, qualityResult: m.qualityResult,
              wav: new Blob([files[m.file]], { type: 'audio/wav' }) });
            n++;
          }
        } else {
          for (const name of Object.keys(files)) {
            if (!/\.wav$/i.test(name)) continue;
            const id = name.replace(/\.wav$/i, '');
            if (existing.has(id)) continue;
            await dbPut({ id, text: id, textId: '', pinyin: '', createdAt: new Date().toISOString(),
              durationSec: 0, sizeBytes: files[name].length, qualityResult: null,
              wav: new Blob([files[name]], { type: 'audio/wav' }) });
            n++;
          }
        }
        statusEl.textContent = '已导入 ' + n + ' 条录音（已存在的跳过）。';
        render();
      } catch (e) { statusEl.textContent = '导入失败：' + e.message; }
      importFile.value = '';
    };
  }


  // 伴读采集：先逐字朗读提示（拼音+高亮），听完再录，不会读也能采
  const guideBtn = $('guideBtn'), guideBox = $('guideBox');
  if (guideBtn) guideBtn.onclick = () => {
    const text = $('promptText').value.trim();
    if (!text) { statusEl.textContent = '先点选一行要录的拼音/句子，再伴读。'; return; }
    const chars = text.replace(/[、，]/g, ' ').split('').filter((c) => c.trim());
    guideBox.innerHTML = '';
    const cells = chars.map((c) => {
      const cell = document.createElement('span');
      cell.style.cssText = 'min-width:52px;text-align:center;padding:6px 4px;border:1px solid var(--border,#444);border-radius:10px;line-height:1.2';
      let py = '';
      if (window.pinyinPro && /[\u4e00-\u9fff]/.test(c)) {
        const arr = window.pinyinPro.pinyin(c, { toneType: 'symbol', type: 'array' });
        py = arr && arr[0] !== c ? arr[0] : '';
      }
      cell.innerHTML = '<span style="display:block;font-size:12px;opacity:.75">' + py + '</span><span style="font-size:24px">' + c + '</span>';
      guideBox.appendChild(cell);
      return cell;
    });
    statusEl.textContent = '伴读中：听一个字，跟念一个字…';
    let i = 0;
    const next = () => {
      cells.forEach((el) => { el.style.outline = ''; });
      if (i >= cells.length) { statusEl.textContent = '伴读完，点「开始录音」照着读一遍。'; return; }
      const cell = cells[i], ch = chars[i]; i++;
      cell.style.outline = '3px solid #007aff';
      const u = new SpeechSynthesisUtterance(ch);
      u.lang = 'zh-CN'; u.rate = 0.95;
      u.onend = () => setTimeout(next, 150);
      u.onerror = () => setTimeout(next, 600);
      speechSynthesis.cancel(); speechSynthesis.speak(u);
    };
    next();
  };

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('service-worker.js').catch(() => {});
})();
