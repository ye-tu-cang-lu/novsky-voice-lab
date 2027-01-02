'use strict';
// TTS from collected recordings: unit-selection splice of recorded syllables.
// Falls back to system voice only when user taps system button.
(function () {
  var textEl = document.getElementById('ttsText');
  var speakBtn = document.getElementById('ttsSpeakBtn');
  var sysBtn = document.getElementById('ttsSysBtn');
  var stopBtn = document.getElementById('ttsStopBtn');
  var statusEl = document.getElementById('ttsStatus');
  if (!textEl || !speakBtn) return;
  var ctx = null, playing = [];
  function ac() { if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)(); return ctx; }
  function dictFromLibrary() {
    var d = {};
    (window.TextLibrary || []).forEach(function (it) {
      var chars = (it.text || '').replace(/[，。、！？；：「」『』（）\s]/g, '').split('');
      var pys = (it.pinyin || '').split(' ');
      chars.forEach(function (c, i) { if (pys[i] && !d[c]) d[c] = pys[i]; });
    });
    return d;
  }
  async function loadUnits() {
    var db = window.NovskyDb.createDb(window.indexedDB);
    var recs = (await db.dbAll()).sort(function (a, b) { var q = function (r) { return r.qualityResult && (r.qualityResult.pass === false || r.qualityResult.qualified === false) ? 1 : 0; }; return (q(a) - q(b)) || ((a.source === 'pack' ? 1 : 0) - (b.source === 'pack' ? 1 : 0)); }); // qualified first, then self-recorded; first-wins index
    var units = {}, variants = {}, dict = dictFromLibrary();
    var cutOffsets = {}; try { cutOffsets = JSON.parse(localStorage.getItem('novsky-cut-offsets') || '{}'); } catch (e) {}
    for (var r of recs) {
      if (r.checkpoint || !r.wav) continue;
      if (!r.pinyin && r.text) { var hit = (window.TextLibrary || []).find(function (x) { return r.text.replace(/[，。、！？；：\s]/g,'').startsWith(x.text.replace(/[，。、！？；：\s]/g,'')); }); if (hit) r = Object.assign({}, r, { pinyin: hit.pinyin }); }
      if (!r.pinyin) continue;
      var pys = r.pinyin.split(' ').filter(Boolean);
      var chars = (r.text || '').replace(/[，。、！？；：「」『』（）\s]/g, '').split('');
      chars.forEach(function (c, i) { if (pys[i]) dict[c] = pys[i]; });
      if (!pys.length) continue;
      var buf = await ac().decodeAudioData(await r.wav.arrayBuffer());
      // Auto-gain quiet (e.g. iPad) recordings so trim/segmentation
      // thresholds and playback loudness are consistent; unqualified
      // takes are still used, just after qualified ones.
      var data = window.AudioTools ? window.AudioTools.normalize(buf.getChannelData(0)) : buf.getChannelData(0);
      // energy trim
      var start = 0, end = data.length;
      while (start < end && Math.abs(data[start]) < 0.02) start++;
      while (end > start && Math.abs(data[end - 1]) < 0.02) end--;
      if (end <= start) continue;
      // Energy-valley segmentation: boundaries at quietest point near expected position.
      var bounds = [start];
      var frame = Math.max(64, Math.floor(buf.sampleRate * 0.01));
      var energy = [], zcr = [], f0s = [], voicing = [];
      for (var f = start; f < end; f += frame) {
        var sum = 0, n = Math.min(frame, end - f), cross = 0;
        for (var j = 0; j < n; j++) { sum += data[f + j] * data[f + j]; if (j && (data[f+j] >= 0) !== (data[f+j-1] >= 0)) cross++; }
        energy.push(Math.sqrt(sum / n)); zcr.push(n ? cross / n : 0);
        // coarse F0/voicing via autocorrelation on this frame (lag 60-400Hz)
        var bestLag = 0, bestCorr = 0, minLag = Math.floor(buf.sampleRate / 400), maxLag = Math.min(Math.floor(buf.sampleRate / 60), n - 1);
        for (var lag = minLag; lag <= maxLag; lag += 2) {
          var c = 0; for (var q = 0; q + lag < n; q += 2) c += data[f+q] * data[f+q+lag];
          if (c > bestCorr) { bestCorr = c; bestLag = lag; }
        }
        var norm = sum > 0 ? bestCorr / (sum / 2) : 0;
        voicing.push(Math.max(0, Math.min(1, norm)));
        f0s.push(bestLag && norm > 0.3 ? buf.sampleRate / bestLag : 0);
      }
      var maxE = Math.max.apply(null, energy.concat([1e-6]));
      for (var k = 1; k < pys.length; k++) {
        var expect = Math.floor(energy.length * k / pys.length);
        var lo = Math.max(1, Math.floor(expect * 0.7)), hi = Math.min(energy.length - 1, Math.ceil(expect * 1.3));
        var best = expect, bestE = Infinity;
        for (var m = lo; m <= hi; m++) {
          // boundary cost: low energy + low voicing (silence/consonant) + F0 jump + ZCR change
          var f0jump = (f0s[m] && f0s[m-1]) ? Math.min(1, Math.abs(Math.log2(f0s[m]/f0s[m-1]))) : 0;
          var zjump = Math.min(1, Math.abs(zcr[m] - zcr[m-1]) * 4);
          var cost = 0.5 * (energy[m] / maxE) + 0.25 * voicing[m] - 0.15 * f0jump - 0.10 * zjump;
          if (cost < bestE) { bestE = cost; best = m; }
        }
        bounds.push(Math.min(end, start + best * frame));
      }
      bounds.push(end);
      // Paused reading: if voiced segments match syllable count, use exact segments.
      var thresh = 0.03, segs = [], inSeg = false, segStart = 0;
      for (var fi = 0; fi < energy.length; fi++) {
        if (!inSeg && energy[fi] > thresh) { inSeg = true; segStart = fi; }
        if (inSeg && (energy[fi] <= thresh || fi === energy.length - 1)) {
          if (fi - segStart >= 3) segs.push([start + segStart * frame, Math.min(end, start + fi * frame)]);
          inSeg = false;
        }
      }
      // merge segments separated by <80ms
      var merged = [];
      segs.forEach(function (sg) {
        if (merged.length && sg[0] - merged[merged.length - 1][1] < buf.sampleRate * 0.08) merged[merged.length - 1][1] = sg[1];
        else merged.push(sg.slice());
      });
      var exactSegs = merged.length === pys.length ? merged : null;
      pys.forEach(function (py, i) {
        var key = py.replace(/r$/, '');
        var s = exactSegs ? exactSegs[i][0] : bounds[i], e = exactSegs ? exactSegs[i][1] : bounds[i + 1];
        var off = Math.round((cutOffsets[key] || 0) * buf.sampleRate);
        s = Math.max(0, Math.min(data.length - 1, s + off)); e = Math.max(s + 1, Math.min(data.length, e + off));
        var b = ac().createBuffer(1, Math.max(1, e - s), buf.sampleRate);
        b.copyToChannel(data.slice(s, e), 0);
        if (!units[key]) units[key] = b;
        (variants[key] = variants[key] || []).push({ buf: b,
          prev: i > 0 ? pys[i-1].replace(/[1-5]$/, '') : '#',
          next: i < pys.length - 1 ? pys[i+1].replace(/[1-5]$/, '') : '#' });
      });
    }
    return { units: units, variants: variants, dict: dict, cutOffsets: cutOffsets };
  }

  // Initial/final fallback: compose missing syllable from initial head + final body.
  function splitSyllable(py) {
    var base = py.replace(/[1-5]$/, '').replace(/r$/, '');
    var m = base.match(/^(zh|ch|sh|[bpmfdtnlgkhjqxrzcs])?(.*)$/);
    var ini = m[1] || '', fin = m[2];
    if ((ini === 'z' || ini === 'c' || ini === 's') && fin === 'i') fin = 'iz';
    if ((ini === 'zh' || ini === 'ch' || ini === 'sh' || ini === 'r') && fin === 'i') fin = 'izh';
    // y/w spelling to underlying final
    var ymap = { i: 'i', ia: 'ia', ie: 'ie', iao: 'iao', iu: 'iu', ian: 'ian', iang: 'iang', in: 'in', ing: 'ing', iong: 'iong' };
    if (!ini && base[0] === 'y') fin = ymap[base.slice(1)] || base.slice(1);
    if (!ini && base[0] === 'w') fin = { u: 'u', a: 'ua', o: 'uo', ai: 'uai', ei: 'ui', an: 'uan', en: 'un', ang: 'uang' }[base.slice(1)] || base.slice(1);
    if (/^[jqx]$/.test(ini) && fin[0] === 'u') fin = 'v' + fin.slice(1);
    return { ini: ini, fin: fin };
  }
  function composeUnit(units, py) {
    var sp = splitSyllable(py);
    var keys = Object.keys(units);
    function find(pred) { var k = keys.filter(pred)[0]; return k ? units[k] : null; }
    var finBuf = find(function (k) { return splitSyllable(k).fin === sp.fin && !splitSyllable(k).ini; }) ||
                 find(function (k) { return splitSyllable(k).fin === sp.fin; });
    if (!finBuf) return null;
    if (!sp.ini) return finBuf;
    var iniBuf = find(function (k) { return splitSyllable(k).ini === sp.ini; });
    if (!iniBuf) return finBuf;
    var sr = finBuf.sampleRate;
    var plosive = 'bpd tgk'.replace(' ','').indexOf(sp.ini) >= 0;
    var headSec = plosive ? 0.06 : 0.10;
    var headLen = Math.min(Math.floor(sr * headSec), Math.floor(iniBuf.length * 0.35));
    var bodyStart = Math.floor(finBuf.length * 0.25);
    var xf = Math.min(Math.floor(sr * 0.04), headLen, finBuf.length - bodyStart);
    var out = ac().createBuffer(1, headLen + (finBuf.length - bodyStart) - xf, sr);
    var od = out.getChannelData(0), id = iniBuf.getChannelData(0), fd = finBuf.getChannelData(0);
    function rms(d, a, b) { var t = 0; for (var i = a; i < b; i++) t += d[i] * d[i]; return Math.sqrt(t / Math.max(1, b - a)) || 1e-6; }
    var gain = Math.max(0.5, Math.min(2, rms(fd, bodyStart, bodyStart + xf) / rms(id, headLen - xf, headLen)));
    for (var i = 0; i < headLen - xf; i++) od[i] = id[i] * gain;
    for (var x = 0; x < xf; x++) { var w = x / xf;
      od[headLen - xf + x] = id[headLen - xf + x] * gain * Math.cos(w * Math.PI / 2) + fd[bodyStart + x] * Math.sin(w * Math.PI / 2); }
    for (var j = bodyStart + xf; j < finBuf.length; j++) od[headLen - xf + (j - bodyStart)] = fd[j];
    return out;
  }

  // FFT phase vocoder pitch shift with contour, duration preserved.
  // STFT (1024 Hann, hop 256) -> phase-propagated time stretch -> resample.
  function pvFft(re, im, invert) {
    var n = re.length;
    for (var i = 1, j = 0; i < n; i++) {
      var bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { var tr = re[i]; re[i] = re[j]; re[j] = tr; var ti = im[i]; im[i] = im[j]; im[j] = ti; }
    }
    for (var len = 2; len <= n; len <<= 1) {
      var ang = 2 * Math.PI / len * (invert ? 1 : -1);
      var wr = Math.cos(ang), wi = Math.sin(ang);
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
    if (invert) for (var q = 0; q < n; q++) { re[q] /= n; im[q] /= n; }
  }
  // Time-stretch by factor (>1 longer) via phase vocoder, pitch unchanged.
  function pvTimeStretch(data, factor) {
    var N = 1024, hopA = 256, hopS = Math.max(1, Math.round(hopA * factor));
    var frames = Math.max(1, Math.floor((data.length - N) / hopA) + 1);
    var outLen = Math.ceil(data.length * factor) + N;
    var out = new Float32Array(outLen), winSum = new Float32Array(outLen);
    var win = new Float32Array(N);
    for (var i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    var prevPhase = new Float32Array(N), synthPhase = new Float32Array(N);
    var re = new Float32Array(N), im = new Float32Array(N);
    for (var f = 0; f < frames; f++) {
      var start = f * hopA;
      for (var n = 0; n < N; n++) { re[n] = (data[start + n] || 0) * win[n]; im[n] = 0; }
      pvFft(re, im, false);
      for (var k = 0; k < N; k++) {
        var mag = Math.hypot(re[k], im[k]);
        var phase = Math.atan2(im[k], re[k]);
        if (f === 0) { synthPhase[k] = phase; }
        else {
          var expected = 2 * Math.PI * hopA * k / N;
          var delta = phase - prevPhase[k] - expected;
          delta -= 2 * Math.PI * Math.round(delta / (2 * Math.PI));
          var trueFreq = expected + delta;
          synthPhase[k] += trueFreq * hopS / hopA;
        }
        prevPhase[k] = phase;
        re[k] = mag * Math.cos(synthPhase[k]);
        im[k] = mag * Math.sin(synthPhase[k]);
      }
      pvFft(re, im, true);
      var oStart = f * hopS;
      for (var m = 0; m < N && oStart + m < outLen; m++) {
        out[oStart + m] += re[m] * win[m];
        winSum[oStart + m] += win[m] * win[m];
      }
    }
    var target = Math.round(data.length * factor);
    var res = new Float32Array(target);
    for (var j = 0; j < target; j++) res[j] = winSum[j] > 0.05 ? out[j] / winSum[j] : out[j];
    return res;
  }
  function pvResample(data, ratio, targetLen) {
    var res = new Float32Array(targetLen);
    for (var i = 0; i < targetLen; i++) {
      var pos = i * ratio, i0 = Math.floor(pos), frac = pos - i0;
      var a = data[i0] || 0, b = data[i0 + 1] || 0;
      res[i] = a + (b - a) * frac;
    }
    return res;
  }
  // Pitch shift one segment by ratio: stretch by ratio, resample back to same length.
  function phaseVocoderShiftSegment(data, ratio) {
    if (Math.abs(ratio - 1) < 0.01 || data.length < 2048) return data;
    var stretched = pvTimeStretch(data, ratio);
    return pvResample(stretched, ratio, data.length);
  }
  // Contour pitch shift: 6 overlapping segments, ratio interpolated start->end.
  function phaseVocoderShift(buf, curve) {
    try {
      var sr = buf.sampleRate, d = buf.getChannelData(0);
      var segs = 6, segLen = Math.ceil(d.length / segs), xf = Math.min(480, Math.floor(segLen / 4));
      var out = new Float32Array(d.length), wsum = new Float32Array(d.length);
      for (var sgi = 0; sgi < segs; sgi++) {
        var center = (sgi + 0.5) / segs;
        var ratio = curve[0] + (curve[1] - curve[0]) * center;
        var a = Math.max(0, sgi * segLen - xf), b = Math.min(d.length, (sgi + 1) * segLen + xf);
        var seg = phaseVocoderShiftSegment(d.slice(a, b), ratio);
        for (var i = 0; i < seg.length; i++) {
          var pos = a + i; if (pos >= d.length) break;
          var w = 1;
          if (i < xf && a > 0) w = i / xf;
          if (i > seg.length - xf && b < d.length) w = Math.min(w, (seg.length - i) / xf);
          out[pos] += seg[i] * w; wsum[pos] += w;
        }
      }
      for (var j = 0; j < d.length; j++) if (wsum[j] > 0.01) out[j] /= wsum[j];
      var nb = ac().createBuffer(1, d.length, sr); nb.copyToChannel(out, 0); return nb;
    } catch (e) { return buf; }
  }
  speakBtn.addEventListener('click', async function () {
    var text = textEl.value.trim();
    if (!text) { statusEl.textContent = '请先输入文字。'; return; }
    statusEl.textContent = '读取采集录音中…';
    try {
      var loaded = await loadUnits();
      var chars = text.replace(/[「」『』（）\s]/g, '').split('');
      var missing = [], seq = [];
      var clauseLen = 0;
      chars.forEach(function (c, ci) {
        var pauses = { '、': 0.15, '，': 0.22, '；': 0.32, '：': 0.32, '。': 0.45, '！': 0.5, '？': 0.5 };
        if (pauses[c]) { seq.push({ pause: pauses[c] }); clauseLen = 0; return; }
        if (++clauseLen > 12) { seq.push({ pause: 0.12 }); clauseLen = 0; }
        var py = loaded.dict[c];
        if (!py && window.pinyinPro) { var arr = window.pinyinPro.pinyin(c, { toneType: 'num', type: 'array' }); if (arr && arr[0] && arr[0] !== c) py = arr[0].replace('ü', 'v'); }
        var buf = py && (loaded.units[py] || loaded.units[py.replace(/[1-5]$/, '') + '5'] ||
          Object.keys(loaded.units).filter(function (k) { return k.replace(/[1-5]$/, '') === py.replace(/[1-5]$/, ''); }).map(function (k) { return loaded.units[k]; })[0] || composeUnit(loaded.units, py));
        if (buf && py && loaded.variants[py]) {
          var prevPy = '#', nextPy = '#';
          for (var b2 = ci - 1; b2 >= 0; b2--) { var pp = loaded.dict[chars[b2]]; if (pp) { prevPy = pp.replace(/[1-5]$/, ''); break; } if ('，。！？'.indexOf(chars[b2]) >= 0) break; }
          for (var f2 = ci + 1; f2 < chars.length; f2++) { var np = loaded.dict[chars[f2]]; if (np) { nextPy = np.replace(/[1-5]$/, ''); break; } if ('，。！？'.indexOf(chars[f2]) >= 0) break; }
          var bestV = null, bestScore = -1;
          loaded.variants[py].forEach(function (v) {
            var sc = (v.prev === prevPy ? 2 : 0) + (v.next === nextPy ? 2 : 0);
            if (sc > bestScore) { bestScore = sc; bestV = v; }
          });
          if (bestV && bestScore > 0) buf = bestV.buf;
        }
        if (buf) seq.push({ buf: buf, tone: py ? (parseInt(py.slice(-1)) || 5) : 5, exact: !!(py && loaded.units[py]) }); else missing.push(c);
      });
      if (!seq.length) { statusEl.textContent = '采集录音里没有这些字的音节：' + missing.join('') + '。先录对应句子再试。'; return; }
      window.__lastSeq = seq;
      var t = ac().currentTime + 0.05;
      seq.forEach(function (item) {
        if (item.pause) { t += item.pause; return; }
        var buf = item.buf;
        var src = ac().createBufferSource(); src.buffer = buf;
        // Duration normalization: target ~0.30s per syllable.
        var baseRate = Math.max(0.75, Math.min(1.5, buf.duration / 0.30));
        src.playbackRate.value = baseRate;
        // Tone contour via pitch ramp when unit tone does not match target.
        if (!item.exact) {
          var curves = { 1: [1.12, 1.12], 2: [0.95, 1.22], 3: [1.0, 0.82], 4: [1.22, 0.8], 5: [0.95, 0.92] };
          src.buffer = phaseVocoderShift(buf, curves[item.tone] || [1, 1]); buf = src.buffer;
        }
        var g = ac().createGain();
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(1, t + 0.06);
        g.gain.setValueAtTime(1, Math.max(t + 0.06, t + buf.duration / src.playbackRate.value - 0.06));
        g.gain.linearRampToValueAtTime(0, t + buf.duration / src.playbackRate.value);
        src.connect(g).connect(ac().destination);
        src.start(t); playing.push(src);
        t += Math.max(0.16, Math.min(0.42, buf.duration / src.playbackRate.value)) * 0.94;
      });
      statusEl.textContent = '音节库 ' + Object.keys(loaded.units).length + ' 个 · 用你的采集录音朗读 ' + seq.length + ' 字' + (missing.length ? '，缺音节跳过：' + missing.join('') : '') + '。';
    } catch (e) { statusEl.textContent = '朗读失败：' + e.message; }
  });
  if (sysBtn) sysBtn.addEventListener('click', function () {
    if (!('speechSynthesis' in window)) { statusEl.textContent = '此浏览器不支持系统语音。'; return; }
    speechSynthesis.cancel();
    var u = new SpeechSynthesisUtterance(textEl.value.trim() || '请先输入文字');
    u.lang = 'zh-CN'; speechSynthesis.speak(u);
    statusEl.textContent = '系统语音朗读中（非你的音色）。';
  });

  // DSP timbre conversion: formant synth source + user pitch/formant stats from recordings.
  var dspBtn = document.getElementById('ttsDspBtn');
  function estimateF0(data, sr) {
    var best = 0, bestLag = 0;
    var minLag = Math.floor(sr / 300), maxLag = Math.floor(sr / 70);
    var seg = data.slice(Math.floor(data.length / 3), Math.floor(data.length / 3) + sr / 2);
    for (var lag = minLag; lag <= maxLag; lag++) {
      var sum = 0;
      for (var i = 0; i + lag < seg.length; i += 2) sum += seg[i] * seg[i + lag];
      if (sum > best) { best = sum; bestLag = lag; }
    }
    return bestLag ? sr / bestLag : 120;
  }
  if (dspBtn) dspBtn.addEventListener('click', async function () {
    var text = textEl.value.trim();
    if (!text) { statusEl.textContent = '请先输入文字。'; return; }
    statusEl.textContent = '分析你的音色中…';
    try {
      var db = window.NovskyDb.createDb(window.indexedDB);
      var recs = (await db.dbAll()).filter(function (r) { return !r.checkpoint && r.wav; });
      var f0 = 120;
      if (recs.length) {
        var buf0 = await ac().decodeAudioData(await recs[recs.length - 1].wav.arrayBuffer());
        f0 = estimateF0(buf0.getChannelData(0), buf0.sampleRate);
      }
      var dict = dictFromLibrary();
      var chars = text.replace(/[，。、！？；：「」『』（）\s]/g, '').split('');
      var t = ac().currentTime + 0.05, missing = [];
      chars.forEach(function (c) {
        var py = dict[c];
        if (!py && window.pinyinPro) { var arr = window.pinyinPro.pinyin(c, { toneType: 'num', type: 'array' }); if (arr && arr[0] && arr[0] !== c) py = arr[0]; }
        if (!py) { missing.push(c); return; }
        var tone = parseInt(py.slice(-1)) || 5;
        var base = f0 * [1, 1.15, 1.05, 0.9, 1.2, 1][tone] || f0;
        var dur = 0.32;
        var osc = ac().createOscillator(); osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(base * (tone === 2 ? 0.9 : 1), t);
        osc.frequency.linearRampToValueAtTime(base * (tone === 2 ? 1.2 : tone === 4 ? 0.75 : tone === 3 ? 0.85 : 1), t + dur);
        var f1 = ac().createBiquadFilter(); f1.type = 'bandpass'; f1.frequency.value = 730; f1.Q.value = 4;
        var f2 = ac().createBiquadFilter(); f2.type = 'bandpass'; f2.frequency.value = 1090; f2.Q.value = 6;
        var g = ac().createGain();
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(0.5, t + 0.03);
        g.gain.setValueAtTime(0.5, t + dur - 0.05);
        g.gain.linearRampToValueAtTime(0, t + dur);
        osc.connect(f1); osc.connect(f2); f1.connect(g); f2.connect(g); g.connect(ac().destination);
        osc.start(t); osc.stop(t + dur); playing.push(osc);
        t += dur;
      });
      statusEl.textContent = 'DSP 合成朗读（你的基频约 ' + Math.round(f0) + 'Hz）' + (missing.length ? '，缺字跳过：' + missing.join('') : '') + '。近似音色，非原声拼接。';
    } catch (e) { statusEl.textContent = 'DSP 朗读失败：' + e.message; }
  });

  // Capture system TTS via microphone (user-authorized), then DSP-convert toward user timbre.
  var capBtn = document.getElementById('ttsCapBtn');
  if (capBtn) capBtn.addEventListener('click', async function () {
    var text = textEl.value.trim();
    if (!text) { statusEl.textContent = '请先输入文字。'; return; }
    if (!('speechSynthesis' in window)) { statusEl.textContent = '此浏览器不支持系统语音。'; return; }
    try {
      statusEl.textContent = '请允许麦克风，系统朗读将被录下转换。保持安静，音量开大。';
      var stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      var rec = new MediaRecorder(stream);
      var chunks = [];
      rec.ondataavailable = function (e) { chunks.push(e.data); };
      var done = new Promise(function (res) { rec.onstop = res; });
      rec.start();
      var u = new SpeechSynthesisUtterance(text); u.lang = 'zh-CN';
      u.onend = function () { setTimeout(function () { rec.stop(); }, 300); };
      u.onerror = function () { rec.stop(); };
      speechSynthesis.cancel(); speechSynthesis.speak(u);
      statusEl.textContent = '录制系统朗读中…';
      await done;
      stream.getTracks().forEach(function (tr) { tr.stop(); });
      var blob = new Blob(chunks, { type: rec.mimeType });
      var buf = await ac().decodeAudioData(await blob.arrayBuffer());
      // user F0 from recordings
      var db = window.NovskyDb.createDb(window.indexedDB);
      var recs = (await db.dbAll()).filter(function (r) { return !r.checkpoint && r.wav; });
      var userF0 = 120, sysF0 = estimateF0(buf.getChannelData(0), buf.sampleRate);
      if (recs.length) {
        var b0 = await ac().decodeAudioData(await recs[recs.length - 1].wav.arrayBuffer());
        userF0 = estimateF0(b0.getChannelData(0), b0.sampleRate);
      }
      var ratio = Math.max(0.6, Math.min(1.6, userF0 / (sysF0 || userF0)));
      var src = ac().createBufferSource(); src.buffer = buf; src.playbackRate.value = ratio;
      var eq = ac().createBiquadFilter(); eq.type = 'peaking'; eq.frequency.value = 900; eq.Q.value = 0.8; eq.gain.value = 4;
      var lp = ac().createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 6500;
      src.connect(eq); eq.connect(lp); lp.connect(ac().destination);
      src.start(); playing.push(src);
      statusEl.textContent = '已转换播放：系统基频约 ' + Math.round(sysF0) + 'Hz → 你的约 ' + Math.round(userF0) + 'Hz（变调比 ' + ratio.toFixed(2) + '）。';
    } catch (e) { statusEl.textContent = '录制转换失败：' + e.message; }
  });

  // Voice pack export/import (store-method ZIP, local only).
  var packExportBtn = document.getElementById('packExportBtn');
  var packImportInput = document.getElementById('packImportInput');
  function wavBytes(buf) {
    return window.AudioTools.encodeWav(buf.getChannelData(0), buf.sampleRate).arrayBuffer();
  }
  if (packExportBtn) packExportBtn.addEventListener('click', async function () {
    try {
      statusEl.textContent = '打包音源包中…';
      var loaded = await loadUnits();
      var entries = [], unitsMeta = [];
      for (var key of Object.keys(loaded.units)) {
        var sp = splitSyllable(key);
        var kind = sp.ini && sp.fin === key.replace(/[1-5]$/,'').slice(sp.ini.length) ? 'syllables' : 'syllables';
        var file = kind + '/' + key + '.wav';
        var bytes = new Uint8Array(await wavBytes(loaded.units[key]));
        entries.push({ name: file, data: bytes });
        unitsMeta.push({ id: key, kind: kind, pinyin: key, file: file, durationSec: +loaded.units[key].duration.toFixed(3), quality: 'self-recorded', cutOffsetSec: (loaded.cutOffsets || {})[key] || 0, variants: (loaded.variants[key] || []).length });
      }
      var manifest = { format: 'novsky-voice-pack', version: 2, cutOffsets: loaded.cutOffsets || {}, type: 'full', sampleRate: ac().sampleRate, license: 'personal-local-only', units: unitsMeta };
      entries.unshift({ name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify(manifest, null, 1)) });
      var zip = window.NovskyReliability.buildStoreZip(entries);
      var blob = zip instanceof Blob ? zip : new Blob([zip], { type: 'application/zip' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'novsky-voice-pack.zip'; a.click();
      statusEl.textContent = '已导出音源包：' + unitsMeta.length + ' 个单元。';
    } catch (e) { statusEl.textContent = '导出失败：' + e.message; }
  });
  function parseStoreZip(buf) {
    var view = new DataView(buf), out = {}, off = 0;
    while (off + 30 <= buf.byteLength && view.getUint32(off, true) === 0x04034b50) {
      var method = view.getUint16(off + 8, true);
      var size = view.getUint32(off + 18, true);
      var nameLen = view.getUint16(off + 26, true);
      var extraLen = view.getUint16(off + 28, true);
      var name = new TextDecoder().decode(new Uint8Array(buf, off + 30, nameLen));
      var dataOff = off + 30 + nameLen + extraLen;
      if (method !== 0) throw new Error('仅支持 store 方法 ZIP：' + name);
      out[name] = buf.slice(dataOff, dataOff + size);
      off = dataOff + size;
    }
    return out;
  }
  if (packImportInput) packImportInput.addEventListener('change', async function () {
    var file = packImportInput.files[0];
    if (!file) return;
    try {
      statusEl.textContent = '导入音源包中…';
      var files = parseStoreZip(await file.arrayBuffer());
      var manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']));
      if (manifest.format !== 'novsky-voice-pack') throw new Error('不是 NOVSKY 音源包');
      var db = window.NovskyDb.createDb(window.indexedDB);
      var count = 0;
      for (var u of manifest.units) {
        if (!files[u.file]) continue;
        await db.dbPut({ id: 'pack-' + u.id, source: 'pack', text: '', textId: null, pinyin: u.pinyin, parsed: [], createdAt: new Date().toISOString(), durationSec: u.durationSec || 0, sizeBytes: files[u.file].byteLength, sampleRate: manifest.sampleRate, wav: new Blob([files[u.file]], { type: 'audio/wav' }) });
        count++;
      }
      statusEl.textContent = '已导入音源包 ' + count + ' 个单元（自录优先）。';
    } catch (e) { statusEl.textContent = '导入失败：' + e.message; }
    packImportInput.value = '';
  });

  var ttsExportBtn = document.getElementById('ttsExportBtn');
  if (ttsExportBtn) ttsExportBtn.addEventListener('click', async function () {
    var seq = window.__lastSeq;
    if (!seq || !seq.length) { statusEl.textContent = '先点「我的声音朗读」合成一次，再导出。'; return; }
    try {
      var sr = 48000, total = 0.1;
      seq.forEach(function (item) { total += item.pause ? item.pause : Math.min(item.buf.duration, 0.45) + 0.02; });
      var off = new OfflineAudioContext(1, Math.ceil(total * sr), sr);
      var t = 0.05;
      seq.forEach(function (item) {
        if (item.pause) { t += item.pause; return; }
        var src = off.createBufferSource(); src.buffer = item.buf;
        var baseRate = Math.max(0.75, Math.min(1.5, item.buf.duration / 0.30));
        src.playbackRate.value = baseRate;
        if (!item.exact) {
          var curves = { 1: [1.12, 1.12], 2: [0.95, 1.22], 3: [1.0, 0.82], 4: [1.22, 0.8], 5: [0.95, 0.92] };
          src.buffer = phaseVocoderShift(item.buf, curves[item.tone] || [1, 1]);
        }
        var g = off.createGain(); g.gain.value = 0.9;
        src.connect(g); g.connect(off.destination); src.start(t);
        t += item.buf.duration / baseRate * 0.94;
      });
      var rendered = await off.startRendering();
      var blob = window.AudioTools.encodeWav(rendered.getChannelData(0), sr);
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'novsky-tts.wav'; a.click();
      statusEl.textContent = '已导出朗读 WAV。';
    } catch (e) { statusEl.textContent = '导出失败：' + e.message; }
  });

  // 中文伴读：逐字拼音+高亮+系统语音慢读+跟读录音

  var cutLoadBtn = document.getElementById('cutLoadBtn');
  if (cutLoadBtn) cutLoadBtn.addEventListener('click', async function () {
    var box = document.getElementById('cutList');
    box.innerHTML = '加载中…';
    var loaded = await loadUnits();
    var offsets = loaded.cutOffsets || {};
    box.innerHTML = '';
    Object.keys(loaded.units).sort().forEach(function (key) {
      var row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:8px;margin:6px 0';
      var label = document.createElement('span'); label.style.minWidth = '70px';
      var show = function () { label.textContent = key + ' ' + Math.round((offsets[key] || 0) * 1000) + 'ms'; };
      show();
      function mk(txt, fn) { var b = document.createElement('button'); b.type = 'button'; b.className = 'btn'; b.textContent = txt; b.onclick = fn; return b; }
      function save() { try { localStorage.setItem('novsky-cut-offsets', JSON.stringify(offsets)); } catch (e) {} show(); }
      row.appendChild(label);
      row.appendChild(mk('◀ 20ms', function () { offsets[key] = (offsets[key] || 0) - 0.02; save(); }));
      row.appendChild(mk('20ms ▶', function () { offsets[key] = (offsets[key] || 0) + 0.02; save(); }));
      row.appendChild(mk('▶ 试听', function () {
        var src = ac().createBufferSource(); src.buffer = loaded.units[key];
        src.connect(ac().destination); src.start();
      }));
      box.appendChild(row);
    });
    if (!box.children.length) box.textContent = '还没有单元，先采集录音。';
  });

  var raBox = document.getElementById('readAlong');
  function raRender() {
    if (!raBox) return;
    var text = (document.getElementById('ttsText').value || '').trim();
    raBox.innerHTML = '';
    text.split('').forEach(function (c) {
      var cell = document.createElement('button');
      cell.type = 'button'; cell.className = 'btn';
      cell.style.cssText = 'min-width:52px;padding:6px 4px;line-height:1.2';
      var py = '';
      if (window.pinyinPro && /[\u4e00-\u9fff]/.test(c)) {
        var arr = window.pinyinPro.pinyin(c, { toneType: 'symbol', type: 'array' });
        py = arr && arr[0] !== c ? arr[0] : '';
      }
      cell.innerHTML = '<span style="display:block;font-size:12px;opacity:.75">' + py + '</span><span style="font-size:24px">' + c + '</span>';
      cell.onclick = function () { raSpeak(c, 0.7); raMark(cell); };
      raBox.appendChild(cell);
    });
  }
  function raMark(cell) {
    Array.prototype.forEach.call(raBox.children, function (el) { el.style.outline = ''; });
    if (cell) cell.style.outline = '3px solid #007aff';
  }
  function raSpeak(text, rate) {
    var u = new SpeechSynthesisUtterance(text);
    u.lang = 'zh-CN'; u.rate = rate || 0.8;
    speechSynthesis.cancel(); speechSynthesis.speak(u);
    return u;
  }
  var ttsTextEl = document.getElementById('ttsText');
  if (ttsTextEl) ttsTextEl.addEventListener('input', raRender);
  raRender();
  var raBtn = document.getElementById('readAlongBtn');
  if (raBtn) raBtn.onclick = function () {
    raRender();
    var cells = Array.prototype.slice.call(raBox.children);
    var i = 0;
    (function next() {
      if (i >= cells.length) { raMark(null); return; }
      var cell = cells[i++];
      raMark(cell);
      var ch = cell.textContent.slice(-1);
      if (/[，。！？、；：\s]/.test(ch)) { setTimeout(next, 350); return; }
      var u = raSpeak(ch, 0.95);
      u.onend = function () { setTimeout(next, 120); };
      u.onerror = function () { setTimeout(next, 400); };
    })();
  };
  var raSlow = document.getElementById('readSlowBtn');
  if (raSlow) raSlow.onclick = function () { raSpeak(ttsTextEl.value, 0.55); };
  var raRec = document.getElementById('readRecBtn'), raStream = null, raChunks = [], raMR = null;
  if (raRec) raRec.onclick = async function () {
    if (raMR && raMR.state === 'recording') { raMR.stop(); return; }
    try {
      raStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      raChunks = []; raMR = new MediaRecorder(raStream);
      raMR.ondataavailable = function (e) { raChunks.push(e.data); };
      raMR.onstop = function () {
        raStream.getTracks().forEach(function (tr) { tr.stop(); });
        var a = document.getElementById('readRecAudio');
        a.src = URL.createObjectURL(new Blob(raChunks, { type: raMR.mimeType }));
        a.style.display = 'block'; raRec.textContent = '🎙 跟读录音';
      };
      raMR.start(); raRec.textContent = '■ 停止跟读';
    } catch (e) { statusEl.textContent = '跟读录音失败：' + e.message; }
  };

  stopBtn.addEventListener('click', function () {
    playing.forEach(function (s) { try { s.stop(); } catch (e) {} }); playing = [];
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    statusEl.textContent = '已停止。';
  });
})();
