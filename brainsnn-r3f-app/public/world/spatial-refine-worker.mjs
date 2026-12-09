import {createReview} from './spatial-refine-evidence.mjs';
self.onmessage=e=>{const {graph,passes}=e.data;try{self.postMessage({ok:true,bundle:createReview(graph,{maxPasses:passes})});}catch(error){self.postMessage({ok:false,error:String(error.message||error)});}};
