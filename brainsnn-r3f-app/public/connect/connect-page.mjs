// Shared script for the XIO Connect landing, restoration, question and
// property-software pages: copy buttons, the demo address for the site the page
// is served from, and the sign-up form. Without it the pages still read correctly; the form
// says to email instead.

const FALLBACK = 'hello@brainsnn.com';

// A sign-up's answers, as labelled lines ahead of the person's own words, so one
// reply can quote them. They go in the waitlist's existing details field (at
// most 1000 characters); nothing new is collected or stored.
export const JOIN_FIELDS = Object.freeze([['buildings', 'Buildings'], ['software', 'Property software'], ['assistant', 'Assistant'], ['branches', 'Branches'], ['jobs', 'Water losses a month']]);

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
}
