import {zipParts} from '../walk/walk-zip.mjs';
import {parseFieldRecording, serializeFieldRecording, summarizeFieldTrack} from './field-recording-data.mjs';
import {sha256} from './projects-sha256.mjs';

function digest(bytes) {
  return Array.from(sha256(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function parse({file, format, upAxis}) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const recording = parseFieldRecording(bytes, {format, name: file.name, upAxis});
  const source = {name: file.name, bytes: bytes.byteLength, sha256: digest(bytes), format, upAxis: recording.source.upAxis};
  return {recording, source, summaries: recording.tracks.map(summarizeFieldTrack)};
}

async function exportBundle({primary, companion, primaryFile, companionFile, authored}) {
  const entries = [];
  const sources = [];
  for (const [role, review, file] of [['recording', primary, primaryFile], ['companion', companion, companionFile]]) {
    if (!review) continue;
    const exact = new Uint8Array(await file.arrayBuffer());
    if (digest(exact) !== review.source.sha256) throw new Error('The original recording changed. Reopen it before saving.');
    const extension = /\.[a-z0-9]{1,8}$/i.exec(file.name)?.[0].toLowerCase() || '.bin';
    const sourcePath = `sources/${role}${extension}`;
    const normalizedPath = `normalized/${role}.json`;
    const normalized = serializeFieldRecording(review.recording);
    entries.push({name: sourcePath, data: exact}, {name: normalizedPath, data: normalized});
    sources.push({...review.source, sourcePath, normalizedPath, normalizedSha256: digest(new TextEncoder().encode(normalized))});
  }
  const receipt = {
    schema: 'brainsnn.field-recording-review.v1',
    evidence: authored ? 'authored-example' : 'source-declared',
    alignment: companion ? (authored ? 'authored-shared-frame' : 'user-declared-shared-frame') : 'single-recording',
    sources,
    trackSummaries: primary.recording.tracks.map(({id}, index) => ({id, ...primary.summaries[index]})),
  };
  entries.push({name: 'review.json', data: JSON.stringify(receipt, null, 2)});
  return new Blob(zipParts(entries), {type: 'application/zip'});
}

self.onmessage = async ({data}) => {
  try {
    if (data.action === 'export') {
      self.postMessage({bundle: await exportBundle(data)});
      return;
    }
    const primary = await parse(data.primary);
    const companion = data.companion ? await parse(data.companion) : null;
    if (companion && (!primary.recording.tracks.length || !companion.recording.points.length)) {
      throw new Error('The companion view needs a trajectory and a PCD with valid points.');
    }
    self.postMessage({primary, companion});
  } catch (error) {
    self.postMessage({error: error.message || 'Could not read the recording.'});
  }
};
