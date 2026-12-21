/**
 * One set of queries for the static first paint and for checks against the
 * public server. No user input, cookies, private link or model call is needed.
 */
export const WALKTHROUGH = Object.freeze([
  { id: 'service', label: 'Boiler visit', question: 'What did the last boiler service cost?', name: 'get_history', args: { asset_id: 'as-boiler' } },
  { id: 'water', label: 'Water valves', question: 'Which valves are recorded for 4B?', name: 'find_shutoff', args: { utility: 'water', unit: '4B' } },
  { id: 'warranty', label: 'Warranty', question: 'Is the water heater still covered?', name: 'find_asset', args: { query: 'water heater' } },
  { id: 'brief', label: 'Next visit', question: 'What should the contractor document?', name: 'get_claim_packet', args: { packet_id: 'demo-maple-court-loss-2026-12-15' } },
]);

/** @param {string} date */
function shortDate(date) {
  return new Date(date.slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-US', {
    timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric',
  });
}

/** @param {string} id @param {any} record */
export function previewFacts(id, record) {
  if (id === 'service') {
    if (record.assetId !== 'as-boiler') throw new Error('Unexpected service record');
    return record.events.slice(0, 2).map((event) => ({
      status: event.status,
      title: [shortDate(event.at), event.cost].filter(Boolean).join(' · '),
      text: event.what,
      proof: event.evidence ? [event.by, event.evidence].join(' · ') : event.basis,
    }));
  }
  if (id === 'water') {
    return ['sh-4b-fixtures', 'sh-riser-b'].map((key) => {
      const valve = record.shutoffs.find((item) => item.id === key);
      return {
        title: valve.label, status: valve.location.status,
        text: valve.location.value ?? valve.location.next,
        proof: valve.location.evidence || valve.location.basis || '',
      };
    });
  }
  if (id === 'warranty') {
    const { model, installed, warranty } = record.matches.find((item) => item.id === 'as-water-heater').facts;
    return [
      { title: 'Warranty', status: warranty.status, text: warranty.value ?? warranty.next, proof: warranty.basis || warranty.evidence || '' },
      { title: 'Model ' + model.value, status: model.status, text: 'Model number on file.', proof: model.evidence || model.basis || '' },
      { title: 'Installed', status: installed.status, text: installed.value ?? installed.next, proof: installed.evidence || installed.basis || '' },
    ];
  }
  if (id === 'brief' && record.packet?.demo === true && record.packet.id === WALKTHROUGH[3].args.packet_id) {
    const repair = record.timeline.find((item) => item.id === 'tl-repair');
    const cabinet = record.evidence.find((item) => item.id === 'ev-4b-cabinet');
    const room = record.rooms.find((item) => item.unit === '4B');
    const ceiling = record.approvals.find((item) => item.id === 'ap-ceiling');
    if (cabinet.status !== 'missing' || room.size.status !== 'unknown' || ceiling.status !== 'pending') {
      throw new Error('This draft needs a new review');
    }
    return [
      { title: '4B repair · ' + shortDate(repair.at), status: repair.status, text: repair.what, proof: repair.evidence || repair.basis },
      { title: cabinet.item, status: 'unknown', text: cabinet.need, proof: room.size.next },
      { title: 'Owner approval · 3B kitchen', status: 'pending', text: ceiling.what, proof: 'Do not proceed. ' + ceiling.next },
    ];
  }
  throw new Error('Unknown example');
}

/** @param {typeof WALKTHROUGH[number]} example @param {typeof fetch} [request] */
export async function readDemo(example, request = fetch) {
  const response = await request('/mcp', {
    method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store',
    signal: AbortSignal.timeout(6000),
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: example.name, arguments: example.args } }),
  });
  if (!response.ok) throw new Error('Could not read the demo');
  const message = await response.json();
  const data = message?.result?.structuredContent;
  if (message?.error || message?.id !== 1 || message?.result?.isError || data?.source?.demo !== true || data.source.id !== 'demo-maple-court') {
    throw new Error('Unexpected response');
  }
  return previewFacts(example.id, data);
}

// Display only the pre-rendered example, even when the host is serving a
// different revision. Never place a connector response in the DOM.
if (typeof document !== 'undefined') {
  const preview = document.querySelector('[data-maple]');
  for (const button of preview?.querySelectorAll('button[data-check-demo]') || []) {
    const example = WALKTHROUGH.find((item) => item.id === button.getAttribute('data-check-demo'));
    const panel = button.closest('article');
    const status = panel?.querySelector('[role="status"]');
    if (!example || !status || !(button instanceof HTMLButtonElement)) continue;
    button.hidden = false;
    button.addEventListener('click', async () => {
      button.disabled = true;
      status.textContent = 'Checking the demo record…';
      try {
        const facts = await readDemo(example);
        const rows = Array.from(panel?.querySelectorAll('[data-fact]') || []);
        const matched = rows.length === facts.length && facts.every((fact, i) => {
          const fields = rows[i].querySelectorAll('[data-value]');
          return [fact.status, fact.title, fact.text, fact.proof].every((value, j) => fields[j]?.textContent === value);
        });
        status.textContent = matched ? 'Matches the live demo record.' : 'The demo changed. Reload before using this example.';
      } catch {
        status.textContent = 'Live check unavailable. Showing the saved example.';
      } finally {
        button.disabled = false;
      }
    });
  }
}
