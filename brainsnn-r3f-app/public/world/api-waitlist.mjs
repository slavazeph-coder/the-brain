// API access and site pilot form. Without this module the form posts
// nowhere useful, so the page also names the email fallback in plain text.
const FALLBACK = 'hello@brainsnn.com';

function message(status, data) {
  if (status === 429) return 'Too many sign-ups from this network. Please try again in an hour.';
  if (data && typeof data.error === 'string' && data.error.length < 300) return data.error;
  return `The waitlist is not available right now. Please email ${FALLBACK}.`;
}

// A site pilot's answers, as labelled lines ahead of the person's own words, so the request can be quoted in one reply.
// The server stores them in the existing details field (at most 1000 characters); nothing new is collected.
export const PILOT_FIELDS = Object.freeze([['pilot_robot', 'Robot'], ['pilot_site', 'Site'], ['pilot_area', 'Floor area'], ['pilot_when', 'Needed'], ['pilot_stack', 'Navigation']]);
export function pilotDetails(get, details = '') {
  const lines = PILOT_FIELDS.map(([name, label]) => [label, String(get(name) || '').replace(/\s+/g, ' ').trim()]).filter(([, value]) => value).map(([label, value]) => `${label}: ${value}`);
  return [...lines, String(details || '').trim()].filter(Boolean).join('\n').slice(0, 1000);
}

export function mountWaitlist(form, { fetchImpl = globalThis.fetch } = {}) {
  if (!form) return;
  const status = form.querySelector('[data-waitlist-status]');
  const button = form.querySelector('button[type=submit]');
  const request = form.elements.namedItem('source');
  const pilotBox = form.querySelector('[data-pilot-fields]');
  const updateButton = () => {
    const pilot = request?.value === 'site-pilot';
    button.textContent = pilot ? 'Request a site pilot' : 'Join the API beta';
    if (pilotBox) {
      pilotBox.hidden = !pilot;
      // Hidden answers are neither required nor sent: an API sign-up stays as it was.
      for (const field of pilotBox.querySelectorAll('input,select')) field.disabled = !pilot;
      const robot = form.elements.namedItem('pilot_robot');
      if (robot) robot.required = pilot;
    }
  };
  request?.addEventListener('change', updateButton);
  updateButton();
  const say = (text, kind) => { status.textContent = text; status.dataset.kind = kind; };
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const values = new FormData(form);
    const body = {
      email: String(values.get('email') || '').trim(),
      name: String(values.get('name') || '').trim(),
      company: String(values.get('company') || '').trim(),
      use_case: String(values.get('use_case') || ''),
      monthly_volume: String(values.get('monthly_volume') || ''),
      details: String(values.get('source')) === 'site-pilot' ? pilotDetails(name => values.get(name), values.get('details')) : String(values.get('details') || '').trim(),
      source: String(values.get('source') || 'api'),
      consent: values.get('consent') === 'yes',
      website: String(values.get('website') || ''),
    };
    button.disabled = true;
    say('Sending…', 'pending');
    try {
      const response = await fetchImpl('/api/world/waitlist', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      let data = null;
      try { data = await response.json(); } catch { /* a proxy error page is not JSON */ }
      if (response.status === 202) {
        form.classList.add('is-done');
        for (const field of form.querySelectorAll('input,select,textarea,button')) field.disabled = true;
        say(data?.message || 'Thanks. We received your request.', 'done');
        return;
      }
      say(message(response.status, data), 'error');
    } catch {
      say(`Could not reach BrainSNN. Check your connection or email ${FALLBACK}.`, 'error');
    }
    button.disabled = false;
  });
}

if (typeof document !== 'undefined') {
  const form = document.getElementById('waitlist-form');
  if (form) {
    const params = new URLSearchParams(location.search);
    const pilot = params.get('request') === 'site-pilot';
    const request = form.elements.namedItem('source');
    if (pilot && request) request.value = 'site-pilot';
    const selected = params.get('use_case') || (pilot ? 'scan-to-sim' : '');
    const useCase = form.elements.namedItem('use_case');
    if (Array.from(useCase.options).some(option => option.value === selected)) useCase.value = selected;
    for (const link of document.querySelectorAll('[data-intake-source]')) {
      link.addEventListener('click', () => {
        if (!request) return;
        request.value = link.dataset.intakeSource;
        if (request.value === 'site-pilot' && !useCase.value) useCase.value = 'scan-to-sim';
        request.dispatchEvent(new Event('change'));
      });
    }
  }
  mountWaitlist(form);
}
