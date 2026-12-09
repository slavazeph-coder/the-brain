// The few GitHub REST calls the repository's alert scripts make (scripts/deploy-alert.mjs, scripts/smoke-retry-alert.mjs).
// Environment: GITHUB_TOKEN, and GITHUB_API_URL (set by Actions; tests point it at a local fake).

export async function api(path, { method = 'GET', body } = {}) {
  const base = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, '');
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status} ${(await response.text()).slice(0, 200)}`);
  return response.status === 204 ? null : response.json();
}

/** Every page of a list endpoint (at most 1000 items). `key` names the array in wrapped responses such as check_runs. */
export async function all(path, key) {
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const data = await api(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    const items = key ? data[key] : data;
    out.push(...items);
    if (items.length < 100) break;
  }
  return out;
}

/** Open issues (not pull requests) whose title starts with `prefix`. */
export function openIssuesTitled(issues, prefix) {
  return issues.filter(i => !i.pull_request && i.state === 'open' && i.title.startsWith(prefix));
}

/** Runs `main(mode)` as a command line: never exits non-zero, prints problems as a GitHub error annotation. */
export async function runCli(main, title, mode) {
  try { await main(mode); }
  catch (error) { console.log(`::error title=${title}::${String(error.message || error).replace(/\r?\n/g, ' ')}`); }
}
