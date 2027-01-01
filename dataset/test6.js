// Simulated IndexedDB openDb state machine (same settled logic as recorder.js)
function openDb(req, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => { if (settled) return; settled = true; reject(new Error('timeout')); }, timeoutMs);
    req.onsuccess = () => {
      if (settled) { req.result.close(); return; }
      settled = true; clearTimeout(timer); resolve(req.result);
    };
    req.onerror = () => { if (settled) return; settled = true; clearTimeout(timer); reject(req.error); };
    req.onblocked = () => { req.blockedShown = true; };
  });
}
let pass=0,fail=0; const ok=(n,c)=>{console.log(n,c?'PASS':'FAIL');c?pass++:fail++};
(async()=>{
  // normal
  let req={result:{close(){this.closed=true}}}; let p=openDb(req,50); req.onsuccess();
  ok('normal open', (await p)===req.result && !req.result.closed);
  // open failure
  req={error:new Error('denied')}; p=openDb(req,50); req.onerror();
  ok('open failure rejects', await p.then(()=>false,()=>true));
  // blocked shown, still pending then success
  req={result:{close(){}}}; p=openDb(req,50); req.onblocked(); req.onsuccess();
  ok('blocked提示后成功', req.blockedShown===true && (await p)===req.result);
  // timeout then late success closes
  req={result:{closed:false,close(){this.closed=true}}}; p=openDb(req,10);
  const timedOut = await p.then(()=>false,()=>true);
  req.onsuccess();
  ok('timeout rejects', timedOut);
  ok('late success closes connection', req.result.closed===true);
  console.log(`RESULT6 pass=${pass} fail=${fail} (getAll失败/abort/零覆盖显示 NOT_VERIFIED - 需浏览器环境)`);
  process.exit(fail?1:0);
})();
