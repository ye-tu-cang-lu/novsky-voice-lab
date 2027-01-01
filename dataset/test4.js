const Parser=require('./pinyin-parser.js');
global.window={};require('../recorder/audio-tools.js');const AT=window.AudioTools;
let pass=0,fail=0;const eq=(n,g,w)=>{console.log(n,'got',JSON.stringify(g),'want',JSON.stringify(w));if(JSON.stringify(g)===JSON.stringify(w))pass++;else fail++};
for(const [py,syl] of [['weng1','eng'],['wen2','un'],['wei2','ui'],['wo3','uo'],['wu3','u'],['you3','iu'],['yue4','üe'],['yuan2','üan'],['yun2','ün']])
  eq(py,Parser.parseSyllable(py).syllable,syl);
// duration rules: save >=0.3s, qualified >=0.5s, unqualified retained (verdict only marks)
const normal=new Float32Array(16000).map((_,i)=>Math.sin(2*Math.PI*440*i/16000)*0.5);
const q=AT.quality(normal);
eq('0.3s qualified',AT.verdict(q,0.3).pass,false);
eq('0.49s qualified',AT.verdict(q,0.49).pass,false);
eq('0.5s qualified',AT.verdict(q,0.5).pass,true);
eq('2s qualified',AT.verdict(q,2).pass,true);
// polyphone contexts
const cases=[
 ['银行行走',{'银':'yin2','行':'xing2','走':'zou3'},{byWord:{'银行':{1:'hang2'}}},['in','hang','xing','zou']],
 ['重庆重复',{'重':'zhong4','庆':'qing4','复':'fu4'},{byWord:{'重庆':{0:'chong2'}}},['chong','qing','zhong','fu']],
 ['头发出发',{'头':'tou2','发':'fa1','出':'chu1'},{byWord:{'头发':{1:'fa4'}}},['tou','fa','chu','fa']],
 ['快乐乐曲',{'快':'kuai4','乐':'le4','曲':'qu3'},{byWord:{'乐曲':{0:'yue4'}}},['kuai','le','üe','qü']]
];
for(const [text,dict,ov,want] of cases) eq(text,Parser.parseHanziText(text,dict,ov).items.map(i=>i.syllable),want);
console.log(`RESULT4 pass=${pass} fail=${fail}`);process.exit(fail?1:0);
// negative syllable tests appended in test5
