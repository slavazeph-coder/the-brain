// The page a door card's QR code opens. The building's link travels in the
// address after "#", which browsers never send to a server, so the secret
// reaches only this page; it then checks the link is active and shows the
// connector address to paste into Claude or ChatGPT.

const $ = (id) => document.getElementById(id);
const TOKEN = /^xcl_[A-Za-z0-9_-]{43}$/;

function readToken(hash) {
  const raw = decodeURIComponent(String(hash || '').replace(/^#/, ''));
  const value = raw.startsWith('link=') ? new URLSearchParams(raw).get('link') || '' : raw;
  return TOKEN.test(value) ? value : null;
}

async function checkLink(url) {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      cache: 'no-store',
      credentials: 'omit',
    });
    if (response.ok) return ['This link is active.', 'ok'];
    if (response.status === 404) return ['This link is not active. Ask the building manager for a current one.', 'error'];
    if (response.status === 503) return ['The building record is not available right now. Try again in a minute.', 'error'];
    return ['The link could not be checked right now. It may still work.', ''];
  } catch {
    return ['The link could not be checked from here. It may still work.', ''];
  }
}

const token = readToken(location.hash);
const url = token ? `${location.origin}/mcp/p/${token}` : `${location.origin}/mcp`;
$('url').value = url;
if (!token) {
  $('eyebrow').textContent = 'Demo building';
  $('title').textContent = 'Try XIO Connect with a demo building';
  $('lede').textContent = 'This address opens Maple Court, a fictional eight-unit building with gaps on purpose, so you can see how labeled answers work before you record your own. Never use its locations or numbers for a real incident.';
  $('privacy').innerHTML = '<strong>This is the public demo.</strong> A real building gets its own private address from its manager. <a href="/connect/">How that works</a>.';
  $('link-status').textContent = '';
} else {
  $('link-status').textContent = 'Checking the link...';
  checkLink(url).then(([message, kind]) => { $('link-status').textContent = message; $('link-status').className = `status ${kind}`; });
}

$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(url);
    $('copy').textContent = 'Copied';
  } catch {
    $('url').select();
    $('copy').textContent = 'Select and copy';
  }
  setTimeout(() => { $('copy').textContent = 'Copy'; }, 2500);
});
$('url').addEventListener('focus', (event) => event.target.select());
window.addEventListener('hashchange', () => location.reload());
