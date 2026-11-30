// Reproduce the native-loader and physics checks with a separate Open Industry Project checkout.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sampleWorld } from '../../brainsnn-r3f-app/public/world/core.mjs';
import { createPackagingExample, exportFactoryLayout, OIP_REVISION } from '../../brainsnn-r3f-app/public/world/factory-oip.mjs';

const [checkout] = process.argv.slice(2);
if (!checkout) {
  throw Error('Usage: node scripts/world-factory/verify-oip.mjs /path/to/Open-Industry-Project');
}

const cwd = resolve(checkout);
const latest = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
if (latest !== OIP_REVISION) throw Error(`Use Open Industry Project revision ${OIP_REVISION} to reproduce the recorded result.`);
const output = mkdtempSync(join(tmpdir(), 'brainsnn-oip-'));
const write = (path, value) => writeFileSync(join(output, path), typeof value === 'string' ? value : JSON.stringify(value, null, 2));

try {
  const layout = await exportFactoryLayout(new TextEncoder().encode(JSON.stringify(sampleWorld())));
  write('reference.oip', layout.projectText);
  const example = createPackagingExample();
  write('packaging.oip', example);
  for (const name of ['reference.oip', 'packaging.oip']) {
    execFileSync('npm', ['run', 'validate-project', '--', join(output, name), '--strict'], { cwd, stdio: 'inherit' });
  }

  // The upstream CLI takes its folder format. Both exports use the same scene, program and test objects.
  for (const folder of ['example/plc', 'example/tests']) mkdirSync(join(output, folder), { recursive: true });
  const tests = example.tests.map((_, index) => `tests/scenario-${index + 1}.test.json`);
  write('example/project.json', { version: example.version, name: example.name, scene: 'scene.json',
    program: ['plc/program.st'], stScanMs: example.stScanMs, simHz: example.simHz, tests });
  write('example/scene.json', example.scene);
  write('example/plc/program.st', example.stProgram);
  example.tests.forEach((spec, index) => write(`example/${tests[index]}`, spec));
  execFileSync('npm', ['run', 'test-project', '--', join(output, 'example'), '--trace', 'PackedCount'],
    { cwd, stdio: 'inherit' });
} finally {
  rmSync(output, { recursive: true, force: true });
}
