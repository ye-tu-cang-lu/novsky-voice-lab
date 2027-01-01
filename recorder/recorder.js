'use strict';
// NOVSKY-VOICE-LAB phase 1: record / play / re-record / delete, IndexedDB local storage, WAV export.
// Recordings never leave the device unless the user exports them manually.
(function () {
  const $ = (id) => document.getElementById(id);
  const statusEl = $('status'), listEl = $('list'), summaryEl = $('summary');
  const recordBtn = $('recordBtn'), stopBtn = $('stopBtn');

  // ---------- IndexedDB ----------
  const DB_NAME = 'novsky-voice-lab', STORE = 'recordings';
  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return; settled = true;
        reject(new Error('IndexedDB 打开超时'));
      }, 8000);
      req.onsuccess = () => {
        if (settled) { try { req.result.close(); } catch (e) {} return; }
        settled = true; clearTimeout(timer); resolve(req.result);
      };
      req.onerror = () => {
        if (settled) return; settled = true; clearTimeout(timer); reject(req.error);
      };
      req.onblocked = () => { statusEl.textContent = '本地数据库被其他页面占用，请关闭其他页面后重试。'; };
    });
  }
  async function dbOp(mode, fn) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      let result;
      req.onsuccess = () => { result = req.result; };
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => { db.close(); resolve(result); };
      tx.onerror = () => { db.close(); reject(tx.error); };
      tx.onabort = () => { db.close(); reject(tx.error || new Error('transaction aborted')); };
    });
  }
  const dbAll = () => dbOp('readonly', (s) => s.getAll());
  const dbPut = (rec) => dbOp('readwrite', (s) => s.put(rec));
  const dbDelete = (id) => dbOp('readwrite', (s) => s.delete(id));

  // ---------- Recording ----------
  let audioCtx = null, stream = null, processor = null, source = null;
  let chunks = [], recording = false, startedAt = 0, timer = null;

  async function startRecording() {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch (e) {
      statusEl.textContent = '麦克风权限被拒绝或不可用：' + e.name + '。请在浏览器设置里允许麦克风后重试。';
      return;
    }
    try {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') await audioCtx.resume();
    } catch (e) {
      stream.getTracks().forEach((t) => t.stop());
      statusEl.textContent = '音频初始化失败：' + e.name + '，已释放麦克风。';
      return;
    }
    source = audioCtx.createMediaStreamSource(stream);
    processor = audioCtx.createScriptProcessor(4096, 1, 1);
    chunks = [];
    processor.onaudioprocess = (ev) => {
      const data = ev.inputBuffer.getChannelData(0);
      chunks.push(new Float32Array(data));
      let peak = 0;
      for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
      $('levelBar').style.width = Math.min(100, peak * 100) + '%';
    };
    source.connect(processor);
    processor.connect(audioCtx.destination);
    recording = true;
    startedAt = Date.now();
    recordBtn.disabled = true; recordBtn.classList.add('recording');
    recordBtn.textContent = '● 录音中…';
    stopBtn.disabled = false;
    timer = setInterval(() => {
      statusEl.textContent = '录音中 ' + ((Date.now() - startedAt) / 1000).toFixed(1) + ' 秒，采样率 ' + audioCtx.sampleRate + ' Hz';
    }, 100);
  }

  async function stopRecording() {
    if (!recording) return;
    recording = false;
    clearInterval(timer);
    const sampleRate = audioCtx.sampleRate;
    processor.disconnect(); source.disconnect();
    stream.getTracks().forEach((t) => t.stop());
    await audioCtx.close();
    $('levelBar').style.width = '0';
    recordBtn.disabled = false; recordBtn.classList.remove('recording');
    recordBtn.textContent = '● 开始录音';
    stopBtn.disabled = true;

    const total = chunks.reduce((n, c) => n + c.length, 0);
    const samples = new Float32Array(total);
    let off = 0;
    for (const c of chunks) { samples.set(c, off); off += c.length; }
    if (total < sampleRate * 0.3) { statusEl.textContent = '录音太短（不足 0.3 秒），未保存。'; return; }

    const wav = AudioTools.encodeWav(samples, sampleRate);
    const rec = {
      id: 'rec-' + (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2, 10)),
      createdAt: new Date().toISOString(),
      text: $('promptText').value.trim(),
      textId: window.__currentText ? window.__currentText.id : null,
      pinyin: window.__currentText ? window.__currentText.pinyin : null,
      parsed: window.__currentText ? PinyinParser.parsePinyinText(window.__currentText.pinyin).items : [],
      sampleRate,
      durationSec: +(total / sampleRate).toFixed(2),
      sizeBytes: wav.size,
      quality: AudioTools.quality(samples),
      parserVersion: '2.1',
      wav
    };
    rec.qualityResult = AudioTools.verdict(rec.quality, rec.durationSec);
    try {
      await dbPut(rec);
      statusEl.textContent = '已保存到本机：' + rec.durationSec + ' 秒，' + Math.round(rec.sizeBytes / 1024) + ' KB。';
    } catch (e) {
      statusEl.textContent = '保存失败（存储空间或浏览器限制）：' + e.name;
    }
      render(); renderDataset();
  }

  // ---------- List ----------
  function fmtSize(b) { return b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.round(b / 1024) + ' KB'; }
  async function render() {
    let recs = [];
    try { recs = (await dbAll()).sort((a, b) => b.createdAt.localeCompare(a.createdAt)); }
    catch (e) { summaryEl.textContent = '读取本地录音失败：' + e.name; return; }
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
    const recs = await dbAll();
    if (!recs.length) { statusEl.textContent = '没有可导出的录音。'; return; }
    recs.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    recs.forEach((rec, i) => setTimeout(() => AudioTools.download(rec.wav, rec.id + '.wav'), i * 400));
    statusEl.textContent = '正在批量导出 ' + recs.length + ' 个 WAV…';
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
  render();
  renderDataset();

  // ---------- Dataset / coverage UI ----------
  let datasetView = 'recommended';
  async function renderDataset() {
    if (!window.TextLibrary) return;
    let recs;
    try { recs = await dbAll(); }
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
