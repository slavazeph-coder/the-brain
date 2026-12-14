/** Review-only sidecar in rest-world coordinates. Never merge these vertices
 * into scene geometry, downloadable meshes, the shelf or the dynamics input. */
export function readEnvelope(raw, scene, digest) {
  if (raw?.schema !== 'brainsnn.object-envelope.v1' || raw.hypothesisOnly !== true ||
      raw.units !== 'm' || raw.frame !== 'right-handed-y-up' || !/^[0-9a-f]{64}$/.test(digest) ||
      raw.sceneSha256 !== digest || !Array.isArray(raw.objects) || raw.objects.length > scene.objects.length) {
    throw Error('Choose a mask envelope for the exact original scene file.');
  }
  const ids = new Set(scene.objects.filter(o => o.source.kind === 'capture').map(o => o.id));
  let verticesLeft = 150000, trianglesLeft = 240000;
  return raw.objects.map(entry => {
    const {id, vertices, triangles, anchorCount, viewCount, parallaxDegrees} = entry ?? {};
    if (!ids.delete(id) || !Number.isSafeInteger(anchorCount) || anchorCount < 3 ||
        !Number.isSafeInteger(viewCount) || viewCount < 2 ||
        !Number.isFinite(parallaxDegrees) || parallaxDegrees < 8 || parallaxDegrees > 180 ||
        !Array.isArray(vertices) || !Array.isArray(triangles) ||
        vertices.length < 9 || vertices.length % 3 || triangles.length < 3 || triangles.length % 3 ||
        (verticesLeft -= vertices.length / 3) < 0 || (trianglesLeft -= triangles.length / 3) < 0 ||
        !vertices.every(v => Number.isFinite(v) && Math.abs(v) <= 600) ||
        !triangles.every(i => Number.isSafeInteger(i) && i >= 0 && i < vertices.length / 3)) {
      throw Error('Invalid or insufficient mask envelope evidence.');
    }
    return {id, vertices, triangles, anchorCount, viewCount, parallaxDegrees};
  });
}
