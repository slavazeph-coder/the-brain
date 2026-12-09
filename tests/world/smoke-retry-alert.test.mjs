import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { earlierCounts, main, reportText, retriesIn, TITLE } from '../../scripts/smoke-retry-alert.mjs';

const SHA = '4566ace05fcb1d2de4f81cf8d24d602fb381ec29';
// The exact warning tests/world/retry_transient.py prints, as GitHub stores it on the job's check run.
const retried = (smoke, first = 'playwright._impl._errors.TimeoutError: Page.wait_for_function: Timeout 30000ms exceeded.') => ({
  annotation_level: 'warning', title: `Smoke retried: ${smoke}`,
  message: `${smoke} failed because Playwright timed out waiting, so it runs once more. First attempt: ${first}`,
});
const node20 = { annotation_level: 'warning', title: '', message: 'Node.js 20 is deprecated.' };
const job = (id, name, conclusion = 'success') => ({ id, name, conclusion, html_url: `https://github.com/o/r/actions/runs/1/job/${id}`, check_run_url: `https://api.github.com/repos/o/r/check-runs/${id}` });

test('a run\'s retries: only retry warnings, one per smoke and job', () => {
  const jobs = [job(1, 'world-checks / world-contracts'), job(2, 'world-checks / dynamic-preview-contracts', 'failure'), job(3, 'build')];
  const notes = new Map([[1, [node20, retried('walk_browser_smoke.py'), retried('walk_browser_smoke.py')]], [2, [retried('fourd_preview_browser_smoke.py')]], [3, [node20]]]);
  assert.deepEqual(retriesIn(jobs, notes).map(r => [r.smoke, r.job, r.conclusion]),
    [['fourd_preview_browser_smoke.py', 'world-checks / dynamic-preview-contracts', 'failure'], ['walk_browser_smoke.py', 'world-checks / world-contracts', 'success']]);
  assert.deepEqual(retriesIn(jobs, new Map([[3, [node20]]])), []);
});

test('the report counts each smoke across earlier reports and says what a repeat means', () => {
  const earlier = earlierCounts(['<!-- smoke-retried: walk_browser_smoke.py -->\n- x', 'text <!-- smoke-retried: walk_browser_smoke.py --> <!-- smoke-retried: other.py -->', null]);
  assert.deepEqual([...earlier], [['walk_browser_smoke.py', 2], ['other.py', 1]]);
  const retries = retriesIn([job(1, 'world-checks / world-contracts'), job(2, 'world-checks / spatial', 'failure')],
    new Map([[1, [retried('walk_browser_smoke.py')]], [2, [retried('studio_browser_smoke.py')]]]));
  const { title, body } = reportText({ retries, earlier, sha: SHA, runUrl: 'https://run/9', repo: 'o/r' });
  assert.equal(title, TITLE);
  assert.match(body, /second try on main at \[4566ace0\]\(https:\/\/github\.com\/o\/r\/commit\/4566ace0/);
  assert.match(body, /\*\*walk_browser_smoke\.py\*\* in \[world-checks \/ world-contracts\]\([^)]+\), job passed\. \*\*Retry number 3 since this issue opened\.\*\*/);
  assert.match(body, /\*\*studio_browser_smoke\.py\*\* .*job ended "failure"\. First retry since this issue opened\./);
  assert.match(body, /First attempt: playwright\._impl\._errors\.TimeoutError/);
  assert.equal(earlierCounts([body]).get('walk_browser_smoke.py'), 1, 'each report leaves one marker per smoke for the next count');
  assert.match(body, /never when it saw a wrong value/);
});

/** A fake GitHub REST API: canned jobs, annotations, issues and comments; every write recorded. */
async function fakeGitHub({ jobs = [], annotations = {}, issues = [], comments = {} } = {}) {
  const writes = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const first = url.searchParams.get('page') === '1';
      const reply = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      assert.equal(req.headers.authorization, 'Bearer test-token');
      if (req.method !== 'GET') writes.push({ method: req.method, path: url.pathname, body: JSON.parse(raw || '{}') });
      let m;
      if (req.method === 'GET' && url.pathname === '/repos/o/r/actions/runs/77/jobs') return reply(200, { jobs: first ? jobs : [] });
      if (req.method === 'GET' && (m = url.pathname.match(/^\/repos\/o\/r\/check-runs\/(\d+)\/annotations$/))) return reply(200, first ? annotations[m[1]] || [] : []);
      if (req.method === 'GET' && url.pathname === '/repos/o/r/issues') return reply(200, first ? issues : []);
      if (req.method === 'GET' && (m = url.pathname.match(/^\/repos\/o\/r\/issues\/(\d+)\/comments$/))) return reply(200, first ? comments[m[1]] || [] : []);
      if (req.method === 'POST' && url.pathname === '/repos/o/r/issues') return reply(201, { number: 41 });
      if (req.method === 'POST' && /\/comments$/.test(url.pathname)) return reply(201, {});
      return reply(404, { message: 'not here' });
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const env = { GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_TOKEN: 'test-token', GITHUB_REPOSITORY: 'o/r', RUN_ID: '77', RUN_URL: 'https://run/77', HEAD_SHA: SHA };
  return { writes, env, close: () => new Promise(r => server.close(r)) };
}

async function withEnv(env, fn) {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  try { return await fn(); } finally { for (const k of Object.keys(env)) delete process.env[k]; Object.assign(process.env, saved); }
}

test('a run without retries writes nothing', async () => {
  const gh = await fakeGitHub({ jobs: [job(5, 'build')], annotations: { 5: [node20] } });
  try {
    const out = await withEnv(gh.env, () => main());
    assert.deepEqual(out.retries, []);
    assert.deepEqual(gh.writes, []);
  } finally { await gh.close(); }
});

test('the first retry opens one issue; later ones add to it with a running count', async () => {
  const gh = await fakeGitHub({ jobs: [job(5, 'world-checks / world-contracts')], annotations: { 5: [retried('walk_browser_smoke.py')] },
    issues: [{ number: 3, state: 'open', title: 'Browser smoke notes' }, { number: 4, state: 'open', title: TITLE, pull_request: {} }] });
  try {
    const out = await withEnv(gh.env, () => main());
    assert.equal(out.opened, 41);
    assert.deepEqual(gh.writes.map(w => [w.method, w.path]), [['POST', '/repos/o/r/issues']]);
    assert.equal(gh.writes[0].body.title, TITLE);
    assert.match(gh.writes[0].body.body, /walk_browser_smoke\.py.*First retry since this issue opened/);
  } finally { await gh.close(); }
  const again = await fakeGitHub({ jobs: [job(6, 'world-checks / world-contracts')], annotations: { 6: [retried('walk_browser_smoke.py')] },
    issues: [{ number: 41, state: 'open', title: TITLE, body: '<!-- smoke-retried: walk_browser_smoke.py -->' }],
    comments: { 41: [{ body: '<!-- smoke-retried: walk_browser_smoke.py -->' }] } });
  try {
    const out = await withEnv(again.env, () => main());
    assert.equal(out.commented, 41);
    assert.deepEqual(again.writes.map(w => [w.method, w.path]), [['POST', '/repos/o/r/issues/41/comments']]);
    assert.match(again.writes[0].body.body, /Retry number 3 since this issue opened/);
  } finally { await again.close(); }
});

test('bad input is refused before any request', async () => {
  await assert.rejects(() => withEnv({ GITHUB_REPOSITORY: 'o/r', RUN_ID: 'latest' }, () => main()), /numeric RUN_ID/);
});
