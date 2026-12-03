import {createGaussianMaterialContext,loadGaussianMaterials,reviewGaussianMaterials,exportGaussianMaterialReview} from './gaussian-material-data.mjs';
import {zipParts} from '../walk/walk-zip.mjs';

let context=null,bundle=null,review=null,sourceBytes=null,generation=0;

function display(){
  const value=structuredClone(review);
  return {review:value,info:{source:bundle.source,parts:bundle.parts,
    proposals:bundle.proposals.map(({id,label,viewId,evidenceSha256,rows})=>({id,label,viewId,evidenceSha256,rowCount:rows.length}))}};
}

self.onmessage=async ({data})=>{
  const {id,operation}=data;
  let token=generation;
  try {
    if(operation==='open'){
      token=++generation;context=bundle=review=null;sourceBytes=null;
      const nextContext=await createGaussianMaterialContext({buffer:data.sourceBytes,name:data.sourceName,parsed:data.parsed});
      const nextBundle=await loadGaussianMaterials(nextContext,data.sidecarBytes);
      if(token!==generation)return;
      context=nextContext;bundle=nextBundle;sourceBytes=data.sourceBytes;
      review=reviewGaussianMaterials(bundle,{acceptedProposalIds:bundle.savedAcceptedProposalIds||[]});
    }else{
      if(!bundle)throw Error('Open an original Gaussian asset and its matching materials first.');
      if(operation==='review'){token=++generation;review=reviewGaussianMaterials(bundle,{acceptedProposalIds:data.acceptedProposalIds});}
      else if(operation==='bundle'){
        const selectedBundle=bundle,selectedReview=review,selectedSourceBytes=sourceBytes;
        const result=await exportGaussianMaterialReview(selectedBundle,selectedReview,{lighting:data.lighting});
        if(token!==generation)return;
        const sourceName=/\.splat$/i.test(selectedBundle.source.name)?'source.splat':'source.ply';
        const entries=[{name:sourceName,data:new Uint8Array(selectedSourceBytes)},
          {name:'original-materials.json',data:new Uint8Array(selectedBundle.originalSidecarBytes)},
          {name:'reviewed-materials.json',data:new Uint8Array(result.sidecarBytes)},
          {name:'material-review.json',data:new Uint8Array(result.receiptBytes)},
          {name:'README.txt',data:'BrainSNN Gaussian material review\n\nOpen the source asset in /world/splat.html#gaussian-material-review, then choose original-materials.json to repeat the proposal review or reviewed-materials.json to reopen accepted values. Source bytes are preserved exactly.\n\nSupplied normals and linear albedo are distinct from captured Gaussian DC colour. The preview uses one unoccluded directional light with Lambert diffuse, GGX/Smith/Schlick specular response, and optional constant ambient fill. No de-lighting, VLM inference, shadows, indirect illumination or physical reflectance validation is performed by this review.\n\nThe original camera capture path is unavailable while altered material views are active. A receipt records the source/material hashes, accepted proposals, coverage/conflicts and preview settings. Hashes establish file consistency, not evidence authenticity or physical accuracy.\n'}];
        if(entries.reduce((n,e)=>n+(e.data.byteLength??e.data.length),0)>192*1024**2)throw Error('The material review bundle exceeds its 192 MiB limit.');
        const blob=new Blob(zipParts(entries,{now:Date.UTC(2026,0,1)}),{type:'application/zip'});
        self.postMessage({id,ok:true,blob,receipt:result.receipt});return;
      }else throw Error('Unsupported Gaussian material operation.');
    }
    const result=display();
    const arrays=['normals','linearAlbedo','roughness','metallic','partIndex','coverage','sourceIndices'].map(key=>result.review[key]?.buffer).filter(Boolean);
    self.postMessage({id,ok:true,...result},arrays);
  }catch(error){if(token===generation)self.postMessage({id,ok:false,error:error.message||'Material review failed.'});}
};
