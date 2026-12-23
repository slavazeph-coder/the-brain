// The owner console: save records, manage private links and review requests, read the
// pilot gate. Everything goes through /api/xio-connect with the owner session.

import { OwnerRequired, ownerApi, ownerToken, signIn, signOut } from '../connect-owner.mjs';

const $ = (id) => document.getElementById(id);
let selected = null;
let reviewsLoad = 0;

function hideSecret() {
  $('new-link').hidden = true;
  $('new-url').value = '';
  $('card-link').removeAttribute('href');
  $('add-link').removeAttribute('href');
}

function closeBuilding() {
  selected = null;
  hideSecret();
  $('links').hidden = true;
  $('reviews').hidden = true;
  $('mint').reset();
  $('links-table').replaceChildren();
  $('review-list').replaceChildren();
  say('reviews-status', '');
  say('links-status', '');
}

function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (name === 'class') node.className = value;
    else node.setAttribute(name, value === true ? '' : String(value));
  }
  for (const child of children.flat()) if (child !== null && child !== undefined) node.append(child instanceof Node ? child : String(child));
  return node;
}
const say = (id, text, kind = '') => { $(id).textContent = text; $(id).className = `status ${kind}`; };
const when = (value) => (value ? new Date(value).toLocaleString() : '—');
function table(id, head, rows) {
  $(id).replaceChildren(h('thead', {}, h('tr', {}, head.map((cell) => h('th', { scope: 'col' }, cell)))), h('tbody', {}, rows.length ? rows : [h('tr', {}, h('td', { colspan: head.length, class: 'muted' }, 'Nothing yet.'))]));
}

async function guarded(fn, statusId) {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof OwnerRequired) { showSignIn(error.message); return null; }
    const extra = error.problems?.length ? ` ${error.problems.slice(0, 5).join('; ')}` : '';
    if (statusId) say(statusId, `${error.message}${extra}`, 'error');
    return null;
  }
}

function showSignIn(message = '') {
  closeBuilding();
  $('console').hidden = true;
  $('sign-in').hidden = false;
  say('sign-in-status', message, message ? 'error' : '');
  $('passcode').focus();
}

async function loadGate() {
  const gate = await guarded(() => ownerApi('GET', `/gate?weeks=2&need=${$('need').value}`), 'places-status');
  if (!gate) return;
  $('gate-verdict').replaceChildren(h('span', { class: gate.passes ? 'pass' : 'fail' }, gate.passes ? 'Passing' : 'Not yet'),
    ` ${gate.passing} of ${gate.need} buildings needed, out of ${gate.total}, as of ${gate.as_of}.`);
  table('gate-table', ['Building', `Week ending ${gate.buildings[0]?.weeks[0]?.to || ''}`, 'Week before', 'Counts'], gate.buildings.map((building) => h('tr', {},
    h('td', {}, building.name, building.disabled ? h('span', { class: 'muted' }, ' (off)') : null),
    ...building.weeks.map((week) => h('td', {}, `${week.answered} answers, ${week.active_days} days`)),
    h('td', { class: building.passes ? 'pass' : 'fail' }, building.passes ? 'yes' : 'no'))));
}

async function loadPlaces() {
  const result = await guarded(() => ownerApi('GET', '/places'), 'places-status');
  if (!result) return;
  table('places-table', ['Building', 'Version', 'Active links', 'Last asked', ''], result.places.map((place) => h('tr', {},
    h('td', {}, h('strong', {}, place.name), h('div', { class: 'muted small mono' }, place.id), place.disabled_at ? h('div', { class: 'fail small' }, 'Off: every link is stopped') : null),
    h('td', {}, `v${place.version}`, h('div', { class: 'muted small' }, `${when(place.updated_at)} by ${place.updated_by}`)),
    h('td', {}, String(place.active_links)),
    h('td', {}, when(place.last_used_at)),
    h('td', {}, h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn small', onclick: () => openLinks(place) }, 'Links'),
      h('button', { type: 'button', class: 'btn small', onclick: () => openLinks(place, 'reviews') }, 'Reviews'),
      h('button', { type: 'button', class: 'btn small danger', onclick: () => toggle(place) }, place.disabled_at ? 'Turn on' : 'Turn off'))))));
}

async function loadUsage() {
  const usage = await guarded(() => ownerApi('GET', '/usage?days=28'));
  if (!usage) return;
  table('usage-table', ['Day', 'Building', 'Tool', 'Calls', 'Failed', 'Links'], usage.rows.slice(0, 200).map((row) => h('tr', {},
    h('td', {}, row.day), h('td', { class: 'mono' }, row.place_id), h('td', { class: 'mono' }, row.tool), h('td', {}, String(row.calls)), h('td', {}, String(row.failures)), h('td', {}, String(row.links)))));
}

