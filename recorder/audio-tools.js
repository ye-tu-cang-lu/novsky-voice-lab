'use strict';
// WAV encoding + basic quality metrics. No dependencies, runs offline.
window.AudioTools = (function () {
  function encodeWav(samples, sampleRate) {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
    writeStr(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true);
    writeStr(8, 'WAVE'); writeStr(12, 'fmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    writeStr(36, 'data'); view.setUint32(40, samples.length * 2, true);
    let off = 44;
    for (let i = 0; i < samples.length; i++, off += 2) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return new Blob([view], { type: 'audio/wav' });
  }
  function quality(samples) {
    let peak = 0, sumSq = 0, silent = 0, clipped = 0;
    for (let i = 0; i < samples.length; i++) {
      const a = Math.abs(samples[i]);
      if (a > peak) peak = a;
      sumSq += samples[i] * samples[i];
      if (a < 0.01) silent++;
      if (a >= 0.999) clipped++;
    }
    const rms = samples.length ? Math.sqrt(sumSq / samples.length) : 0;
    return {
      peak: +peak.toFixed(3),
      rms: +rms.toFixed(4),
      silenceRatio: samples.length ? +(silent / samples.length).toFixed(3) : 1,
      clippedSamples: clipped
    };
  }
  function download(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  function verdict(q, durationSec) {
    const issues = [];
    if (durationSec < 0.5) issues.push('录音时间不足');
    if (q.peak < 0.05) issues.push('声音过小');
    if (q.clippedSamples > 0) issues.push('声音过大或可能削波');
    if (q.silenceRatio > 0.6) issues.push('静音时间过长');
    if (!isFinite(q.rms) || q.rms === 0) issues.push('音频数据异常');
    return { pass: issues.length === 0, issues };
  }
  return { encodeWav, quality, verdict, download };
})();
