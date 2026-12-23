import { $, set, element, fields, numbers, usd, download } from './ui.mjs';
import { ownerApi, ownerToken, signIn, signOut, OwnerRequired } from '../connect-owner.mjs';
import { compareOutcome, feedbackMessages, feedbackReference, outcomeFeedback, reviewFile, sameFeedbackGoal, validFeedbackReference } from './workflow.mjs';
import { defaults, runGrace } from './grace.mjs';

const sessionKey = 'brainsnn.replay.hotel.history.v1';
// The tab may contain partial records or outcomes from an older planner. Only
// replay a sample whose inputs still reproduce its original plan.
function validSample(row) {
  try {
    if (!row?.config || !Object.keys(defaults).every(key => Object.hasOwn(row.config, key))
      || !/^replay_[0-9a-f]{64}$/.test(row.planId)
      || !['approved','declined'].includes(row.decision)) return false;
    const previous = runGrace(row.config);
    if (previous.id !== row.planId || previous.status === 'hold' || row.strategy !== previous.strategy) return false;
    if (row.outcome !== null) {
      if (row.decision !== 'approved' || row.outcome?.source !== 'sample') return false;
      compareOutcome(previous, row.outcome);
    }
    return true;
  } catch { return false; }
}
const readHistory = () => {
  try {
    const raw = sessionStorage.getItem(sessionKey);
    if (!raw || raw.length > 65536) return [];
    const list = JSON.parse(raw);
    if (Array.isArray(list)) {
      const rows = list.slice(0,12).filter(validSample);
      return rows.map(row => {
        const {basedOn,...rest} = row;
        if (!validFeedbackReference(basedOn,row.planId,'sample')) return rest;
        const matched = rows.some(original => {
          if (original.planId !== basedOn.planId || !original.outcome || !sameFeedbackGoal(original.config,row.config)) return false;
          const ref = feedbackReference(runGrace(original.config),original);
          return ref.receiptId === basedOn.receiptId && ref.outcomeSha256 === basedOn.outcomeSha256;
        });
        return matched ? row : rest;
      });
    }
  } catch { /* The sample also works in memory only. */ }
  return [];
};

