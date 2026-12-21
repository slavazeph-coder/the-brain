import {evaluatePhoneEstimate, readPhoneSpan} from './phone-span.mjs';
import {startPhoneXR, supportsPhoneXR} from './phone-xr.mjs';

const labels = {'arkit-plane':'iPhone AR', 'arkit-lidar':'iPhone AR with LiDAR check',
  'webxr-plane':'Browser AR', 'phone-readings':'Typed readings'};

/** Remount the same control on panel refresh. A span is never applied to a scan automatically. */
export function createPhoneMeasure({download, onMatch, onDiscard, cameraBusy}) {
  const panel = document.createElement('details');
  panel.className = 'phone-measure';
  panel.innerHTML = `
    <summary>Measure with your phone</summary>
    <p class="micro" data-phone="instructions">Mark A and B on a flat, matte surface. Step sideways and repeat in the same order.</p>
    <button class="wide primary" type="button" data-phone="scan" hidden>Start AR measurement</button>
    <p class="micro" data-phone="support">Checking for live AR…</p>
    <input type="file" accept="application/json,.json" data-phone="file" hidden>
    <button class="wide" type="button" data-phone="import">Open phone scan (JSON)</button>
    <details data-phone="manual">
      <summary>Enter two phone readings</summary>
      <p class="micro">In Apple Measure or another AR app, measure the same length from two angles. Only the numbers can be checked here.</p>
      <div class="field-row">
        <label>First<input data-phone="first" inputmode="decimal" type="number" min="0" step="any"></label>
        <label>Second<input data-phone="second" inputmode="decimal" type="number" min="0" step="any"></label>
      </div>
      <label>Units<select data-phone="unit"><option value="0.01">Centimetres</option><option value="1">Metres</option><option value="0.0254">Inches</option></select></label>
      <button class="wide" type="button" data-phone="check">Compare readings</button>
    </details>
    <div data-phone="message" role="status" tabindex="-1"></div>
    <section data-phone="result" hidden>
      <p class="phone-length"><b data-phone="length"></b><span data-phone="imperial"></span></p>
      <p class="micro" data-phone="basis"></p>
      <p class="micro">For planning only. Both readings can be off. Verify before cutting or ordering.</p>
      <button class="primary wide" type="button" data-phone="match">Match A and B on this scan</button>
      <p class="micro" data-phone="later">Open a 3D walkthrough reconstruction to match this length.</p>
      <button class="wide" type="button" data-phone="save">Save phone JSON</button>
      <button class="wide" type="button" data-phone="clear">Clear reading</button>
    </section>`;
  const field = name => panel.querySelector('[data-phone="'+name+'"]');
  let current = null, revision = 0, busy = false;
  // Keep the newly opened controls in reach below the sticky studio header.
  function revealPanel() {
    requestAnimationFrame(() => {
      if (panel.isConnected && panel.open) panel.scrollIntoView({block:'center',behavior:'instant'});
    });
  }
  panel.addEventListener('toggle',revealPanel);
  field('manual').addEventListener('toggle',revealPanel);
  supportsPhoneXR().then(supported => {
    field('scan').hidden = !supported;
    field('support').textContent = supported
      ? 'Allow camera access for AR. Measurements stay on this device.'
      : 'For this browser, import a phone scan or enter two readings.';
  });
  function begin() {
    revision++;
    current = null;
    panel.classList.remove('has-reading');
    field('message').textContent = '';
    field('result').hidden = true;
    onDiscard();
    return revision;
  }
  function clear() {
    begin();
    for (const key of ['first','second','file']) field(key).value = '';
    field('manual').open = panel.open = false;
    field('unit').selectedIndex = 0;
  }
  function error(e) {
    field('message').textContent = e.message;
    field('message').focus();
  }
  function accept(raw) {
    const {source,distanceM,spreadM} = evaluatePhoneEstimate(raw);
    current = raw;
    panel.classList.add('has-reading');
    field('length').textContent = '≈ '+distanceM.toFixed(2)+' m';
    field('imperial').textContent = (distanceM/.0254).toFixed(1)+' in';
    field('basis').textContent = labels[source]+' · Two readings differ by '+(spreadM*100).toFixed(1)+' cm.';
    field('save').hidden = source === 'phone-readings';
    field('result').hidden = false;
    field('message').textContent = 'Phone estimate';
    field('message').focus();
  }
  field('manual').addEventListener('input', begin);
  field('check').onclick = () => {
    begin();
    try {
      const lengthsM = ['first','second'].map(key => field(key).valueAsNumber*Number(field('unit').value));
      accept({source:'phone-readings',lengthsM});
    } catch (e) { error(e); }
  };
  field('import').onclick = () => field('file').click();
  field('file').onchange = async () => {
    const file = field('file').files[0];
    if (!file) return;
    field('file').value = '';
    const id = begin();
    try {
      const raw = await readPhoneSpan(file);
      if (id === revision) accept(raw);
    } catch (e) { if (id === revision) error(e); }
  };
  field('scan').onclick = () => {
    if (busy) return;
    if (cameraBusy()) return error(Error('Stop walkthrough recording before starting AR.'));
    const id = begin();
    busy = true;
    void startPhoneXR({
      onCapture:raw => { if (id === revision) accept(raw); },
      onError:e => { if (id === revision) error(e); },
      onClose:() => { busy = false; },
    });
  };
  field('match').onclick = () => { if (current) onMatch(current); };
  field('clear').onclick = clear;
  field('save').onclick = () => {
    if (current?.sessionId) download('brainsnn-phone-'+current.sessionId+'.json',current);
  };
  return {clear, reveal(){
    panel.open = true;
    const title = panel.querySelector('summary');
    title.focus({preventScroll:true});
    if (document.readyState === 'complete') revealPanel();
    else window.addEventListener('load',revealPanel,{once:true});
  }, mount(host, canMatch) {
    field('match').hidden = !canMatch;
    field('later').hidden = canMatch;
    host.append(panel);
  }};
}
