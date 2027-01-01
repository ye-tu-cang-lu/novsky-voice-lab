const P=require('./pinyin-parser.js');
let pass=0,fail=0;
for(const bad of ['dia1','nia3','biong1','fiong2','jua1','zhü1','tia1','pia1','mia1']){
  const v=P.parseSyllable(bad).valid; console.log(bad,'valid',v,'want false'); v===false?pass++:fail++;
}
for(const good of ['weng1','lia3','jia1','qia1','xia1']){
  const v=P.parseSyllable(good).valid; console.log(good,'valid',v,'want true'); v===true?pass++:fail++;
}
console.log(`RESULT5 pass=${pass} fail=${fail}`);process.exit(fail?1:0);
