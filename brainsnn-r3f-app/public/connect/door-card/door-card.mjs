// Door cards: a QR code that opens /connect/add/ with the building's link in
// the part of the address after "#". Browsers never send that part to a
// server, and the code is drawn here, so the secret stays on this device.

import qrcode from '../vendor/qrcode.mjs';

const $ = (id) => document.getElementById(id);
const TOKEN = /xcl_[A-Za-z0-9_-]{43}/;

/** The add-page address a card encodes, from a pasted link (or nothing, for the demo). */
export function cardTarget(origin, pasted) {
  const match = TOKEN.exec(String(pasted || ''));
  return match ? `${origin}/connect/add/#${match[0]}` : `${origin}/connect/add/`;
}

/** An SVG QR code with the standard four-module quiet zone. */
export function qrSvg(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  const count = qr.getModuleCount();
  const quiet = 4;
  const size = count + quiet * 2;
  let path = '';
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) if (qr.isDark(row, col)) path += `M${col + quiet} ${row + quiet}h1v1h-1z`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function draw() {
  const pasted = $('link').value.trim();
  const target = cardTarget(location.origin, pasted);
  const demo = !TOKEN.test(pasted);
  if (pasted && demo) {
    $('form-status').textContent = 'That does not look like an XIO Connect link (it should contain xcl_ followed by 43 characters). The cards below open the public demo.';
    $('form-status').className = 'status error';
  } else {
    $('form-status').textContent = demo ? 'No link pasted: the cards open the fictional demo building.' : 'The cards open this building\'s private link.';
    $('form-status').className = demo ? 'status' : 'status ok';
  }
  const svg = qrSvg(target);
  const card = `<article class="door-card">
    <div><h3>${escapeHtml($('name').value || 'This building')}</h3><p>${escapeHtml($('headline').value)}</p><p class="small">Answers come from the building's own record, each labeled observed, estimated or unknown.</p></div>
    <div class="qr">${svg}</div>
    <div class="foot">${escapeHtml($('where').value)} In an emergency, call 911 first.</div>
  </article>`;
  $('cards').innerHTML = card.repeat(Number($('count').value) || 1);
  return svg;
}

const params = new URLSearchParams(location.hash.replace(/^#/, ''));
if (TOKEN.test(params.get('link') || '')) $('link').value = `${location.origin}/mcp/p/${params.get('link')}`;
if (params.get('name')) $('name').value = params.get('name');
if (location.hash) history.replaceState(null, '', location.pathname);

for (const id of ['name', 'link', 'headline', 'where', 'count']) $(id).addEventListener('input', draw);
$('print').addEventListener('click', () => window.print());
$('download').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([draw()], { type: 'image/svg+xml' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: 'xio-connect-door-card-qr.svg' });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
});
draw();
