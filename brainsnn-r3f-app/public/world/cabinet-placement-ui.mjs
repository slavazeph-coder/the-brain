import {cabinetCart, cabinetGoal, cabinetRoute, cabinetExampleWorlds} from './cabinet-placement.mjs';

const map = document.querySelector('[data-cabinet-map]');
const status = document.querySelector('[data-cabinet-status]');
const buttons = [...document.querySelectorAll('[data-cabinet-placement]')];
const workspace = document.querySelector('[data-cabinet-workspace]');
const svg = (tag, attrs, label) => {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key,value] of Object.entries(attrs)) element.setAttribute(key, String(value));
  if (label) element.textContent = label;
  return element;
};

function show(placement, world) {
  const {status:outcome, result, reason} = cabinetRoute(world);
  map.setAttribute('viewBox', `-.3 -.3 ${world.width+.6} ${world.depth+.6}`);
  map.replaceChildren(svg('rect',{width:world.width, height:world.depth, class:'floor'}));
  for (const {id,x,z,w,d} of world.objects) {
    map.append(svg('rect',{x, y:z, width:w, height:d, class:id==='service-cabinet'?'cabinet':'bench'}));
  }
  if (result) map.append(svg('polyline',{'data-cabinet-path':'', class:'path', points:result.route.map(({x,z}) => `${x},${z}`).join(' ')}));
  for (const [label,point] of [['Start',world.start],['Goal',cabinetGoal]]) {
    map.append(svg('circle',{cx:point.x, cy:point.z, r:.12, class:'marker'}), svg('text',{x:point.x, y:point.z-.26}, label));
  }
  for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.cabinetPlacement===placement));
  const title = document.createElement('strong'), detail = document.createElement('span');
  title.textContent = result ? 'Cart can pass' : 'Route blocked';
  detail.textContent = result ? `${result.distance.toFixed(2)} m planned route · ${result.travelSeconds.toFixed(1)} seconds at ${cabinetCart.speed} m/s.` : reason;
  status.dataset.outcome = outcome;
  status.replaceChildren(title, detail);
  workspace.href = `./index.html?cabinetPlacement=${placement}`;
  workspace.hidden = false;
}

try {
  const cases = await cabinetExampleWorlds();
  document.querySelector('[data-cart-size]').textContent = `${cabinetCart.width*100} × ${cabinetCart.depth*100} cm`;
  document.querySelector('[data-cart-margin]').textContent = `${cabinetCart.margin*100} cm`;
  for (const button of buttons) {
    button.disabled = false;
    const key = button.dataset.cabinetPlacement;
    button.addEventListener('click', () => show(key,cases[key]));
  }
  show('wall', cases.wall);
} catch (error) {
  status.textContent = `Unable to compare these placements. ${error.message}`;
}
