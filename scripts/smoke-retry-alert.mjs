// Say so when a browser smoke needed its second try on main. tests/world/retry_transient.py gives a smoke one more try
// when it was slow or hung, and marks it with a "Smoke retried: <name>" warning. On a pull request that warning is in
// front of the author; on main nobody reads it, so a smoke that keeps needing a retry (a real race, not a slow runner)
// would stay hidden. .github/workflows/smoke-retry-report.yml runs this after each release-check run on main:
//
//   node scripts/smoke-retry-alert.mjs
//
// It finds the run's retry warnings and adds them to one open issue, with how often each smoke has needed a retry
// since that issue opened. Environment: GITHUB_TOKEN (actions: read, checks: read, issues: write), GITHUB_REPOSITORY,
// RUN_ID and RUN_URL (the checked run), HEAD_SHA, GITHUB_API_URL. Like deploy-alert.mjs it never exits non-zero.

import { all, api, openIssuesTitled, runCli } from './github-rest.mjs';

export const TITLE = 'Browser smoke retried on main';
const PREFIX = 'Smoke retried: ';
const marker = smoke => `<!-- smoke-retried: ${smoke} -->`;

/** The retries in one run: one entry per smoke and job, from the jobs and their check-run annotations. */
export function retriesIn(jobs, annotationsByJob) {
  const seen = new Map();
  for (const job of jobs) {
    for (const a of annotationsByJob.get(job.id) || []) {
      if (!String(a.title || '').startsWith(PREFIX)) continue;
      const smoke = a.title.slice(PREFIX.length).trim();
      const key = `${job.name}\n${smoke}`;
      if (!seen.has(key)) seen.set(key, { smoke, job: job.name, jobUrl: job.html_url || '', conclusion: job.conclusion || 'unknown', message: String(a.message || '').trim() });
    }
  }
  return [...seen.values()].sort((a, b) => a.smoke.localeCompare(b.smoke) || a.job.localeCompare(b.job));
}

/** How often each smoke was reported before, counted from the markers in an issue's body and comments. */
export function earlierCounts(texts) {
  const counts = new Map();
  for (const text of texts) for (const m of String(text || '').matchAll(/<!-- smoke-retried: (.+?) -->/g)) counts.set(m[1], (counts.get(m[1]) || 0) + 1);
  return counts;
}

/** The issue (or comment) text for one run's retries. */
export function reportText({ retries, earlier = new Map(), sha, runUrl, repo }) {
  const short = (sha || '').slice(0, 8);
  const commit = repo && sha ? `[${short}](https://github.com/${repo}/commit/${sha})` : short || 'main';
  const lines = [`Browser smokes needed a second try on main at ${commit} (${runUrl || 'the release checks'}).`, ''];
  for (const r of retries) {
    const times = (earlier.get(r.smoke) || 0) + 1;
    const job = r.jobUrl ? `[${r.job}](${r.jobUrl})` : r.job;
    lines.push(marker(r.smoke),
      `- **${r.smoke}** in ${job}, job ${r.conclusion === 'success' ? 'passed' : `ended "${r.conclusion}"`}. ` +
      `${times === 1 ? 'First retry since this issue opened.' : `**Retry number ${times} since this issue opened.**`}`,
      `  ${r.message || 'No message.'}`);
  }
  lines.push('', 'A retry only happens when the first try was slow or hung, never when it saw a wrong value. One retry is a slow runner.',
    'The same smoke here again means it waits for something that sometimes never comes: fix that wait or race, then close this issue.');
  return { title: TITLE, body: lines.join('\n') };
}

export async function main(_mode, env = process.env) {
  const repo = env.GITHUB_REPOSITORY, runId = env.RUN_ID, runUrl = env.RUN_URL || '', sha = env.HEAD_SHA || '';
  if (!repo || !/^\d+$/.test(runId || '')) throw new Error('Usage: GITHUB_REPOSITORY and a numeric RUN_ID.');
  const jobs = await all(`/repos/${repo}/actions/runs/${runId}/jobs?filter=latest`, 'jobs');
  const annotationsByJob = new Map();
  for (const job of jobs) {
    const checkRun = String(job.check_run_url || '').match(/\/check-runs\/(\d+)$/)?.[1] || job.id;
    annotationsByJob.set(job.id, await all(`/repos/${repo}/check-runs/${checkRun}/annotations`));
  }
  const retries = retriesIn(jobs, annotationsByJob);
  if (!retries.length) { console.log('No browser smoke needed a retry in this run.'); return { retries }; }
  const open = openIssuesTitled(await all(`/repos/${repo}/issues?state=open`), TITLE);
  if (open.length) {
    const issue = open[0];
    const comments = await all(`/repos/${repo}/issues/${issue.number}/comments`);
    const { body } = reportText({ retries, earlier: earlierCounts([issue.body, ...comments.map(c => c.body)]), sha, runUrl, repo });
    await api(`/repos/${repo}/issues/${issue.number}/comments`, { method: 'POST', body: { body } });
    console.log(`Added ${retries.length} retried smoke(s) to #${issue.number}.`);
    return { retries, commented: issue.number };
  }
  const { title, body } = reportText({ retries, sha, runUrl, repo });
  const issue = await api(`/repos/${repo}/issues`, { method: 'POST', body: { title, body } });
  console.log(`Opened #${issue.number}: ${retries.length} retried smoke(s).`);
  return { retries, opened: issue.number };
}

if (import.meta.url === `file://${process.argv[1]}`) await runCli(main, 'Smoke retry alert', process.argv[2]);
