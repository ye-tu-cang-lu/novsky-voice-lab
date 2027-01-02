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
  var rec=Object.assign({},opts.checkpointRec,{id:opts.newId||recoveredIdFor(opts.checkpointRec),
   recoveryId:recoveryIdFor(opts.checkpointRec)});
  delete rec.checkpoint;
  if(opts.verdict)rec.qualityResult=opts.verdict(rec.quality,rec.durationSec);
  // Cross-refresh idempotence: if a formal record for this recording
  // already exists -- recovered earlier (deterministic recovered id) OR
  // saved by a normal stop carrying the same recoveryId, with checkpoint
  // deletion having failed either way -- do not write a new record;
  // only clean up the checkpoint.
  if(opts.dbAll){
   var existing=null;
   try{existing=(await opts.dbAll()).find(function(r){return !isCheckpoint(r)&&
    (r.id===rec.id||(r.recoveryId&&String(r.recoveryId)===rec.recoveryId));})||null;}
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
  return !!(state&&(state.recording||state.stopping||state.retrying||state.pendingRec||state.pendingRaw));
 }
 // A pending unsaved recording blocks a new one, so a later successful
 // save can never clear/overwrite the earlier pending state.
 function canStart(state){return !(state&&(state.recording||state.starting||state.stopping||state.retrying||state.pendingRec||state.pendingRaw||state.checkpointRec||state.initialized===false));}
 function startBlockReason(state){
  if(!state)return null;
  if(state.initialized===false)return 'init';
  if(state.checkpointRec)return 'checkpoint';
  // Retrying blocks start even after pending was cleared: coordinateRetrySave
  // clears pending, then asynchronously deletes the checkpoint while
  // state.retrying is still true; starting then would race that cleanup.
  if(state.retrying)return 'retrying';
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

 // ---- Shared production coordination (recorder.js and tests call THESE) ----
 // Checkpoint write: serialized through the queue; failure reported via
 // onError and rethrown to the queue promise (caller attaches catch).
 function coordinateCheckpointWrite(opts){
  var promise=opts.queue.enqueue(async function(){
   try{await opts.dbPut(opts.rec);}
   catch(e){if(opts.onError)opts.onError(e);throw e;}
  });
  promise.catch(function(){});
  return promise;
 }
 // After a formal save succeeds, delete the checkpoint. Delete failure is
 // a warning (delNote), never a save failure; checkpoint remains and the
 // recoveryId dedupe in coordinateRecover prevents a duplicate record.
 async function deleteCheckpointAfterSave(opts,res){
  if(!res.ok||!opts.dbDelete)return res;
  try{await opts.dbDelete('checkpoint-current');res.checkpointDeleted=true;res.delNote='';}
  catch(e){res.checkpointDeleted=false;res.deleteError=e;
   res.delNote='但检查点删除失败：'+(e&&e.name||e)+'，下次打开可能仍提示恢复，请勿重复恢复，可放弃检查点。';}
  return res;
 }
 // Production stop coordination: full stop pipeline + checkpoint cleanup.
 async function coordinateStopSave(opts){
  var res=await attemptStopFromChunks(opts);
  return deleteCheckpointAfterSave(opts,res);
 }
 // Production retry coordination: pendingRaw re-encode or pendingRec
 // same-id rewrite, then checkpoint cleanup on success.
 async function coordinateRetrySave(opts){
  var state=opts.state;
  // Shared mutex (not just the page button): acquired synchronously
  // before any await, so a concurrent second call is rejected without
  // touching pending state. Released in finally on success, failure
  // and unexpected exception alike. Without this, two concurrent
  // retries could interleave: one saves and clears pending while the
  // other fails and restores pendingRaw/pendingRec over the saved
  // record, or both write/delete the checkpoint inconsistently.
  if(state.retrying){
   return{ok:false,stage:'retryInProgress',
    message:'正在重试保存，请勿重复点击。'};
  }
  state.retrying=true;
  try{
   var res;
   if(state.pendingRaw){
    res=await retryPendingRaw(opts);
   }else if(state.pendingRec){
    var rec=state.pendingRec;
    try{await opts.dbPut(rec);state.pendingRec=null;res={ok:true,stage:'done',rec:rec};}
    catch(e){res={ok:false,stage:'put',rec:rec,error:e,
     message:'重试保存仍失败：'+(e&&e.name||e)+'。录音仍保留，请勿关闭页面。'};}
   }else{
    return{ok:false,stage:'noPending',message:'没有待重试保存的录音。'};
   }
   return await deleteCheckpointAfterSave(opts,res);
  }catch(e){
   // Unexpected throw: pending state is left as-is (never discarded),
   // mutex still released by finally so a later retry can proceed.
   return{ok:false,stage:'retryError',error:e,
    message:'重试保存异常：'+(e&&e.name||e)+'。录音仍保留，请勿关闭页面，可再次点「重试保存」。'};
  }finally{state.retrying=false;state.stopping=false;}
 }
 // Production recovery coordination (dedupe by recovered id + recoveryId).
 async function coordinateRecover(opts){return recoverCheckpoint(opts);}
 // ---- Batch export: single store-method ZIP (no compression) ----
 // Android WebView blocks/throttles multiple programmatic downloads, so
 // batch export must trigger exactly ONE download: a hand-written ZIP
 // (local headers + central directory + EOCD, CRC32, stored entries).
 // No dependency, works offline; WAV data is already incompressible-ish.
 var CRC32_TABLE=null;
 function crc32(bytes){
  if(!CRC32_TABLE){
   CRC32_TABLE=new Uint32Array(256);
   for(var n=0;n<256;n++){var c=n;for(var k=0;k<8;k++)c=(c&1)?(0xEDB88320^(c>>>1)):(c>>>1);CRC32_TABLE[n]=c>>>0;}
  }
  var crc=0xFFFFFFFF;
  for(var i=0;i<bytes.length;i++)crc=CRC32_TABLE[(crc^bytes[i])&0xFF]^(crc>>>8);
  return (crc^0xFFFFFFFF)>>>0;
 }
 function dosDateTime(date){
  var d=(date instanceof Date&&!isNaN(date))?date:new Date(1980,0,1,0,0,0);
  var year=Math.min(2107,Math.max(1980,d.getFullYear()));
  return{
   time:((d.getHours()&0x1F)<<11)|((d.getMinutes()&0x3F)<<5)|((Math.floor(d.getSeconds()/2))&0x1F),
   date:(((year-1980)&0x7F)<<9)|(((d.getMonth()+1)&0x0F)<<5)|(d.getDate()&0x1F)};
 }
 function utf8Bytes(str){
  if(typeof TextEncoder!=='undefined')return new TextEncoder().encode(str);
  var un=unescape(encodeURIComponent(str));var out=new Uint8Array(un.length);
  for(var i=0;i<un.length;i++)out[i]=un.charCodeAt(i);
  return out;
 }
 // entries: [{name, data:Uint8Array, date?:Date}] -> Uint8Array ZIP bytes.
 // Throws on >65535 entries or any size/offset >= 4 GiB (no ZIP64).
 function buildStoreZip(entries){
  entries=entries||[];
  if(entries.length>0xFFFF)throw new Error('ZIP条目过多：'+entries.length);
  var prepared=entries.map(function(e){
   var data=e.data instanceof Uint8Array?e.data:new Uint8Array(e.data||[]);
   if(data.length>=0xFFFFFFFF)throw new Error('ZIP条目过大：'+e.name);
   var nameBytes=utf8Bytes(String(e.name));
   if(nameBytes.length>0xFFFF)throw new Error('ZIP文件名过长：'+e.name);
   var dt=dosDateTime(e.date);
   return{name:String(e.name),nameBytes:nameBytes,data:data,crc:crc32(data),
    time:dt.time,date:dt.date,offset:0};
  });
  var localSize=prepared.reduce(function(n,e){return n+30+e.nameBytes.length+e.data.length;},0);
  var centralSize=prepared.reduce(function(n,e){return n+46+e.nameBytes.length;},0);
  var total=localSize+centralSize+22;
  if(total>=0xFFFFFFFF)throw new Error('ZIP总大小超过4GiB，不支持ZIP64');
  var out=new Uint8Array(total);var view=new DataView(out.buffer);var off=0;
  prepared.forEach(function(e){
   e.offset=off;
   view.setUint32(off,0x04034b50,true);      // local file header
   view.setUint16(off+4,20,true);            // version needed
   view.setUint16(off+6,0x0800,true);        // flags: UTF-8 names
   view.setUint16(off+8,0,true);             // method 0 = store
   view.setUint16(off+10,e.time,true);
   view.setUint16(off+12,e.date,true);
   view.setUint32(off+14,e.crc,true);
   view.setUint32(off+18,e.data.length,true); // compressed size
   view.setUint32(off+22,e.data.length,true); // uncompressed size
   view.setUint16(off+26,e.nameBytes.length,true);
   view.setUint16(off+28,0,true);             // extra length
   out.set(e.nameBytes,off+30);
   out.set(e.data,off+30+e.nameBytes.length);
   off+=30+e.nameBytes.length+e.data.length;
  });
  var centralOffset=off;
  prepared.forEach(function(e){
   view.setUint32(off,0x02014b50,true);      // central directory header
   view.setUint16(off+4,20,true);            // version made by
   view.setUint16(off+6,20,true);            // version needed
   view.setUint16(off+8,0x0800,true);        // flags: UTF-8 names
   view.setUint16(off+10,0,true);            // method 0 = store
   view.setUint16(off+12,e.time,true);
   view.setUint16(off+14,e.date,true);
   view.setUint32(off+16,e.crc,true);
   view.setUint32(off+20,e.data.length,true);
   view.setUint32(off+24,e.data.length,true);
   view.setUint16(off+28,e.nameBytes.length,true);
   view.setUint16(off+30,0,true);            // extra length
   view.setUint16(off+32,0,true);            // comment length
   view.setUint16(off+34,0,true);            // disk number start
   view.setUint16(off+36,0,true);            // internal attributes
   view.setUint32(off+38,0,true);            // external attributes
   view.setUint32(off+42,e.offset,true);     // local header offset
   out.set(e.nameBytes,off+46);
   off+=46+e.nameBytes.length;
  });
  view.setUint32(off,0x06054b50,true);       // end of central directory
  view.setUint16(off+4,0,true);              // disk number
  view.setUint16(off+6,0,true);              // central directory disk
  view.setUint16(off+8,prepared.length,true);
  view.setUint16(off+10,prepared.length,true);
  view.setUint32(off+12,centralSize,true);
  view.setUint32(off+16,centralOffset,true);
  view.setUint16(off+20,0,true);             // comment length
  return out;
 }
 // Production batch-export coordination: validate each record with
 // exportCheck, read its WAV bytes via injected readBytes(rec), and pack
 // all valid recordings into ONE ZIP. Invalid/unreadable records are
 // reported in failures and excluded; they never abort the whole batch
 // and are never silently dropped. Duplicate filenames are suffixed.
 async function buildBatchZip(recs,readBytes){
  var entries=[];var failures=[];var usedNames={};
  for(var i=0;i<(recs||[]).length;i++){
   var rec=recs[i];var chk=exportCheck(rec);
   if(!chk.ok){failures.push({id:rec&&rec.id||'(无ID)',reason:chk.reason});continue;}
   var data;
   try{data=await readBytes(rec);}
   catch(e){failures.push({id:chk.id,reason:'读取失败：'+(e&&e.name||e)});continue;}
   data=data instanceof Uint8Array?data:new Uint8Array(data||[]);
   if(data.length!==chk.size){
    failures.push({id:chk.id,reason:'字节数不一致：Blob '+chk.size+'B，读出 '+data.length+'B'});continue;
   }
   var name=chk.filename.replace(/[\\\/:*?"<>|]/g,'_');
   if(usedNames[name]){
    var base=name.replace(/\.wav$/i,'');var n=2;
    while(usedNames[base+'-'+n+'.wav'])n++;
    name=base+'-'+n+'.wav';
   }
   usedNames[name]=true;
   entries.push({id:chk.id,name:name,data:data,size:data.length,
    date:rec.createdAt?new Date(rec.createdAt):undefined});
  }
  if(!entries.length)return{ok:false,entries:[],failures:failures,zip:null,zipSize:0};
  var manifest={format:'novsky-backup',version:1,records:entries.map(function(en){var r=(recs||[]).find(function(x){return x.id===en.id;})||{};return{id:en.id,file:en.name,text:r.text||'',textId:r.textId||'',pinyin:r.pinyin||'',createdAt:r.createdAt||'',durationSec:r.durationSec||0,sizeBytes:en.size,qualityResult:r.qualityResult||null};})};
  var mdata=new TextEncoder().encode(JSON.stringify(manifest));
  entries.push({id:'manifest',name:'manifest.json',data:mdata,size:mdata.length});
  var zip=buildStoreZip(entries);
  entries.forEach(function(e){e.crc=crc32(e.data);delete e.data;delete e.date;});
  return{ok:true,entries:entries,failures:failures,zip:zip,zipSize:zip.length};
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
  canStart,startBlockReason,isValidSampleRate,retryPendingRaw,initFailureMessage,cleanupWarning,tryBeginStart,endStart,mergeChunks,initRecording,attemptStopFromChunks,createGuard,recoveryIdFor,recoveredIdFor,buildRecord,attemptStopSave,coordinateCheckpointWrite,coordinateStopSave,coordinateRetrySave,coordinateRecover,crc32,buildStoreZip,buildBatchZip,CHECKPOINT_ID:'checkpoint-current'};
});
