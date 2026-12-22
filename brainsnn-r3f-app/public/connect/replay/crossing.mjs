import {drawMotion} from './human-motion.mjs';

// The shipped projection and render apply only to the exact authored sample.
// A local user file never selects a video, even if it says authoredExample.
export function crossingPlayer(get) {
  const film=get('film'), slider=get('frame'), watch=get('watch'), status=get('visibility');
  let clip, manifest, generation=0, raf=0;
  function show(index) {
    if (!clip) return;
    slider.value=String(index);
    drawMotion(get('body'),clip,index);
    const label='Frame '+(index+1)+' / '+clip.jointsM.length;
    const joints=manifest?.frames[index]?.joints;
    status.textContent=joints ? label+' · Rendered wrist markers · Left '+joints.LeftHand+' · Right '+joints.RightHand : label;
  }
  function pause() {
    film.pause();
    cancelAnimationFrame(raf);
    watch.textContent='Play at ¼ speed';
  }
  function clear() {
    generation++;
    pause();
    film.onended=film.onloadedmetadata=film.onerror=null;
    if (film.hasAttribute('src')) {film.removeAttribute('src');film.load();}
    film.hidden=watch.hidden=true;
    manifest=clip=null;
    status.textContent='';
  }
  function step() {
    if (!clip || film.paused) return;
    show(Math.min(clip.jointsM.length-1,Math.floor(film.currentTime*clip.rateHz)));
    raf=requestAnimationFrame(step);
  }
  slider.oninput=()=>{
    pause();
    show(slider.valueAsNumber);
    if (manifest) film.currentTime=slider.valueAsNumber/clip.rateHz;
  };
  watch.onclick=async()=>{
    if (!film.paused) return pause();
    const request=generation;
    if (slider.valueAsNumber===clip.jointsM.length-1) film.currentTime=0;
    film.playbackRate=.25;
    try {
      await film.play();
      if(request!==generation || film.paused) return;
      watch.textContent='Pause walk';step();
    } catch {
      if (request===generation) pause();
    }
  };
  async function load(data, example) {
    clear();
    clip=data;slider.max=String(data.jointsM.length-1);show(0);
    if (!example) return;
    const request=generation;
    function unavailable() {
      if(request!==generation) return;
      pause();manifest=null;
      film.hidden=watch.hidden=true;
      status.textContent='Video unavailable. Scrub the synthetic joint track below.';
    }
    try {
      const response=await fetch(new URL('./crossing-projection.json',import.meta.url));
      if (!response.ok) throw new Error();
      const scene=await response.json();
      if (request!==generation) return;
      if (scene.schema!=='brainsnn.human-projection.v1' || scene.rateHz!==data.rateHz ||
          scene.frames.length!==data.jointsM.length) throw new Error();
      film.onloadedmetadata=()=>{
        if (request!==generation) return;
        manifest=scene;
        film.hidden=watch.hidden=false;
        film.currentTime=slider.valueAsNumber/clip.rateHz;
        show(slider.valueAsNumber);
      };
      film.onended=()=>{pause();show(data.jointsM.length-1);};
      film.onerror=unavailable;
      film.src=new URL('./crossing.mp4',import.meta.url).href;
      film.preload='auto';
      film.load();
    } catch {unavailable();}
  }
  return {load,clear,pause};
}
