import {seek} from './motion.mjs';
import {importSemantic,tenth} from './labels.mjs';
import {recognitionAccess,recognizePallet} from './workspace.mjs';

function checkAccess(snapshot,signal){
  const active=recognitionAccess();
  if(signal.aborted || !active.connected || active.epoch!==snapshot.epoch || active.managed!==snapshot.managed)
    throw new Error('Workspace changed. Preview the clip again before sending.');
}

// Extract just the displayed video pixels. No audio, subtitles, file metadata,
// filename, site measurements or canvas overlays enter the request.
async function sample(player,file,durationSec,snapshot,signal,report){
  const guard=()=>checkAccess(snapshot,signal);
  guard();
  if(durationSec<4 || durationSec>300 || !file.size || file.size>250*1024**2)
    throw new Error('Select one complete move lasting 4–300 seconds, up to 250 MiB.');
  // Leave the review player at its original position. A WebKit player
  // scrolled out of view can return transparent frames after auto-labeling.
  const video=document.createElement('video');
  video.className='pm-decoder';video.muted=true;video.playsInline=true;
  video.setAttribute('aria-hidden','true');video.preload='auto';
  const frames=[];
  const canvas=document.createElement('canvas');
  const factor=Math.min(1,512/Math.max(player.videoWidth,player.videoHeight));
  canvas.width=2*Math.floor(player.videoWidth*factor/2);
  canvas.height=2*Math.floor(player.videoHeight*factor/2);
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  if(!ctx || Math.min(canvas.width,canvas.height)<2)throw new Error('Unable to preview frames from this video.');
  const count=Math.min(60,Math.floor(durationSec*4));
  let bytes=0;
  try{
    document.body.append(video);
    video.src=player.src;
    for(let i=0;i<count;i++){
      const timeSec=tenth(i*durationSec/count);
      // iOS can finish seeking before the compositor paints a frame. Use
      // transparency to distinguish a missing image from a dark warehouse.
      let painted=false;
      for(let attempt=0;attempt<3 && !painted;attempt++){
        if(attempt)await seek(video,timeSec<.15?timeSec+.1:timeSec-.1,signal);
        await seek(video,timeSec,signal);
        await new Promise(resolve=>{
          const timer=setTimeout(resolve,75);
          requestAnimationFrame(()=>{clearTimeout(timer);resolve();});
        });
        guard();
        ctx.clearRect(0,0,canvas.width,canvas.height);
        ctx.drawImage(video,0,0,canvas.width,canvas.height);
        painted=ctx.getImageData(canvas.width/2,canvas.height/2,1,1).data[3]>0;
      }
      if(!painted)throw Error('Missing decoded frame. Reopen the clip or export it as H.264.');
      // A 50 KiB ceiling leaves room for 60 frames in a 3 MiB request.
      let jpeg;
      for(const quality of [.78,.58,.4,.25]){
        const url=canvas.toDataURL('image/jpeg',quality);
        if(!url.startsWith('data:image/jpeg;base64,'))break;
        const encoded=url.split(',')[1];
        if(encoded.length*3/4<=50*1024){jpeg=encoded;break;}
      }
      if(!jpeg)throw new Error('This clip could not be reduced. Try a smaller video.');
      bytes+=atob(jpeg).length;
      frames.push({timeSec,jpeg});
      report(i+1,count);
    }
    if(new Set(frames.map(f=>f.jpeg)).size<4)throw Error('No clear motion in the preview. Check the video before sending.');
    const digest=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
    guard();
    const sha256=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
    return {bytes,frames,durationSec,sha256};
  }finally{
    canvas.width=canvas.height=0;
    video.removeAttribute('src');video.load();video.remove();
  }
}

