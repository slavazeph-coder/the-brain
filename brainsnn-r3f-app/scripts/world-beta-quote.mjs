/** Operator-side quote calculation; no charge, invoice, rate discovery or automatic purchase. */
import {readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';

const MAX=Number.MAX_SAFE_INTEGER;
const positive=(value,name,{max=MAX}={})=>{
  if(!Number.isSafeInteger(value)||value<0||value>max)throw Error('Invalid '+name);
  return BigInt(value);
};
const ceil=(n,d)=>(n+d-1n)/d;
function exact(value,keys,label){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==keys.length||
      keys.some(key=>!Object.hasOwn(value,key)))throw Error('Invalid '+label+' fields.');
}
function integer(value){
  if(value>BigInt(MAX))throw Error('Quote exceeds safe integer range.');
  return Number(value);
}
const text=(s,name)=>{
  if(typeof s!=='string'||!s.trim()||s.length>128||/[\r\n]/.test(s))throw Error('Invalid '+name);
  return s.trim();
};

export function estimateQuote(rate,request){
  exact(rate,['schema','currency','rateCardId','minimumMinor','setupMinor','jobMinorByEngine','uploadGiBMinor','artifactGiBMinor','reviewHourMinor'],'rate card');
  exact(request,['schema','jobs','uploadBytes','artifactBytes','reviewMinutes'],'quote request');
  if(rate.schema!=='brainsnn.beta-rate-card.v1'||request.schema!=='brainsnn.beta-quote-request.v1'||!['CAD','USD','EUR','GBP'].includes(rate.currency))
    throw Error('Unsupported quote schema or currency.');
  const id=text(rate.rateCardId,'rate card ID');
  if(!Array.isArray(request.jobs)||request.jobs.length<1||request.jobs.length>32||
      !rate.jobMinorByEngine||typeof rate.jobMinorByEngine!=='object'||Array.isArray(rate.jobMinorByEngine))
    throw Error('Quote requires bounded, explicitly priced jobs.');
  const items=[];
  const add=(label,amount)=>items.push({label,amountMinor:integer(amount)});
  const used=new Set();
  for(const job of request.jobs){
    exact(job,['engine','count'],'job');
    const engine=text(job.engine,'engine');
    if(!/^[a-z][a-z0-9-]{0,63}$/.test(engine)||used.has(engine)||!Object.hasOwn(rate.jobMinorByEngine,engine))
      throw Error('Duplicate or unpriced engine: '+engine);
    used.add(engine);
    const count=positive(job.count,'job count',{max:10000});
    if(!count)throw Error('Job count must be positive.');
    const unit=positive(rate.jobMinorByEngine[engine],'engine unit price');
    add(engine+' × '+job.count,count*unit);
  }
  const gib=1024n**3n;
  const upload=positive(request.uploadBytes,'upload bytes');
  const artifact=positive(request.artifactBytes,'artifact bytes');
  const review=positive(request.reviewMinutes,'review minutes',{max:600000});
  add('Source uploads',ceil(upload*positive(rate.uploadGiBMinor,'upload tariff'),gib));
  add('Artifact downloads',ceil(artifact*positive(rate.artifactGiBMinor,'artifact tariff'),gib));
  add('Operator review',ceil(review*positive(rate.reviewHourMinor,'review tariff'),60n));
  add('Setup',positive(rate.setupMinor,'setup fee'));
  let subtotal=items.reduce((sum,line)=>sum+BigInt(line.amountMinor),0n);
  const min=positive(rate.minimumMinor,'minimum');
  if(subtotal<min){add('Minimum adjustment',min-subtotal);subtotal=min;}
  return {schema:'brainsnn.beta-quote.v1',rateCardId:id,currency:rate.currency,items,
    subtotalMinor:integer(subtotal),taxIncluded:false,status:'estimate-requires-approval',
    paymentAuthorized:false,computeCostVerified:false,assumptions:{jobs:request.jobs,uploadBytes:request.uploadBytes,
      artifactBytes:request.artifactBytes,reviewMinutes:request.reviewMinutes},
    limitations:'Operator-supplied rates and estimated usage. Actual metered work, failed jobs, support terms and applicable tax require agreement before invoicing.'};
}
async function main(){
  const {values}=parseArgs({options:{rates:{type:'string'},request:{type:'string'},out:{type:'string'}}});
  if(!values.rates||!values.request||!values.out)throw Error('Supply --rates approved-rate-card.json --request usage-estimate.json --out new-quote.json.');
  const [r,q]=await Promise.all([readFile(values.rates,'utf8'),readFile(values.request,'utf8')]);
  if(r.length>65536||q.length>65536)throw Error('Quote inputs exceed budget.');
  const result=estimateQuote(JSON.parse(r),JSON.parse(q));
  await writeFile(values.out,JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});
  console.log(JSON.stringify(result,null,2));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)
  main().catch(e=>{console.error(e.message);process.exitCode=1;});
