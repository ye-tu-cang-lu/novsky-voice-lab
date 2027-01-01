const P=require('./pinyin-parser.js');
let pass=0,fail=0;const ok=(n,c)=>{console.log(n,c?'PASS':'FAIL');c?pass++:fail++};
const hua=P.parseSyllable('hua1r'); ok('花儿 hua1r erhua, syllable hua', hua.erhua===true&&hua.syllable==='hua');
const hui=P.parseSyllable('hui4r'); ok('一会儿 hui4r erhua', hui.erhua===true&&hui.syllable==='hui');
const er=P.parseSyllable('er2'); ok('儿童 er2 independent, not erhua', er.erhua===false&&er.syllable==='er'&&er.valid);
ok('erhua not counted as er syllable', hua.syllable!=='er'&&hui.syllable!=='er');
console.log(`RESULT8 pass=${pass} fail=${fail}`);process.exit(fail?1:0);
