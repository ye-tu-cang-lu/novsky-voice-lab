'use strict';
// Pinyin parser: tone marks / tone numbers / no tone; zh/ch/sh; ü and j/q/x spelling; y/w forms; zero initial.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./syllables.js'));
  else root.PinyinParser = factory(root.Syllables);
})(typeof self !== 'undefined' ? self : this, function (Syllables) {
  const TONE_MARKS = {
    'ā':['a',1],'á':['a',2],'ǎ':['a',3],'à':['a',4],
    'ō':['o',1],'ó':['o',2],'ǒ':['o',3],'ò':['o',4],
    'ē':['e',1],'é':['e',2],'ě':['e',3],'è':['e',4],
    'ī':['i',1],'í':['i',2],'ǐ':['i',3],'ì':['i',4],
    'ū':['u',1],'ú':['u',2],'ǔ':['u',3],'ù':['u',4],
    'ǖ':['ü',1],'ǘ':['ü',2],'ǚ':['ü',3],'ǜ':['ü',4]
  };
  const INITIALS_SORTED = [...Syllables.INITIALS].sort((a,b)=>b.length-a.length);

  function normalizeToken(raw) {
    let tone = 0, s = String(raw).toLowerCase().trim();
    const erhua = /[1-5]r$/.test(s);
    if (erhua) s = s.slice(0, -1);
    s = s.replace(/v/g, 'ü').replace(/u:/g, 'ü');
    const num = s.match(/([1-5])$/);
    if (num) { tone = +num[1]; s = s.slice(0, -1); }
    let out = '';
    for (const ch of s) {
      if (TONE_MARKS[ch]) { out += TONE_MARKS[ch][0]; tone = TONE_MARKS[ch][1]; }
      else out += ch;
    }
    if (/[^a-zü]/.test(out)) return { base: out, tone, invalidChars: true };
    s = out;
    // y/w spelling forms -> underlying final
    if (s.startsWith('yu')) s = 'ü' + s.slice(2);
    else if (s.startsWith('yi')) s = s.slice(1);
    else if (s.startsWith('y')) s = 'i' + s.slice(1);
    else if (s === 'weng') s = 'eng';
    else if (s.startsWith('wu')) s = s.slice(1);
    else if (s.startsWith('w')) s = 'u' + s.slice(1);
    return { base: s, tone, erhua };
  }

  function parseSyllable(raw) {
    const norm = normalizeToken(raw); const { base, tone } = norm;
    if (norm.invalidChars) return { raw, syllable: base, initial: '', final: '', tone, valid: false };
    if (!base) return null;
    let initial = '';
    for (const ini of INITIALS_SORTED) {
      if (base.startsWith(ini)) { initial = ini; break; }
    }
    let final = base.slice(initial.length);
    // j/q/x + u is ü series
    if (['j','q','x'].includes(initial) && final.startsWith('u')) final = 'ü' + final.slice(1);
    if (final === 'uei') final = 'ui';
    if (final === 'uen') final = 'un';
    if (final === 'iou') final = 'iu';
    const canonical = initial + final;
    const valid = Syllables.VALID_SYLLABLES.has(canonical);
    return { raw, syllable: canonical, initial, final, tone, valid, erhua: !!norm.erhua };
  }

  // Parse space/apostrophe separated pinyin text. Punctuation and digits (except tone numbers) ignored.
  function parsePinyinText(text) {
    const tokens = String(text).split(/[\s'’，。！？、；：,.!?;:]+/).filter(Boolean);
    const items = [], invalid = [];
    for (const tok of tokens) {
      if (/^[\d.,，。！？、；：,.!?;:]+$/.test(tok)) continue;
      const p = parseSyllable(tok);
      if (!p) continue;
      if (p.valid) items.push(p); else invalid.push(p);
    }
    return { items, invalid };
  }

  // Hanzi -> pinyin via a supplied dictionary; overrides = {char: 'hang2'} manual polyphone correction.
  function parseHanziText(text, dict, overrides) {
    // overrides: {char:'hang2'} legacy global, or {byIndex:{2:'hang2'}, byWord:{'银行':{1:'hang2'}}}
    const items = [], unmapped = [];
    const chars = [...String(text)];
    const wordOverrides = {};
    if (overrides && overrides.byWord) {
      for (const [word, posMap] of Object.entries(overrides.byWord)) {
        let from = 0;
        while (true) {
          const idx = String(text).indexOf(word, from);
          if (idx < 0) break;
          for (const [pos, py] of Object.entries(posMap)) wordOverrides[idx + +pos] = py;
          from = idx + word.length;
        }
      }
    }
    chars.forEach((ch, idx) => {
      if (/[\s，。！？、；：「」『』（）,.!?;:]/.test(ch)) return;
      if (/[0-9]/.test(ch)) return;
      const py = wordOverrides[idx] || (overrides && overrides.byIndex && overrides.byIndex[idx]) || (overrides && overrides[ch]) || (dict && dict[ch]);
      if (!py) { unmapped.push(ch); return; }
      const p = parseSyllable(py);
      if (p && p.valid) items.push(Object.assign({ hanzi: ch }, p));
      else unmapped.push(ch);
    });
    return { items, unmapped };
  }

  return { parseSyllable, parsePinyinText, parseHanziText, normalizeToken };
});
