import { compareRoomSavings, roomDefaults, roomLimits } from './room-savings.mjs';
import { element, numbers } from './ui.mjs';

const profiles = { full: 'Dexterous', limited: 'Simple gripper' };
const fields = {
  minutes: 'Staff minutes per routine today',
  daily: 'Routines per day',
  days: 'Days per month',
  rate: 'Staff cost ($/hour)',
  cashPercent: 'Freed hours that cut payroll (%)',
  review: 'Staff review (min/run)',
  remote: 'Remote help (avg min/run)',
  remoteRate: 'Remote help ($/hour)',
  fullFee: 'Dexterous ($/month)',
  limitedFee: 'Simple gripper ($/month)',
};
const money = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD' });
const hours = new Intl.NumberFormat('en-CA', {maximumFractionDigits: 2});
const dollars = n => money.format(Math.abs(n) < .005 ? 0 : n);

export const costMarkup = `
<section id="room-savings" aria-labelledby="room-cost-title">
  <div class="row">
    <div class="kicker">03 / Monthly estimate · CAD</div>
    <button id="room-calc-reset" class="plain">Reset inputs</button>
  </div>
  <h2 id="room-cost-title" tabindex="-1">What could your hotel save?</h2>
  <p class="grace-line"><strong>Grace</strong> <span id="room-cost-guide"></span></p>
  <p id="room-insight" role="status"></p>
  <div id="room-money" class="room-pair"></div>
  <p id="room-cost-error" role="alert"></p>
  <div class="fields" id="room-inputs"></div>
  <p id="room-base"></p>
  <details>
    <summary>How I estimate savings</summary>
    <p>Use the staff time for just the demonstrated routine. I split it according to each step’s share of the clip. Staff keep held steps and any runs above the handling limit. For one humanoid I cap runs at 24 hours a day before travel, setup, downtime or charging. Enter a realistic daily volume.</p>
    <p>I subtract staff review time on each run. Only hours that actually reduce paid work count towards cash savings. Extra staff time, remote help and the monthly fee reduce the result. Enter equipment, setup spread over the lease, service and other ongoing costs in each fee. Don’t count bundled remote help twice.</p>
    <p>Both profiles are fictional. The model assumes successful completion of every simulated step. Check task quality, time and costs with a supervised trial before making a purchase.</p>
  </details>
  <div class="choices">
    <button id="room-back">Back to the rehearsal</button>
    <button id="room-export">Download XIO review</button>
    <a href="https://www.xioai.co/replay#room-lesson" target="_blank" rel="noreferrer">Review in XIO Connect ↗</a>
  </div>
  <small>Download the selected simulation, then open the file in XIO Connect to check a supervised trial. It includes reviewed actions, times, motion curves and simulated results. Your recording and cost inputs stay here.</small>
</section>`;

