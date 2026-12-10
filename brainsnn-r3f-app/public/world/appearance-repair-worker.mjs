import {MAX_APPEARANCE_SOURCE_BYTES,createAppearanceRepairContext,repairAppearance,exportAppearanceRepair} from './appearance-repair.mjs';
import {zipParts} from '../walk/walk-zip.mjs';

let context=null,result=null,sourceBytes=null,sourceName=null,generation=0;

function info(value){
  const input=value.input;
  return {source:input.source,provenance:input.provenance,width:input.target.width,height:input.target.height,
    targetId:input.target.id,views:input.views.map(view=>({id:view.id,width:view.width,height:view.height})),
    settings:input.settings,inputSha256:value.inputSha256,rasterSha256:value.rasterSha256,
    cameraSha256:value.cameraSha256,replayVerified:value.replayVerified};
}

self.onmessage=async({data})=>{
  const {id,operation}=data,token=++generation;
  try{
    if(operation==='open'){
      context=result=sourceBytes=sourceName=null;
      if(!(data.sourceBytes instanceof ArrayBuffer)||!data.sourceBytes.byteLength||data.sourceBytes.byteLength>MAX_APPEARANCE_SOURCE_BYTES)throw Error('Choose an original source asset up to 64 MiB.');
      const ownedSource=data.sourceBytes.slice(0),ownedName=data.sourceName;
      const next=await createAppearanceRepairContext({sourceBytes:ownedSource,inputBytes:data.inputBytes});
      if(token!==generation)return;
      context=next;sourceBytes=ownedSource;sourceName=ownedName;
      const originalRgb=Uint8Array.from(next.input.target.rgb);
      self.postMessage({id,ok:true,info:info(next),originalRgb},[originalRgb.buffer]);
      return;
    }
    if(!context)throw Error('Open the original asset and a matching appearance input or review first.');
    if(operation==='run'){
      const next=await repairAppearance(context);
      if(token!==generation)return;
      result=next;
      const display=structuredClone(next);
      const transfer=[...new Set(Object.values(display).filter(ArrayBuffer.isView).map(value=>value.buffer))];
      self.postMessage({id,ok:true,result:display,info:info(context)},transfer);
      return;
    }
    if(operation==='bundle'){
      if(!result)throw Error('Run the appearance review before saving it.');
      const review=await exportAppearanceRepair(context,result);
      if(token!==generation)return;
      const extension=/\.(ply|splat|glb)$/i.exec(sourceName||context.input.source.name)?.[1].toLowerCase();
      if(!extension)throw Error('The source must be a PLY, SPLAT or GLB asset.');
      const inputBytes=new TextEncoder().encode(review.inputJson);
      const reviewBytes=new TextEncoder().encode(JSON.stringify(review));
      const entries=[
        {name:`source.${extension}`,data:new Uint8Array(sourceBytes)},
        {name:'appearance-input.json',data:inputBytes},
        {name:'appearance-review.json',data:reviewBytes},
        {name:'README.txt',data:'BrainSNN camera appearance review\n\nOpen source.'+extension+' in /world/splat.html#appearance-repair, then choose appearance-input.json to run the review again, or appearance-review.json to verify and reopen the saved result. The original asset and input bytes are preserved. Source matching uses the bytes and SHA-256 digest, not the selected filename.\n\nThe input supplies target RGB, source RGB-D, intrinsics and camera poses. The independent reprojection method replaces only supported pixels without source-color conflicts; other target pixels are retained. The five images in the viewer are a separate camera-view review. They never replace 3D geometry or enter the source-bound camera recording.\n\nThis is not learned GeoFix inference, generated geometry, a metric calibration certificate, or physical robot validation. Pose, depth, scale and source authenticity require independent evidence. Hashes prove file consistency. The saved review is recomputed when reopened; saved summary values are not accepted without reproduction.\n'},
      ];
      if(entries.reduce((sum,entry)=>sum+(entry.data.byteLength??new TextEncoder().encode(entry.data).byteLength),0)>176*1024**2)throw Error('The review bundle exceeds its 176 MiB limit. Use a smaller input.');
      const blob=new Blob(zipParts(entries,{now:Date.UTC(2026,0,1)}),{type:'application/zip'});
      self.postMessage({id,ok:true,blob,review});
      return;
    }
    throw Error('Unsupported appearance repair operation.');
  }catch(error){
    if(token===generation)self.postMessage({id,ok:false,error:error?.message||'Appearance review failed.'});
  }
};