function reviewCard(place, item) {
  const amount = new Intl.NumberFormat('en-CA', { style: 'currency', currency: item.currency, currencyDisplay: 'code' }).format(item.amountCents / 100);
  const card = h('article', { class: 'answer' },
    h('div', { class: 'row' }, h('strong', {}, amount), h('span', { class: 'label' }, item.status), `Building v${item.version}`),
    h('p', { class: 'muted small' }, `Received ${when(item.createdAt)} · ${item.linkId}`),
    h('h3', {}, 'Requested work'), h('p', {}, h('bdi', {}, item.summary)),
    h('h3', {}, 'Evidence cited by the requester'), h('p', {}, h('bdi', {}, item.evidence)),
    h('p', { class: 'muted mono small' }, item.id));
  if (item.stale) card.append(h('p', { class: 'fail' }, 'The building version or source link is no longer current. A new request is needed.'));
  if (item.status !== 'pending') {
    card.append(h('p', {}, `${when(item.decidedAt)} · ${item.decidedBy || 'Site owner'}`), h('p', {}, item.reason));
  } else if (!item.stale) {
    const reason = h('input', { type: 'text', required: true, maxlength: 600, autocomplete: 'off' });
    const feedback = h('p', { role: 'status', class: 'status error' });
    const submit = async (decision) => {
      if (selected !== place) return;
      const why = reason.value.trim();
      if (!why) { feedback.textContent = 'Enter a reason first.'; reason.focus(); return; }
      const verb = decision === 'approved' ? 'Approve' : 'Reject';
      if (!confirm(`${verb} this internal proposal for ${amount}?\n${place.name} · v${item.version}\n${item.id}\n\nYour decision and reason will be recorded once. No payment or work will be authorized.`)) return;
      approve.disabled = reject.disabled = reason.disabled = true;
      const result = await guarded(() => ownerApi('POST', `/places/${encodeURIComponent(place.id)}/reviews/${encodeURIComponent(item.id)}/decision`,
        { version: item.version, decision, reason: why }), 'reviews-status');
      if (selected !== place) return;
      if (result) await loadReviews(place, 'Decision recorded.');
      else feedback.textContent = 'Could not confirm the decision. Refresh requests before trying again.';
    };
    const approve = h('button', { type: 'button', class: 'btn primary', onclick: () => submit('approved') }, 'Approve proposal');
    const reject = h('button', { type: 'button', class: 'btn danger', onclick: () => submit('rejected') }, 'Reject proposal');
    card.append(h('label', { class: 'field' }, 'Reason for your decision', reason), h('div', { class: 'row' }, approve, reject), feedback);
  }
  return card;
}

async function loadReviews(place, notice = '') {
  if (!place) return;
  const request = ++reviewsLoad;
  $('review-list').replaceChildren();
  say('reviews-status', 'Loading requests…');
  const result = await guarded(() => ownerApi('GET', `/places/${encodeURIComponent(place.id)}/reviews`), 'reviews-status');
  if (!result || selected !== place || reviewsLoad !== request) return;
  const pending = result.reviews.filter((item) => item.status === 'pending' && !item.stale);
  say('reviews-status', `${notice} ${pending.length} awaiting review · ${result.reviews.length} total`.trim());
  $('review-list').replaceChildren(...result.reviews.map((item) => reviewCard(place, item)));
}

