import {evaluateLoop,rebuild} from './live-pose-graph.mjs';
let review=null;
self.onmessage=event=>{try{const m=event.data;if(m?.kind==='review'){review=evaluateLoop(m.sequence,m.history,m.voxel);self.postMessage({kind:'review',loops:review.loops});}else if(m?.kind==='rebuild'&&review){self.postMessage({kind:'corrected',result:rebuild(review,m.selected)});}else throw Error('Review a completed scan replay first.');}catch(e){self.postMessage({error:e.message||String(e)});}};
