import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { digest, prepareMapleDraft } from '../../brainsnn-r3f-app/mcp-server/maple-draft.mjs';

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function noca(args) {
  // Neither a shell command nor an operator-supplied executable or target.
  try {
    const stdout = execFileSync('noca', args, {
      encoding: 'utf8', shell: false, timeout: 45_000, maxBuffer: 8 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(stdout);
  } catch {
    // Never copy controller output, screenshots or credentials into logs.
    throw new Error('NOCA failed or timed out. Inspect the isolated VM and session before running again.');
  }
}

function checkedTab(state, url, expectedTarget) {
  const tabs = state?.tabs;
  // Linux shared Chromium may retain a second, empty startup tab.
  check(state?.url === url && Array.isArray(tabs) && tabs.length === state.tab_count &&
    tabs.length >= 1 && tabs.length <= 2 && tabs.every(t => t.url === 'about:blank' || t.url === url),
  'Unexpected browser state. Use a clean, isolated VM.');
  if (url === 'about:blank') return;
  const current = tabs.filter(t => t.url === url);
  const target = current[0]?.target_id;
  check(current.length === 1 && typeof target === 'string' && target &&
    (state.current_target_id == null || state.current_target_id === target) &&
    (!expectedTarget || target === expectedTarget), 'Ambiguous or changed browser target.');
  return target;
}

function fieldIndex(state, name) {
  // Browser-use renders indexed DOM lines, for example [42]<input placeholder=XioKitchen />.
  const lines = String(state.interactive_elements).split('\n');
  const indices = [];
  for (const line of lines) {
    const element = line.match(/\[(\d{1,9})\]\s*<input\b([^>]*)>/i);
    if (!element) continue;
    const marker = element[2].match(/\bplaceholder=["']?(Xio[A-Za-z]+)["']?(?=\s|\/|$)/);
    if (marker?.[1] === name) indices.push(Number(element[1]));
  }
  check(indices.length === 1, 'Expected one identifiable draft field. Stopping before typing.');
  return indices[0];
}

function checkReadback(content, values) {
  const expected = digest(values);
  const matches = String(content).toLowerCase().match(/xiodraft[a-f0-9]{64}\b/g);
  check(matches?.length === 1 && matches[0] === 'xiodraft' + expected, 'Draft readback mismatch.');
  return expected;
}

// Only the local operator CLI supplies a real transport. Tests use an in-memory Lite double.
export function run(args, invoke = noca) {
  const plan = prepareMapleDraft();
  if (!args.length || (args.length === 1 && args[0] === '--dry-run')) return plan;
  check(args.length === 3 && args[0] === '--isolated-vm' && args[1] === '--approve' &&
    args[2] === plan.approvalDigest, 'Review the dry run and approve that exact plan on an isolated VM.');

  const lite = randomUUID();
  const session = (action, ...flags) => invoke(['task', 'session', action, plan.sandbox, ...flags]);
  const started = session('start', '--session-id', lite);
  check(started?.session_id === lite && started.status === 'running', 'Could not confirm a new Lite session.');
  let browser;
  let complete = false;
  let owned = true;
  function post(path, fields = {}) {
    const request = browser ? { session_id: browser, ...fields } : fields;
    const reply = invoke(['task', 'send', plan.sandbox, '--service', 'browser', '--method', 'POST',
      '--path', path, '--json', JSON.stringify(request), '--timeout', '15']);
    owned = reply?.session_id === lite;
    check(owned && reply.service === 'browser' && reply.method === 'POST' && reply.path === path &&
      reply.status_code === 200 && reply.body, 'Unexpected NOCA session or response. Inspect the VM.');
    return reply.body;
  }

  try {
    try {
      const id = post('/session/initiate').session_id;
      check(typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id), 'Invalid browser session.');
      browser = id;
      const state = () => post('/state/get_current_state').result;
      const read = () => post('/state/get_page_content').result;
      checkedTab(state(), 'about:blank');
      post('/navigation/go_to_url', { url: plan.url });
      const values = Object.entries(plan.fields);
      const empty = values.map(([key]) => [key, '']);
      const target = checkedTab(state(), plan.url);
      checkReadback(read(), empty);
      for (const [name, text] of values) {
        const page = state();
        checkedTab(page, plan.url, target);
        check(page.title === 'Maple Court | Grace draft', 'Wrong draft page.');
        post('/interaction/input_text', { index: fieldIndex(page, name), text });
      }
      checkedTab(state(), plan.url, target);
      const readbackDigest = checkReadback(read(), values);
      complete = true;
      return { ...plan, mode: 'isolated-draft', sessionId: lite, readbackDigest, readbackMatched: true };
    } finally {
      if (browser && owned) post('/session/cleanup');
    }
  } catch (error) {
    complete = false;
    throw error;
  } finally {
    if (owned) {
      const current = session('status', '--limit', '1');
      check(current?.session_id === lite && current.status === 'running', 'Lite session changed. Inspect the VM.');
      const status = complete ? 'succeeded' : 'failed';
      const ended = session('terminate', '--status', status);
      check(ended?.session_id === lite && ended.status === status, 'Could not verify Lite session termination.');
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(run(process.argv.slice(2)), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
