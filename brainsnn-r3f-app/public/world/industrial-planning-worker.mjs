import {createBundle,reopenBundle} from './industrial-planning-review.mjs';
self.onmessage=({data})=>{try{const bundle=data.bundle?reopenBundle(data.bundle):createBundle(data.plant,data.options);self.postMessage({ok:true,bundle});}catch(e){self.postMessage({ok:false,error:String(e.message||e)});}};
