import {proposeReroute} from './trade-coordination.mjs';
self.onmessage=event=>{
  try{self.postMessage({id:event.data.id,proposal:proposeReroute(event.data.model,event.data.routeId)});}
  catch(error){self.postMessage({id:event.data.id,error:error.message});}
};
