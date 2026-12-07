// Say so when production is not running main. Railway deploys a main commit only when every GitHub Actions run on it
// passed ("Wait for CI"); otherwise it skips the deploy, reports the deployment as "failure" and production stays on
// an older commit without anyone being told. .github/workflows/brainsnn-live-verify.yml runs this:
//
//   node scripts/deploy-alert.mjs alert     # a production deploy was not made: open (or add to) one issue
//   node scripts/deploy-alert.mjs resolve   # a production deploy was verified live: close that issue
//
// Environment: GITHUB_TOKEN (issues: write, checks: read), GITHUB_REPOSITORY, DEPLOY_SHA, RUN_URL, and
// GITHUB_API_URL (set by Actions). It never exits non-zero for an API problem: Railway reads this run's result too,
// and a red run could hold back a manual redeploy of the same commit. Problems are printed as ::error:: instead.

export const TITLE = 'Production deploy skipped';
const FAILED = new Set(['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure']);

/** The check runs on the commit that made Railway skip it, one per name, with a link. */
export function failedChecks(checkRuns) {
  const byName = new Map();
  for (const run of checkRuns) if (run.status === 'completed' && FAILED.has(run.conclusion)) byName.set(run.name, { name: run.name, conclusion: run.conclusion, url: run.html_url || run.details_url || '' });
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The issue (or comment) text for a deploy Railway did not make. */
export function alertText({ sha, failed, runUrl, repo }) {
  const short = sha.slice(0, 8);
  const commit = repo ? `[${short}](https://github.com/${repo}/commit/${sha})` : short;
  const lines = [`Railway did not deploy ${commit} to production, so www.brainsnn.com still runs an older commit.`, ''];
  if (failed.length) {
    lines.push('Railway waits for every GitHub Actions run on a commit and skips the deploy when one fails. These failed:', '');
    for (const f of failed) lines.push(`- ${f.url ? `[${f.name}](${f.url})` : f.name} (${f.conclusion.replace('_', ' ')})`);
    lines.push('', 'To get it live:', '',
      '1. Open each failed run. If the change broke something, fix it and merge the fix: the next deploy carries both.',
      '2. If it failed on its own (a slow or stuck runner), press **Re-run failed jobs**.',
      '3. Once the checks pass, deploy the latest commit from the service in Railway if it still shows this deploy as skipped.');
  } else {
    lines.push('No GitHub check on this commit failed, so the Railway build or start failed.', '',
      'Open this deployment in Railway and read its build and deploy logs. Production keeps serving the last good deploy meanwhile.');
  }
  lines.push('', `Reported by ${runUrl || 'the live deploy check'}. This issue closes itself when a later production deploy is verified live.`);
  return { title: `${TITLE}: ${short} is not live`, body: lines.join('\n') };
}

/** Open issues this script opened earlier (pull requests excluded). */
export function openAlerts(issues) {
  return issues.filter(i => !i.pull_request && i.state === 'open' && i.title.startsWith(`${TITLE}:`));
}

export function resolvedText({ sha, runUrl }) {
  return `Production now serves ${sha.slice(0, 8)}, checked live by ${runUrl || 'the live deploy check'}. Closing.`;
}

async function api(path, { method = 'GET', body } = {}) {
  const base = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, '');
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status} ${(await response.text()).slice(0, 200)}`);
  return response.status === 204 ? null : response.json();
}

async function all(path, key) {
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const data = await api(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    const items = key ? data[key] : data;
    out.push(...items);
    if (items.length < 100) break;
  }
  return out;
}

export async function main(mode, env = process.env) {
  const repo = env.GITHUB_REPOSITORY, sha = env.DEPLOY_SHA, runUrl = env.RUN_URL || '';
  if (!repo || !/^[0-9a-f]{40}$/.test(sha || '') || !['alert', 'resolve'].includes(mode)) throw new Error('Usage: GITHUB_REPOSITORY, a full DEPLOY_SHA and alert|resolve.');
  const open = openAlerts(await all(`/repos/${repo}/issues?state=open`));
  if (mode === 'resolve') {
    for (const issue of open) {
      await api(`/repos/${repo}/issues/${issue.number}/comments`, { method: 'POST', body: { body: resolvedText({ sha, runUrl }) } });
      await api(`/repos/${repo}/issues/${issue.number}`, { method: 'PATCH', body: { state: 'closed', state_reason: 'completed' } });
      console.log(`Closed #${issue.number}: ${issue.title}`);
    }
    if (!open.length) console.log('No open deploy issue to close.');
    return { closed: open.map(i => i.number) };
  }
  const failed = failedChecks(await all(`/repos/${repo}/commits/${sha}/check-runs`, 'check_runs'));
  const { title, body } = alertText({ sha, failed, runUrl, repo });
  if (open.length) {
    await api(`/repos/${repo}/issues/${open[0].number}/comments`, { method: 'POST', body: { body: `**${title}**\n\n${body}` } });
    console.log(`Added to #${open[0].number}: ${title}`);
    return { commented: open[0].number, failed };
  }
  const issue = await api(`/repos/${repo}/issues`, { method: 'POST', body: { title, body } });
  console.log(`Opened #${issue.number}: ${title}`);
  return { opened: issue.number, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try { await main(process.argv[2]); }
  catch (error) { console.log(`::error title=Deploy alert::${String(error.message || error).replace(/\r?\n/g, ' ')}`); }
}
