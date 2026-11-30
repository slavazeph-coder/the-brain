// BrainSNN status: the public checks a visitor's browser can run itself. Each check reads only public, unauthenticated
// endpoints (/healthz and /api/world/v1/status) and says exactly what it measured. docs/enterprise-readiness.md.

export const CHECKS = [
  { id: 'website', name: 'Website and Workspace', url: '/healthz',
    judge: (response, body) => response.ok && body?.status === 'ok' ? ['up', 'Responding.'] : ['down', `Answered ${response.status}.`] },
  { id: 'projects', name: 'Project API and database', url: '/api/world/v1/status',
    judge: (response, body) => response.ok && body?.available === true ? ['up', 'Projects can be read and saved.'] : ['down', 'Project storage is not available.'] },
  { id: 'files', name: 'Large-file storage', url: '/api/world/v1/status',
    judge: (response, body) => {
      if (!response.ok) return ['down', 'Its status could not be read.'];
      const storage = body?.object_storage;
      if (storage?.configuration_invalid) return ['down', 'Its configuration is invalid.'];
      return storage?.configured ? ['up', 'Configured. Uploads of large captures are accepted.'] : ['down', 'Not configured.'];
    } },
];

const WORDS = { up: 'Working', down: 'Not working', unknown: 'Not checked' };

/** Runs every check; endpoints shared by two checks are fetched once. Never throws. */
export async function runChecks(fetchImpl = fetch, timeoutMs = 8000) {
  const answers = new Map();
  const read = url => {
    if (!answers.has(url)) {
      answers.set(url, (async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const started = Date.now();
        try {
          const response = await fetchImpl(url, { cache: 'no-store', signal: controller.signal, headers: { Accept: 'application/json' } });
          let body = null; try { body = await response.json(); } catch { /* not JSON: judged as not working */ }
          return { response, body, ms: Date.now() - started };
        } catch { return null; } finally { clearTimeout(timer); }
      })());
    }
    return answers.get(url);
  };
  return Promise.all(CHECKS.map(async check => {
    const answer = await read(check.url);
    if (!answer) return { id: check.id, name: check.name, state: 'down', detail: 'No answer within 8 seconds.', ms: null };
    const [state, detail] = check.judge(answer.response, answer.body);
    return { id: check.id, name: check.name, state, detail, ms: answer.ms };
  }));
}

export function headline(results) {
  const down = results.filter(r => r.state === 'down').length;
  if (!down) return 'Every checked service is working.';
  return down === results.length ? 'BrainSNN is not working right now.' : `${down} of ${results.length} services are not working.`;
}

function render(results, at) {
  const list = document.getElementById('status-list');
  list.replaceChildren(...results.map(r => {
    const li = document.createElement('li');
    li.className = `status-item is-${r.state}`;
    li.dataset.check = r.id;
    const name = document.createElement('strong'); name.textContent = r.name;
    const state = document.createElement('span'); state.className = 'status-state'; state.textContent = WORDS[r.state];
    const detail = document.createElement('span'); detail.className = 'status-detail';
    detail.textContent = r.ms === null ? r.detail : `${r.detail} ${r.ms} ms.`;
    li.append(name, state, detail);
    return li;
  }));
  document.getElementById('status-headline').textContent = headline(results);
  document.getElementById('status-checked').textContent = `Checked at ${at.toLocaleTimeString()} from your browser. Next check in a minute.`;
  document.documentElement.dataset.status = results.every(r => r.state === 'up') ? 'up' : 'down';
}

async function cycle() { render(await runChecks(), new Date()); }

if (typeof document !== 'undefined' && document.getElementById('status-list')) {
  cycle();
  setInterval(() => { if (!document.hidden) cycle(); }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) cycle(); });
}
