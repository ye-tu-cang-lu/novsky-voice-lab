'use strict';
// Standard Mandarin initials/finals classification. Valid syllable whitelist is
// generated from combination rules below (not arbitrary initial+final pairing).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Syllables = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const INITIALS = ['b','p','m','f','d','t','n','l','g','k','h','j','q','x','zh','ch','sh','r','z','c','s'];
  const FINALS = ['a','o','e','i','u','ü','ai','ei','ui','ao','ou','iu','ie','üe','er','an','en','in','un','ün','ang','eng','ing','ong','ia','iao','ian','iang','iong','ua','uo','uai','uan','uang','üan'];
  const TONES = [1,2,3,4,5]; // 5 = neutral
  // Finals allowed per initial group (standard Putonghua combination table, simplified).
  const RULES = {
    b:'a o ai ei ao an en ang eng i ie iao iu ian in ing u',
    p:'a o ai ei ao ou an en ang eng i ie iao iu ian in ing u',
    m:'a o e ai ei ao ou an en ang eng i ie iao iu ian in ing u',
    f:'a o ei ou an en ang eng u',
    d:'a e ai ei ao ou an en ang eng i ia ie iao iu ian ing u uo ui un ong',
    t:'a e ai ao ou an ang eng i ie iao ian ing u uo ui un ong',
    n:'a e ai ei ao ou an en ang eng i ia ie iao iu ian iang in ing ü üe u uo ui un ong',
    l:'a e ai ei ao ou an ang eng i ia ie iao iu ian iang in ing ü üe u uo ui un ong',
    g:'a e ai ei ao ou an en ang eng u ua uo uai ui uan un uang ong',
    k:'a e ai ao ou an en ang eng u ua uo uai ui uan un uang ong',
    h:'a e ai ei ao ou an en ang eng u ua uo uai ui uan un uang ong',
    j:'i ia ie iao iu ian iang in ing iong ü üe üan ün',
    q:'i ia ie iao iu ian iang in ing iong ü üe üan ün',
    x:'i ia ie iao iu ian iang in ing iong ü üe üan ün',
    zh:'a e ai ei ao ou an en ang eng i u ua uo uai ui uan un uang ong',
    ch:'a e ai ao ou an en ang eng i u ua uo uai ui uan un uang ong',
    sh:'a e ai ei ao ou an en ang eng i u ua uo uai ui uan un uang',
    r:'e ao ou an en ang eng i u uo ui un ong',
    z:'a e ai ei ao ou an en ang eng i u uo ui un ong',
    c:'a e ai ao ou an en ang eng i u uo ui un ong',
    s:'a e ai ao ou an en ang eng i u uo ui un ong'
  };
  const ZERO = 'a o e ai ei ao ou an en ang eng er i ia ie iao iu ian iang in ing iong u ua uo uai ui uan un uang ü üe üan ün'.split(' ');
  const valid = new Set();
  for (const f of ZERO) valid.add(f);
  for (const ini of INITIALS) {
    for (const fin of (RULES[ini] || '').split(' ')) {
      // Spelling: j/q/x + ü written u; iou->iu, uei->ui, uen->un handled by parser normalization.
      valid.add(ini + fin);
    }
  }
  // ia/iang/iong/ua/uai/uan/uang are compound finals kept in whitelist via rules above.
  return { INITIALS, FINALS, TONES, VALID_SYLLABLES: valid };
});
