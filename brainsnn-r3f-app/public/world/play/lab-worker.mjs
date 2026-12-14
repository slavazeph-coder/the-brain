import {trials,simulate} from './lab.mjs'
self.onmessage=({data})=>{
 for(const trial of trials){
   try{self.postMessage(simulate(data,trial))}
   catch(e){self.postMessage({name:trial.name,result:'refused',error:e.message})}
 }
 self.close()
}
