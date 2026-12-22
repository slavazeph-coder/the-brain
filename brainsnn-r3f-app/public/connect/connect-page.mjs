// Shared script for the XIO Connect pages: copy buttons, the demo address for
// the site the page is served from, the sign-up form and the registry lookup.
// Without it the pages still read correctly; the form says to email instead,
// and the lookup shows the answer printed on the page.

const FALLBACK = 'hello@brainsnn.com';

// A sign-up's answers, as labelled lines ahead of the person's own words, so one
// reply can quote them. They go in the waitlist's existing details field (at
// most 1000 characters); nothing new is collected or stored.
export const JOIN_FIELDS = Object.freeze([['role', 'Role'], ['buildings', 'Buildings'], ['software', 'Property software'], ['assistant', 'Assistant'], ['branches', 'Branches'], ['jobs', 'Water losses a month']]);

/** @param {(name: string) => unknown} get @param {unknown} [details] */
export function joinDetails(get, details = '') {
  const lines = JOIN_FIELDS
    .map(([name, label]) => [label, String(get(name) || '').replace(/\s+/g, ' ').trim()])
    .filter(([, value]) => value)
    .map(([label, value]) => `${label}: ${value}`);
  return [...lines, String(details || '').trim()].filter(Boolean).join('\n').slice(0, 1000);
}

/** The JSON body /api/world/waitlist accepts. @param {(name: string) => unknown} get */
export function joinBody(get) {
  const text = (/** @type {string} */ name) => String(get(name) || '').trim();
  return {
    email: text('email'),
    name: text('name'),
    company: text('company'),
    use_case: text('use_case'),
    monthly_volume: '',
    details: joinDetails(get, get('details')),
    source: text('source'),
    consent: get('consent') === 'yes',
    website: String(get('website') || ''),
  };
}

/** @param {number} status @param {any} data */
export function failureMessage(status, data) {
  if (status === 429) return 'Too many sign-ups from this network. Please try again in an hour.';
  if (data && typeof data.error === 'string' && data.error.length < 300) return data.error;
  return `Sign-up is not available right now. Please email ${FALLBACK}.`;
}

/** @param {HTMLFormElement} form */
export function mountJoin(form, { fetchImpl = globalThis.fetch } = {}) {
  const status = /** @type {HTMLElement} */ (form.querySelector('[data-join-status]'));
  const button = /** @type {HTMLButtonElement} */ (form.querySelector('button[type=submit]'));
  const say = (/** @type {string} */ text, /** @type {string} */ kind) => {
    status.textContent = text;
    status.className = `status ${kind === 'done' ? 'ok' : kind === 'error' ? 'error' : ''}`.trim();
  };
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const values = new FormData(form);
    button.disabled = true;
    say('Sending…', 'pending');
    try {
      const response = await fetchImpl('/api/world/waitlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(joinBody((name) => values.get(name))),
      });
      let data = null;
      try { data = await response.json(); } catch { /* a proxy error page is not JSON */ }
      if (response.status === 202) {
        for (const field of form.querySelectorAll('input,select,textarea,button')) /** @type {HTMLInputElement} */ (field).disabled = true;
        say(data?.message || 'Thanks. We will email you.', 'done');
        return;
      }
      say(failureMessage(response.status, data), 'error');
    } catch {
      say(`Could not reach BrainSNN. Check your connection or email ${FALLBACK}.`, 'error');
    }
    button.disabled = false;
  });
}

// The registry lookup on /connect/verified/: an id in, the record's status and
// the criteria it meets out. The page generator prints lookupView's answer for
// the demo packet, so the printed answer and the form's answer read the same.

/** The label colour each status takes. */
export const LOOKUP_TONES = Object.freeze({ verified: 'observed', unverified: 'estimated', revoked: 'unknown', demo: 'unknown', 'not-listed': 'unknown', error: 'unknown' });

/**
 * The registry's rule for an id, and what it says about one that breaks it.
 * The form checks it first: a network filter can stop an id with a slash or
 * dots on its way, and then the registry never gets to explain. The registry
 * keeps its own copy (src/place/registry.js); registry.test.js holds the two
 * together.
 */
export const RECORD_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
export const BAD_ID = 'An id is 1 to 100 letters, digits, dots, dashes or underscores, and starts with a letter or digit.';

/** @param {string} text */
export function errorView(text) {
  return { status: 'error', name: 'Not answered', title: '', lines: [{ label: 'Error', text }] };
}

/**
 * What the lookup shows for one answer from /api/registry/:id.
 *
 * The registry always says `listed`, or gives its reason in `error`. An answer
 * with neither came from something else, such as a company filter, a Wi-Fi
 * sign-in page or a host that is down, and must never read as Not listed.
 * @param {any} data @param {number} [status] the HTTP status it came with
 * @returns {{ status: string, name: string, title: string, lines: { label: string, text: string }[] }}
 */
