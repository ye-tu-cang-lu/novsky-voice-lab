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
    var recs = await db.dbAll();
    var units = {}, dict = dictFromLibrary();
    for (var r of recs) {
      if (r.checkpoint || !r.wav || !r.pinyin) continue;
      var pys = r.pinyin.split(' ').filter(Boolean);
      var chars = (r.text || '').replace(/[，。、！？；：「」『』（）\s]/g, '').split('');
      chars.forEach(function (c, i) { if (pys[i]) dict[c] = pys[i]; });
      if (!pys.length) continue;
      var buf = await ac().decodeAudioData(await r.wav.arrayBuffer());
      var data = buf.getChannelData(0);
      // energy trim
      var start = 0, end = data.length;
      while (start < end && Math.abs(data[start]) < 0.02) start++;
      while (end > start && Math.abs(data[end - 1]) < 0.02) end--;
      if (end <= start) continue;
      // Energy-valley segmentation: boundaries at quietest point near expected position.
      var bounds = [start];
      var frame = Math.max(64, Math.floor(buf.sampleRate * 0.01));
      var energy = [];
      for (var f = start; f < end; f += frame) {
        var sum = 0, n = Math.min(frame, end - f);
        for (var j = 0; j < n; j++) sum += data[f + j] * data[f + j];
        energy.push(Math.sqrt(sum / n));
      }
      for (var k = 1; k < pys.length; k++) {
        var expect = Math.floor(energy.length * k / pys.length);
        var lo = Math.max(1, Math.floor(expect * 0.7)), hi = Math.min(energy.length - 1, Math.ceil(expect * 1.3));
        var best = expect, bestE = Infinity;
        for (var m = lo; m <= hi; m++) if (energy[m] < bestE) { bestE = energy[m]; best = m; }
        bounds.push(Math.min(end, start + best * frame));
      }
      bounds.push(end);
      pys.forEach(function (py, i) {
        var key = py.replace(/r$/, '');
        if (units[key]) return;
        var s = bounds[i], e = bounds[i + 1];
        var b = ac().createBuffer(1, Math.max(1, e - s), buf.sampleRate);
        b.copyToChannel(data.slice(s, e), 0);
        units[key] = b;
      });
    }
    return { units: units, dict: dict };
  }
  speakBtn.addEventListener('click', async function () {
    var text = textEl.value.trim();
    if (!text) { statusEl.textContent = '请先输入文字。'; return; }
    statusEl.textContent = '读取采集录音中…';
    try {
      var loaded = await loadUnits();
      var chars = text.replace(/[，。、！？；：「」『』（）\s]/g, '').split('');
      var missing = [], seq = [];
      chars.forEach(function (c) {
        var py = loaded.dict[c];
        var buf = py && (loaded.units[py] || loaded.units[py.replace(/[1-5]$/, '') + '5'] ||
          Object.keys(loaded.units).filter(function (k) { return k.replace(/[1-5]$/, '') === py.replace(/[1-5]$/, ''); }).map(function (k) { return loaded.units[k]; })[0]);
        if (buf) seq.push(buf); else missing.push(c);
      });
      if (!seq.length) { statusEl.textContent = '采集录音里没有这些字的音节：' + missing.join('') + '。先录对应句子再试。'; return; }
      var t = ac().currentTime + 0.05;
      seq.forEach(function (buf) {
        var src = ac().createBufferSource(); src.buffer = buf;
        var g = ac().createGain();
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(1, t + 0.015);
        g.gain.setValueAtTime(1, Math.max(t + 0.015, t + buf.duration - 0.02));
        g.gain.linearRampToValueAtTime(0, t + buf.duration);
        src.connect(g).connect(ac().destination);
        src.start(t); playing.push(src);
        t += buf.duration * 0.92;
      });
      statusEl.textContent = '用你的采集录音朗读 ' + seq.length + ' 字' + (missing.length ? '，缺音节跳过：' + missing.join('') : '') + '。';
    } catch (e) { statusEl.textContent = '朗读失败：' + e.message; }
  });
  if (sysBtn) sysBtn.addEventListener('click', function () {
    if (!('speechSynthesis' in window)) { statusEl.textContent = '此浏览器不支持系统语音。'; return; }
    speechSynthesis.cancel();
    var u = new SpeechSynthesisUtterance(textEl.value.trim() || '请先输入文字');
    u.lang = 'zh-CN'; speechSynthesis.speak(u);
    statusEl.textContent = '系统语音朗读中（非你的音色）。';
  });
  stopBtn.addEventListener('click', function () {
    playing.forEach(function (s) { try { s.stop(); } catch (e) {} }); playing = [];
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    statusEl.textContent = '已停止。';
  });
})();
