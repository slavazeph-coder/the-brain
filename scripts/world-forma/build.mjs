import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadForma } from 'forma-3d';
import { Box3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const directory = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(directory, '../../brainsnn-r3f-app/public/world/forma');
const fixtures = [
  { id: 'service-cabinet', width: 900, depth: 600, height: 1800, parts: 6, formats: ['glb', 'png'] },
  { id: 'landscape-cradle', width: 194, depth: 78, height: 40, parts: 1, formats: ['glb', '3mf', 'png'] },
  { id: 'accessory-bay', width: 100, depth: 76, height: 14, parts: 1, formats: ['glb', '3mf', 'png'] },
];

function describe(file, bytes) {
  return { file, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

async function checkImportedBounds(bytes, { id, width, depth, height }) {
  const glb = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const { scene } = await new GLTFLoader().parseAsync(glb, '');
  // Measure the decoded vertices with instance transforms, rather than trusting header extents.
  const bounds = new Box3().setFromObject(scene, true);
  const measured = [...bounds.min.toArray(), ...bounds.max.toArray()].map(metres => metres * 1000);
  const expected = [-width / 2, 0, -depth / 2, width / 2, height, depth / 2];
  expected.forEach((value, axis) => assert.ok(Math.abs(measured[axis] - value) <= 0.01,
    `${id}: expected Y-up min/max ${expected} mm, decoded ${measured} mm`));
}

async function buildAsset(engine, fixture, files) {
  const { id, width, depth, height } = fixture;
  const filename = `${id}.forma`;
  const source = await readFile(path.join(directory, 'models', filename));
  const session = engine.createSession();
  try {
    const result = session.eval(source.toString('utf8'), { strict: true });
    assert.ok(result.ok, `${id}: evaluation failed`);
    const parts = Object.entries(result.parts);
    assert.equal(parts.length, fixture.parts, `${id}: unexpected exported part count`);
    for (const [name, part] of parts) {
      assert.ok(part.watertight && part.consistent_winding && part.non_manifold_edges === 0 &&
        part.non_manifold_verts === 0 && part.boundary_edges === 0 && part.degenerate_faces === 0 &&
        part.nan_verts === 0 && part.components === 1 && part.signed_volume > 0,
      `${id}: ${name} must be a closed, consistently oriented solid`);
    }
    const outputs = {};
    for (const format of fixture.formats) {
      const file = `${id}.${format}`;
      // The cabinet has named, instanced doors and grips. Rig exports each contain one printable solid.
      let output;
      if (format === 'png') output = session.exportScenePngBytes(512, 'iso');
      else if (fixture.parts === 1) output = session.exportBytes(format);
      else output = session.exportSceneBytes(format);
      const bytes = Buffer.from(output);
      if (format === 'glb') await checkImportedBounds(bytes, fixture);
      files.set(file, bytes);
      outputs[format] = describe(file, bytes);
    }
    return {
      id, provenance: 'authored', dimensionsMm: { width, depth, height },
      source: describe(`scripts/world-forma/models/${filename}`, source),
      outputs,
    };
  } finally {
    session.free();
  }
}

const args = process.argv.slice(2);
assert.ok(!args.length || (args.length === 1 && args[0] === '--check'), 'Usage: node build.mjs [--check]');
const lock = JSON.parse(await readFile(path.join(directory, 'package-lock.json'), 'utf8'));
const version = lock.packages['node_modules/forma-3d'].version;
const engine = await loadForma();
const files = new Map();
const assets = [];
for (const fixture of fixtures) assets.push(await buildAsset(engine, fixture, files));
const manifest = { schema: 'brainsnn.forma-assets.v1', generator: { name: 'forma-3d', version }, assets };
files.set('assets.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));

if (args.includes('--check')) {
  for (const [name, bytes] of files) {
    const actual = await readFile(path.join(publicDir, name));
    assert.ok(actual.equals(bytes), `${name} differs from its pinned build. Run npm run build in scripts/world-forma.`);
  }
} else {
  await mkdir(publicDir, { recursive: true });
  const stage = await mkdtemp(path.join(publicDir, '.forma-'));
  try {
    for (const [name, bytes] of files) await writeFile(path.join(stage, name), bytes);
    // Publish the manifest only after all of its referenced files are in place.
    for (const name of files.keys()) await rename(path.join(stage, name), path.join(publicDir, name));
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
console.log(`Forma ${version}: ${assets.length} authored fixtures, ${files.size} files ${args.length ? 'verified' : 'generated'}.`);
