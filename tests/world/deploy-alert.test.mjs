import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { failedChecks, alertText, openAlerts, main, TITLE } from '../../scripts/deploy-alert.mjs';

const SHA = '4566ace05fcb1d2de4f81cf8d24d602fb381ec29';
const run = (name, conclusion, status = 'completed') => ({ name, status, conclusion, html_url: `https://github.com/o/r/runs/${name.length}` });

test('the checks that made Railway skip a deploy: failed ones only, once each', () => {
  const failed = failedChecks([run('world-checks / world-contracts', 'failure'), run('build', 'success'), run('verify', 'skipped'),
    run('world-checks / world-contracts', 'failure'), run('arena-contracts', 'timed_out'), run('deploy-not-live', null, 'in_progress')]);
  assert.deepEqual(failed.map(f => [f.name, f.conclusion]), [['arena-contracts', 'timed_out'], ['world-checks / world-contracts', 'failure']]);
});

test('the issue says what is not live, why, and what to do', () => {
  const { title, body } = alertText({ sha: SHA, failed: failedChecks([run('world-checks / world-contracts', 'failure')]), runUrl: 'https://run/1', repo: 'o/r' });
  assert.equal(title, `${TITLE}: 4566ace0 is not live`);
  assert.match(body, /Railway did not deploy \[4566ace0\]\(https:\/\/github\.com\/o\/r\/commit\/4566ace0/);
  assert.match(body, /- \[world-checks \/ world-contracts\]\(https:\/\/github\.com\/o\/r\/runs\/\d+\) \(failure\)/);
  assert.match(body, /Re-run failed jobs/);
  assert.match(body, /closes itself/);
  const build = alertText({ sha: SHA, failed: [], runUrl: '', repo: 'o/r' }).body;
  assert.match(build, /No GitHub check on this commit failed, so the Railway build or start failed/);
  assert.doesNotMatch(build, /Re-run failed jobs/);
});

test('only open issues this script opened count, not pull requests or closed ones', () => {
  const issues = [{ number: 1, state: 'open', title: `${TITLE}: aaaa is not live` }, { number: 2, state: 'closed', title: `${TITLE}: b` },
    { number: 3, state: 'open', title: `${TITLE}: c`, pull_request: {} }, { number: 4, state: 'open', title: 'Production deploy notes' }];
  assert.deepEqual(openAlerts(issues).map(i => i.number), [1]);
});

/** A fake GitHub REST API: canned issues and check runs, every write recorded. */
async function fakeGitHub({ issues = [], checkRuns = [] } = {}) {
  const writes = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const reply = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      assert.equal(req.headers.authorization, 'Bearer test-token');
      if (req.method !== 'GET') writes.push({ method: req.method, path: url.pathname, body: JSON.parse(raw || '{}') });
      if (req.method === 'GET' && url.pathname === '/repos/o/r/issues') return reply(200, url.searchParams.get('page') === '1' ? issues : []);
      if (req.method === 'GET' && url.pathname === `/repos/o/r/commits/${SHA}/check-runs`) return reply(200, { check_runs: url.searchParams.get('page') === '1' ? checkRuns : [] });
      if (req.method === 'POST' && url.pathname === '/repos/o/r/issues') return reply(201, { number: 99 });
      if (req.method === 'POST' && /\/comments$/.test(url.pathname)) return reply(201, {});
      if (req.method === 'PATCH') return reply(200, {});
      return reply(404, { message: 'not here' });
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const env = { GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_TOKEN: 'test-token', GITHUB_REPOSITORY: 'o/r', DEPLOY_SHA: SHA, RUN_URL: 'https://run/7' };
  return { writes, env, close: () => new Promise(r => server.close(r)) };
}

async function withEnv(env, fn) {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  try { return await fn(); } finally { for (const k of Object.keys(env)) delete process.env[k]; Object.assign(process.env, saved); }
}

test('alert opens one issue listing the failed checks, then adds to it instead of opening another', async () => {
  const gh = await fakeGitHub({ checkRuns: [run('world-checks / world-contracts', 'failure'), run('build', 'success')] });
  try {
    const first = await withEnv(gh.env, () => main('alert'));
    assert.equal(first.opened, 99);
    assert.deepEqual(gh.writes.map(w => [w.method, w.path]), [['POST', '/repos/o/r/issues']]);
    assert.match(gh.writes[0].body.title, /^Production deploy skipped: 4566ace0 is not live$/);
    assert.match(gh.writes[0].body.body, /world-contracts/);
  } finally { await gh.close(); }
  const again = await fakeGitHub({ issues: [{ number: 5, state: 'open', title: `${TITLE}: 11111111 is not live` }], checkRuns: [run('build', 'failure')] });
  try {
    const second = await withEnv(again.env, () => main('alert'));
    assert.equal(second.commented, 5);
    assert.deepEqual(again.writes.map(w => [w.method, w.path]), [['POST', '/repos/o/r/issues/5/comments']]);
  } finally { await again.close(); }
});

test('resolve closes every open deploy issue with a note, and nothing else', async () => {
  const gh = await fakeGitHub({ issues: [{ number: 5, state: 'open', title: `${TITLE}: 11111111 is not live` }, { number: 6, state: 'open', title: 'Unrelated bug' }] });
  try {
    const out = await withEnv(gh.env, () => main('resolve'));
    assert.deepEqual(out.closed, [5]);
    assert.deepEqual(gh.writes.map(w => [w.method, w.path]), [['POST', '/repos/o/r/issues/5/comments'], ['PATCH', '/repos/o/r/issues/5']]);
    assert.match(gh.writes[0].body.body, /Production now serves 4566ace0, checked live by https:\/\/run\/7/);
    assert.equal(gh.writes[1].body.state, 'closed');
  } finally { await gh.close(); }
});

test('bad input is refused before any request', async () => {
  await assert.rejects(() => withEnv({ GITHUB_REPOSITORY: 'o/r', DEPLOY_SHA: 'abc' }, () => main('alert')), /full DEPLOY_SHA/);
  await assert.rejects(() => withEnv({ GITHUB_REPOSITORY: 'o/r', DEPLOY_SHA: SHA }, () => main('delete-everything')), /alert\|resolve/);
});
