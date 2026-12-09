import {synchronize} from './multiview-sync.mjs';
self.onmessage=async({data})=>{try{self.postMessage({result:await synchronize(data.raw)});}catch(error){self.postMessage({error:error.message});}};
