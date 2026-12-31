'use strict';
// Greedy set-cover sentence selection: each round picks the sentence covering
// the most not-yet-covered features (initial/final/tone/syllable/combo).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./pinyin-parser.js'), require('./coverage.js'));
  else root.Optimizer = factory(root.PinyinParser, root.Coverage);
})(typeof self !== 'undefined' ? self : this, function (Parser, Coverage) {
  function sentenceFeatures(sentence) {
    const { items } = Parser.parsePinyinText(sentence.pinyin);
    const feats = new Set();
    for (const item of items) for (const f of Coverage.featuresOf(item)) feats.add(f);
    return { items, feats };
  }
  function recommend(sentences, doneIds, alreadyCovered) {
    const covered = new Set(alreadyCovered || []);
    const pool = sentences.filter((s) => !(doneIds || []).includes(s.id))
      .map((s) => Object.assign({ sentence: s }, sentenceFeatures(s)));
    const picked = [];
    while (pool.length) {
      let best = null, bestGain = 0;
      for (const cand of pool) {
        let gain = 0;
        for (const f of cand.feats) if (!covered.has(f)) gain++;
        if (gain > bestGain) { bestGain = gain; best = cand; }
      }
      if (!best || bestGain === 0) break;
      for (const f of best.feats) covered.add(f);
      picked.push({ id: best.sentence.id, text: best.sentence.text, pinyin: best.sentence.pinyin, contribution: bestGain });
      pool.splice(pool.indexOf(best), 1);
    }
    return { recommended: picked, coveredFeatures: covered };
  }
  return { recommend, sentenceFeatures };
});
