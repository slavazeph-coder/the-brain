import {clipKey,checkActions,names,tenth,importSemantic} from './labels.mjs';
import {mountRecognition} from './recognition.mjs';
import {recognitionAccess} from './workspace.mjs';
import {labelVideo} from './motion.mjs';
import {learn,adjust,readApprovals,cohort} from './learning.mjs';

// This editor lives only for the life of the capture dialog.
export function mountLabeler({root,screen,note,fields,values,update,review,suggest,group}){
  const bar=document.createElement('div');
  bar.className='auto-tools';
  bar.innerHTML='<button data-label type="button">Auto-label move</button>'+
    '<button data-import-labels type="button">Open SAM + Qwen labels</button>'+
    '<input type="file" data-json accept=".json,application/json" hidden>';
  // Keep both original camera pickers in the same order.
  const json=bar.querySelector('input');
  const start=bar.querySelector('[data-label]'), open=bar.querySelector('[data-import-labels]');
  const editor=document.createElement('div');
  editor.className='label-editor';
  const warning=document.createElement('p');
  warning.dataset.sourceWarning='';
  warning.setAttribute('role','status');
  warning.hidden=true;
  group.before(warning,bar,editor);
  const recognition=mountRecognition(editor,mode=>analyze(null,mode));
  const overlay=document.createElement('canvas');
  overlay.className='track-overlay';
  overlay.setAttribute('aria-hidden','true');
  let clip,video,task,auto,draft,raw,key,tracks=[],method,hashing,calibrated=false;
  function busy(active) {start.disabled=open.disabled=active;recognition.busy(active);}
  function lock(active) {
    group.disabled=suggest.disabled=open.disabled=active;
    editor.inert=active;
    recognition.busy(active);
    start.textContent=active?'Cancel labeling':'Auto-label move';
    if(video) video.controls=!active;
  }
  function stop() {
    clearTimeout(auto);
    if(task) {
      task.abort(); task=null;
      lock(false);
    }
  }
  function erase(){
    draft=raw=method=null; tracks=[];calibrated=false;
    editor.replaceChildren();
    overlay.remove();
    review.parentElement.lastChild.textContent=' I checked all three times, the measured route and the load.';
  }
  function clear(){
    window.removeEventListener('pallet-workspace',workspaceChanged);
    hashing?.abort();
    recognition.clear();
    stop();erase();busy(false);
    video?.removeEventListener('timeupdate',paint);
    video?.removeEventListener('play',stopAuto);
    video=clip=key=null;
    warning.hidden=true;
    review.disabled=false;
    json.value='';
    resize.disconnect();
  }
  const resize=new ResizeObserver(paint);
  function paint(){
    if(!draft || !video) return;
    const t=video.currentTime;
    const index=draft.findIndex(a=>a.startSec<=t && a.endSec>t);
    for(const item of editor.querySelectorAll('[data-phase]')){
      item.classList.toggle('current',Number(item.dataset.phase)===index);
    }
    const w=overlay.width=video.clientWidth, h=overlay.height=video.clientHeight;
    const ctx=overlay.getContext('2d');
    if(!ctx || !w || !h || index<0) return;
    const scale=Math.min(w/video.videoWidth,h/video.videoHeight);
    const width=scale*video.videoWidth, height=scale*video.videoHeight;
    const box=tracks.reduce((nearest,b)=>!nearest || Math.abs(b.timeSec-t)<Math.abs(nearest.timeSec-t)?b:nearest,null);
    if(box && Math.abs(box.timeSec-t)<=Math.min(2,Math.max(.35,video.duration/100))) {
      ctx.lineWidth=2;ctx.strokeStyle='#6dffce';
      ctx.strokeRect((w-width)/2+box.x*width,(h-height)/2+box.y*height,box.w*width,box.h*height);
    }
    const label=names[draft[index].label];
    ctx.font='bold 13px sans-serif';ctx.fillStyle='#092832e0';ctx.fillRect(7,7,ctx.measureText(label).width+18,24);
    ctx.fillStyle='#fff';ctx.fillText(label,16,24);
  }
  function setTime(i,t){
    const a=draft[i], b=draft[i+1];
    a.endSec=b.startSec=t;
    if(a.label==='drop') fields.dropSec.value=Number.isFinite(t)?t:'';
    update();
  }
  function render(){
    editor.replaceChildren();
    if(!draft)return;
    const heading=document.createElement('div');
    heading.className='spread';
    heading.innerHTML='<strong>Review action times</strong><button type="button">Use manual marks</button>';
    heading.querySelector('button').onclick=()=>{erase();note.textContent='Check all three marks manually.';update();};
    editor.append(heading);
    const hint=document.createElement('small');
    hint.textContent='Tap an action to seek. Edit its end in seconds. Scores describe the original suggestion only.';
    editor.append(hint);
    draft.forEach((a,i)=>{
      const row=document.createElement('div');
      row.className='action-entry';row.dataset.phase=i;
      const go=document.createElement('button');
      go.type='button';go.textContent=names[a.label];
      go.onclick=()=>{if(Number.isFinite(a.startSec)){video.pause();video.currentTime=Math.max(0,Math.min(video.duration,a.startSec));}};
      const score=document.createElement('small');
      score.textContent=Math.round(a.confidence*100)+'%';
      const end=document.createElement('input');
      end.type='number';end.min=fields.startSec.value;end.max=fields.endSec.value;end.step='.1';
      end.value=Number.isFinite(a.endSec)?a.endSec:'';end.inputMode='decimal';
      end.setAttribute('aria-label',names[a.label]+' end (seconds), step '+(i+1));
      end.disabled=i===draft.length-1;
      end.oninput=()=>setTime(i,end.valueAsNumber);
      row.append(go,score,end);
      const action=document.createElement('button');
      action.type='button';action.className='wait-edit';
      if(a.label==='wait'){
        action.textContent='Remove wait';
        action.onclick=()=>{
          const beforeDrop=draft[i+1].label==='drop';
          draft[i-1].endSec=beforeDrop?a.endSec:draft[i+1].endSec;
          draft.splice(i,beforeDrop?1:2);
          render();update();
        };
      }else if((a.label==='loaded'||a.label==='return') && a.endSec-a.startSec>=.6 && draft.length<=30){
        action.textContent='Add wait';
        action.onclick=()=>{
          const delta=(a.endSec-a.startSec)/3, first=tenth(a.startSec+delta), last=tenth(a.endSec-delta);
          draft.splice(i,1,{...a,endSec:first},{label:'wait',startSec:first,endSec:last,confidence:0},{...a,startSec:last});
          render();update();
        };
      }else {
        if(i<draft.length-1) {
          action.textContent='Set here';
          action.onclick=()=>{video.pause();setTime(i,tenth(video.currentTime));end.value=a.endSec;};
        } else action.hidden=true;
      }
      row.append(action);
      if(a.label==='drop' && draft[i-1].label==='loaded' && a.endSec-a.startSec>=.6 && draft.length<32){
        const split=document.createElement('button');
        split.type='button';split.className='wait-edit split-wait';
        split.textContent='Split off wait before set-down';
        split.onclick=()=>{
          const endSec=tenth(a.startSec+(a.endSec-a.startSec)/3);
          draft.splice(i,0,{label:'wait',startSec:a.startSec,endSec,confidence:0});
          a.startSec=endSec;
          render();update();
        };
        row.append(split);
      }
      editor.append(row);
    });
    paint();
  }
  function restore(){
    draft=raw.map(a=>({...a}));
    calibrated=false;
    fields.dropSec.value=draft.find(a=>a.label==='drop').endSec;
    render();
  }
  let epoch;
  function workspaceChanged(){
    const next=recognitionAccess().epoch;
    if(next===epoch)return;
    epoch=next;
    stop();
    recognition.refresh(warning.hidden?'':warning.textContent);
    if(calibrated && draft)restore();
    note.textContent='Workspace changed. Check labels and request a new preview before sending any frames.';
    update();
  }
  function change(field) {
    stop();
    if(field==='startSec'||field==='endSec')recognition.reset();
    if(!draft)return;
    if(calibrated && (field==='distanceM'||field==='loadKg')){
      restore();
      return;
    }
    if(field==='dropSec') {
      const i=draft.findIndex(a=>a.label==='drop');
      setTime(i,fields.dropSec.valueAsNumber);
      editor.querySelectorAll('input')[i].value=fields.dropSec.value;
    } else if(field==='startSec'||field==='endSec') erase();
  }
  function reviewed(){
    if(!warning.hidden)throw new Error(warning.textContent);
    if(task)throw new Error('Wait for labeling or cancel it.');
    if(!draft)return null;
    const {startSec,endSec,dropSec}=values();
    return {method,actions:checkActions(draft,startSec,endSec,dropSec)};
  }
  function stopAuto(){clearTimeout(auto);}
  async function analyze(external,mode='local'){
    stopAuto();
    if(!video)return;
    if(task){stop();note.textContent='Labeling cancelled.';update();return;}
    const job=task=new AbortController();
    if(mode!=='send')recognition.reset();
    const {startSec,endSec,durationSec}=values();
    video.pause();lock(true);review.checked=false;
    note.textContent=external?'Matching labels to this clip…':'Grace is checking movement on this device…';
    try{
      let result;
      if(mode!=='local'){
        if(startSec!==0||endSec!==durationSec)throw new Error('Use the complete clip for model recognition.');
        const identity=await key;
        if(task!==job)return;
        if(!warning.hidden || !identity || identity==='synthetic')throw new Error('Use a verified source clip for recognition.');
        note.textContent=mode==='preview'?'Preparing a local preview…':'Grace is requesting SAM + Qwen labels. Keep this tab open. Cancelling may leave an active run on the selected processor.';
        result=await recognition.process(mode,video,clip,durationSec,job.signal,
          (n,total)=>{if(task===job)note.textContent='Preparing local frame '+n+' of '+total+'.';});
        if(task!==job)return;
        if(mode==='preview'){
          note.textContent='Preview ready. No frames sent. Check each image before continuing.';
          return;
        }
      } else if(external) {
        if(!external.size||external.size>65536)throw new Error('Choose a label JSON file up to 64 KB.');
        if(startSec!==0||endSec!==durationSec)throw new Error('Use the full clip when opening SAM + Qwen labels.');
        const file=clip;
        result=await importSemantic(JSON.parse(await external.text()),file,durationSec);
      } else result=await labelVideo(video,{startSec,endSec,signal:job.signal,
        onProgress:(n,total)=>{if(task===job)note.textContent='Grace is checking frame '+n+' of '+total+' on this device.';}});
      if(task!==job)return;
      const original=checkActions(result.actions,startSec,endSec);
      const [runs,identity]=await Promise.all([readApprovals().catch(()=>[]),key]);
      if(task!==job)return;
      const model=learn(identity && identity!=='synthetic'?cohort(runs,values(),identity):[],result.method);
      const adjusted=adjust(original,model);
      raw=original;draft=adjusted;method=result.method;tracks=result.tracks;
     
      fields.dropSec.value=draft.find(a=>a.label==='drop').endSec;
      screen.append(overlay);resize.observe(video);
      review.parentElement.lastChild.textContent=' I checked the action labels, times, measured route and load against this video.';
      render();
      calibrated=model.bias.some(n=>n!==0);
      note.textContent=(mode==='send'?'SAM 3.1 + Qwen 4 proposals ready. '+result.processor+'.':external?'Matched file · unverified SAM + Qwen proposals.':'Motion estimates only. The box follows movement and cannot confirm a lift.')+
        (calibrated?' Applied timing corrections from '+model.count+' similar approved runs.':'')+' Check every phase.';
    } catch(e) {
      if(task!==job)return;
      if(mode!=='local')recognition.reset();
      note.textContent=(e instanceof SyntaxError?'Invalid label JSON.':e.message)+(draft?' Previous labels kept.':'');
    } finally {
      if(task===job){task=null;lock(false);update();}
    }
  }
  start.onclick=()=>analyze();
  open.onclick=()=>{stopAuto();json.click();};
  json.onchange=()=>{const f=json.files[0];json.value='';if(f)analyze(f);};
  function ready(current,file,duration){
    clip=file;video=current;
    epoch=recognitionAccess().epoch;
    window.addEventListener('pallet-workspace',workspaceChanged);
    hashing=new AbortController();
    // Gate manual marks as well as auto-labels before applying a baseline.
    // Checking the container trailer need not wait for hashing the whole clip.
    function source(message){
      if(video!==current)return;
      warning.hidden=!message;
      warning.textContent=message;
      review.disabled=Boolean(message);
      recognition.refresh(message);
      update();
    }
    source('Checking the video source…');
    key=clipKey(file,hashing.signal,synthetic=>source(synthetic?
      'Synthetic replay. Inspect labels here. Use a real-time recording for savings and learning.':'')).catch(()=>{
      if(video===current && !warning.hidden)source('Could not check this clip. Please open it again.');
      return null;
    });
    video.addEventListener('timeupdate',paint);
    video.addEventListener('play',stopAuto);
    if(duration>=3 && duration<=3600)auto=setTimeout(()=>analyze(),550);
  }
  function ticket(){
    // Let the identity check finish if the operator chose to use this move.
    // Dismissing or replacing an unaccepted clip still cancels in-flight reads.
    hashing=null;
    return {identity:key,suggested:raw,file:clip,tracks,method};
  }
  return {ready,clear,change,busy,reviewed,ticket};
}
