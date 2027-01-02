// NOVSKY 离线音色拟合：参数化拟合（非神经模型）。
// 拟合：全部录音（不合格自动增益放大）逐帧(25ms窗/10ms步)分析 F0/RMS/ZCR/20 个 mel 频带能量，
// 按音节与声韵单元聚合平均参数，存 localStorage，可导出/导入 JSON。
// 合成：谐波+噪声源按频带包络加权（加性合成）重建，声调 F0 曲线生成。
(function () {
  'use strict';
  var LS_KEY = 'novsky-timbre-params-v1';
  var TUNE_KEY = 'novsky-timbre-tune-v1';
  var tune = { pitch: 1, bright: 0, breath: 1 };
  try { var _t = JSON.parse(localStorage.getItem(TUNE_KEY) || 'null'); if (_t) tune = { pitch: +_t.pitch || 1, bright: +_t.bright || 0, breath: _t.breath == null ? 1 : +_t.breath }; } catch (e) {}
  function saveTune() { try { localStorage.setItem(TUNE_KEY, JSON.stringify(tune)); } catch (e) {} }
  var BANDS = 20, FFT_N = 1024;
  var statusEl = document.getElementById('fitStatus');
  var textEl = document.getElementById('ttsText');
  var ctx = null, playing = [];
  function ac() { if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)(); if (ctx.state === 'suspended') ctx.resume(); return ctx; }
  function say(m) { if (statusEl) statusEl.textContent = m; }

  // ---------- DSP helpers ----------
  function fft(re, im) {
    var n = re.length;
    for (var i = 1, j = 0; i < n; i++) {
      var bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { var t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (var len = 2; len <= n; len <<= 1) {
      var ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
      for (var i2 = 0; i2 < n; i2 += len) {
        var cwr = 1, cwi = 0;
        for (var k = 0; k < len / 2; k++) {
          var ur = re[i2 + k], ui = im[i2 + k];
          var vr = re[i2 + k + len / 2] * cwr - im[i2 + k + len / 2] * cwi;
          var vi = re[i2 + k + len / 2] * cwi + im[i2 + k + len / 2] * cwr;
          re[i2 + k] = ur + vr; im[i2 + k] = ui + vi;
          re[i2 + k + len / 2] = ur - vr; im[i2 + k + len / 2] = ui - vi;
          var nwr = cwr * wr - cwi * wi; cwi = cwr * wi + cwi * wr; cwr = nwr;
        }
      }
    }
  }
  function mel(f) { return 2595 * Math.log10(1 + f / 700); }
  function invMel(m) { return 700 * (Math.pow(10, m / 2595) - 1); }
  var bandEdges = null;
  function edges(sr) {
    if (bandEdges && bandEdges.sr === sr) return bandEdges.e;
    var lo = mel(80), hi = mel(Math.min(8000, sr / 2)), e = [];
    for (var i = 0; i <= BANDS; i++) e.push(invMel(lo + (hi - lo) * i / BANDS));
    bandEdges = { sr: sr, e: e }; return e;
  }
  function frameBands(data, off, sr) {
    var re = new Float64Array(FFT_N), im = new Float64Array(FFT_N);
    var win = Math.min(Math.floor(sr * 0.025), data.length - off);
    for (var i = 0; i < win; i++) re[i] = data[off + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / win));
    fft(re, im);
    var e = edges(sr), bands = new Array(BANDS).fill(0), counts = new Array(BANDS).fill(0);
    for (var bin = 1; bin < FFT_N / 2; bin++) {
      var f = bin * sr / FFT_N;
      if (f < e[0] || f >= e[BANDS]) continue;
      var b = 0; while (b < BANDS - 1 && f >= e[b + 1]) b++;
      bands[b] += re[bin] * re[bin] + im[bin] * im[bin]; counts[b]++;
    }
    for (var j = 0; j < BANDS; j++) bands[j] = Math.sqrt(bands[j] / Math.max(1, counts[j]));
    return bands;
  }
  function frameF0(data, off, sr) {
    var win = Math.min(Math.floor(sr * 0.04), data.length - off);
    if (win < sr / 60) return { f0: 0, voicing: 0 };
    var minLag = Math.floor(sr / 400), maxLag = Math.min(Math.floor(sr / 60), win - 1);
    var sum = 0; for (var i = 0; i < win; i++) sum += data[off + i] * data[off + i];
    if (sum < 1e-6) return { f0: 0, voicing: 0 };
    var bestLag = 0, best = 0;
    for (var lag = minLag; lag <= maxLag; lag++) {
      var c = 0; for (var q = 0; q + lag < win; q += 2) c += data[off + q] * data[off + q + lag];
      if (c > best) { best = c; bestLag = lag; }
    }
    var norm = best / (sum / 2);
    return { f0: norm > 0.35 && bestLag ? sr / bestLag : 0, voicing: Math.max(0, Math.min(1, norm)) };
  }
  function splitSyllable(py) {
    var base = py.replace(/[1-5]$/, '').replace(/r$/, '');
    var m = base.match(/^(zh|ch|sh|[bpmfdtnlgkhjqxrzcs])?(.*)$/);
    var ini = m[1] || '', fin = m[2];
    if ((ini === 'z' || ini === 'c' || ini === 's') && fin === 'i') fin = 'iz';
    if ((ini === 'zh' || ini === 'ch' || ini === 'sh' || ini === 'r') && fin === 'i') fin = 'izh';
    var ymap = { i: 'i', ia: 'ia', ie: 'ie', iao: 'iao', iu: 'iu', ian: 'ian', iang: 'iang', in: 'in', ing: 'ing', iong: 'iong' };
    if (!ini && base[0] === 'y') fin = ymap[base.slice(1)] || base.slice(1);
    if (!ini && base[0] === 'w') fin = { u: 'u', a: 'ua', o: 'uo', ai: 'uai', ei: 'ui', an: 'uan', en: 'un', ang: 'uang' }[base.slice(1)] || base.slice(1);
    if (/^[jqx]$/.test(ini) && fin[0] === 'u') fin = 'v' + fin.slice(1);
    return { ini: ini, fin: fin };
  }

  // ---------- fitting ----------
  function newAgg() { return { frames: 0, f0s: [], bands: new Array(BANDS).fill(0), rms: 0, zcr: 0, voicing: 0 }; }
  function addFrame(agg, fr) {
    agg.frames++; agg.rms += fr.rms; agg.zcr += fr.zcr; agg.voicing += fr.voicing;
    if (fr.f0) agg.f0s.push(fr.f0);
    for (var i = 0; i < BANDS; i++) agg.bands[i] += fr.bands[i];
  }
  function finishAgg(agg) {
    var f0s = agg.f0s.slice().sort(function (a, b) { return a - b; });
    var bands = agg.bands.map(function (v) { return +(v / Math.max(1, agg.frames)).toFixed(5); });
    var total = bands.reduce(function (a, b) { return a + b; }, 0) || 1e-9;
    var hi = bands.slice(Math.floor(BANDS * 0.65)).reduce(function (a, b) { return a + b; }, 0);
    return {
      frames: agg.frames,
      f0Mean: f0s.length ? Math.round(f0s.reduce(function (a, b) { return a + b; }, 0) / f0s.length) : 0,
      f0Min: f0s.length ? Math.round(f0s[Math.floor(f0s.length * 0.1)]) : 0,
      f0Max: f0s.length ? Math.round(f0s[Math.floor(f0s.length * 0.9)]) : 0,
      rms: +(agg.rms / Math.max(1, agg.frames)).toFixed(4),
      zcr: +(agg.zcr / Math.max(1, agg.frames)).toFixed(4),
      voicing: +(agg.voicing / Math.max(1, agg.frames)).toFixed(3),
      breath: +(hi / total).toFixed(3),
      bands: bands.map(function (v) { return +(v / total).toFixed(4); })
    };
  }
  async function fit() {
    say('拟合中：读取录音（不合格自动放大）…');
    var db = window.NovskyDb.createDb(window.indexedDB);
    // Unqualified takes are included (auto-gained below), not excluded:
    // quiet iPad recordings still carry usable timbre.
    var recs = (await db.dbAll()).filter(function (r) {
      return !r.checkpoint && r.wav;
    });
    var units = {}, used = 0;
    for (var r of recs) {
      var rec = r;
      if (!rec.pinyin && rec.text) {
        var hit = (window.TextLibrary || []).find(function (x) {
          return rec.text.replace(/[，。、！？；：\s]/g, '').startsWith(x.text.replace(/[，。、！？；：\s]/g, ''));
        });
        if (hit) rec = Object.assign({}, rec, { pinyin: hit.pinyin });
      }
      if (!rec.pinyin) continue;
      var pys = rec.pinyin.split(' ').filter(Boolean);
      if (!pys.length) continue;
      var buf = await ac().decodeAudioData(await rec.wav.arrayBuffer());
      var data = window.AudioTools ? window.AudioTools.normalize(buf.getChannelData(0)) : buf.getChannelData(0), sr = buf.sampleRate;
      var start = 0, end = data.length;
      while (start < end && Math.abs(data[start]) < 0.02) start++;
      while (end > start && Math.abs(data[end - 1]) < 0.02) end--;
      if (end - start < sr * 0.1) continue;
      used++;
      // energy-valley bounds near expected positions (same approach as tts.js)
      var frame = Math.max(64, Math.floor(sr * 0.01)), energy = [];
      for (var f = start; f < end; f += frame) {
        var s = 0, n = Math.min(frame, end - f);
        for (var j = 0; j < n; j++) s += data[f + j] * data[f + j];
        energy.push(Math.sqrt(s / n));
      }
      var bounds = [start];
      for (var k = 1; k < pys.length; k++) {
        var expect = Math.floor(energy.length * k / pys.length);
        var lo = Math.max(1, Math.floor(expect * 0.7)), hi2 = Math.min(energy.length - 1, Math.ceil(expect * 1.3));
        var best = expect, bestE = Infinity;
        for (var m = lo; m <= hi2; m++) if (energy[m] < bestE) { bestE = energy[m]; best = m; }
        bounds.push(Math.min(end, start + best * frame));
      }
      bounds.push(end);
      var hop = Math.floor(sr * 0.01);
      pys.forEach(function (py, i) {
        var key = py.replace(/r$/, '');
        var sp = splitSyllable(key);
        var keys = [key, key.replace(/[1-5]$/, '')];
        if (sp.ini) keys.push('ini:' + sp.ini);
        if (sp.fin) keys.push('fin:' + sp.fin);
        for (var off = bounds[i]; off + hop < bounds[i + 1]; off += hop) {
          var win = Math.min(Math.floor(sr * 0.025), bounds[i + 1] - off);
          var sum = 0, cross = 0;
          for (var q = 0; q < win; q++) { sum += data[off + q] * data[off + q]; if (q && (data[off + q] >= 0) !== (data[off + q - 1] >= 0)) cross++; }
          var rms = Math.sqrt(sum / Math.max(1, win));
          if (rms < 0.015) continue;
          var f0r = frameF0(data, off, sr);
          var fr = { rms: rms, zcr: cross / Math.max(1, win), f0: f0r.f0, voicing: f0r.voicing, bands: frameBands(data, off, sr) };
          keys.forEach(function (kk) { addFrame(units[kk] = units[kk] || newAgg(), fr); });
        }
      });
      say('拟合中：已分析 ' + used + ' 条录音…');
      await new Promise(function (res) { setTimeout(res, 0); });
    }
    var out = {}, f0All = [];
    Object.keys(units).forEach(function (kk) {
      out[kk] = finishAgg(units[kk]);
      if (kk.indexOf(':') < 0 && out[kk].f0Mean) f0All.push(out[kk].f0Mean);
    });
    var params = {
      format: 'novsky-timbre', version: 1, fittedAt: new Date().toISOString(),
      recordings: used, bands: BANDS,
      avgF0: f0All.length ? Math.round(f0All.reduce(function (a, b) { return a + b; }, 0) / f0All.length) : 120,
      units: out
    };
    params.summary = summarize(params);
    try { localStorage.setItem(LS_KEY, JSON.stringify(params)); } catch (e) { say('参数保存失败（存储空间）：' + e.message); return params; }
    showStatus(params);
    return params;
  }
  function loadParams() {
    try { var p = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); return p && p.units ? p : null; }
    catch (e) { return null; }
  }
  function summarize(p) {
    var keys = Object.keys(p.units).filter(function (k) { return k.indexOf(':') < 0; });
    var lo = 0, hi = 0, breathW = 0, breathSum = 0;
    keys.forEach(function (k) { var u = p.units[k];
      if (u.f0Min && (!lo || u.f0Min < lo)) lo = u.f0Min;
      if (u.f0Max > hi) hi = u.f0Max;
      breathSum += (u.breath || 0) * (u.frames || 1); breathW += (u.frames || 1);
    });
    // average final(vowel) envelope -> formant peak estimates
    var avg = new Array(BANDS).fill(0), w = 0;
    Object.keys(p.units).forEach(function (k) { if (k.indexOf('fin:') !== 0) return; var u = p.units[k];
      for (var i = 0; i < BANDS; i++) avg[i] += u.bands[i] * (u.frames || 1); w += (u.frames || 1); });
    if (!w) keys.forEach(function (k) { var u = p.units[k];
      for (var i = 0; i < BANDS; i++) avg[i] += u.bands[i] * (u.frames || 1); w += (u.frames || 1); });
    if (w) avg = avg.map(function (v) { return v / w; });
    var e = edges(48000), centers = [];
    for (var b = 0; b < BANDS; b++) centers.push(Math.sqrt(e[b] * e[b + 1]));
    function peak(fLo, fHi) { var best = 0, bv = -1;
      for (var i = 0; i < BANDS; i++) if (centers[i] >= fLo && centers[i] <= fHi && avg[i] > bv) { bv = avg[i]; best = centers[i]; }
      return Math.round(best); }
    return { avgF0: p.avgF0, f0Range: [lo, hi], formantsHz: { F1: peak(200, 1000), F2: peak(800, 2500), F3: peak(2000, 4000) },
      formantsNote: '估计值（频带包络峰值）', breathRatio: breathW ? +(breathSum / breathW).toFixed(3) : 0, units: keys.length };
  }
  function showStatus(p) {
    if (!p) { say('尚未拟合。点「拟合我的音色」用录音离线分析（不合格自动放大）。'); return; }
    var sum = p.summary || summarize(p); p.summary = sum;
    say('已拟合 ' + sum.units + ' 个音节单元（' + p.recordings + ' 条录音）。参数拟合，非神经模型，音质待真机验证。');
    var el = document.getElementById('fitSummary');
    if (el) el.textContent = '平均基频 ' + sum.avgF0 + 'Hz（范围 ' + sum.f0Range[0] + '–' + sum.f0Range[1] + 'Hz）· 共振峰估计 F1 ' +
      sum.formantsHz.F1 + 'Hz / F2 ' + sum.formantsHz.F2 + 'Hz / F3 ' + sum.formantsHz.F3 + 'Hz · 平均气声比 ' +
      Math.round(sum.breathRatio * 100) + '% · 拟合单元 ' + sum.units + ' 个';
  }

  // ---------- parametric synthesis ----------
  function bandGain(bands, freq, sr) {
    var e = edges(sr);
    if (freq <= e[0]) return bands[0];
    if (freq >= e[BANDS]) return bands[BANDS - 1] * 0.3;
    var b = 0; while (b < BANDS - 1 && freq >= e[b + 1]) b++;
    var t = (Math.log(freq) - Math.log(e[b])) / (Math.log(e[b + 1]) - Math.log(e[b]));
    return bands[b] * (1 - t) + (bands[b + 1] || bands[b]) * t;
  }
  var TONE = { 1: [1.08, 1.08], 2: [0.92, 1.18], 3: [0.98, 0.8], 4: [1.18, 0.78], 5: [0.95, 0.9] };
  function renderUnit(params, py, sr) {
    var tone = parseInt(py.slice(-1)) || 5;
    var sp = splitSyllable(py);
    var unit = params.units[py] || params.units[py.replace(/[1-5]$/, '')] || null;
    var iniU = sp.ini ? params.units['ini:' + sp.ini] : null;
    var finU = sp.fin ? params.units['fin:' + sp.fin] : null;
    if (!unit && !finU && !iniU) return null;
    var dur = 0.3, n = Math.floor(sr * dur), out = new Float32Array(n);
    var baseF0 = ((unit && unit.f0Mean) || params.avgF0 || 120) * tune.pitch;
    var curve = TONE[tone] || TONE[5];
    var phase = 0, seed = 22222;
    function rnd() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x40000000 - 1; }
    var lp = 0;
    for (var i = 0; i < n; i++) {
      var t = i / n;
      // head = initial params, body = final/unit params, crossfade 30-45%
      var head = iniU && !unit ? iniU : (iniU || unit || finU);
      var body = unit || finU || iniU;
      var mix = unit ? 1 : Math.max(0, Math.min(1, (t - 0.3) / 0.15));
      var f0 = baseF0 * (curve[0] + (curve[1] - curve[0]) * t);
      phase += 2 * Math.PI * f0 / sr;
      var voicing = head.voicing * (1 - mix) + body.voicing * mix;
      var breath = (head.breath * (1 - mix) + body.breath * mix) * tune.breath;
      var harm = 0, norm = 0;
      for (var h = 1; h * f0 < Math.min(8000, sr / 2); h++) {
        var g = (bandGain(head.bands, h * f0, sr) * (1 - mix) + bandGain(body.bands, h * f0, sr) * mix) * Math.pow(Math.max(0.2, Math.min(8, h * f0 / 1000)), tune.bright * 0.7);
        harm += g * Math.sin(h * phase) / Math.sqrt(h); norm += g;
      }
      harm = norm ? harm / norm : 0;
      lp += 0.25 * (rnd() - lp);
      var noise = lp * (0.3 + breath * 2);
      var env = Math.min(1, i / (sr * 0.02)) * Math.min(1, (n - i) / (sr * 0.05));
      out[i] = env * (voicing * harm * 1.6 + (1 - voicing * 0.7) * noise * 0.5);
    }
    // normalize peak to 0.7
    var peak = 0; for (var j = 0; j < n; j++) peak = Math.max(peak, Math.abs(out[j]));
    if (peak > 0) for (var k2 = 0; k2 < n; k2++) out[k2] *= 0.7 / peak;
    var b = ac().createBuffer(1, n, sr); b.copyToChannel(out, 0); return b;
  }
  function dictFromLibrary() {
    var dict = {};
    (window.TextLibrary || []).forEach(function (it) {
      var chars = (it.text || '').replace(/[，。、！？；：「」『』（）\s]/g, '').split('');
      var pys = (it.pinyin || '').split(' ').filter(Boolean);
      chars.forEach(function (c, i) { if (pys[i]) dict[c] = pys[i]; });
    });
    return dict;
  }
  async function speak() {
    var params = loadParams();
    if (!params) { say('先点「拟合我的音色」。'); return; }
    var text = (textEl.value || '').trim();
    if (!text) { say('先输入要朗读的文字。'); return; }
    var dict = dictFromLibrary(), seq = [], missing = [];
    text.split('').forEach(function (c) {
      if (/[，。、！？；：\s]/.test(c)) { seq.push({ pause: '、，'.indexOf(c) >= 0 ? 0.22 : 0.45 }); return; }
      var py = dict[c];
      if (!py && window.pinyinPro) {
        var arr = window.pinyinPro.pinyin(c, { toneType: 'num', type: 'array' });
        if (arr && arr[0] && arr[0] !== c) py = arr[0].replace('ü', 'v');
      }
      var buf = py && renderUnit(params, py, ac().sampleRate);
      if (buf) seq.push({ buf: buf }); else missing.push(c);
    });
    if (!seq.length) { say('参数库里没有这些字的单元：' + missing.join('')); return; }
    say('参数合成朗读中…' + (missing.length ? '（缺单元跳过：' + missing.join('') + '）' : ''));
    var t = ac().currentTime + 0.05;
    seq.forEach(function (item) {
      if (item.pause) { t += item.pause; return; }
      var src = ac().createBufferSource(); src.buffer = item.buf;
      var g = ac().createGain(); g.gain.value = 0.9;
      src.connect(g); g.connect(ac().destination); src.start(t);
      playing.push(src);
      t += item.buf.duration * 0.94;
    });
  }

  // ---------- UI wiring ----------
  var fitBtn = document.getElementById('fitBtn');
  if (fitBtn) fitBtn.onclick = async function () {
    fitBtn.disabled = true;
    try { await fit(); } catch (e) { say('拟合失败：' + e.message); }
    fitBtn.disabled = false;
  };
  var fitSpeakBtn = document.getElementById('fitSpeakBtn');
  if (fitSpeakBtn) fitSpeakBtn.onclick = function () { speak().catch(function (e) { say('参数合成失败：' + e.message); }); };
  var fitStopBtn = document.getElementById('fitStopBtn');
  if (fitStopBtn) fitStopBtn.onclick = function () { playing.forEach(function (s) { try { s.stop(); } catch (e) {} }); playing = []; };
  var fitExportBtn = document.getElementById('fitExportBtn');
  if (fitExportBtn) fitExportBtn.onclick = function () {
    var p = loadParams();
    if (!p) { say('尚未拟合，没有参数可导出。'); return; }
    var a = document.createElement('a');
    p.summary = p.summary || summarize(p); p.tune = tune;
    a.href = URL.createObjectURL(new Blob([JSON.stringify(p)], { type: 'application/json' }));
    a.download = 'novsky-timbre-params.json'; a.click();
    say('已导出音色参数 JSON（' + Math.round(JSON.stringify(p).length / 1024) + 'KB）。');
  };
  var fitImport = document.getElementById('fitImportInput');
  if (fitImport) fitImport.onchange = async function () {
    var file = fitImport.files[0]; if (!file) return;
    try {
      var p = JSON.parse(await file.text());
      if (!p || p.format !== 'novsky-timbre' || !p.units) throw new Error('不是 NOVSKY 音色参数文件');
      localStorage.setItem(LS_KEY, JSON.stringify(p));
      showStatus(p);
    } catch (e) { say('导入参数失败：' + e.message); }
    fitImport.value = '';
  };
  var sliders = [['tunePitch', 'pitch', 'tunePitchVal', '×'], ['tuneBright', 'bright', 'tuneBrightVal', ''], ['tuneBreath', 'breath', 'tuneBreathVal', '×']];
  function syncSliders() { sliders.forEach(function (s) { var el = document.getElementById(s[0]), v = document.getElementById(s[2]);
    if (el) el.value = tune[s[1]]; if (v) v.textContent = (+tune[s[1]]).toFixed(2) + s[3]; }); }
  sliders.forEach(function (s) { var el = document.getElementById(s[0]); if (!el) return;
    el.oninput = function () { tune[s[1]] = +el.value; saveTune(); syncSliders(); }; });
  var tuneResetBtn = document.getElementById('tuneResetBtn');
  if (tuneResetBtn) tuneResetBtn.onclick = function () { tune = { pitch: 1, bright: 0, breath: 1 }; saveTune(); syncSliders(); say('已恢复拟合值（音高1.00× / 明亮度0 / 气声1.00×）。'); };
  syncSliders();
  showStatus(loadParams());
  window.NovskyFit = { fit: fit, speak: speak, loadParams: loadParams };
})();
