const Parser=require('./pinyin-parser.js'),Optimizer=require('./optimizer.js'),Lib=require('./text-library.js');
let pass=0,fail=0;const eq=(n,g,w)=>{if(JSON.stringify(g)===JSON.stringify(w)){pass++;console.log('PASS',n,g)}else{fail++;console.log('FAIL',n,g,w)}};
for(const [py,syl] of [['ya1','ia'],['ye4','ie'],['yao2','iao'],['yan3','ian'],['yang2','iang'],['yi1','i'],['yin1','in'],['ying1','ing'],['yong3','iong'],['yu2','ü'],['yue4','üe'],['yuan2','üan'],['yun2','ün'],['wa1','ua'],['wo3','uo'],['wai4','uai'],['wei2','ui'],['wan3','uan'],['wen2','un'],['wang2','uang'],['wu3','u']])
  eq(py,Parser.parseSyllable(py).syllable,syl);
eq('unknown tone',Parser.parseSyllable('ma').tone,0);
eq('neutral tone',Parser.parseSyllable('ma5').tone,5);
eq('invalid chars not stripped',Parser.parseSyllable('ni3x!').valid,false);
eq('chinese punctuation split',Parser.parsePinyinText('ni3，hao3。shi4、jie4；').items.length,4);
for(const bad of ['biong1','fiong2','jua1','zhü1']) eq('invalid '+bad,Parser.parseSyllable(bad).valid,false);
const rec=Optimizer.recommend(Lib,[],[]).recommended;
console.log('first recommended',rec[0].id,'contribution',rec[0].contribution,'newInitials',rec[0].newInitials.join(','));
eq('contribution detail present',Array.isArray(rec[0].newSyllables)&&rec[0].newSyllables.length>0,true);
console.log(`RESULT2 pass=${pass} fail=${fail}`);process.exit(fail?1:0);
