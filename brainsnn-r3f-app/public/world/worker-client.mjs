import {workerURL,uploadName} from './core.mjs';
/** A job publishes at most this many files: the worker's MAX_ARTIFACTS (robotics/world_worker/app.py). */
export const MAX_ARTIFACTS=40;
/** Private worker connection. Credentials never enter URLs or persistent storage. */
export class WorkerClient {
  constructor(url, token) { this.base=workerURL(url); if(typeof token!=='string'||token.length<32)throw new Error('Use a worker access token with at least 32 characters.'); this.token=token;this.uploads=new WeakMap(); }
  async request(path, {method='GET',body,signal,raw=false}={}) {
    if(!/^\/v1\/[a-zA-Z0-9/_?=&.-]+$/.test(path))throw new Error('Invalid worker path.');
    const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),60000);
    const relay=()=>controller.abort();signal?.addEventListener('abort',relay,{once:true});if(signal?.aborted)relay();
    try{
      const response=await fetch(this.base+path,{method,body:raw?body:body===undefined?undefined:JSON.stringify(body),headers:{Authorization:`Bearer ${this.token}`,...(body===undefined?{}:{'Content-Type':raw?'application/octet-stream':'application/json'})},signal:controller.signal,credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer'});
      const reader=response.body?.getReader();if(!reader)throw new Error('Empty worker response.');
      const chunks=[];let size=0;while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>1024*1024){await reader.cancel();throw new Error('Worker JSON exceeded the 1 MiB response limit.');}chunks.push(value);}
      const all=new Uint8Array(size);let offset=0;for(const c of chunks){all.set(c,offset);offset+=c.length;}
      let data;try{data=JSON.parse(new TextDecoder().decode(all));}catch{throw new Error('Worker returned invalid JSON.');}
      if(!response.ok){const error=new Error(typeof data.detail==='string'?data.detail.slice(0,300):typeof data.detail?.[0]?.msg==='string'?`Worker refused the request: ${data.detail[0].msg.slice(0,300)}`:`Worker request failed (${response.status}).`);error.status=response.status;throw error;}
      return data;
    }finally{clearTimeout(timer);signal?.removeEventListener('abort',relay);}
  }
  async capabilities(signal){const c=await this.request('/v1/capabilities',{signal});if(c.api_version!=='brainsnn.worker.v1'||!Array.isArray(c.engines)||c.engines.length>32)throw new Error('Incompatible worker capabilities.');this.caps=c;return c;}
  async upload(file, kind, signal, progress = () => {}) {
    signal?.throwIfAborted();
    const cached = this.uploads.get(file);
    let item;
    if (cached && (!cached.kind || cached.kind === kind)) {
      try {
        item = await this.request(`/v1/uploads/${cached.id}`, {signal});
        if (item.id !== cached.id) throw new Error('Worker changed the upload identifier.');
      } catch (error) {
        if (error.status !== 404 && error.status !== 410) throw error;
      }
    }
    if (!item) {
      item = await this.request('/v1/uploads', {
        method:'POST', body:{name:uploadName(file), size:file.size, kind}, signal,
      });
    }
    if (!/^[a-f0-9]{32}$/.test(item.id)) throw new Error('Invalid upload identifier.');
    let offset = item.offset;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > file.size || item.size !== file.size)
      throw new Error('Invalid upload offset or size.');
    const advertised = this.caps?.limits?.chunk_bytes ?? 4 * 1024**2;
    if (!Number.isSafeInteger(advertised) || advertised < 1) throw new Error('Invalid worker chunk limit.');
    this.uploads.set(file, {id:item.id, kind});
    const step = Math.min(advertised, 4 * 1024**2);
    if (offset > 0) progress(offset / file.size);
    while (offset < file.size) {
      signal?.throwIfAborted();
      const end = Math.min(file.size, offset + step);
      const uploadPath = `/v1/uploads/${item.id}`;
      const send = () => this.request(`${uploadPath}?offset=${offset}`,
        {method:'PUT', body:file.slice(offset, end), raw:true, signal});
      let part;
      try {
        part = await send();
      } catch (error) {
        signal?.throwIfAborted();
        const interrupted = error instanceof TypeError || error.name === 'AbortError' ||
          [408, 409, 502, 503, 504].includes(error.status);
        if (!interrupted) throw error;
        // The worker commits whole chunks. A lost reply can follow a successful write.
        const saved = await this.request(uploadPath, {signal});
        if (saved.id !== item.id || saved.size !== file.size || (saved.offset !== offset && saved.offset !== end))
          throw new Error('Worker upload state changed unexpectedly.');
        part = saved.offset === end ? saved : await send();
      }
      if (part.offset !== end) throw new Error('Worker upload offset mismatch.');
      offset = end;
      progress(offset / file.size);
    }
    return item.id;
  }

  /** Upload up to two independent files in parallel and preserve the original job input order. */
  async uploadBatch(items, signal, progress = () => {}) {
    signal?.throwIfAborted();
    if (!items.length || items.length > 12 || new Set(items.map(item => item.file)).size !== items.length)
      throw new Error('Choose one to twelve distinct source files.');
    const total = items.reduce((sum, item) => sum + item.file.size, 0);
    const confirmed = items.map(() => 0), ids = new Array(items.length);
    const group = new AbortController();
    const cancel = () => group.abort(signal.reason);
    signal?.addEventListener('abort', cancel, {once:true});
    let next = 0;
    const transfer = async () => {
      while (next < items.length) {
        group.signal.throwIfAborted();
        const index = next++;
        const {file, kind} = items[index];
        ids[index] = await this.upload(file, kind, group.signal, fraction => {
          if (group.signal.aborted) return;
          confirmed[index] = Math.round(file.size * fraction);
          progress(confirmed.reduce((sum, amount) => sum + amount, 0), total);
        });
      }
    };
    try {
      await Promise.all(Array.from({length:Math.min(2, items.length)}, transfer));
      return ids;
    } finally {
      group.abort();
      signal?.removeEventListener('abort', cancel);
    }
  }
  async download(job,id,signal){if(!/^[a-f0-9]{32}$/.test(job)||!Number.isInteger(id)||id<0||id>=MAX_ARTIFACTS)throw new Error('Invalid artifact identifier.');const r=await this.request(`/v1/jobs/${job}/ticket`,{method:'POST',body:{artifact:id},signal});const url=new URL(r.url,this.base+'/');if(url.origin!==new URL(this.base).origin||!url.pathname.startsWith(new URL(this.base+'/v1/download/').pathname))throw new Error('Worker returned an untrusted download URL.');return url.href;}
  async previewArtifact(job,index,signal){
    const item=job.artifacts?.[index],limit=64*1024**2;
    if(!item||!Number.isSafeInteger(item.size)||item.size<1||item.size>limit)throw new Error('In-browser previews are limited to 64 MiB. Download larger artifacts for a desktop viewer.');
    if(!/^[a-f0-9]{64}$/.test(item.sha256))throw new Error('Artifact is missing a valid integrity hash.');
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(new DOMException('Artifact preview exceeded its 60 second deadline.','TimeoutError')),60000);
    const relay=()=>controller.abort(signal.reason);signal?.addEventListener('abort',relay,{once:true});if(signal?.aborted)relay();
    try{
      controller.signal.throwIfAborted();
      const url=await this.download(job.id,index,controller.signal);
      controller.signal.throwIfAborted();
      const response=await fetch(url,{signal:controller.signal,credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer'});
      if(!response.ok||!response.body)throw new Error('Artifact preview download failed.');
      const reader=response.body.getReader(),chunks=[];let size=0;
      try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>item.size||size>limit)throw new Error('Artifact exceeded its declared size.');chunks.push(value);}}
      finally{await reader.cancel().catch(()=>{});}
      controller.signal.throwIfAborted();
      if(size!==item.size)throw new Error('Artifact download is incomplete.');
      const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
      const digest=await crypto.subtle.digest('SHA-256',bytes),hash=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
      controller.signal.throwIfAborted();
      if(hash!==item.sha256)throw new Error('Artifact integrity check failed.');
      return bytes.buffer;
    }finally{clearTimeout(timer);signal?.removeEventListener('abort',relay);controller.abort();}
  }
}
