// Keep the original JSON bytes intact. Parsing in V8 before checking the
// Python ledger would erase significant numeric forms such as 0.0.
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Railway's app-only build cannot access the repository's sibling robotics tree.
// The portable reviewer is generated from those sources and checked byte for byte.
const reviewer = fileURLToPath(new URL('./robot-review.pyz', import.meta.url));
const nativeReviewer = fileURLToPath(new URL('../../robotics/intelligence/review.py', import.meta.url));
const limit = 512 * 1024;
let reviewing = false;

export async function reviewRobotRecord({ recordJson, recomputeNative = false }) {
  if (Buffer.byteLength(recordJson, 'utf8') > limit) throw Error('Robot export exceeds 512 KiB.');
  if (reviewing) throw Error('A local robot review is already running.');
  reviewing = true;
  try {
    // No shell, caller-provided arguments, file paths, service credentials or network peers.
    // Isolated Python ignores user site packages. Native replay requires a virtual environment.
    const args = recomputeNative ? ['-IB', nativeReviewer, '--native'] : ['-ISB', reviewer];
    const text = await new Promise((resolve, reject) => {
      const child = execFile('python3', args, {
        timeout: 15_000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024,
        env: { PATH: process.env.PATH, OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1' },
      }, (error, stdout) => {
        if (error) {
          reject(Error(error.code === 1
            ? 'Robot Lab export is inconsistent or cannot be reproduced.'
            : 'Local robot reviewer unavailable. Check Python and the requested simulation runtime.'));
        } else {
          resolve(stdout);
        }
      });
      child.stdin.on('error', () => reject(Error('Cannot send the export to the local reviewer.')));
      child.stdin.end(recordJson, 'utf8');
    });
    return JSON.parse(text);
  } finally {
    reviewing = false;
  }
}
