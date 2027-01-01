'use strict';
// Text-to-speech via system speechSynthesis (offline system voices where available).
(function () {
  var textEl = document.getElementById('ttsText');
  var voiceEl = document.getElementById('ttsVoice');
  var rateEl = document.getElementById('ttsRate');
  var speakBtn = document.getElementById('ttsSpeakBtn');
  var stopBtn = document.getElementById('ttsStopBtn');
  var statusEl = document.getElementById('ttsStatus');
  if (!textEl || !speakBtn) return;
  if (!('speechSynthesis' in window)) {
    statusEl.textContent = '此浏览器不支持文字转语音。';
    speakBtn.disabled = true;
    return;
  }
  function loadVoices() {
    var voices = speechSynthesis.getVoices();
    var zh = voices.filter(function (v) { return /^zh/i.test(v.lang); });
    var list = zh.length ? zh : voices;
    voiceEl.innerHTML = '';
    list.forEach(function (v, i) {
      var o = document.createElement('option');
      o.value = v.name;
      o.textContent = v.name + ' (' + v.lang + ')';
      voiceEl.appendChild(o);
    });
    statusEl.textContent = list.length ? '已加载 ' + list.length + ' 个系统语音。' : '未找到系统语音，可先点朗读试试。';
  }
  loadVoices();
  if (speechSynthesis.onvoiceschanged !== undefined) speechSynthesis.onvoiceschanged = loadVoices;
  speakBtn.addEventListener('click', function () {
    var text = textEl.value.trim();
    if (!text) { statusEl.textContent = '请先输入文字。'; return; }
    speechSynthesis.cancel();
    var u = new SpeechSynthesisUtterance(text);
    u.lang = 'zh-CN';
    u.rate = parseFloat(rateEl.value) || 1;
    var chosen = speechSynthesis.getVoices().filter(function (v) { return v.name === voiceEl.value; })[0];
    if (chosen) u.voice = chosen;
    u.onend = function () { statusEl.textContent = '朗读完成。'; };
    u.onerror = function (e) { statusEl.textContent = '朗读失败：' + (e.error || '未知错误'); };
    statusEl.textContent = '朗读中…';
    speechSynthesis.speak(u);
  });
  stopBtn.addEventListener('click', function () {
    speechSynthesis.cancel();
    statusEl.textContent = '已停止。';
  });
})();