export function attachSavings(get) {
  let lesson;
  const inputs = {};
  for (const [key, title] of Object.entries(fields)) {
    const label = element('label', title);
    const [min, max] = roomLimits[key];
    const whole = key === 'daily' || key === 'days';
    const input = document.createElement('input');
    Object.assign(input, {type: 'number', name: key, min, max, required: true,
      step: whole ? '1' : 'any', inputMode: whole ? 'numeric' : 'decimal'});
    label.append(input);
    get('inputs').append(label);
    inputs[key] = input;
  }

  function card(key, data, runs) {
    const result = document.createElement('article');
    result.dataset.unit = key;
    const title = element('h3', profiles[key]);
    const net = element('strong', dollars(data.net));
    net.dataset.negative = String(data.net < -.005);
    const delta = data.extraHours ? hours.format(data.extraHours)+' extra staff hours' :
      hours.format(data.freedHours)+' staff hours freed';
    result.append(title, net, element('small', 'Net per month · '+delta));
    const breakdown = document.createElement('dl');
    for (const [label, value] of [
      ['Labour value freed', data.capacityValue],
      ['Payroll avoided', data.cashAvoided],
      ['Extra staff cost', data.extraCost],
      ['Remote help', data.remoteCost],
      ['Monthly fee', data.fee],
    ]) {
      breakdown.append(element('dt',label), element('dd',dollars(value)));
    }
    result.append(breakdown);
    const count = data.plan.summary;
    let note = count.completed+' simulated · '+count.held+' held. ';
    if (!data.share) note += 'All work stays with staff. The fixed fee still applies.';
    else if (data.modeledRuns < runs) note += 'Only '+data.modeledRuns+' of '+runs+' runs fit before travel and charging.';
    else if (data.breakEvenFee < 0) note += 'Even with no fee, assistance costs more than the payroll avoided.';
    else note += 'Break-even monthly fee '+dollars(data.breakEvenFee)+'.';
    result.append(element('small', note));
    return result;
  }

  function update() {
    if (!lesson) return;
    const values = numbers(inputs);
    const results = get('money');
    const bad = Object.keys(inputs).find(key => !inputs[key].validity.valid);
    results.hidden = !!bad;
    get('cost-error').textContent = bad ? fields[bad]+' — '+inputs[bad].validationMessage : '';
    if (bad) {
      results.replaceChildren();
      get('base').textContent = get('insight').textContent = '';
      return;
    }
    const comparison = compareRoomSavings(lesson, values);
    const {full, limited} = comparison;
    const best = full.net >= limited.net ? full : limited;
    const model = profiles[best.plan.profile];
    let insight;
    if (!full.share && !limited.share) insight = 'I’ve held every step for staff. Neither humanoid frees time here.';
    else if (!comparison.runs) insight = 'There are no routines this month. Fixed fees still apply.';
    else if (!values.cashPercent) insight = 'With payroll unchanged, any time freed is available for other work. It won’t offset the fees.';
    else if (best.net < -.005) insight = 'Both options add cost. Check review time and fees before planning a trial.';
    else if (Math.abs(full.net-limited.net) < .005) insight = 'Both profiles give the same monthly result at these rates.';
    else if (best.net < .005) insight = model+' breaks even at these rates.';
    else insight = model+' has the higher estimated net savings. I’d check the '+hours.format(best.freedHours)+' hours freed in a supervised trial.';
    get('insight').textContent = insight;
    results.replaceChildren(...Object.keys(profiles).map(key => card(key, comparison[key], comparison.runs)));
    get('base').textContent = comparison.runs+' routines per month · '+hours.format(comparison.baselineHours)+
      ' staff hours today. Negative amounts mean added cost.';
  }

  function reset() {
    for (const [key, input] of Object.entries(inputs)) input.value = roomDefaults[key];
    if (lesson?.source === 'local-video') inputs.minutes.value = Number((lesson.durationMs/60000).toFixed(3));
    update();
  }
  get('inputs').oninput = update;
  get('calc-reset').onclick = reset;
  return (next, newRecording) => {
    const changed = !lesson || lesson.source !== next.source || lesson.durationMs !== next.durationMs;
    lesson = next;
    get('cost-guide').textContent = (lesson.source === 'sample' ?
      'I’m using a fictional 10-minute routine for this short example. ' :
      'I started with the length of your clip. ') +
      'Replace the sample costs and workload below. If staff use the time elsewhere, set the payroll reduction to 0%.';
    if (changed || newRecording) reset();
    else update();
  };
}

// Optional narration only reads the fixed prompts, using an on-device voice.
// Keep every instruction visible on browsers without local speech support.
export function attachNarration(get, pause) {
  const synth = window.speechSynthesis;
  const toggle = get('listen');
  const film = get('film');
  let voice, speech, enabled = false;
  function available() {
    voice = synth?.getVoices().find(v => v.localService && /^en(-|_|$)/i.test(v.lang));
    toggle.hidden = !voice;
  }
  function stop() {
    if (speech) synth.cancel();
    speech = null;
  }
  function say(text) {
    stop();
    if (!voice || !enabled || !film.paused || document.hidden) return;
    speech = new SpeechSynthesisUtterance(text);
    speech.voice = voice;
    speech.lang = voice.lang;
    speech.onend = speech.onerror = e => { if (e.utterance === speech) speech = null; };
    synth.speak(speech);
  }
  toggle.onclick = () => {
    enabled = !enabled;
    toggle.setAttribute('aria-pressed', String(enabled));
    toggle.textContent = enabled ? 'Mute guide' : 'Hear guide';
    if (enabled) film.pause();
    say(get('intro').textContent);
  };
  film.onplay = () => { stop(); pause(); };
  if (synth && window.SpeechSynthesisUtterance) {
    available();
    synth.addEventListener('voiceschanged', available);
  }
  return { say, stop, dispose() {
    stop();
    film.pause();
    synth?.removeEventListener('voiceschanged', available);
  }};
}
