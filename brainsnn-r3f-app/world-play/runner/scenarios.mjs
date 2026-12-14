// Runs exactly the same five browser scenarios under Node, without device access.
import {createHash} from 'node:crypto'
import {readFile,stat} from 'node:fs/promises'
import {existsSync} from 'node:fs'
const root=new URL(existsSync(new URL('./simulation/world/play/lab.mjs',import.meta.url))?'./simulation/world/play/':'../../public/world/play/',import.meta.url)
const {simulate,trials}=await import(new URL('lab.mjs',root))
const file=process.argv[2]||new URL('./delivery.json',import.meta.url)
if((await stat(file)).size>32*1024**2)throw Error('Input exceeds 32 MiB')
let mission=JSON.parse(await readFile(file,'utf8'))
if(mission.schema==='brainsnn.route-project.v1'){
 const r=mission.replay
 if(!r||mission.motionAuthorized!==false||r.projectId!==mission.id||r.revision!==mission.versions?.at(-1)?.n||
   typeof r.mission_json!=='string'||createHash('sha256').update(r.mission_json).digest('hex')!==r.sha256)
   throw Error('Missing or inconsistent project replay. Resolve the route and export again.')
 mission=JSON.parse(r.mission_json)
 if(mission.source!=='game'||mission.motionAuthorized!==false)throw Error('Use a simulation-only project.')
}
const runs=trials.map(trial=>{
 try{return simulate(mission,trial)}
 catch(e){return {name:trial.name,result:'refused',error:e.message}}
})
console.log(JSON.stringify({schema:'brainsnn.scenarios.v1',simulated:true,mission,runs},null,2))
if(runs.some(x=>x.result==='refused'))process.exitCode=2
