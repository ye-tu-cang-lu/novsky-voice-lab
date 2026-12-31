const Parser=require('./pinyin-parser.js'),Cov=require('./coverage.js');
global.window={};require('../recorder/audio-tools.js');const AT=window.AudioTools;
let pass=0,fail=0;const eq=(n,g,w)=>{if(JSON.stringify(g)===JSON.stringify(w)){pass++;console.log('PASS',n,g)}else{fail++;console.log('FAIL',n,g,w)}};
// unknown tone coverage
let c=Cov.compute(Parser.parsePinyinText('ma ba').items);
eq('all unknown tones count',c.tones.count,0);eq('unknownToneCount',c.tones.unknownToneCount,2);eq('percent not >100',c.tones.percent<=100,true);
c=Cov.compute(Parser.parsePinyinText('ma1 ba').items);
eq('mixed tones',c.tones.count,1);eq('mixed unknown',c.tones.unknownToneCount,1);
c=Cov.compute([]);
eq('empty tones',c.tones.count,0);eq('empty percent',c.tones.percent,0);
// position override: 银行行走 - second 行 only? byWord 银行 pos1 hang, 行走 xing stays
const dict={'银':'yin2','行':'xing2','走':'zou3'};
let r=Parser.parseHanziText('银行行走',dict,{byWord:{'银行':{1:'hang2'}}});
eq('word override',r.items.map(i=>i.syllable),['in','hang','xing','zou']);
// quality boundaries
const silence=new Float32Array(16000);
eq('silence verdict',AT.verdict(AT.quality(silence),1).pass,false);
const quiet=new Float32Array(16000).fill(0.01);
eq('quiet verdict',AT.verdict(AT.quality(quiet),1).issues.includes('声音过小'),true);
const clipped=new Float32Array(16000).fill(1);
eq('clipped verdict',AT.verdict(AT.quality(clipped),1).issues.includes('声音过大或可能削波'),true);
const normal=new Float32Array(16000).map((_,i)=>Math.sin(2*Math.PI*440*i/16000)*0.5);
eq('normal verdict',AT.verdict(AT.quality(normal),1).pass,true);
eq('too short',AT.verdict(AT.quality(normal),0.2).issues.includes('录音时间不足'),true);
console.log(`RESULT3 pass=${pass} fail=${fail}`);process.exit(fail?1:0);
