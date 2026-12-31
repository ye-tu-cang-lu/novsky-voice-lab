'use strict';
// Coverage statistics computed from actual parsed items.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./syllables.js'));
  else root.Coverage = factory(root.Syllables);
})(typeof self !== 'undefined' ? self : this, function (Syllables) {
  function featuresOf(item) {
    const f = [];
    f.push('initial:' + (item.initial || '∅'));
    f.push('final:' + item.final);
    f.push('tone:' + item.tone);
    f.push('syllable:' + item.syllable);
    f.push('combo:' + (item.initial || '∅') + '+' + item.final);
    return f;
  }
  function compute(items) {
    const covered = { initial: new Set(), final: new Set(), tone: new Set(), syllable: new Set(), combo: new Set() };
    let unknownToneCount = 0;
    for (const item of items) {
      covered.initial.add(item.initial || '∅');
      covered.final.add(item.final);
      if (item.tone >= 1 && item.tone <= 5) covered.tone.add(item.tone); else unknownToneCount++;
      covered.syllable.add(item.syllable);
      covered.combo.add((item.initial || '∅') + '+' + item.final);
    }
    const allInitials = [...Syllables.INITIALS, '∅'];
    const pct = (n, d) => d ? Math.round(n / d * 1000) / 10 : 0;
    return {
      initials: { covered: [...covered.initial], missing: allInitials.filter((x) => !covered.initial.has(x)), count: covered.initial.size, total: allInitials.length, percent: pct(covered.initial.size, allInitials.length) },
      finals: { covered: [...covered.final], missing: Syllables.FINALS.filter((x) => !covered.final.has(x)), count: covered.final.size, total: Syllables.FINALS.length, percent: pct(covered.final.size, Syllables.FINALS.length) },
      tones: { unknownToneCount, covered: [...covered.tone], missing: Syllables.TONES.filter((x) => !covered.tone.has(x)), count: covered.tone.size, total: Syllables.TONES.length, percent: pct(covered.tone.size, Syllables.TONES.length) },
      syllables: { covered: [...covered.syllable], count: covered.syllable.size, total: Syllables.VALID_SYLLABLES.size, percent: pct(covered.syllable.size, Syllables.VALID_SYLLABLES.size),
        missing: [...Syllables.VALID_SYLLABLES].filter((x) => !covered.syllable.has(x)) },
      combos: { covered: [...covered.combo], count: covered.combo.size }
    };
  }
  return { compute, featuresOf };
});
