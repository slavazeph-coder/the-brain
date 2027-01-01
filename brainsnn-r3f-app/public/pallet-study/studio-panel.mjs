// Only static markup is interpolated here. Operator text goes through textContent.
export const controls=`
<div class="spread">
  <div><span class="eyebrow">Grace · Scene studio</span><h2>Rehearse the pallet move</h2></div>
  <div class="toolrow">
    <button id="studio-open" class="text">Open scene</button><input type="file" hidden id="studio-file" accept=".json,application/json">
    <button class="btn" id="studio-save">Save scene</button>
    <button class="btn" id="studio-blender">Export to Blender</button>
  </div>
</div>
<p class="note">Use one fixed side view of the whole cycle. Grace traces visible shapes on this device. Check every label and dimension before comparing layouts.</p>
<div class="toolrow studio-load">
  <label>Video route (m) <input type="number" id="studio-distance" min="1" max="1000" step="any" inputmode="decimal"></label>
  <button class="btn primary" id="studio-choose">Build from video</button><input id="studio-upload" type="file" accept="video/*,.mov,.m4v,.mp4,.webm" hidden>
  <button id="studio-record" class="btn">Use camera</button><input id="studio-camera" type="file" accept="video/*" capture="environment" hidden>
  <button id="studio-clear" class="text">Reset scene</button>
</div>
<p id="studio-status" role="status"></p>
<div class="workbench">
  <div class="work-view">
    <div class="stagebar">
      <span id="studio-source" class="tag"></span>
      <div class="toolrow"><select id="studio-camera-view" aria-label="Scene view">
        <option value="iso">Overview</option><option value="focus">Follow object</option><option value="top">Plan</option><option value="side">Side</option><option value="front">Front</option>
      </select>
      <select id="studio-light" aria-label="Scene light"><option value="day">Daylight</option><option value="warm">Warm</option><option value="night">Night shift</option></select></div>
    </div>
    <div class="viewport"><canvas id="studio-canvas" tabindex="0" aria-label="Editable objects. Tap to select, drag or arrow keys to orbit, pinch or plus and minus keys to zoom, F to follow."></canvas></div>
    <div class="player"><button class="play" id="studio-play" aria-label="Play object motion">▶</button>
      <input type="range" id="studio-scrub" min="0" max="1" step="any" value="0" aria-label="Object motion">
      <output id="studio-clock"></output>
    </div>
    <div id="studio-evidence" hidden>
      <div class="spread"><b id="studio-sample"></b><div class="toolrow">
        <button class="text" id="studio-calibrate">Mark floor</button><button class="text" id="studio-region">Trace object</button>
      </div></div>
      <p id="studio-guidance" role="status"></p>
      <canvas id="studio-frame" aria-label="Reference frame with visible outline bounds"></canvas>
    </div>
    <p id="studio-warning"></p>
  </div>
  <div class="inspector">
    <div class="spread"><strong>Objects</strong><button class="text" id="studio-add">+ Obstacle</button></div>
    <select id="studio-object" aria-label="Selected object"></select>
    <p id="studio-origin"></p>
    <form id="studio-edit">
      <div class="pair"><label>Label<input id="studio-name" required maxlength="100"></label>
        <label>Role<select id="studio-kind"></select></label></div>
      <label id="studio-mode" hidden>Geometry <select id="studio-shape"><option value="trace">Video outline</option><option value="template">Inferred template</option></select></label>
      <div id="studio-dims" class="fields"></div>
      <div class="toolrow"><button class="btn" id="studio-update">Update object</button>
        <button type="button" class="text" id="studio-remove">Remove</button>
        <button type="button" class="text" id="studio-undo">Undo</button></div>
    </form>
    <p class="note">Positions use the start of replay. Racks and obstacles limit usable aisle width. Other objects are visual references.</p>
  </div>
</div>
<div class="spread studio-check">
  <div><span class="eyebrow">Grace · Planning checks</span><h2 id="studio-verdict" aria-live="polite"></h2></div>
  <select aria-label="Screen a fleet" id="studio-fleet"></select>
</div>
<p class="note" id="studio-details"></p>
<div id="studio-metrics"></div>
<div class="spread"><strong>Physical assumptions</strong><button id="studio-defaults" class="text">Restore assumptions</button></div>
<div class="fields" id="studio-settings"></div>
<p class="note" id="studio-assumptions"></p>
<div class="trials" id="studio-checks"></div>
<p id="studio-history"></p>
<details><summary>Compare all 12 fleets with this layout</summary>
  <p>Three-year net in USD after setup and purchase. Held rows receive zero automated moves. The main shift replay above uses the baseline route.</p>
  <div id="studio-rows"></div>
</details>
<details><summary>Try eight disruptions</summary>
  <p>Each trial changes one physical assumption. Choose one to inspect it. These simulations stay out of Grace’s learning history.</p>
  <div class="trials" id="studio-trials"></div>
</details>
<details id="studio-flow">
  <summary>Find the bottleneck</summary>
  <p>Grace tests a second station at each step of this fleet’s shift. Each truck queues with its load until the next station is free.</p>
  <div class="toolrow"><label>Interruption <select id="studio-failure">
    <option value="">None</option><option value="pickup">Pickup retry</option><option value="zone">Aisle closure</option>
    <option value="drop">Drop recovery</option><option value="charger">Charger delay</option>
  </select></label>
  <label>Minutes <input id="studio-outage" type="number" min="1" max="60" step="1" value="10"></label></div>
  <div class="trials" id="studio-stations"></div>
  <p role="status" id="studio-bottleneck"></p>
  <p class="note">The delay starts at the first request for that station. An extra aisle means a separate route. Results assume the same fleet, shift and demand. Extra construction and equipment costs are excluded. This trial never changes the savings estimate or learning history.</p>
</details>
<details id="studio-litchi"><summary>Replay fork contact with LitchiSim</summary>
  <div id="studio-contact"></div>
  <p>Test braking with a rigid load on two forks. A paired 4090 receives only the numeric settings through XIO. For offline replay, save the test input and use the <a href="https://github.com/slavazeph-coder/the-brain/tree/main/brainsnn-r3f-app/scripts/pallet-study#offline-fork-contact" rel="noreferrer" target="_blank">local runner</a>. Load its report here to compare displacement and tilt.</p>
  <div class="toolrow">
    <label>Fork friction (μ) <input type="number" id="studio-mu" value="0.4" min=".01" max="1.5" step="any" inputmode="decimal"></label>
    <button class="btn primary" id="studio-live">Run on site 4090</button>
    <button class="btn" id="studio-run">Save test input</button>
    <button class="btn" id="studio-receive">Read result</button><input hidden type="file" id="studio-result" accept=".json">
  </div>
  <p id="studio-response" role="status"></p>
</details>
<p class="note">Planning estimates only. Have a qualified integrator verify the route, load and equipment. This study cannot certify a lift or operate a vehicle. Scene files include object labels, geometry, motion and study inputs. They exclude frames and approval history.</p>
`;
