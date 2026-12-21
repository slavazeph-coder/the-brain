import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { digest, prepareMapleDraft } from '../../brainsnn-r3f-app/mcp-server/maple-draft.mjs';
import { run } from '../../scripts/world-noca/run.mjs';

const plan = prepareMapleDraft();
const approval = ['--isolated-vm', '--approve', plan.approvalDigest];

test('default and --dry-run only preview the fictional packet and preserve uncertainty', () => {
  const forbid = () => assert.fail('unexpected NOCA call');
  assert.deepEqual(run([], forbid), plan);
  assert.deepEqual(run(['--dry-run'], forbid), plan);
  assert.equal(plan.fictional, true);
  assert.match(plan.fields.XioKitchen, /observed .*11 ft 2 in/);
  assert.match(plan.fields.XioCeiling, /estimated .*32 sq ft/);
  assert.match(plan.fields.XioUpstairs, /^unknown /);
  assert.match(plan.fields.XioReview, /^not-reviewed .*open items/);
  for (const args of [['--approve', plan.approvalDigest], ['--isolated-vm', '--approve', 'old'],
    [...approval, '--url', 'https://example.org'], ['--dry-run', ...approval]]) {
    assert.throws(() => run(args, forbid), /Review the dry run/);
  }
});

function controller(change = () => {}) {
  let lite, url = 'about:blank', revision = 0, status, writes = 0;
  const paths = [];
  const values = Object.keys(plan.fields).map(name => [name, '']);
  function invoke(args) {
    const flag = name => args[args.indexOf('--' + name) + 1];
    assert.equal(args[0], 'task');
    if (args[1] === 'session') {
      assert.equal(args[3], plan.sandbox);
      if (args[2] === 'start') {
        assert.ok(!args.includes('--force'));
        lite = flag('session-id');
        status = 'running';
      } else if (args[2] === 'terminate') status = flag('status');
      else assert.equal(args[2], 'status');
      return { session_id: lite, status };
    }
    assert.deepEqual(args.slice(1, 7), ['send', plan.sandbox, '--service', 'browser', '--method', 'POST']);
    const path = flag('path'), body = JSON.parse(flag('json'));
    const reply = { session_id: lite, status_code: 200, service: 'browser', method: 'POST', path, body: { result: 'ok' } };
    paths.push(path);
    if (path !== '/session/initiate') assert.equal(body.session_id, 'terminalFree');
    switch (path) {
      case '/session/initiate':
        assert.deepEqual(body, {});
        reply.body.session_id = 'terminalFree';
        break;
      case '/navigation/go_to_url':
        assert.equal(body.url, plan.url);
        url = body.url;
        break;
      case '/state/get_current_state':
        revision++;
        reply.body.result = { url, title: 'Maple Court | Grace draft', tab_count: 2,
          current_target_id: null, tabs: [{ target_id: 'session', url }, { target_id: 'init', url: 'about:blank' }],
          interactive_elements: values.map(([name], i) => `*[${10 * revision + i}]<input placeholder=${name} />`).join('\n') };
        break;
      case '/state/get_page_content':
        reply.body.result = 'Readback xiodraft' + digest(values);
        break;
      case '/interaction/input_text':
        assert.equal(body.index, 10 * revision + writes);
        values[writes++][1] = body.text;
        break;
      case '/session/cleanup':
        break;
      default: assert.fail('unexpected route');
    }
    change(reply, writes, url);
    return reply;
  }
  return { invoke, values, paths, status: () => status };
}

test('Lite refreshes indices, verifies the actual text and cleans up without submitting', () => {
  const mock = controller();
  const result = run(approval, mock.invoke);
  assert.deepEqual(mock.values, Object.entries(plan.fields));
  assert.equal(result.readbackDigest, digest(mock.values));
  assert.equal(result.readbackMatched, true);
  assert.equal(result.submitted, false);
  assert.equal(result.hardwareCommands, false);
  assert.equal(result.measurementVerified, false);
  assert.equal(mock.paths.at(-1), '/session/cleanup');
  assert.equal(mock.status(), 'succeeded');
});

for (const [scenario, mutate, expectedWrites] of [
  ['redirect', r => { r.body.result.url = 'https://example.org'; }, 0],
  ['ambiguous field', r => { r.body.result.interactive_elements += '\n[57]<input placeholder=XioIncident />'; }, 0],
  ['unknown tab', r => { r.body.result.tabs[1].url = 'https://example.org'; }, 0],
  ['changed target', (r, n) => { if (n) r.body.result.tabs[0].target_id = 'other'; }, 1],
]) {
  test('refuses ' + scenario, () => {
    const mock = controller((r, n, url) => {
      if (url === plan.url && r.path === '/state/get_current_state') mutate(r, n);
    });
    assert.throws(() => run(approval, mock.invoke));
    assert.equal(mock.paths.filter(path => path === '/interaction/input_text').length, expectedWrites);
    assert.equal(mock.paths.at(-1), '/session/cleanup');
    assert.equal(mock.status(), 'failed');
  });
}

test('bad readback or failed cleanup cannot issue a success receipt', () => {
  for (const route of ['/state/get_page_content', '/session/cleanup', '/interaction/input_text']) {
    const mock = controller((r, writes) => {
      if (writes && r.path === route) {
        if (route === '/state/get_page_content') r.body.result = 'XIODRAFT' + digest([]);
        else r.status_code = 500;
      }
    });
    assert.throws(() => run(approval, mock.invoke), /readback mismatch|Unexpected NOCA/);
    assert.equal(mock.status(), 'failed');
    if (route === '/interaction/input_text') assert.equal(mock.paths.filter(p => p === route).length, 1);
  }
});

test('session replacement cannot trigger cleanup or termination of another session', () => {
  const mock = controller(r => { if (r.path === '/navigation/go_to_url') r.session_id = 'another'; });
  assert.throws(() => run(approval, mock.invoke), /Unexpected NOCA/);
  assert.equal(mock.paths.at(-1), '/navigation/go_to_url');
  assert.equal(mock.status(), 'running');
});

test('optional local Chromium checks the DOM readback without a NOCA session', {
  skip: !process.env.NOCA_TEST_CHROMIUM,
}, async () => {
  const require = createRequire(new URL('../../brainsnn-r3f-app/package.json', import.meta.url));
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ executablePath: process.env.NOCA_TEST_CHROMIUM === 'playwright' ? undefined : process.env.NOCA_TEST_CHROMIUM });
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(plan.url).origin || !['/noca-draft.html', '/draft.js', '/draft.css'].includes(url.pathname)) {
        return route.abort();
      }
      const file = new URL('../../scripts/world-noca/fixture' + url.pathname, import.meta.url);
      return route.fulfill({ path: file.pathname });
    });
    await page.goto(plan.url);
    assert.equal(await page.title(), 'Maple Court | Grace draft');
    assert.equal(await page.locator('a,button,form').count(), 0);
    const check = entries => page.waitForFunction(
      expected => document.querySelector('#receipt').textContent === expected, 'XIODRAFT' + digest(entries), { timeout: 5000 });
    await check(Object.keys(plan.fields).map(key => [key, '']));
    for (const [name, text] of Object.entries(plan.fields)) await page.getByPlaceholder(name).fill(text);
    await check(Object.entries(plan.fields));
  } finally {
    await browser.close();
  }
});