async function openLinks(place, focus = 'links') {
  closeBuilding();
  // A fresh object also distinguishes two successive visits to the same building.
  selected = { ...place };
  $('links').hidden = false;
  $('reviews').hidden = false;
  $('links-title').textContent = `Links to ${place.name}`;
  $('reviews-title').textContent = `Owner reviews · ${place.name}`;
  const current = selected;
  await Promise.all([loadLinks(current), loadReviews(current)]);
  if (selected === current) $(focus).scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function loadLinks(place) {
  const result = await guarded(() => ownerApi('GET', `/places/${encodeURIComponent(place.id)}/links`), 'links-status');
  if (!result || selected !== place) return;
  table('links-table', ['For', 'Access', 'State', 'Made', 'Ends', 'Last used', ''], result.links.map((link) => h('tr', {},
    h('td', {}, link.label, h('div', { class: 'muted small mono' }, link.id)),
    h('td', {}, link.review ? 'Read + request review' : 'Read only',
      link.packet_version ? h('div', { class: 'muted small' }, `Packet tied to building v${link.packet_version}`) : null),
    h('td', { class: link.state === 'active' ? 'pass' : 'fail' }, link.state),
    h('td', {}, when(link.created_at), h('div', { class: 'muted small' }, link.created_by)),
    h('td', {}, link.expires_at ? when(link.expires_at) : 'when revoked'),
    h('td', {}, when(link.last_used_at)),
    h('td', {}, link.state === 'active' ? h('button', { type: 'button', class: 'btn small danger', onclick: () => revoke(link) }, 'Revoke') : null))));
}

async function revoke(link) {
  const place = selected;
  if (!confirm(`Revoke the link for "${link.label}"? Anyone using it loses access within 30 seconds.`)) return;
  if (await guarded(() => ownerApi('POST', `/links/${encodeURIComponent(link.id)}/revoke`), 'links-status')) {
    if (selected !== place) return;
    await openLinks(place);
    say('links-status', `Revoked the link for ${link.label}.`, 'ok');
    await loadPlaces();
  }
}

async function toggle(place) {
  const off = !place.disabled_at;
  if (off && !confirm(`Turn off ${place.name}? Every link to it stops answering within 30 seconds, until you turn it back on.`)) return;
  if (await guarded(() => ownerApi('POST', `/places/${encodeURIComponent(place.id)}/${off ? 'disable' : 'enable'}`), 'places-status')) await refresh();
}

async function loadDemand() {
  const demand = await guarded(() => ownerApi('GET', '/demand'), 'demand-status');
  if (!demand) return;
  say('demand-status', `${demand.total} sign-up${demand.total === 1 ? '' : 's'} from the building pages.`);
  table('demand-table', ['Page', 'Sign-ups', 'Latest'], demand.pages.map((row) => h('tr', {},
    h('td', {}, h('a', { href: row.path, target: '_blank', rel: 'noopener' }, row.title)),
    h('td', {}, String(row.signups)),
    h('td', {}, when(row.latest)))));
}

async function refresh() {
  await Promise.all([loadGate(), loadPlaces(), loadUsage(), loadDemand(),
    ...(selected ? [loadLinks(selected), loadReviews(selected)] : [])]);
}

$('sign-in').addEventListener('submit', async (event) => {
  event.preventDefault();
  say('sign-in-status', 'Signing in...');
  try {
    await signIn($('passcode').value);
    $('passcode').value = '';
    $('sign-in').hidden = true;
    $('console').hidden = false;
    await refresh();
  } catch (error) {
    say('sign-in-status', error.message, 'error');
  }
});

$('reload-reviews').addEventListener('click', () => loadReviews(selected));

$('mint').addEventListener('submit', async (event) => {
  event.preventDefault();
  const place = selected;
  if (!place || $('mint-submit').disabled) return;
  const days = $('days').value ? Number($('days').value) : null;
  const review = $('allow-review').checked;
  const file = $('packet').files[0];
  const label = $('label').value.trim();
  const extended = review || !!file;
  $('mint-submit').disabled = true;
  try {
    let packet;
    if (file) {
      if (file.size > 1024 * 1024) { say('links-status', 'Choose a smaller packet file.', 'error'); return; }
      try { packet = JSON.parse(await file.text()); }
      catch { say('links-status', 'Choose a valid JSON packet.', 'error'); return; }
      if (selected !== place) return;
      if (packet?.schema !== 'xio.packet.v0' || packet?.demo !== false || packet?.placeId !== place.id) {
        say('links-status', 'Choose a real water-loss packet for this building.', 'error');
        return;
      }
    }
    const scope = [review && 'request owner reviews', packet && 'read the attached water-loss packet'].filter(Boolean).join(' and ');
    if (extended && !confirm(`Create a private link for ${label} at ${place.name}?\n\nAnyone with the address can ${scope} without signing in. Confirm you have permission to grant this access.`)) return;
    hideSecret();
    const result = await guarded(() => ownerApi('POST', `/places/${encodeURIComponent(place.id)}/links`, { label, days, review, packet }), 'links-status');
    if (!result || selected !== place) return;
    $('mint').reset();
    $('new-url').value = result.url;
    $('card-link').style.display = extended ? 'none' : '';
    if (!extended) $('card-link').href = `/connect/door-card/#${new URLSearchParams({ link: result.token, name: place.name })}`;
    $('add-link').href = `/connect/add/#${result.token}`;
    $('new-link').hidden = false;
    say('links-status', extended ? 'Share privately with the approved recipient only. Do not post this address on a door card.' : 'Made. Paste the address into Claude or ChatGPT, or print a door card.', 'ok');
    $('new-url').focus();
    $('new-url').select();
    await Promise.all([loadLinks(place), loadPlaces()]);
  } finally {
    $('mint-submit').disabled = false;
  }
});

$('copy-url').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('new-url').value); $('copy-url').textContent = 'Copied'; }
  catch { $('new-url').select(); $('copy-url').textContent = 'Select and copy'; }
  setTimeout(() => { $('copy-url').textContent = 'Copy'; }, 2500);
});

$('upload').addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  let record;
  try { record = JSON.parse(await file.text()); } catch { say('places-status', 'That file is not JSON.', 'error'); return; }
  if (!record?.id) { say('places-status', 'That record has no id. Export it from the record page.', 'error'); return; }
  const result = await guarded(() => ownerApi('PUT', `/places/${encodeURIComponent(record.id)}`, record), 'places-status');
  if (!result) return;
  say('places-status', result.changed ? `Saved ${result.name} as version ${result.version}.` : `${result.name}: no change from version ${result.version}.`, 'ok');
  await refresh();
});

$('need').addEventListener('change', loadGate);
$('refresh').addEventListener('click', refresh);
$('sign-out').addEventListener('click', () => { signOut(); showSignIn('Signed out.'); });

if (ownerToken()) {
  $('console').hidden = false;
  refresh();
} else {
  showSignIn();
}
