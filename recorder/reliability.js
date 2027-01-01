'use strict';
(function(root,factory){if(typeof module!=='undefined'&&module.exports)module.exports=factory();else root.NovskyReliability=factory();})(typeof self!=='undefined'?self:this,function(){
 function micErrorMessage(name){
  if(name==='NotAllowedError')return '麦克风权限被拒绝：请在浏览器/系统设置里允许麦克风后重试。';
  if(name==='NotFoundError')return '未找到麦克风设备：请连接或启用麦克风后重试。';
  if(name==='NotReadableError')return '麦克风被其他应用占用或读取失败：请关闭占用麦克风的应用后重试。';
  if(name==='SecurityError')return '安全限制阻止麦克风：请用 HTTPS 或本机页面打开，并检查浏览器安全设置。';
  return '麦克风不可用（'+(name||'未知错误')+'）：请检查设备与浏览器设置后重试。';
 }
 function isCheckpoint(r){return !!(r&&(r.checkpoint===true||r.id==='checkpoint-current'));}
 function filterFormal(recs){return (recs||[]).filter(r=>!isCheckpoint(r));}
 function findCheckpoint(recs){return (recs||[]).find(isCheckpoint)||null;}
 function exportCheck(rec){
  if(!rec||!rec.id)return{ok:false,reason:'缺少ID'};
  if(!rec.wav||typeof rec.wav.size!=='number'||rec.wav.size<=0)return{ok:false,reason:'Blob为空'};
  if(rec.wav.type&&rec.wav.type!=='audio/wav')return{ok:false,reason:'Blob类型异常:'+rec.wav.type};
  return{ok:true,id:rec.id,size:rec.wav.size,type:rec.wav.type||'audio/wav',filename:rec.id+'.wav'};
 }
 // Each resource released in its own try/catch; one failure never blocks the
 // rest, and this never rejects, so callers always reach save/failure state.
 async function cleanupResources(deps){
  deps=deps||{};
  var errors=[];
  function attempt(step,fn){try{fn();}catch(e){errors.push({step:step,error:e});}}
  if(deps.processor)attempt('processor.disconnect',function(){deps.processor.disconnect();});
  if(deps.source)attempt('source.disconnect',function(){deps.source.disconnect();});
  var tracks=deps.tracks||null;
  if(!tracks&&deps.stream)attempt('stream.getTracks',function(){tracks=deps.stream.getTracks();});
  (tracks||[]).forEach(function(t,i){attempt('track.stop['+i+']',function(){t.stop();});});
  if(deps.audioCtx){
   try{await deps.audioCtx.close();}
   catch(e){errors.push({step:'audioCtx.close',error:e});}
  }
  return{errors:errors};
 }
 // Serial promise queue: tasks run one at a time in enqueue order; a failed
 // task rejects its own promise but does not break the chain for later tasks.
 function createCheckpointQueue(){
  var chain=Promise.resolve();
  return{
   enqueue:function(task){
    var run=chain.then(function(){return task();});
    chain=run.then(function(){},function(){});
    return run;
   },
   pending:function(){return chain;}
  };
 }
 // Formal write first; checkpoint deleted only after it succeeds.
 // Put failure: checkpoint untouched. Delete failure: formal record saved,
 // checkpoint remains, caller must warn explicitly (do not recover again).
 // Stable per-checkpoint recovery identity: recoveryId written when the
 // checkpoint is created; legacy checkpoints derive it from createdAt.
 // Deterministic formal id => repeat recovery (even after refresh, when
 // in-memory guards are gone) overwrites the same record, never duplicates.
 function recoveryIdFor(rec){
  if(rec&&rec.recoveryId)return String(rec.recoveryId);
  var base=(rec&&rec.createdAt)||'unknown';
  return 'legacy-'+String(base).replace(/[^A-Za-z0-9]+/g,'-');
 }
 function recoveredIdFor(rec){return 'rec-recovered-'+recoveryIdFor(rec);}
 async function recoverCheckpoint(opts){
  var rec=Object.assign({},opts.checkpointRec,{id:opts.newId||recoveredIdFor(opts.checkpointRec)});
  delete rec.checkpoint;
  if(opts.verdict)rec.qualityResult=opts.verdict(rec.quality,rec.durationSec);
  // Cross-refresh idempotence: if this checkpoint was already recovered
  // (formal record exists, checkpoint delete had failed), do not write a
  // new record; only clean up the checkpoint.
  if(opts.dbAll){
   var existing=null;
   try{existing=(await opts.dbAll()).find(function(r){return r.id===rec.id&&!isCheckpoint(r);})||null;}
   catch(e){return{ok:false,stage:'check',rec:rec,error:e,checkpointDeleted:false,
    message:'恢复前核对失败：'+(e&&e.name||e)+'。检查点已保留，可稍后重试恢复。'};}
   if(existing){
    try{await opts.dbDelete('checkpoint-current');}
    catch(e){return{ok:true,stage:'delete',rec:existing,error:e,checkpointDeleted:false,alreadyRecovered:true,
     message:'该检查点此前已恢复为正式录音（未重复创建），但检查点删除失败：'+(e&&e.name||e)+'。可点「放弃检查点」清理。'};}
    return{ok:true,stage:'done',rec:existing,checkpointDeleted:true,alreadyRecovered:true,
     message:'该检查点此前已恢复为正式录音，未重复创建，检查点已清理。'};
   }
  }
  try{await opts.dbPut(rec);}
  catch(e){return{ok:false,stage:'put',rec:rec,error:e,checkpointDeleted:false,
   message:'恢复写入失败：'+(e&&e.name||e)+'。检查点已保留，可稍后重试恢复。'};}
  try{await opts.dbDelete('checkpoint-current');}
  catch(e){return{ok:true,stage:'delete',rec:rec,error:e,checkpointDeleted:false,
   message:'已恢复为正式录音，但检查点删除失败：'+(e&&e.name||e)+'。请勿再次点恢复（会重复），可点「放弃检查点」清理。'};}
  return{ok:true,stage:'done',rec:rec,checkpointDeleted:true,
   message:'已恢复未完成录音为正式记录。'};
 }
 function isValidSampleRate(sr){return typeof sr==='number'&&isFinite(sr)&&sr>0;}
 // Independent warning: cleanup failure never blocks / is not a save failure.
 function cleanupWarning(errors){
  if(!errors||!errors.length)return '';
  return '（警告：部分资源释放失败：'+errors.map(function(x){return x.step;}).join('、')+'，不影响保存）';
 }
 // Init-failure wording: cleanup errors are shown explicitly and release
 // is never claimed complete when any cleanup step failed.
 function initFailureMessage(init){
  var base=init.stage==='getUserMedia'?micErrorMessage(init.error&&init.error.name)
   :init.stage==='sampleRate'?'录音初始化失败：采样率无效（'+String(init.sampleRate)+'），已禁止开始录音。'
   :'录音初始化失败（'+init.stage+'）：'+(init.error&&init.error.name)+'。';
  var errors=init.cleanupErrors||[];
  if(errors.length)
   return base+'部分资源释放失败：'+errors.map(function(x){return x.step;}).join('、')+
    '，未全部释放，请关闭占用麦克风的应用或刷新页面后重试。';
  return base+(init.stage==='getUserMedia'?'':'已释放麦克风和音频资源，可重试。');
 }
 function shouldWarnBeforeUnload(state){
  return !!(state&&(state.recording||state.stopping||state.pendingRec||state.pendingRaw));
 }
 // A pending unsaved recording blocks a new one, so a later successful
 // save can never clear/overwrite the earlier pending state.
 function canStart(state){return !(state&&(state.recording||state.starting||state.stopping||state.pendingRec||state.pendingRaw||state.checkpointRec||state.initialized===false));}
 function startBlockReason(state){
  if(!state)return null;
  if(state.initialized===false)return 'init';
  if(state.checkpointRec)return 'checkpoint';
  if(state.pendingRec||state.pendingRaw)return 'pending';
  if(state.starting)return 'starting';
  if(state.recording||state.stopping)return 'busy';
  return null;
 }
 // Merge Float32 chunks; alloc injectable so allocation failure is testable.
 function mergeChunks(chunks,alloc){
  alloc=alloc||function(n){return new Float32Array(n);};
  var total=(chunks||[]).reduce(function(n,c){return n+c.length;},0);
  var samples=alloc(total);var off=0;
  (chunks||[]).forEach(function(c){samples.set(c,off);off+=c.length;});
  return{samples:samples,total:total};
 }
 // Recording init pipeline with injected steps. Any step failure releases
 // every resource acquired so far (each independently) and reports stage,
 // so the user can simply retry; nothing is left holding the microphone.
 async function initRecording(steps){
  var stream=null,audioCtx=null,source=null,processor=null,stage='getUserMedia';
  try{
   stream=await steps.getStream();
   stage='audioContext';audioCtx=await steps.createContext();
   if(steps.resumeContext){stage='audioContext.resume';await steps.resumeContext(audioCtx);}
   // Trusted sampleRate: validated once at init (finite positive number);
   // invalid => recording forbidden, everything acquired is released below,
   // and callers must use the returned value, never re-read audioCtx.
   stage='sampleRate';
   var sampleRate=audioCtx&&audioCtx.sampleRate;
   if(!isValidSampleRate(sampleRate)){
    var srErr=new Error('Invalid sampleRate: '+String(sampleRate));srErr.name='InvalidSampleRateError';throw srErr;
   }
   stage='createSource';source=steps.createSource(audioCtx,stream);
   stage='createProcessor';processor=steps.createProcessor(audioCtx);
   if(steps.setupProcessor){stage='setupProcessor';steps.setupProcessor(processor);}
   stage='source.connect';steps.connectSource(source,processor);
   stage='processor.connect';steps.connectProcessor(processor,audioCtx);
   return{ok:true,stream:stream,audioCtx:audioCtx,source:source,processor:processor,sampleRate:sampleRate};
  }catch(e){
   var cleanup=await cleanupResources({processor:processor,source:source,stream:stream,audioCtx:audioCtx});
   return{ok:false,stage:stage,error:e,cleanupErrors:cleanup.errors,sampleRate:audioCtx?audioCtx.sampleRate:null};
  }
 }
 // Full stop pipeline: sampleRate -> wait checkpoint -> cleanup -> merge ->
 // build -> put. ANY failure keeps pendingRaw (original chunks, plus merged
 // samples once available, same meta/id) for retry; stopping reset finally.
 async function attemptStopFromChunks(opts){
  var state=opts.state;var samples=opts.samples||null;var sampleRate=opts.sampleRate===undefined?null:opts.sampleRate;
  try{
   try{
    if((sampleRate===null||sampleRate===undefined)&&opts.getSampleRate)sampleRate=opts.getSampleRate();
    if(opts.waitCheckpoint)await opts.waitCheckpoint();
    var cleanupErrors=[];
    if(opts.cleanup){var c=await opts.cleanup();cleanupErrors=(c&&c.errors)||[];}
    if(!samples){
     var merged=(opts.merge||mergeChunks)(opts.chunks||[]);
     samples=merged.samples;
    }
   }catch(e){
    state.pendingRaw={chunks:opts.chunks||[],samples:samples,sampleRate:sampleRate,meta:opts.meta};
    return{ok:false,stage:'prepare',error:e,cleanupErrors:cleanupErrors||[],
     message:'停止录音时处理失败：'+(e&&e.name||e)+'。原始录音已保留，点「重试保存」再试，不要关闭页面。'};
   }
   if(!isValidSampleRate(sampleRate)){
    state.pendingRaw={chunks:opts.chunks||[],samples:samples,sampleRate:sampleRate,meta:opts.meta};
    return{ok:false,stage:'sampleRate',cleanupErrors:cleanupErrors,
     message:'采样率无效（'+String(sampleRate)+'），暂不可恢复：未编码、未保存。原始录音已保留、未删除，请勿关闭页面。不得用临时 AudioContext 采样率冒充原始采样率。'};
   }
   if(samples.length<sampleRate*(opts.minDurationSec==null?0.3:opts.minDurationSec)){
    return{ok:false,tooShort:true,stage:'tooShort',cleanupErrors:cleanupErrors,
     message:'录音太短（不足 0.3 秒），未保存。'};
   }
   var res=await attemptStopSave({samples:samples,sampleRate:sampleRate,meta:opts.meta,
    state:state,dbPut:opts.dbPut,encode:opts.encode,quality:opts.quality,
    verdict:opts.verdict,parse:opts.parse,chunks:opts.chunks||[]});
   res.cleanupErrors=cleanupErrors;
   return res;
  }finally{state.stopping=false;}
 }
 // Build a formal record from raw samples; encode/quality/parse injected.
 // Throws on any build failure; caller keeps raw samples for retry.
 function buildRecord(opts){
  var wav=opts.encode(opts.samples,opts.sampleRate);
  var rec=Object.assign({},opts.meta,{
   sampleRate:opts.sampleRate,
   durationSec:+(opts.samples.length/opts.sampleRate).toFixed(2),
   sizeBytes:wav.size,
   quality:opts.quality(opts.samples),
   wav:wav});
  if(opts.parse)rec.parsed=opts.parse();
  if(opts.verdict)rec.qualityResult=opts.verdict(rec.quality,rec.durationSec);
  return rec;
 }
 // Stop-save state machine. state:{stopping,pendingRec,pendingRaw} mutated.
 // Build failure -> raw samples kept in pendingRaw (retry re-encodes, same
 // meta/id). Put failure -> built record kept in pendingRec (retry same id).
 // stopping always reset in finally.
 async function attemptStopSave(opts){
  var state=opts.state;
  try{
   if(!isValidSampleRate(opts.sampleRate)){
    state.pendingRaw={chunks:opts.chunks||[],samples:opts.samples,sampleRate:opts.sampleRate,meta:opts.meta};
    return{ok:false,stage:'sampleRate',
     message:'采样率无效（'+String(opts.sampleRate)+'），暂不可恢复：未编码、未保存。原始录音已保留、未删除，请勿关闭页面。不得用临时 AudioContext 采样率冒充原始采样率。'};
   }
   var rec;
   try{rec=buildRecord(opts);}
   catch(e){
    state.pendingRaw={chunks:opts.chunks||[],samples:opts.samples,sampleRate:opts.sampleRate,meta:opts.meta};
    return{ok:false,stage:'build',error:e,
     message:'录音处理失败（编码/质量分析）：'+(e&&e.name||e)+'。原始录音已保留，点「重试保存」重新处理，不要关闭页面。'};
   }
   try{await opts.dbPut(rec);}
   catch(e){
    state.pendingRec=rec;state.pendingRaw=null;
    return{ok:false,stage:'put',rec:rec,error:e,
     message:'保存失败（存储空间或浏览器限制）：'+(e&&e.name||e)+'。录音已保留，点「重试保存」再试，不要关闭页面。'};
   }
   state.pendingRec=null;state.pendingRaw=null;
   return{ok:true,stage:'done',rec:rec};
  }finally{state.stopping=false;}
 }
 // Retry a retained pendingRaw using ONLY its stored sampleRate.
 // Init validates a trusted sampleRate before recording can start, so an
 // invalid stored value should theoretically never occur; if it somehow
 // does, it is temporarily unrecoverable. A temporary AudioContext rate
 // must never impersonate the original recording rate: no context is
 // created, nothing is encoded or written, pendingRaw is kept untouched
 // (same object/chunks/meta), stopping is reset, data is never discarded.
 async function retryPendingRaw(opts){
  var state=opts.state;var raw=state.pendingRaw;
  if(!raw)return{ok:false,stage:'noPendingRaw',message:'没有待重试的原始录音。'};
  if(!isValidSampleRate(raw.sampleRate)){
   state.stopping=false;
   return{ok:false,stage:'sampleRateUnrecoverable',
    message:'采样率无效（原值 '+String(raw.sampleRate)+'），暂不可恢复：未编码、未保存。原始录音已保留、未删除，请勿关闭页面。不得用临时 AudioContext 采样率冒充原始采样率。'};
  }
  state.stopping=true;
  return attemptStopFromChunks({chunks:raw.chunks||[],samples:raw.samples,
   sampleRate:raw.sampleRate,meta:raw.meta,state:state,dbPut:opts.dbPut,
   encode:opts.encode,quality:opts.quality,verdict:opts.verdict,parse:opts.parse});
 }
 // Double-click start guard: second begin while starting is rejected.
 function tryBeginStart(state){if(!state||state.starting)return false;state.starting=true;return true;}
 function endStart(state){if(state)state.starting=false;}
 // Re-entry guard: tryAcquire succeeds once until release().
 function createGuard(){
  var active=false;
  return{
   tryAcquire:function(){if(active)return false;active=true;return true;},
   release:function(){active=false;},
   active:function(){return active;}
  };
 }
 return{micErrorMessage,isCheckpoint,filterFormal,findCheckpoint,exportCheck,
  cleanupResources,createCheckpointQueue,recoverCheckpoint,shouldWarnBeforeUnload,
  canStart,startBlockReason,isValidSampleRate,retryPendingRaw,initFailureMessage,cleanupWarning,tryBeginStart,endStart,mergeChunks,initRecording,attemptStopFromChunks,createGuard,recoveryIdFor,recoveredIdFor,buildRecord,attemptStopSave,CHECKPOINT_ID:'checkpoint-current'};
});
