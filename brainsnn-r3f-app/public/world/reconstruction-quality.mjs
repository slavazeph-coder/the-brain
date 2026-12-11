// Report the native adapter's recorded filtering stages. These are internal
// agreement counts, never a probability of correctness or a metric survey.
import {sha256} from './projects-sha256.mjs';
const HASH = /^[a-f0-9]{64}$/;
const REVISION = /^[a-f0-9]{40}$/;
const MODEL = /^depth-anything\/DA3-(SMALL|BASE)$/;
const count = (v, max = 12 * 504 * 504) => Number.isSafeInteger(v) && v >= 0 && v <= max;
const finite = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi;
const esc = v => String(v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number = v => v.toLocaleString('en-US');

/** Bounded, internally consistent facts from a DA3 receipt; no file authenticity assertion. */
export function readReconstructionQuality(evidence) {
  if (evidence?.schema !== 'brainsnn.reconstruction.v1' || evidence.pipeline !== 'depth-anything-3') return null;
  const invalid = {ok:false};
  const n = evidence.capture?.images, used = evidence.capture?.registered_images;
  const rows = evidence.view_counts, agreement = evidence.consistency;
  if (!count(n, 12) || n < 2 || used !== n || !Array.isArray(rows) || rows.length !== n ||
      evidence.metric_verified !== false || evidence.physics_ready !== false || evidence.inference_executed !== true ||
      !MODEL.test(evidence.model) || !REVISION.test(evidence.model_revision) || !REVISION.test(evidence.source_revision) ||
      !HASH.test(evidence.model_sha256) || !HASH.test(evidence.config_sha256) ||
      evidence.checkpoint_license !== 'Apache-2.0' || !['cpu','cuda'].includes(evidence.device) ||
      !finite(evidence.elapsed_seconds, 0, 86400) || !count(evidence.preview_points, 1000000) ||
      !Array.isArray(evidence.sources) || !evidence.sources.length || evidence.sources.length > 12 ||
      evidence.sources.some(s => !s || !HASH.test(s.sha256) || !['image','video'].includes(s.kind)) ||
      !agreement || agreement.method !== 'cross-view-camera-z-and-roundtrip' || agreement.qualified_accuracy !== false ||
      !count(agreement.required_supporting_views, n - 1) || agreement.required_supporting_views < 1 ||
      !finite(agreement.relative_depth_tolerance, 0.0001, 1) ||
      !finite(agreement.pixel_roundtrip_tolerance, 0.01, 100) ||
      !count(agreement.checked_pairs, n * (n - 1) / 2) || agreement.checked_pairs < 1 ||
      !count(agreement.directed_pairs, n * (n - 1)) || agreement.directed_pairs !== 2 * agreement.checked_pairs) return invalid;
  const totals = {predicted:0, eligible:0, confidence:0, consistent:0, preview:0};
  let checkedPairs=0;
  for (const [index,row] of rows.entries()) {
    if (!row || row.view !== index || row.predicted_pixels < 1 || row.predicted_pixels !== rows[0].predicted_pixels) return invalid;
    const stages = [row.predicted_pixels,row.eligible_points,row.confidence_kept_points,row.consistent_points,row.preview_points];
    if (stages.some(v => !count(v, 504 * 504)) || stages.some((v,i) => i > 0 && v > stages[i - 1]) ||
        !count(row.checked_other_views, n - 1) || (row.consistent_points > 0 && row.checked_other_views < agreement.required_supporting_views) ||
        !(row.eligible_points === 0 ? row.confidence_cut === null : finite(row.confidence_cut, 0, 1e20))) return invalid;
    for (const [i,key] of ['predicted','eligible','confidence','consistent','preview'].entries()) totals[key] += stages[i];
    checkedPairs+=row.checked_other_views;
  }
  if (checkedPairs !== agreement.directed_pairs || totals.preview !== evidence.preview_points || totals.preview < 1 || totals.predicted < 1) return invalid;
  return {ok:true, model:evidence.model, device:evidence.device, views:n, ...totals,
    retainedFraction:totals.consistent / totals.predicted, seconds:evidence.elapsed_seconds,
    supportingViews:agreement.required_supporting_views, relativeDepth:agreement.relative_depth_tolerance,
    roundtripPixels:agreement.pixel_roundtrip_tolerance, checkedPairs};
}

/** The native receipt must describe the exact PLY opened, even after a local rename. */
export function assertReconstructionCloud(evidence, binding, {required=false}={}) {
  if (evidence?.pipeline !== 'depth-anything-3') {
    if(required)throw new Error('The DA3 point cloud requires its matching reconstruction report.');
    return;
  }
  const cloud=evidence.cloud;
  if (!readReconstructionQuality(evidence)?.ok || !cloud || !binding || !HASH.test(cloud.sha256) ||
      !count(cloud.bytes,64 * 1024 ** 2) || cloud.bytes < 1 || cloud.sha256 !== binding.sha256 ||
      cloud.bytes !== binding.bytes || cloud.point_count !== evidence.preview_points ||
      cloud.point_count !== binding.pointCount) throw new Error('The DA3 report does not match this point cloud. Open its original reconstruction.ply and matching reconstruction.json.');
}

export function reconstructionBytesSha256(buffer) {
  return Array.from(sha256(new Uint8Array(buffer)), b=>b.toString(16).padStart(2,'0')).join('');
}

async function boundedResponse(response,limit) {
  if (!response.ok || !response.body) throw new Error('The recorded DA3 example could not be loaded.');
  const reader=response.body.getReader(),parts=[];let bytes=0;
  try {
    while (true) {
      const {done,value}=await reader.read();if(done)break;
      bytes+=value.length;
      if(bytes>limit)throw new Error('The recorded example exceeds its size limit.');
      parts.push(value);
    }
  } catch(error) { await reader.cancel();throw error; }
  if(!bytes)throw new Error('The recorded example is empty.');
  const buffer=new Uint8Array(bytes);let at=0;
  for(const part of parts){buffer.set(part,at);at+=part.length;}
  return buffer;
}

/** Fetch only the packaged, already executed example; no model or user upload. */
export async function loadReconstructionExample({signal,fetchImpl=globalThis.fetch}={}) {
  const base=new URL('./examples/depth-anything3/',import.meta.url);
  const [cloud,report]=await Promise.all([
    fetchImpl(new URL('reconstruction.ply',base),{signal,redirect:'error',credentials:'omit'}).then(r=>boundedResponse(r,2*1024**2)),
    fetchImpl(new URL('reconstruction.json',base),{signal,redirect:'error',credentials:'omit'}).then(r=>boundedResponse(r,128*1024)),
  ]);
  signal?.throwIfAborted();
  const evidence=JSON.parse(new TextDecoder().decode(report));
  const quality=readReconstructionQuality(evidence);
  if(!quality?.ok)throw new Error('The recorded DA3 example has invalid reconstruction evidence.');
  assertReconstructionCloud(evidence,{sha256:reconstructionBytesSha256(cloud),bytes:cloud.byteLength,pointCount:quality.preview});
  return {cloud,report,evidence};
}

export function reconstructionQualityCard(evidence) {
  const q = readReconstructionQuality(evidence);
  if (!q) return '';
  if (!q.ok) return '<section class="capture-report" aria-label="DA3 reconstruction report"><h4>Depth Anything 3</h4><p>The reconstruction report is incomplete or inconsistent. Review the original files before using its geometry.</p></section>';
  return `<section class="capture-report" aria-label="DA3 reconstruction report">
    <h4>Depth Anything 3 · ${q.views} camera views</h4>
    <p>${esc(q.model.replace('depth-anything/',''))} · ${esc(q.device.toUpperCase())} · ${q.seconds.toFixed(1)} s model setup and inference</p>
    <dl class="reconstruction-counts">
      <dt>Predicted pixels</dt><dd>${number(q.predicted)}</dd>
      <dt>Valid depth pixels</dt><dd>${number(q.eligible)}</dd>
      <dt>After confidence filtering</dt><dd>${number(q.confidence)}</dd>
      <dt>Agreeing across views</dt><dd>${number(q.consistent)} (${(q.retainedFraction * 100).toFixed(1)}%)</dd>
      <dt>Recorded preview points</dt><dd>${number(q.preview)}</dd>
    </dl>
    <details><summary>What the consistency check means</summary><p>Each retained prediction needs support from at least ${q.supportingViews} other view${q.supportingViews === 1 ? '' : 's'}, within ${(q.relativeDepth * 100).toFixed(1)}% relative depth and ${q.roundtripPixels.toFixed(1)} pixels on reprojection. ${q.checkedPairs} directed camera pairs were checked. Confidence is a model score, not a probability. Preview sampling can retain fewer points than passed these checks.</p></details>
    <p><strong>Scale is unmeasured.</strong> Shared model errors can agree across views. Check dimensions against independent measurements before using this reconstruction for a project or robot route.</p>
  </section>`;
}
