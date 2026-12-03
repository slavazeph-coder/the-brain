import { EXAMPLE_NAME, EXAMPLE_OBJ, inspectMeshReadiness, validateMeshSize } from './mesh-readiness-data.mjs';

self.onmessage = async ({ data: { file, qualityFloor } }) => {
  try {
    if (file) validateMeshSize(file.size);
    const bytes = file ? new Uint8Array(await file.arrayBuffer()) : new TextEncoder().encode(EXAMPLE_OBJ);
    const result = inspectMeshReadiness(bytes, {
      name: file ? file.name : EXAMPLE_NAME,
      provenance: file ? 'local-file' : 'authored-example',
      qualityFloor,
    });
    self.postMessage({ result });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
