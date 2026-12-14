'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const runs = window.BRAINSNN_RUNS || [];
  const apiPage = !document.head.hasAttribute("data-recording-only") && /^\/lab\/(index\.html)?$/.test(location.pathname) &&
    window.isSecureContext && location.protocol !== 'file:';
  const pretty = value => JSON.stringify(value, null, 2);
  const title = value => value === 'snn' ? 'SNN' : value.charAt(0).toUpperCase() + value.slice(1);
  const fmt = (value, unit, places = 2) => Number.isFinite(value) ? value.toFixed(places) + ' ' + unit : '—';
  const dollars = value => '$' + (value / 1e6).toFixed(6);
  let selected, inspector = 'python', frame = 0, overhead = false, playing = false, drawId;
  let connection;
  // Preserve decimal syntax for Python's receipt and scene hashes. Stringifying
  // parsed floats in JS would lose the distinction between e.g. 1 and 1.0.
  const rawResponses = new WeakMap();
  function downloadText(run) {
    if (!run.live) return window.BRAINSNN_RUNS_RAW[runs.indexOf(run)];
    const { label, scene, request, receipt } = run;
    // A validated tabletop has only numeric arrays and a radius under scene.
    const rawScene = rawResponses.get(scene).match(/"scene"\s*:\s*(\{[^{}]+\})/u)?.[1];
    if (!rawScene || JSON.stringify(JSON.parse(rawScene)) !== JSON.stringify(scene)) {
      throw new Error('Could not preserve the original scene. Download cancelled.');
    }
    return `{"label":${JSON.stringify(label)},"scene":${rawScene},"request":${JSON.stringify(request)},"receipt":${rawResponses.get(receipt)}}`;
  }
  const render = () => drawTabletop($('stage'), selected, frame, overhead);
  function showError(error, id = 'alert') {
    $(id).hidden = !error;
    $(id).textContent = error ? error.message : '';
  }

  function seek(value) {
    const { actions, dt } = selected.receipt.result;
    frame = Math.min(actions.length, Math.max(0, value));
    $('timeline').value = frame;
    $('clock').textContent = fmt(frame * dt,'s') + ' / ' + fmt(actions.length * dt,'s');
    const phase = actions[frame-1]?.[3] ? 'Closed' : (frame === actions.length ? 'Open' : 'Approach');
    $('event').textContent = actions.length ? phase : 'No path';
    $('play').textContent = playing ? 'Pause' : (frame && frame === actions.length ? 'Replay' : 'Play');
    render();
  }
  function pause() {
    playing = false;
    cancelAnimationFrame(drawId);
  }
  $('play').onclick = () => {
    if (playing) { pause(); seek(frame); return; }
    const { actions, dt } = selected.receipt.result;
    if (!actions.length) return;
    playing = true;
    if (frame === actions.length) seek(0);
    let clock = frame * dt;
    let prev = performance.now();
    function tick(now) {
      clock += Math.max(0, now - prev) / 1000 * Number($('speed').value);
      prev = now;
      const index = Math.floor(clock / dt);
      if (index >= actions.length) pause();
      if (frame !== index) seek(index);
      if (playing) drawId = requestAnimationFrame(tick);
    }
    seek(frame);
    drawId = requestAnimationFrame(tick);
  };
  $('timeline').oninput = event => { pause(); seek(Number(event.target.value)); };
  for (const view of ['top','iso']) $(view).onclick = () => {
    overhead = view === 'top';
    for (const id of ['top','iso']) $(id).setAttribute('aria-pressed', id === view);
    render();
  };
  new ResizeObserver(render).observe($('stage'));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && playing) { pause(); seek(frame); }
  });

  function snippet({ scene, request: q }) {
    return `# From the repository root, run python -m pip install ./sdk/python
import os
from brainsnn import Brain

brain = Brain(api_key=os.environ["BRAINSNN_API_KEY"],
              base_url=${JSON.stringify(apiPage ? location.origin : "http://127.0.0.1:8765")})
robot = brain.connect(robot="tabletop", environment=${JSON.stringify(q.site_id)})
# For a new site only, create revision 1 with the recorded geometry.
# robot.save_scene(${JSON.stringify(scene)}, expected_revision=0)

receipt = robot.plan(${JSON.stringify(q.task)}, revision=${q.revision},
                     start=${JSON.stringify(q.start)}, model=${JSON.stringify(q.model)},
                     controller=${JSON.stringify(q.controller)}, mass_kg=${q.mass_kg}, friction=${q.friction})
result = robot.simulate(receipt)
print(result)`;
  }
  function inspect() {
    for (const id of ['python','request','receipt']) $(id).setAttribute('aria-pressed', id === inspector);
    $('code').textContent = inspector === 'python' ? snippet(selected) : pretty(selected[inspector]);
    $('code').parentElement.scrollTo(0,0);
    $('copy').textContent = 'Copy';
  }
  for (const id of ['python','request','receipt']) $(id).onclick = () => { inspector = id; inspect(); };
  $('copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText($('code').textContent);
      $('copy').textContent = 'Copied';
    } catch {
      window.getSelection().selectAllChildren($('code'));
      $('copy').textContent = 'Selected';
    }
  };
  $('export').onclick = () => {
    let payload;
    try { payload = downloadText(selected); }
    catch (error) { showError(error); return; }
    const url = URL.createObjectURL(new Blob([payload], {type:'application/json'}));
    const link = Object.assign(document.createElement('a'), {href:url, download:'brainsnn-tabletop.json'});
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  function choose(run) {
    pause();
    selected = run;
    const { request, receipt, live } = run;
    const { result } = receipt;
    const { actions, grasp, passed, policy } = result;
    $('source').textContent = (live ? 'Local API' : 'Recording') + ' · ' + title(request.model);
    $('source').classList.toggle('live', !!live);
    for (const [i,button] of [...$('runs').children].entries()) button.setAttribute('aria-pressed', current()[i] === run);
    const route = policy && policy !== request.model ? title(policy) + ' route' : 'Route';
    const verdict = passed ? route + ' passed. Grip held.' :
      (result.reason === 'collision' ? 'The path intersects the barrier. No actions returned.' :
        grasp?.dropped ? 'Grip failed. Only the proposed tool path plays.' :
        'Check failed. ' + result.reason.replaceAll('_',' ') + '.');
    $('verdict').textContent = verdict;
    $('verdict').dataset.passed = passed;
    $('distance').textContent = fmt(result.distance_m,'m',3);
    $('duration').textContent = fmt(result.duration_s,'s');
    $('slip').textContent = fmt(grasp?.slip_mm,'mm');
    $('force').textContent = fmt(grasp?.peak_force_n,'N');
    $('settings').textContent = [
      title(request.controller) + ' grip', Math.round(request.mass_kg * 1000) + ' g',
      'Friction ' + request.friction, actions.length + ' actions', 'Site ' + request.site_id + ' v' + receipt.revision
    ].join(' · ');
    $('timeline').max = Math.max(1, actions.length);
    $('timeline').disabled = $('play').disabled = $('speed').disabled = !actions.length;
    $('export').disabled = false;
    $('recheck').hidden = !live || !actions.length;
    $('check-status').textContent = '';
    $('stage').setAttribute('aria-label', `${title(request.model)} planner, ${title(request.controller)} controller. ${verdict} ${actions.length} actions.`);
    seek(0);
    inspect();
  }
  const current = () => connection?.runs.length ? connection.runs : runs;
  function showRuns() {
    $('runs').replaceChildren();
    for (const run of current()) {
      const { passed } = run.receipt.result;
      const label = document.createElement('span');
      label.textContent = run.label;
      const sub = document.createElement('small');
      sub.textContent = title(run.request.model) + ' · ' + title(run.request.controller);
      label.append(sub);
      const status = document.createElement('span');
      status.dataset.passed = passed;
      status.textContent = passed ? 'Passed' : 'Failed';
      const button = document.createElement('button');
      button.type = 'button';
      button.append(label, status);
      button.onclick = () => choose(run);
      $('runs').append(button);
    }
    $('runs').scrollTop = 0;
    choose(current()[0]);
  }
  if (!runs.length) {
    showError(new Error('The recorded simulations could not be loaded. Check that runs.js is available.'));
    for (const id of ['copy','python','request','receipt','connect']) $(id).disabled = true;
    return;
  }
  showRuns();

  // Keys are only accepted on the Intelligence service itself and are never persisted.
  $('commands').textContent = [
    'python -m pip install -r robotics/intelligence/requirements.txt ./sdk/python',
    'python -m robotics.intelligence provision workshop',
    'python -m robotics.intelligence serve',
    '# Open http://127.0.0.1:8765/lab/ and use the key from provision.'
  ].join('\n');
  $('back').hidden = document.head.hasAttribute("data-recording-only") || !location.pathname.startsWith('/platform/');
  $('close').onclick = () => $('connection').close();
  $('connect').onclick = () => $('connection').showModal();
  if (!apiPage) return;
  // BEGIN SERVICE CONTROLS
  if (apiPage) {
    fetch('/v1/health', { redirect:'error', credentials:'omit', cache:'no-store' })
      .then(response => response.json()).then(data => {
        if (data.service !== 'brainsnn-intelligence') return;
        $('connect').textContent = 'Connect API';
        $('setup').hidden = true;
        $('dialog-title').textContent = 'Connect to Robot Lab';
        $('signup').hidden = data.signup !== true;
        $('login').hidden = false;
      }).catch(() => {});
  }
  async function call(key,path,body,token) {
    const response = await fetch('/v1/' + path, {
      method: body ? 'POST' : 'GET', credentials:'omit', redirect:'error', cache:'no-store',
      headers: {
        ...(key ? {Authorization: 'Bearer ' + key} : {}),
        ...(body ? {'Content-Type':'application/json','Idempotency-Key':token} : {})
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(30000)
    });
    const text = await response.text();
    const data = JSON.parse(text);
    if (data?.scene) rawResponses.set(data.scene,text);
    if (data?.result) rawResponses.set(data,text);
    if (!response.ok) throw Object.assign(new Error(data.error || 'Request failed (' + response.status + ')'), {status:response.status});
    return data;
  }
  $('recheck').onclick = async () => {
    const run = selected;
    if (!run?.live || !connection || $('recheck').disabled) return;
    const { plan_id, result_sha256 } = run.receipt;
    $('recheck').disabled = true;
    $('check-status').textContent = 'Checking against the saved scene…';
    try {
      const check = await call(connection.key,'plans/' + plan_id + '/simulate',{ result_sha256 },crypto.randomUUID());
      if (selected !== run) return;
      $('check-status').textContent = check.recomputed && check.same_verdict ?
        'Recomputed with the same verdict.' : 'Recheck did not confirm the original result.';
    } catch (error) {
      if (selected === run) $('check-status').textContent = 'Unable to recheck. ' + error.message;
    } finally {
      $('recheck').disabled = false;
    }
  };
  let dialogVersion = 0;
  function resetSignup() {
    $('email').value = $('otp').value = '';
    $('start-signup').hidden = false;
    $('verify-signup').hidden = true;
    $('send-code').disabled = $('verify-code').disabled = $('restart').disabled = false;
    showError(null,'signup-error');
  }
  $('restart').onclick = resetSignup;
  $('start-signup').onsubmit = async event => {
    event.preventDefault();
    if (!apiPage || $('signup').hidden || $('send-code').disabled) return;
    const v = dialogVersion;
    $('send-code').disabled = true;
    $('email').readOnly = true;
    showError(null,'signup-error');
    try {
      const answer = await call(null,'signup/start',{email:$('email').value.trim()},crypto.randomUUID());
      if (v !== dialogVersion || !$('connection').open) return;
      if (answer.ok !== true) throw new Error('Could not request a code.');
      $('start-signup').hidden = true;
      $('verify-signup').hidden = false;
      $('otp').focus();
    } catch (error) {
      if (v === dialogVersion) showError(error,'signup-error');
    } finally {
      if (v === dialogVersion) {
        $('send-code').disabled = false;
        $('email').readOnly = false;
      }
    }
  };
  $('verify-signup').onsubmit = async event => {
    event.preventDefault();
    if (!apiPage || $('signup').hidden || $('verify-code').disabled) return;
    const v = dialogVersion;
    $('verify-code').disabled = $('restart').disabled = $('login-button').disabled = true;
    showError(null,'signup-error');
    const code = $('otp').value;
    $('otp').value = '';
    try {
      const result = await call(null,'signup/verify',{email:$('email').value.trim(),code},crypto.randomUUID());
      if (v !== dialogVersion || !$('connection').open) return;
      if (!/^bsnn_[A-Za-z0-9_-]{43}$/.test(result.api_key)) throw new Error('Invalid key response.');
      resetSignup();
      $('signup').open = false;
      clearKey();
      $('key').value = result.api_key;
      $('issued').hidden = false;
      $('copy-key').focus();
    } catch (error) {
      if (v === dialogVersion) showError(error,'signup-error');
    } finally {
      if (v === dialogVersion) $('verify-code').disabled = $('restart').disabled = $('login-button').disabled = false;
    }
  };
  $('show-key').onclick = () => {
    const show = $('key').type === 'password';
    $('key').type = show ? 'text' : 'password';
    $('show-key').textContent = show ? 'Hide key' : 'Show key';
  };
  $('copy-key').onclick = async () => {
    const v = dialogVersion;
    try {
      await navigator.clipboard.writeText($('key').value);
      if (v === dialogVersion) $('copy-key').textContent = 'Copied';
    } catch {
      $('key').focus();
      $('key').select();
    }
  };
  function clearKey() {
    $('key').type = 'password';
    $('issued').hidden = true;
    $('copy-key').textContent = 'Copy key';
    $('show-key').textContent = 'Show key';
  }
  $('key').oninput = clearKey;
  function clearPayment() {
    $('topup').hidden = $('pay').hidden = true;
    $('pay').removeAttribute('href');
    $('payment-note').textContent = '';
  }
  $('checkout').onclick = async () => {
    const active = connection;
    if (!active?.billing || $('checkout').disabled) return;
    const {livemode} = active.billing;
    active.checkoutToken ??= crypto.randomUUID();
    $('checkout').disabled = true;
    clearPayment();
    try {
      const result = await call(active.key,'billing/checkout',{},active.checkoutToken);
      if (active !== connection || active.hold) return;
      const link = new URL(result.url);
      if (link.origin !== 'https://checkout.stripe.com' || link.username || link.password)
        throw new Error('Unexpected checkout address.');
      $('pay').href = link.href;
      $('pay').hidden = false;
      $('payment-note').textContent = (livemode ? 'Real payment.' : 'Test checkout. Use test payment details only.') +
        ' Complete checkout in the new tab, then refresh usage here. Credit appears after payment verification.';
    } catch (error) {
      if (active === connection) $('payment-note').textContent = error.message;
    } finally {
      if (active === connection && !active.hold) $('topup').hidden = false;
      $('checkout').disabled = Boolean(connection?.hold);
    }
  };
  $('refresh').onclick = async () => {
    const active = connection;
    if (!active) return;
    $('refresh').disabled = $('run').disabled = true;
    showError(null);
    try {
      const usage = await call(active.key,'usage');
      if (connection !== active) return;
      updateUsage(usage);
    } catch (error) {
      if (connection === active) showError(error);
    } finally {
      $('refresh').disabled = false;
      if (connection === active) $('run').disabled = Boolean(active.hold);
    }
  };
  function hideFleet() {
    $('fleet-view').hidden = true;
    $('fleet').setAttribute('aria-expanded','false');
    $('fleet-list').replaceChildren();
    $('fleet-status').textContent = '';
  }
  $('fleet').onclick = async () => {
    const active = connection;
    if (!active) return;
    if (!$('fleet-view').hidden) return hideFleet();
    $('fleet').disabled = true;
    $('fleet-view').hidden = false;
    $('fleet').setAttribute('aria-expanded','true');
    $('fleet-status').textContent = 'Loading recent plans…';
    try {
      const data = await call(active.key,'fleet');
      if (active !== connection || $('fleet-view').hidden) return;
      $('fleet-status').textContent = 'Reviewed ' + data.scanned_plans + ' recent plans. ' +
        data.stale_excluded + ' outdated plans excluded. ' + (data.truncated ? 'Earlier records omitted. ' : '') +
        'Reported outcomes are unverified.';
      for (const g of data.groups) {
        const card = document.createElement('div');
        const name = document.createElement('strong');
        name.textContent = g.site_id + ' v' + g.revision + ' · ' + g.robot + ' · ' + g.model;
        const score = document.createElement('p');
        score.textContent = 'Simulation · ' + g.simulation.passed + ' passed · ' + g.simulation.failed +
          ' failed · ' + g.simulation.unchecked + ' unchecked';
        card.append(name,score);
        for (const [source,counts] of Object.entries(g.operator_reported)) {
          const line = document.createElement('p');
          line.textContent = 'Reported ' + source + ' · ' + Object.entries(counts).map(([k,n])=>n+' '+k).join(' · ');
          card.append(line);
        }
        if (g.plans_with_truncated_reports) card.append('Earlier reports omitted.');
        $('fleet-list').append(card);
      }
    } catch (error) {
      if (active === connection) $('fleet-status').textContent = error.message;
    } finally { $('fleet').disabled = false; }
  };
  function updateUsage(usage) {
    if (connection.cap !== usage.cap_microusd) {
      connection.checkoutToken = null;
      clearPayment();
    }
    connection.cap = usage.cap_microusd;
    connection.hold = usage.billing_review_required === true;
    $('run').disabled = connection.hold;
    $('checkout').disabled = connection.hold;
    if (connection.hold) {
      clearPayment();
      $('usage').textContent = 'Payments and new plans are paused for billing review. You can still view saved results.';
      return;
    }
    $('usage').textContent = `${usage.plans} plans · ${dollars(usage.spent_microusd)} of ${dollars(usage.cap_microusd)} allowance used · ${dollars(connection.rate)} per plan.`;
  }
  $('connect').onclick = () => {
    if (connection) {
      connection = undefined;
      clearPayment();
      hideFleet();
      $('usage').textContent = $('site').textContent = '';
      $('checkout').hidden = true;
      $('connect').textContent = 'Connect API';
      $('local').hidden = true;
      $('heading').textContent = 'Compare runs';
      showError(null);
      showRuns();
    } else {
      showError(null,'login-error');
      $('connection').showModal();
    }
  };
  $('connection').onclose = () => {
    dialogVersion++;
    $('key').value = '';
    $('email').readOnly = $('login-button').disabled = false;
    $('signup').open = false;
    clearKey();
    resetSignup();
  };
  $('login').onsubmit = async event => {
    event.preventDefault();
    if (!apiPage || $('login').hidden || $('login-button').disabled) return;
    const key = $('key').value.trim(), id = $('site-id').value;
    const v = dialogVersion;
    $('login-button').disabled = $('verify-code').disabled = true;
    showError(null,'login-error');
    try {
      const [usage, models] = await Promise.all([call(key,'usage'),call(key,'models')]);
      const site = await call(key,'sites/' + id).catch(error => {
        if (error.status !== 404) throw error;
        return null;
      });
      if (v !== dialogVersion || !$('connection').open) return;
      if (site && !site.scene.pick) throw new Error('This site does not contain a tabletop. Choose a new site ID.');
      connection = { key, id, site, runs:[], setupToken:crypto.randomUUID(), rate:models.price_microusd, billing:models.billing };
      $('checkout').hidden = !models.billing;
      if (models.billing) {
        const bill = models.billing;
        $('checkout').textContent = (bill.livemode ? 'Add ' : 'Test adding ') +
          'US$' + (bill.amount_cents / 100).toFixed(2) + ' credit';
      }
      $('connection').close();
      $('local').hidden = false;
      $('connect').textContent = 'Disconnect';
      $('site').textContent = site ? `Simulate on site ${id} v${site.revision}. The viewer shows a recording until you simulate.` :
        `Simulate to create site ${id} from the first recording and save your first plan.`;
      updateUsage(usage);
    } catch (error) {
      if (v === dialogVersion) showError(error,'login-error');
    } finally {
      if (v === dialogVersion) $('login-button').disabled = $('verify-code').disabled = false;
    }
  };
  $('plan').onsubmit = async event => {
    event.preventDefault();
    if (!connection || connection.hold || $('run').disabled) return;
    const { key, id } = connection;
    hideFleet();
    $('refresh').disabled = $('fleet').disabled = $('run').disabled = $('connect').disabled = true;
    $('run').textContent = 'Simulating…';
    showError(null);
    try {
      if (!connection.site) {
        connection.site = await call(key,'sites/' + id, {expected_revision:0,scene:runs[0].scene},connection.setupToken);
      }
      const { scene, revision } = connection.site;
      const request = {
        site_id:id, revision, robot:'tabletop', task:'Move the print to the tray',
        start:runs[0].request.start, model:$('planner').value, controller:$('controller').value,
        mass_kg:Number($('mass').value)/1000, friction:Number($('friction').value)
      };
      // Retry the same submission with its original key after a lost response.
      const signature = JSON.stringify(request);
      if (connection.pending?.signature !== signature) {
        connection.pending = { signature, token:crypto.randomUUID() };
      }
      const receipt = await call(key,'plans',request,connection.pending.token);
      connection.pending = null;
      connection.runs.unshift({label:'Local run ' + (connection.runs.length+1), scene, request, receipt, live:true});
      $('heading').textContent = 'Local runs';
      $('site').textContent = `Site ${id} v${revision}. Disconnect to return to the recordings.`;
      showRuns();
      try { updateUsage(await call(key,'usage')); }
      catch { $('usage').textContent = 'Plan saved. Reconnect to refresh usage.'; }
    } catch (error) {
      showError(error);
    } finally {
      $('refresh').disabled = $('fleet').disabled = $('connect').disabled = false;
      $('run').disabled = Boolean(connection?.hold);
      $('run').textContent = 'Simulate';
    }
  };
  // END SERVICE CONTROLS
})();
