import { evaluatePhoneSpan, readPhoneSpan } from './phone-span.mjs';

// This view owns a copy of floor coordinates only. A capture never enters the
// solver, independent checks, project data or exported geometry.
export function bindPhoneRoomSpan($,selectOptions){
  const from=$('span-from'),to=$('span-to'),file=$('span-file'),clear=$('span-clear'),status=$('span-result');
  let points=new Map(),model,reading,revision=0;
  function render(){
    status.classList.remove('bad');
    if(!points.size){status.textContent='Solve the room first.';return;}
    if(!reading){status.textContent='Open a two-pass phone capture to compare with the '+model+'.';return;}
    const {distanceM,spreadM}=reading;
    const summary='Phone ≈ '+distanceM.toFixed(3)+' m · The two readings differ by '+(100*spreadM).toFixed(1)+' cm. ';
    const a=points.get(from.value),b=points.get(to.value);
    if(!a||!b||a===b){status.textContent=summary+'Choose two different floor labels.';return;}
    const length=Math.hypot(a.x-b.x,a.z-b.z);
    const difference=(distanceM-length)*100;
    const delta=Math.abs(difference)<.05?'Difference under 0.05 cm.':
      'Phone is '+Math.abs(difference).toFixed(1)+' cm '+(difference<0?'shorter':'longer')+'.';
    status.textContent=summary+from.value+' → '+to.value+' in the '+model+' ≈ '+length.toFixed(3)+' m. '+delta;
  }
  function reset(){
    revision++;reading=null;file.value='';from.value=to.value='';
    from.disabled=to.disabled=clear.disabled=true;
    render();
  }
  from.onchange=to.onchange=render;
  clear.onclick=reset;
  file.onchange=async()=>{
    const selected=file.files[0];
    if(!selected||!points.size)return;
    reset();
    const ticket=revision;
    clear.disabled=false;
    status.textContent='Reading phone capture…';
    try{
      const raw=await readPhoneSpan(selected);
      if(ticket!==revision)return;
      // A vertical or sloped 3D span cannot be compared to a floor plan.
      if(raw.passes.some(({a,b})=>Math.abs(a.point[1]-b.point[1])>.025))
        throw Error('The endpoints differ in height. Rescan two marks on the same level floor.');
      reading=evaluatePhoneSpan(raw);
      from.disabled=to.disabled=false;
      render();
    }catch(error){
      if(ticket!==revision)return;
      status.classList.add('bad');
      status.textContent=error.message;
    }
  };
  return report=>{
    points=new Map(report?.landmarks.map(({id,x,z})=>[id,{x,z}]));
    model=report?.source.kind==='authored'?'authored example':'room model';
    const options=[['','Select…'],...Array.from(points.keys(),id=>[id,id])];
    for(const element of [from,to])selectOptions(element,options);
    file.disabled=!points.size;
    reset();
  };
}
