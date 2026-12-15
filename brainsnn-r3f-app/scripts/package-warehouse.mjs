// Produce the portable exercise and an optional Odoo module from the exact
// same picker source. No data or credentials are embedded in either bundle.
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
import {readFile,mkdir,copyFile,writeFile} from 'node:fs/promises';
import {sample} from '../public/world/warehouse-sample.mjs';
import './build-twin-renderer.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const output=resolve(process.argv[2]||resolve(root,'build/warehouse'));
const addon=resolve(output,'brainsnn_warehouse');
await mkdir(addon,{recursive:true});
for(const name of ['__init__.py','__manifest__.py','controller.py','snapshot.py','menu.xml']){
  await copyFile(resolve(root,'../integrations/odoo/brainsnn_warehouse',name),resolve(addon,name));
}

const read=name=>readFile(resolve(root,name),'utf8');
const css=await read('public/world/industrial-planning.css')+'\n'+await read('public/world/warehouse.css');
const license=await read('node_modules/three/LICENSE');
const bootstrap=`
import {mountWarehouse} from './warehouse-ui.mjs';
async function feed(){
  const response=await fetch('/brainsnn/warehouse/snapshot',{
    cache:'no-store',credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(12000)
  });
  if(!response.ok)throw Error('Snapshot unavailable.');
  const text=await response.text();
  if(text.length>2097152)throw Error('Snapshot exceeds 2 MiB.');
  return JSON.parse(text);
}
mountWarehouse(document.querySelector('#warehouse-panel'),{feed:CONNECTED?feed:null});`;

async function render(connected,target) {
  const {outputFiles}=await build({
    stdin:{contents:bootstrap,resolveDir:resolve(root,'public/world')},
    bundle:true,write:false,format:'iife',target:['es2022'],minify:true,
    define:{CONNECTED:String(connected)},legalComments:'inline',
    banner:{js:'/*! Three.js\n'+license.replaceAll('*/','* /')+'*/'}
  });
  const js=outputFiles[0].text.replace(/<\/script/gi,'<\\/script');
  const page='<!doctype html><html lang="en"><head><meta charset="utf-8">'+
    '<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#090e15">'+
    '<title>BrainSNN · Warehouse picking</title><style>'+css+'</style></head>'+
    '<body class="warehouse-active"><main><div id="warehouse-panel"></div></main><script>'+js+'</script></body></html>';
  await writeFile(target,page);
}
await render(false,resolve(output,'BrainSNN-Warehouse.html'));
await render(true,resolve(addon,'viewer.html'));
const {nodes,edges,start,finish,bins}=sample();
const template={database:'REPLACE_DATABASE',company_id:null,warehouse_id:null,site:'Replace with site name',
  revision:'replace-with-survey-revision',start,finish,nodes,edges,
  bins:bins.map(({id,zone,node,side,group,capacity})=>({id,zone,node,side,group,capacity,locationId:null}))};
await writeFile(resolve(output,'layout.example.json'),JSON.stringify(template,null,2)+'\n');
