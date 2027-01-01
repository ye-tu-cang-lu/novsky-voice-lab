const Parser=require('./pinyin-parser.js'), Coverage=require('./coverage.js'), Optimizer=require('./optimizer.js'), Lib=require('./text-library.js'), Syl=require('./syllables.js');
let pass=0,fail=0;
function eq(name,got,want){const g=JSON.stringify(got),w=JSON.stringify(want);if(g===w){pass++;console.log('PASS',name,g)}else{fail++;console.log('FAIL',name,'got',g,'want',w)}}
// initials/finals/tones
eq('zh',Parser.parseSyllable('zhong1'),{raw:'zhong1',syllable:'zhong',initial:'zh',final:'ong',tone:1,valid:true,erhua:false});
eq('ch tone mark',Parser.parseSyllable('chá').tone,2);
eq('sh',Parser.parseSyllable('shui3').initial,'sh');
eq('zero initial',Parser.parseSyllable('ai4').initial,'');
eq('ü',Parser.parseSyllable('nü3').final,'ü');
eq('j/q/x u=ü',Parser.parseSyllable('ju1').final,'ü');
eq('xue',Parser.parseSyllable('xue2').final,'üe');
eq('y form',Parser.parseSyllable('yang2').syllable,'iang');
eq('w form',Parser.parseSyllable('wang2').syllable,'uang');
eq('neutral tone',Parser.parseSyllable('ma5').tone,5);
eq('invalid',Parser.parseSyllable('biong1').valid,false);
eq('punctuation ignored',Parser.parsePinyinText('ni3 hao3, shi4 jie4! 123').items.length,4);
eq('polyphone override',Parser.parseHanziText('银行',{'银':'yin2','行':'xing2'},{'行':'hang2'}).items[1].syllable,'hang');
// all initials/finals in library coverage
const allItems=Lib.flatMap(s=>Parser.parsePinyinText(s.pinyin).items);
const cov=Coverage.compute(allItems);
console.log('library sentences',Lib.length,'items',allItems.length);
console.log('initials',cov.initials.count+'/'+cov.initials.total,cov.initials.percent+'% missing',cov.initials.missing.join(','));
console.log('finals',cov.finals.count+'/'+cov.finals.total,cov.finals.percent+'% missing',cov.finals.missing.join(','));
console.log('tones',cov.tones.count+'/'+cov.tones.total,cov.tones.percent+'%');
console.log('syllables',cov.syllables.count+'/'+cov.syllables.total,cov.syllables.percent+'%');
const rec=Optimizer.recommend(Lib,[],[]);
console.log('recommended count',rec.recommended.length,'first',JSON.stringify(rec.recommended[0]));
eq('optimizer picks subset',rec.recommended.length<Lib.length,true);
console.log(`RESULT pass=${pass} fail=${fail}`);
process.exit(fail?1:0);
// Phase 2.1 additions (run via test2 below)
