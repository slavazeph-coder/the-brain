import {scenarios} from './handshake.js';
import {
  MAX_HANDSHAKE_EVIDENCE_BYTES, canonicalizeHandshakeEvidence, createHandshakeEvidence,
  summarizeHandshakeEvidence,
} from './evidence.js';

const comparisons = {
  'tight-delay': {label: '60 ms median reply budget', change: {maxDelayMs: 60}},
  'long-delay': {label: '300 ms median reply budget', change: {maxDelayMs: 300}},
  'wide-jitter': {label: '80 ms jitter budget', change: {maxJitterMs: 80}},
  'all-senses': {label: 'Require five comparable senses', change: {minChannels: 5}},
};
const limitNames = {
  maxDelayMs: ['Median reply budget', ' ms'], maxJitterMs: ['Jitter budget', ' ms'],
  minChannels: ['Minimum comparable senses', ''],
};
const gateLabels = {tag: 'tag comparison', senses: 'shared environment', timing: 'challenge timing', credential: 'demo registration'};

export function mountEvidenceReview(root) {
  root.innerHTML = `
    <summary>Replay &amp; compare policies</summary>
    <div class="rh-policy-inner">
      <p class="rh-note" data-evidence-source></p>
      <label class="rh-scenario"><span>Comparison policy</span><select data-evidence-policy></select></label>
      <dl class="rh-record">
        <dt>Recorded policy</dt><dd data-evidence-original>—</dd>
        <dt>Comparison policy</dt><dd data-evidence-alternative>—</dd>
      </dl>
      <p class="rh-note" data-evidence-limits></p>
      <p class="rh-note" data-evidence-observations></p>
      <p class="rh-verdict" data-evidence-change aria-live="polite"></p>
      <button class="rh-enroll" type="button" data-evidence-download>Download run evidence</button>
      <button class="rh-enroll" type="button" data-evidence-latest hidden>Return to latest run</button>
      <label class="rh-scenario rh-import"><span>Reopen run evidence</span><input type="file" accept=".json,application/json" data-evidence-import></label>
      <p class="rh-note">Attach the downloaded JSON to a shot in the <a href="./splat.html#camera-tour" target="_blank" rel="noopener">walkthrough studio</a>. Each reading and pulse in this file comes from the local simulator.</p>
      <p class="rh-note" aria-live="polite" data-evidence-message></p>
    </div>`;
  const field = key => root.querySelector('[data-evidence-' + key + ']');
  const policy = field('policy'), download = field('download'), latest = field('latest');
  for (const [key, {label}] of Object.entries(comparisons)) policy.add(new Option(label, key));
  let live = null, imported = null, runNumber = 0, request = 0;
  const current = () => imported ?? live;
  function render() {
    const evidence = current();
    if (!evidence) return;
    const selection = comparisons[policy.value];
    const original = summarizeHandshakeEvidence(evidence);
    const alternate = summarizeHandshakeEvidence(evidence, {...evidence.policy, ...selection.change});
    const name = scenarios.find(item => item.id === evidence.scenario).label;
    const source = imported ? 'Reopened run' : 'Latest completed run ' + runNumber;
    field('source').textContent = source + ' · ' + name + ' · challenge ' + evidence.pulses.issued.slice(0, 8);
    field('original').textContent = original.outcome;
    field('alternative').textContent = alternate.outcome;
    const [limit, newValue] = Object.entries(selection.change)[0];
    const [label, unit] = limitNames[limit];
    field('limits').textContent = label + ' · recorded ' + evidence.policy[limit] + unit + ' · comparison ' + newValue + unit + '.';
    field('observations').textContent = 'Same eight pulses and sensor traces. Median delay ' + original.medianDelayMs.toFixed(1) +
      ' ms · jitter ' + original.jitterMs.toFixed(1) + ' ms · ' + original.comparableChannels + ' comparable channels.';
    const changed = Object.keys(gateLabels).filter(key => original.checks[key] !== alternate.checks[key]);
    const changedGates = changed.map(key => gateLabels[key] + ' (' + original.checks[key] + ' → ' + alternate.checks[key] + ')');
    field('change').textContent = changed.length ? 'Changed ' + changedGates.join(', ') + '.' : 'Both policies give the same gate decisions.';
    latest.hidden = !imported;
  }
  policy.addEventListener('change', render);
  download.addEventListener('click', () => {
    const evidence = current();
    if (!evidence) return;
    const file = new Blob([JSON.stringify(evidence) + '\n'], {type: 'application/json'});
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = 'handshake-' + evidence.scenario + '-' + evidence.pulses.issued.slice(0, 8) + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });
  latest.addEventListener('click', () => {
    request++;
    imported = null;
    field('message').textContent = '';
    render();
  });
  const input = field('import');
  input.addEventListener('change', async () => {
    const file = input.files[0];
    const attempt = ++request;
    input.value = '';
    if (!file) return;
    try {
      if (!file.size || file.size > MAX_HANDSHAKE_EVIDENCE_BYTES) throw Error('Choose a handshake JSON file up to 64 KiB.');
      const raw = JSON.parse(await file.text());
      const normalized = canonicalizeHandshakeEvidence(raw);
      if (attempt !== request) return;
      imported = normalized;
      render();
      field('message').textContent = 'Reopened the recorded pulses and tag readings.';
    } catch (error) {
      if (attempt === request) field('message').textContent = error instanceof SyntaxError ? 'Choose a valid handshake JSON file.' : error.message;
    }
  });
  return (result, number) => {
    live = createHandshakeEvidence(result);
    runNumber = number;
    if (!imported) render();
  };
}