export function mountRecognition(editor,run){
  const box=document.createElement('details');
  box.className='pm-models';
  box.innerHTML=`
    <summary>SAM 3.1 + Qwen 4 · optional recognition</summary>
    <small data-access></small>
    <label data-compute>Run recognition on
      <select aria-label="Recognition processor"><option value="gpu">Site RTX 4090</option><option value="paid">VLM Run · paid</option></select>
    </label>
    <button type="button" data-preview disabled>Preview frames locally</button>
    <div data-samples></div>`;
  editor.before(box);
  const processor=box.querySelector('select');
  processor.onchange=()=>reset();
  const access=box.querySelector('[data-access]');
  const preview=box.querySelector('[data-preview]');
  const samples=box.querySelector('[data-samples]');
  let pending=null;
  function reset(){
    const secret=samples.querySelector('[data-key]');
    if(secret)secret.value='';
    pending=null;
    samples.replaceChildren();
    preview.hidden=false;
  }
  function refresh(warning){
    reset();
    const {connected,checkGpu}=recognitionAccess();
    processor.value=checkGpu?'gpu':'paid';
    box.querySelector('[data-compute]').hidden=!connected;
    access.textContent=warning || (!connected?
      'Connect your XIO workspace before opening the clip to use these models. Local labeling is still available.':
      'SAM tracks the pallet. Qwen proposes action times. Check the sampled images before deciding whether to send them.');
    preview.disabled=!!warning || !connected;
  }
  function display(batch,snapshot){
    const gpu=Boolean(snapshot.connection);
    pending={batch,snapshot};
    preview.hidden=true;
    samples.innerHTML=`
      <img alt="Selected sample from your clip">
      <div class="spread"><span data-count></span><button type="button" data-discard>Discard preview</button></div>
      <input type="range" min="0" value="0" step="1" aria-label="Inspect sampled frames">
      <small data-volume></small>
      <small>Check every frame for faces, displays and private information. If needed, obscure them in an editor and reopen the clip.</small>
      <label data-key-label>VLM Run API key · this request only
        <input data-key type="password" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="512">
      </label>
      <small data-billing></small>
      <label class="pm-opt-in"><input type="checkbox" data-permit>
        I authorize this one paid request. XIO will receive the sampled frames, times and clip fingerprint and forward the images and timing to VLM Run.</label>
      <button type="button" data-send disabled>Send to SAM + Qwen</button>`;
    const find=s=>samples.querySelector(s);
    const slider=find('input[type=range]');
    slider.max=batch.frames.length-1;
    slider.oninput=()=>{
      const i=slider.valueAsNumber;
      const frame=batch.frames[i];
      find('img').src='data:image/jpeg;base64,'+frame.jpeg;
      find('[data-count]').textContent=(i+1)+' / '+batch.frames.length+' · '+frame.timeSec.toFixed(1)+' s';
    };
    slider.oninput();
    find('[data-volume]').textContent=batch.frames.length+' JPEGs · '+Math.ceil(batch.bytes/1024)+' KiB of images · no audio';
    const secret=find('[data-key]'), permit=find('[data-permit]'),send=find('[data-send]');
    find('[data-discard]').onclick=reset;
    find('[data-key-label]').hidden=gpu||snapshot.managed;
    find('[data-billing]').textContent=(snapshot.managed?
      'The workspace pays for up to two model calls.':
      'XIO forwards your key to VLM Run for up to two billable model calls.')+
      ' Canceling after sending may still incur charges.';
    if(gpu){
      find('[data-billing]').textContent='The paired computer receives only reduced frames and sample times. No paid provider is called. A run can take several minutes.';
      permit.parentElement.lastChild.textContent=' I authorize XIO Connect to relay these samples to the paired 4090 and use the clip fingerprint to match this result.';
      send.textContent='Run SAM + Qwen on 4090';
    }
    const validate=()=>{send.disabled=!permit.checked || (!gpu && !snapshot.managed && !/^[!-~]{8,512}$/.test(secret.value));};
    secret.oninput=()=>{permit.checked=false;validate();};
    permit.onchange=validate;
    send.onclick=()=>{if(!send.disabled)run('send');};
  }
  preview.onclick=()=>run('preview');
  box.ontoggle=()=>{if(!box.open)reset();};
  async function process(mode,video,file,durationSec,signal,report){
    if(preview.disabled || !box.open)throw new Error('Open recognition and check your workspace connection.');
    if(mode==='preview'){
      const snapshot=recognitionAccess();
      if(processor.value==='gpu')snapshot.connection=await snapshot.checkGpu(signal);
      const batch=await sample(video,file,durationSec,snapshot,signal,report);
      checkAccess(snapshot,signal);
      if(box.open)display(batch,snapshot);
      return;
    }
    if(!pending || !samples.querySelector('[data-permit]').checked)throw new Error('Review the sampled frames and confirm this request first.');
    const {batch,snapshot}=pending;
    const key=snapshot.connection||snapshot.managed?'':samples.querySelector('[data-key]').value;
    reset();
    checkAccess(snapshot,signal);
    if(!snapshot.connection && !snapshot.managed && !/^[!-~]{8,512}$/.test(key))throw new Error('Enter your VLM Run API key.');
    const {frames,sha256}=batch;
    const reply=await recognizePallet({consent:true,durationSec,frames,sha256},key,signal,snapshot.connection);
    checkAccess(snapshot,signal);
    const result=await importSemantic(reply,file,durationSec);
    checkAccess(snapshot,signal);
    box.open=false;
    return {...result,processor:snapshot.connection?'4090':'VLM Run'};
  }
  return {refresh,reset,process,busy:active=>{box.inert=active;},clear:()=>{reset();box.open=false;}};
}
