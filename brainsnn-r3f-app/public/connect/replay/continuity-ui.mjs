import { canRehearse, rehearseHandoff } from './continuity.mjs';
import { hotelProfile, hotelSnapshot, HOTEL_MODELS, HOTEL_ROBOTS } from '../../continuity/hotel.mjs';

// Draw the planner's actual polylines and authored obstacles, never an
// imported floor. Coordinates use the same X/Z frame as Site Rehearsal.
function drawFloor(canvas, plan) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { world, additions } = plan.site;
  ctx.save();
  ctx.scale(canvas.width / world.width, canvas.height / world.depth);
  ctx.fillStyle = '#08151e';
  ctx.fillRect(0, 0, world.width, world.depth);
  ctx.lineWidth = .025;
  ctx.strokeStyle = '#152b38';
  for (let x = 0; x < world.width; x++)
    for (let z = 0; z < world.depth; z++) ctx.strokeRect(x, z, 1, 1);
  const labels = { laundry: 'Laundry', staff: 'Staff', dining: 'Pantry',
    east: 'Lifts', office: 'Office', stock: 'Storage' };
  ctx.font = '600 .74px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const { id, x, z, w, d } of world.objects) {
    ctx.fillStyle = id === 'hazard' ? '#3e3029' : '#173140';
    ctx.fillRect(x, z, w, d);
    ctx.strokeStyle = '#32617a';
    ctx.strokeRect(x, z, w, d);
    ctx.fillStyle = '#abc1ca';
    if (labels[id]) ctx.fillText(labels[id], x + w / 2, z + d / 2);
  }
  function route(path, color, dash) {
    ctx.lineWidth = .17;
    ctx.setLineDash(dash);
    ctx.strokeStyle = color;
    ctx.beginPath();
    for (const point of path) ctx.lineTo(point.x, point.z);
    ctx.stroke();
  }
  route(plan.baseline.route, '#ffbe84', [.38, .25]);
  route(plan.current.route, '#73ebd3', []);
  for (const { x, z, w, d } of additions) {
    ctx.fillStyle = '#ffbe84';
    ctx.fillRect(x, z, w, d);
    ctx.fillStyle = '#28180a';
    ctx.fillText('×', x + w / 2, z + d / 2);
  }
  for (const [point, label] of [[world.start, 'Pickup'], [plan.site.goal, 'Drop']]) {
    ctx.fillStyle = '#73ebd3';
    ctx.beginPath();
    ctx.arc(point.x, point.z, .30, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillText(label, point.x, point.z + .9);
  }
  ctx.restore();
}

export function attachContinuity(host) {
  const find = selector => host.querySelector(selector);
  const form = find('[data-transfer]');
  const { model, robot } = form.elements;
  let active, trackingFeedback, receipt, timeout;
  function show(status, heading, explanation) {
    find('[role=status]').dataset.verdict = status;
    find('[data-result]').textContent = heading;
    find('[data-explanation]').textContent = explanation;
  }
  function invalidate() {
    clearTimeout(timeout);
    receipt = null;
    find('[data-export]').hidden = true;
  }
  function prepare() {
    invalidate();
    const profile = hotelProfile(model.value, robot.value);
    const limit = hotelSnapshot({ expiresAt: 1 }).clearanceMm;
    find('[data-profile]').textContent = profile.widthMm + ' mm wide · ' + limit +
      ' mm scenario limit · ' + (profile.capabilities.includes('handoff') ? 'Linen handoff available' : 'No linen handoff');
    show('idle', 'Revision 12 → 13', 'Try the updated route or see what happens if the replacement ignores the cart.');
  }
  function expire() {
    invalidate();
    show('hold', 'Handoff expired', 'Test again to check the latest conditions.');
  }
  function check(shortcut) {
    invalidate();
    if (!active) return;
    try {
      const result = rehearseHandoff({ plan: active, model: model.value, robot: robot.value, trackingFeedback, shortcut });
      if (!result.verdict.ok) {
        const reasons = result.verdict.reasons;
        const issues = [];
        if (reasons.includes('forbidden-step')) issues.push('The direct route still crosses the cart.');
        if (reasons.includes('insufficient-clearance')) issues.push('This robot exceeds the width limit.');
        if (reasons.includes('missing-capability')) issues.push('It cannot complete the linen handoff.');
        show('hold', 'Grace held the replacement', issues.join(' ') || 'The proposal conflicts with the floor record.');
        return;
      }
      receipt = result;
      show('review', 'Old route rejected · detour ready for review',
        'Grace replaced the ' + result.direct.toFixed(1) + ' m shortcut with a ' + result.detour.toFixed(1) +
        ' m detour. ' + result.onTime + ' of ' + result.shifts + ' simulated shifts met the deadline. Open the saved handoff file with Grace on xioai.co to recheck it.');
      find('[data-export]').hidden = false;
      timeout = setTimeout(expire, Math.max(0, result.expiresAt - Date.now()));
    } catch (error) {
      show('hold', 'Check the hotel plan', error.message);
    }
  }
  form.onchange = prepare;
  form.onsubmit = event => { event.preventDefault(); check(false); };
  find('[data-shortcut]').onclick = () => check(true);
  find('[data-download]').onclick = () => {
    if (!receipt?.handoff || !canRehearse(active, trackingFeedback) || receipt.expiresAt <= Date.now() ||
        receipt.profile.model !== model.value || receipt.profile.robot !== robot.value) return expire();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([receipt.handoff], { type: 'text/plain;charset=utf-8' }));
    link.download = 'BrainSNN-hotel.crumb';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  };
  return {
    preview(query) {
      const params = new URLSearchParams(query);
      if (!active || !['format','profile','proposal'].every(key => params.getAll(key).length === 1)) return;
      const format = params.get('format'), profile = params.get('profile'), route = params.get('proposal');
      if (!HOTEL_MODELS.includes(format) || !HOTEL_ROBOTS.includes(profile) || !['direct','detour'].includes(route)) return;
      model.value = format;
      robot.value = profile;
      prepare();
      check(route === 'direct');
    },
    update(plan, site, reset, reference) {
      invalidate();
      trackingFeedback = reference;
      if (reset) form.reset();
      host.hidden = !!site;
      active = !site && canRehearse(plan, trackingFeedback) ? plan : null;
      find('[data-hold]').hidden = !!active;
      find('[data-exercise]').hidden = !active;
      if (!active) return;
      drawFloor(find('canvas'), active);
      prepare();
    }
  };
}
