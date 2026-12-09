import {normalizeGraph,solve} from './spatial-refine-core.mjs';
import {sha256} from './projects-sha256.mjs';
const hash=text=>Array.from(sha256(new TextEncoder().encode(text)),b=>b.toString(16).padStart(2,'0')).join('');
export function createReview(raw,options){const graph=normalizeGraph(raw),sourceText=JSON.stringify(graph);return {schema:'brainsnn-spatial-refinement-bundle/v1',sourceText,sourceSha256:hash(sourceText),report:solve(graph,options)};}
export function reopenReview(bundle){if(bundle?.schema!=='brainsnn-spatial-refinement-bundle/v1'||typeof bundle.sourceText!=='string'||bundle.sourceText.length>8*1024*1024||hash(bundle.sourceText)!==bundle.sourceSha256)throw Error('Spatial source digest mismatch.');const graph=normalizeGraph(JSON.parse(bundle.sourceText));const report=solve(graph,bundle.report?.options);return {graph,report};}
