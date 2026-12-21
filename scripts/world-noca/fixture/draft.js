// Hash what actually reached the DOM, including empty fields and field order.
const receipt = document.querySelector('#receipt');
let revision = 0;
async function readBack() {
  const current = ++revision;
  receipt.textContent = 'Updating';
  const entries = Array.from(document.querySelectorAll('input'), input => [input.placeholder, input.value]);
  const bytes = new TextEncoder().encode(JSON.stringify(entries));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  if (current !== revision) return;
  receipt.textContent = 'XIODRAFT' + Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}
document.addEventListener('input', readBack);
window.addEventListener('pageshow', readBack);