export function attachReview(restore, onChanged = () => {}) {
  let plan, source, record, places = [], replays = [], history = readHistory();
  let epoch = 0, pending = false, followup = null, trackingReference = null;
  const inputs = fields('actual',[
    ['completed','Completed trips',0,256,1],['onTime','On-time trips',0,256,1],
    ['interventions','Staff interventions',0,1000000,1],['cost','Shift cost (USD)',0,1000000,.01],
    ['minutes','Elapsed minutes',.01,1440],
  ]);
  const selectedPlace = () => places.find(p => p.id === $('place').value);
  const prefix = () => '/places/' + encodeURIComponent(selectedPlace().id) + '/replays';
  function error(message) {set('review-error',message);}
  function clearPrivate() {
    places = []; replays = []; record = null;
    $('place').replaceChildren(); $('prior').replaceChildren();
    $('passcode').value = ''; $('why').value = '';
    $('field').reset();
  }

  function renderOutcome() {
    const host = $('outcome');
    host.replaceChildren();
    if (!record?.outcome) return;
    const value = record.outcome;
    const result = compareOutcome(plan, value);
    const label = value.source === 'sample' ? 'Fictional shift' : 'Operator entry · unverified';
    host.append(element('strong', label + (result.met ? ' · deadline met' : ' · target missed')),
      element('div', value.completed + '/' + value.attempts + ' completed · ' + value.onTime + ' on time · ' + value.minutes + ' min · ' + usd(value.cost) + ' total'),
      element('div', result.interventionsPer100.toFixed(1) + ' interventions per 100 attempts vs ' +
        plan.selected.interventionsPer100 + ' expected. ' + usd(result.costPerJob) + ' per completion vs ' + usd(plan.selected.costPerJob) + ' forecast.'),
      element('p','Grace · ' + result.advice));
  }

  function currentFeedbackReference() {
    const reference = followup && plan.id !== followup.reference.planId ? followup.reference : record?.basedOn;
    return validFeedbackReference(reference,plan.id,source ? 'operator' : 'sample') ? reference : null;
  }

  function renderFeedback(row) {
    const host = $('feedback');
    host.replaceChildren();
    const active = currentFeedbackReference();
    const historical = !source && history.find(item => item.planId === plan.id && item.basedOn)?.basedOn;
    const from = active || historical;
    if (from) {
      host.append(element('strong',active ? 'Feedback trial · original evidence retained' : 'Previous feedback trial · new review required'),
        element('p','Previous plan ' + from.planId.slice(0,20) + '… · ' +
          (from.reportedSource === 'sample' ? 'fictional shift' : 'operator report') +
          '. The original delivery goal, deadline, budget and staff constraint are kept. Review this scenario separately.'));
    }
    const feedback = outcomeFeedback(plan,row);
    if (!feedback) return;
    host.append(element('strong','Grace’s next review'),element('p',feedbackMessages[feedback.next.reason]));
    const button = element('button', feedback.next.patch ? 'Test missing evidence' : 'Review next scenario');
    button.id = 'next-feedback';
    button.type = 'button';
    button.disabled = pending;
    button.onclick = () => {
      try {
        if (source && (row.placeId !== selectedPlace()?.id || row.version !== selectedPlace()?.version || row.stale))
          throw Error('Reload the operator report from this building version before a feedback trial.');
        const context = {reference:feedbackReference(plan,row),config:plan.config,source,row};
        if (feedback.next.patch) {
          // Deliberately test missing evidence, without claiming the original cart was lost.
          restore({...plan.config,...feedback.next.patch},source,null,null,context);
        } else {
          followup = context;
          $('tune').open = true;
          $('tune').scrollIntoView({block:'nearest'});
        }
      } catch (e) {error(e.message);}
    };
    host.append(button);
    if (feedback.next.patch) host.append(element('p','This creates a simulation hold. Confirm the obstacle evidence before another plan can be approved.'));
    else host.append(element('p','Check the evidence and choose a changed scenario. The same plan cannot start a new owner trial.'));
  }

  function showHistory(id, rows, privateList) {
    const node = $(id);
    node.replaceChildren();
    for (const row of rows) {
      const button = element('button', (row.stale ? 'Outdated · ' : '') + row.config.trips + ' deliveries in ' +
        row.config.targetMinutes + ' min · ' + row.strategy + ' · ' + row.decision +
        (row.outcome ? ' · ' + row.outcome.interventions + ' interventions' : ''));
      button.disabled = row.stale || pending;
      button.onclick = () => {
        try {
          // Play back only the plan. A cached sample decision can never approve a new proposal.
          restore(row.config, privateList ? row.site : null, privateList ? row : null, row.planId);
          if (!privateList) set('account','Reopened the hotel inputs. A new sample review is required.');
        } catch (e) {error(e.message);}
      };
      node.append(button);
    }
    if (!rows.length) node.textContent = privateList ? 'No trials loaded for this building.' : 'No sample decisions in this tab yet.';
  }

  function render() {
    const sample = !source, eligible = source?.world.provenance === 'observed';
    const decision = record?.decision ?? (plan.status === 'hold' ? 'held' : 'pending');
    const allowed = sample || !!record;
    set('decision', (sample ? 'Sample · ' : '') + (allowed ? decision : 'Local preview'));
    $('decision').dataset.state = decision === 'held' || decision === 'declined' ? 'hold' : '';
    set('bound', (sample ? 'Practice the owner decision here. This fictional trial stays in this tab.' :
      eligible ? 'An owner can save a proposal against a building version. The site operator remains responsible for the field trial.' :
      'This layout is for planning only. Owner review needs a source marked observed with map and scale checked.') +
      ' No order, message or robot command is issued.');
    $('owner-panel').hidden = !eligible;
    $('signin').hidden = $('logout').hidden = !eligible;
    if (eligible) {
      $('signin').hidden = !!places.length;
      $('logout').hidden = !places.length;
    }
    $('owner-actions').hidden = !eligible || !places.length;
    $('save-owner').disabled = pending || !!record || !selectedPlace();
    $('decision-actions').hidden = decision !== 'pending' || !allowed;
    $('why-label').hidden = sample;
    set('approve',sample ? 'Approve sample trial' : 'Record approval');
    $('field').hidden = decision !== 'approved' || !!record?.outcome;
    $('fill').hidden = !sample;
    set('result-heading',sample ? 'Try a fictional shift' : 'Enter the operator’s shift');
    set('definition', 'Use all ' + plan.config.trips + ' attempts, including incomplete trips. Count each time staff had to unblock a delivery.');
    for (const k of ['completed','onTime']) inputs[k].max = plan.config.trips;
    const previous = (sample ? history : replays).find(r => r.planId === plan.id && !r.stale && r.outcome &&
      (!followup || r.planId === followup.reference.planId || (sample
        ? r.basedOn?.planId === followup.reference.planId : r.basedOnReplayId === followup.row.id)));
    let message = decision === 'held' ? plan.reason : record?.reason || '';
    if (!record && previous) {
      message += ' Previous ' + (sample ? 'fictional' : 'operator-reported') + ' shift for this plan had ' +
        previous.outcome.interventions + ' staff interventions. ' + compareOutcome(plan,previous.outcome).advice;
    }
    set('account',message);
    showHistory('history',sample ? history : replays,!sample);
    if (eligible) showHistory('prior',replays,true);
    renderOutcome();
    renderFeedback(record?.outcome ? record : previous);
  }

  function update(next, site, fromOwner = null, {changeSite = false, feedback = null, trackingFeedback = null} = {}) {
    const entering = site?.world.provenance === 'observed' && source?.world.provenance !== 'observed';
    ++epoch;
    if (changeSite) followup = feedback;
    const changedGoal = followup && !sameFeedbackGoal(next.config,followup.config);
    if (followup && (site !== followup.source || changedGoal)) followup = null;
    plan = next;
    source = site;
    record = fromOwner;
    trackingReference = !site ? trackingFeedback : null;
    $('field').reset(); $('why').value = '';
    if (!site || site.world.provenance !== 'observed') clearPrivate();
    error('');
    render();
    if (changedGoal) error('The business goal changed. This is a separate plan; the original feedback stays with its original goal.');
    // Keep the fictional hotel entirely local. An existing owner session
    // only needs a building list when an observed route opens.
    const token = entering && ownerToken();
    if (token) loadPlaces(token);
  }

  function remember(row) {
    if (source) replays = [row,...replays.filter(r=>r.id!==row.id)].slice(0,50);
    else {
      if (followup && plan.id !== followup.reference.planId) row = {...row,basedOn:followup.reference};
      history = [row,...history.filter(r=>r !== record)].slice(0,12);
      try { sessionStorage.setItem(sessionKey,JSON.stringify(history)); } catch { /* optional */ }
    }
    record = row;
    render();
    onChanged();
  }

  // A late response cannot authorize the next route, another building or a new session.
  async function ownerWork(operation, accept) {
    if (pending) return;
    error('');
    const lease = epoch;
    pending = true;
    $('record').inert = true;
    try {
      const data = await operation();
      if (lease === epoch) accept(data);
      else error('The plan changed. Reload decisions to check the saved building record.');
    } catch (e) {
      if (e instanceof OwnerRequired) {followup=null;clearPrivate(); render();}
      error(e.message);
    } finally {
      pending = false; $('record').inert = false; render();
    }
  }

  function listPlaces(data, keepId) {
    followup=null;clearPrivate();
    places = data.places.filter(p=>!p.disabled_at);
    $('place').replaceChildren(new Option('Choose a building',''),...places.map(p=>new Option(p.name + ' · v' + p.version,p.id)));
    if (!places.length) error('Add an active building in the owner console before saving a trial.');
    else if (keepId && places.some(p => p.id === keepId)) $('place').value = keepId;
    else if (keepId) error('That building is no longer active. Choose another building.');
    return selectedPlace();
  }
  function loadPlaces(token) {
    return ownerWork(() => ownerApi('GET','/places',undefined,{token}), listPlaces);
  }
  $('signin').onsubmit = async e => {
    e.preventDefault();
    const pass = $('passcode').value;
    $('passcode').value = '';
    const lease = epoch;
    try {
      const token = await signIn(pass);
      if (lease === epoch) await loadPlaces(token);
    } catch (e) {error(e.message);}
  };
  $('logout').onclick = () => {++epoch;followup=null;signOut();clearPrivate();render();};
  $('place').onchange = () => {++epoch;followup=null;record=null;replays=[];$('why').value='';$('field').reset();render();};
  $('refresh').onclick = () => {
    const selected = selectedPlace();
    if (!selected) return error('Choose a building.');
    const context = followup;
    ownerWork(() => Promise.all([ownerApi('GET','/places'), ownerApi('GET',prefix())]), ([data, trials]) => {
      const active = listPlaces(data, selected.id);
      if (!active) return;
      replays=trials.replays.map(row => row.version === active.version ? row : {...row, stale:true});
      const found = replays.find(r=>!r.stale && r.planId===plan.id) || null;
      if (context && active.version === selected.version && replays.some(r=>!r.stale && r.id===context.row.id && r.outcome)) {
        followup=context;
        if (found && found.id !== context.row.id && found.basedOnReplayId !== context.row.id) {
          error('This scenario already has an unrelated review. Choose another scenario for a new feedback trial.');
          return;
        }
      }
      record=found;
      if (active.version !== selected.version) error('The building changed. Check that this floor still matches before saving a new proposal.');
    });
  };
  $('save-owner').onclick = () => {
    const place = selectedPlace();
    if (!place || !source) return;
    if (followup && plan.id === followup.reference.planId) return error('Choose a changed scenario before saving a new feedback trial.');
    const basedOnReplayId = followup?.row.id;
    ownerWork(() => ownerApi('POST',prefix(),{version:place.version,config:plan.config,site:source,planId:plan.id,
      ...(basedOnReplayId ? {basedOnReplayId} : {})}),row => {
        remember(row);
        if (basedOnReplayId && ['approved','declined'].includes(row.decision))
          error('This feedback scenario already has a recorded decision. Choose another scenario for a new trial.');
      });
  };
  function submit(action, values) {
    error('');
    if (!source) {
      remember({ ...record, planId:plan.id, strategy:plan.strategy, config:plan.config, outcome:null, ...values });
      return;
    }
    if (!record || record.stale || plan.id!==record.planId || record.placeId!==selectedPlace()?.id) return error('Reload the reviewed plan.');
    const url = prefix() + '/' + encodeURIComponent(record.id) + '/' + action;
    ownerWork(() => ownerApi('POST',url,{version:record.version,planId:plan.id,...values}),remember);
  }
  function decide(decision) {
    if (plan.status==='hold') return;
    const reason = source ? $('why').value.trim() : 'Sample decision only.';
    if (!reason) return error('Record why you made this decision.');
    submit('decision',{decision,reason});
  }
  $('approve').onclick = () => decide('approved');
  $('decline').onclick = () => decide('declined');
  $('fill').onclick = () => {
    const n=plan.config.trips;
    const values={completed:n,onTime:n,interventions:1,cost:Math.max(1,plan.selected.shiftCost+1),
      minutes:Math.min(plan.config.targetMinutes,Math.max(.1,Math.ceil(plan.selected.meanSeconds/60)))};
    for (const [name,input] of Object.entries(inputs)) input.value=values[name].toFixed(name==='cost'?2:3).replace(/\.000$/,'');
  };
  $('field').onsubmit = e => {
    e.preventDefault();
    if (!record || record.decision!=='approved') return;
    const outcome={...numbers(inputs),attempts:plan.config.trips,source:source?'operator':'sample'};
    try {compareOutcome(plan,outcome);submit('outcome',{outcome});} catch (e) {error(e.message);}
  };
  function exportReview() {
    return reviewFile(plan,record,{source,basedOn:currentFeedbackReference(),trackingFeedback:trackingReference});
  }
  $('receipt').onclick = () => download('XIO-Grace-review.json',exportReview());
  $('campaign').onclick = () => download('BrainSNN-simulation.json',{
    request:plan.request,receipt:plan.receipt,replay:{config:plan.config,id:plan.id,source},
  });
  return {update, export:exportReview, setTrackingFeedback(reference) {trackingReference = !source ? reference : null;}};
}