export function lookupView(data, status = 200) {
  if (status === 429) return errorView('Too many lookups from this network. Wait a minute and try again.');
  if (typeof data?.error === 'string') return errorView(data.error);
  if (typeof data?.listed !== 'boolean') {
    return errorView(status >= 500
      ? 'The registry did not answer. Try again in a moment.'
      : `This answer did not come from the registry (HTTP ${status}). A company network filter or a Wi-Fi sign-in page can block a lookup. Try another network.`);
  }
  if (!data.listed) return { status: 'not-listed', name: String(data.name || 'Not listed'), title: String(data.id || ''), lines: [{ label: 'Status', text: String(data.text || '') }] };
  const lines = [{ label: 'Status', text: `${data.name}. ${data.text}` }];
  if (data.disclaimer) lines.push({ label: 'Note', text: String(data.disclaimer) });
  if (data.kind === 'packet') {
    for (const criterion of Array.isArray(data.criteria) ? data.criteria : []) {
      lines.push({ label: String(criterion.name), text: `${criterion.met ? 'Met' : 'Not met'}. ${criterion.detail}` });
    }
    const approvals = data.approvals || {};
    const review = data.review || {};
    lines.push({ label: 'Approvals', text: `${approvals.approved ?? 0} approved, ${approvals.pending ?? 0} pending, ${approvals.declined ?? 0} declined` });
    lines.push({ label: 'Estimator review', text: review.status === 'reviewed' ? `Reviewed by ${review.by} on ${review.at}` : 'Not reviewed' });
  } else if (data.note) {
    lines.push({ label: 'Criteria', text: String(data.note) });
  }
  if (data.labels) lines.push({ label: 'Fact labels', text: `${data.labels.observed} observed, ${data.labels.estimated} estimated, ${data.labels.unknown} unknown` });
  lines.push({ label: 'Revocation', text: data.revocation ? `Revoked on ${data.revocation.at}: ${data.revocation.reason}` : 'None' });
  lines.push({ label: 'Criteria version', text: String(data.version) });
  return { status: String(data.status), name: String(data.name), title: String(data.title || data.id || ''), lines };
}

/** @param {HTMLElement} target @param {ReturnType<typeof lookupView>} view */
function showLookup(target, view) {
  const head = document.createElement('p');
  head.className = 'lookup-head';
  const pill = document.createElement('span');
  pill.className = `label ${LOOKUP_TONES[/** @type {keyof typeof LOOKUP_TONES} */ (view.status)] || 'unknown'}`;
  pill.textContent = view.name;
  head.append(pill);
  if (view.title) {
    const title = document.createElement('strong');
    title.textContent = view.title;
    head.append(' ', title);
  }
  const list = document.createElement('dl');
  list.className = 'lookup-lines';
  for (const line of view.lines) {
    const term = document.createElement('dt');
    term.textContent = line.label;
    const value = document.createElement('dd');
    value.textContent = line.text;
    list.append(term, value);
  }
  target.replaceChildren(head, list);
}

/** @param {HTMLFormElement} form */
export function mountLookup(form, { fetchImpl = globalThis.fetch } = {}) {
  const input = /** @type {HTMLInputElement} */ (form.querySelector('input[name=id]'));
  const target = document.getElementById(form.dataset.registryLookup || '');
  const button = /** @type {HTMLButtonElement | null} */ (form.querySelector('button[type=submit]'));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const id = input.value.trim();
    if (!id || !target) return;
    if (!RECORD_ID.test(id)) {
      showLookup(target, errorView(BAD_ID));
      return;
    }
    if (button) button.disabled = true;
    target.setAttribute('aria-busy', 'true');
    let view;
    try {
      const response = await fetchImpl(`/api/registry/${encodeURIComponent(id)}`, { headers: { Accept: 'application/json' } });
      let data = null;
      try { data = await response.json(); } catch { /* a proxy error page is not JSON */ }
      view = lookupView(data, response.status);
    } catch {
      view = errorView('Could not reach the registry. Check your connection and try again.');
    }
    showLookup(target, view);
    target.removeAttribute('aria-busy');
    if (button) button.disabled = false;
  });
}

/** @param {HTMLButtonElement} button */
async function copyFrom(button) {
  const source = document.getElementById(button.dataset.copy || '');
  if (!source) return;
  // An address is an input; a prompt is plain text on the page.
  const field = source instanceof HTMLInputElement || source instanceof HTMLTextAreaElement ? source : null;
  const before = button.textContent;
  try {
    await navigator.clipboard.writeText(field ? field.value : (source.textContent || '').trim());
    button.textContent = 'Copied';
  } catch {
    if (field) field.select();
    else {
      const range = document.createRange();
      range.selectNodeContents(source);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(range);
    }
    button.textContent = 'Press Ctrl+C';
  }
  setTimeout(() => { button.textContent = before; }, 1800);
}

if (typeof document !== 'undefined') {
  // The demo address of the site this page came from, so a staging copy does not send people to production.
  if (/^https?:$/.test(location.protocol)) {
    for (const input of document.querySelectorAll('input[data-origin-path]')) {
      /** @type {HTMLInputElement} */ (input).value = `${location.origin}${/** @type {HTMLInputElement} */ (input).dataset.originPath}`;
    }
  }
  for (const button of document.querySelectorAll('button[data-copy]')) {
    button.addEventListener('click', () => copyFrom(/** @type {HTMLButtonElement} */ (button)));
  }
  for (const form of document.querySelectorAll('form[data-connect-join]')) mountJoin(/** @type {HTMLFormElement} */ (form));
  for (const form of document.querySelectorAll('form[data-registry-lookup]')) mountLookup(/** @type {HTMLFormElement} */ (form));
}
