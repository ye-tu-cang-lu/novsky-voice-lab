// Tests the REAL recorder/db.js implementation with a fake IndexedDB.
const { createDb } = require('../recorder/db.js');
let pass=0,fail=0; const ok=(n,c)=>{console.log(n,c?'PASS':'FAIL');c?pass++:fail++};
function fakeDb(behavior, capture) {
  return { open() {
    const req = {};
    setTimeout(() => {
      if (behavior==='fail') { req.error=new Error('denied'); req.onerror&&req.onerror(); }
      else if (behavior==='blocked') { req.onblocked&&req.onblocked(); req.result=mkDb(); req.onsuccess&&req.onsuccess(); }
      else if (behavior==='slow') { setTimeout(()=>{ req.result=mkDb(); if(capture)capture.db=req.result; req.onsuccess&&req.onsuccess(); }, 30); }
      else { req.result=mkDb(behavior); if(capture)capture.db=req.result; req.onsuccess&&req.onsuccess(); }
    }, 1);
    return req;
  }};
  function mkDb(b) {
    return { closed:false, close(){this.closed=true;},
      transaction() {
        const tx={};
        tx.objectStore=()=>({ getAll(){ const r={};
          setTimeout(()=>{ if(b==='getAllFail'){r.error=new Error('read fail');r.onerror&&r.onerror();}
            else if(b==='abort'){tx.error=new Error('aborted');tx.onabort&&tx.onabort();}
            else {r.result=[{id:'1'}];r.onsuccess&&r.onsuccess();tx.oncomplete&&tx.oncomplete();} },1);
          return r; }});
        return tx;
      } };
  }
}
(async()=>{
  ok('normal open+read', JSON.stringify(await createDb(fakeDb()).dbAll())==='[{"id":"1"}]');
  ok('open failure rejects', await createDb(fakeDb('fail')).dbAll().then(()=>false,()=>true));
  let blocked=false;
  await createDb(fakeDb('blocked'),()=>{blocked=true}).dbAll();
  ok('blocked callback (page提示)', blocked);
  const capture={};
  let settlements=0;
  const slowP=createDb(fakeDb('slow',capture),null,10).dbAll();
  slowP.then(()=>settlements++,()=>settlements++);
  ok('timeout rejects', await slowP.then(()=>false,()=>true));
  await new Promise(r=>setTimeout(r,60));
  ok('late success closes connection closed===true', capture.db && capture.db.closed===true);
  ok('promise settled exactly once', settlements===1);
  const capG={}; let setG=0;
  const pG=createDb(fakeDb('getAllFail',capG)).dbAll(); pG.then(()=>setG++,()=>setG++);
  ok('getAll failure rejects', await pG.then(()=>false,()=>true));
  ok('getAll failure closed===true', capG.db && capG.db.closed===true);
  ok('getAll settled once', setG===1);
  const capA={};
  ok('transaction abort rejects', await createDb(fakeDb('abort',capA)).dbAll().then(()=>false,()=>true));
  ok('abort closed===true', capA.db && capA.db.closed===true);
  console.log(`RESULT7 pass=${pass} fail=${fail} (真实 db.js 实现，fake IndexedDB；浏览器真机异常提示 NOT_VERIFIED)`);
  process.exit(fail?1:0);
})();
