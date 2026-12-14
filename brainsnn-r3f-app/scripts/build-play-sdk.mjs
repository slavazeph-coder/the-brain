// The downloadable offline kit must simulate with the exact same planner as the site.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { zipSync } from 'fflate'

const root=fileURLToPath(new URL('../',import.meta.url))
const files={}
const runner=join(root,'world-play/runner')
const play=join(root,'public/world/play')
function include(directory, prefix=''){
  for(const entry of readdirSync(directory,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
    const name=prefix+entry.name, path=join(directory,entry.name)
    if(entry.isDirectory() && entry.name==='node-sdk')include(path,name+'/')
    // Exclude operators' local databases, credentials and trial records.
    if(entry.isFile() && (/^([a-z][a-z_]*\.py|README\.md|API\.md|openapi\.json|delivery\.json|sample\.json)$/.test(name) ||
        /^node-sdk\/(example\.mjs|index\.d\.mts|index\.mjs|package\.json|README\.md|smoke\.mjs|test\.mjs)$/.test(name) || name==='scenarios.mjs'))
      files[name]=readFileSync(path)
  }
}
include(runner)
for(const name of ['arena/site-core.js','world/core.mjs','world/autonomy.mjs','world/residual-policy.mjs',
  ...['lab','preflight','field','model','sim','signal'].map(x=>'world/play/'+x+'.mjs')]){
  files['simulation/'+name]=readFileSync(join(root,'public',name))
}
writeFileSync(join(play,'openapi.json'),files['openapi.json'])
writeFileSync(join(play,'BrainSNN-Robot-SDK.zip'),zipSync(files,{level:9,mtime:new Date(2020,0,1)}))
