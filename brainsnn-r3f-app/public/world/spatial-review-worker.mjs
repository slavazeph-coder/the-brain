import { loadSpatialLayer, projectSpatialLayer, analyseSpatialLayer, spatialSnapshot, exportSpatialReview, createAuthoredSpatialExample } from './spatial-review-data.mjs';
import { zipParts } from '../walk/walk-zip.mjs';

let asset = null, review = null, generation = 0;

self.onmessage = async ({ data }) => {
  const { id, operation } = data || {}, token = ++generation;
  try {
    if (operation === 'clear') {
      asset = null; review = null; self.postMessage({ id, ok: true, cleared: true }); return;
    }
    if (operation === 'open' || operation === 'example') {
      asset = null; review = null;
      const input = operation === 'example' ? createAuthoredSpatialExample() : data;
      const loaded = await loadSpatialLayer(input.bytes, input.options);
      if (token !== generation) return;
      asset = loaded;
      if (operation === 'example') {
        const next = await analyseSpatialLayer(asset, input.settings);
        if (token !== generation) return;
        review = next;
      }
      self.postMessage({ id, ok: true, ...(review || spatialSnapshot(asset)) }); return;
    }
    if (!asset) throw new Error('Open a spatial layer first.');
    if (operation === 'project') {
      review = null;
      const next = await projectSpatialLayer(asset, data.options || { origin: data.origin });
      if (token !== generation) return;
      asset = next; self.postMessage({ id, ok: true, ...spatialSnapshot(asset) }); return;
    }
    if (operation === 'analyse') {
      review = null;
      const next = await analyseSpatialLayer(asset, data.settings);
      if (token !== generation) return;
      review = next; self.postMessage({ id, ok: true, ...review }); return;
    }
    if (operation === 'bundle') {
      const bundle = await exportSpatialReview(asset, review);
      if (token !== generation) return;
      if (bundle.entries.reduce((sum, e) => sum + e.data.byteLength, 0) > 96 * 1024 ** 2) throw new Error('Spatial bundle exceeds 96 MiB.');
      const blob = new Blob(zipParts(bundle.entries, { now: Date.UTC(2026, 0, 1) }), { type: 'application/zip' });
      self.postMessage({ id, ok: true, blob, receipt: bundle.receipt }); return;
    }
    throw new Error('Unsupported spatial review operation.');
  } catch (error) {
    if (token !== generation) return;
    review = null;
    self.postMessage({ id, ok: false, error: String(error?.message || 'Spatial review failed.').slice(0, 600) });
  }
};
