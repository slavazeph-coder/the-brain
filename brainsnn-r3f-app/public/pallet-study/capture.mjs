// The file stays in the browser. Only reviewed timings and dimensions leave this component.
const tenths = n => Math.round(n * 10) / 10;

export function reviewMove({durationSec, startSec, dropSec, endSec, distanceM, loadKg, dropMethod}) {
  if (![durationSec, startSec, dropSec, endSec].every(Number.isFinite) ||
      startSec < 0 || !(startSec < dropSec && dropSec < endSec && endSec <= durationSec))
    throw new Error('Mark pickup, drop and return in order, within the clip.');
  const manualSec = tenths(endSec - startSec);
  if (manualSec < 1 || manualSec > 3600)
    throw new Error('Select a complete cycle between 1 second and 1 hour.');
  if (!Number.isFinite(distanceM) || distanceM < 1 || distanceM > 1000)
    throw new Error('Enter a measured one-way distance from 1 to 1,000 m.');
  if (!Number.isInteger(loadKg) || loadKg < 1 || loadKg > 10000)
    throw new Error('Enter a whole load from 1 to 10,000 kg including the pallet.');
  return {manualSec, distanceM, loadKg, evidence: {
    source: 'local-video', reviewed: true, durationSec, startSec, dropSec, endSec,
    dropMethod: dropMethod === 'motion-hint' ? 'motion-hint' : 'manual'
  }};
}

// Look for a lull between two periods of motion, not a semantic pallet detection.
// Equal sampling intervals. Reject flat scenes and scenes without a distinct pause.
export function pauseIndex(changes) {
  let best = 0, index = null;
  for (let i = Math.ceil(changes.length * .2); i < changes.length * .8; ++i) {
    const before = Math.max(...changes.slice(0, i));
    const after = Math.max(...changes.slice(i + 1));
    const contrast = Math.min(before, after);
    const score = (contrast - changes[i]) / (1 + Math.abs(.5 - (i + .5) / changes.length));
    if (contrast >= 2 && changes[i] < contrast * .35 && score > best) {
      best = score;
      index = i;
    }
  }
  return index;
}

function seek(video, time, signal) {
  if (video.readyState >= 2 && Math.abs(video.currentTime - time) < .001 && !video.seeking) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      video.removeEventListener('seeked', finish);
      if (!signal.aborted && video.readyState >= 2 && !video.seeking && Math.abs(video.currentTime - time) < .2) resolve();
      else reject(new Error('Seek unavailable'));
    };
    const timer = setTimeout(finish, 2500);
    signal.addEventListener('abort', finish, {once:true});
    video.addEventListener('seeked', finish, {once:true});
    video.currentTime = time;
  });
}

async function suggestPause(video, start, end, signal, progress) {
  const canvas = document.createElement('canvas');
  canvas.width = 48;
  canvas.height = 32;
  const ctx = canvas.getContext('2d', {willReadFrequently:true});
  const changes = [], step = (end - start) / 24;
  let last;
  for (let i = 0; i <= 24; ++i) {
    // Avoid seeking to the exact end, which can show a blank frame.
    await seek(video, Math.min(start + i * step, end - .015), signal);
    if (signal.aborted) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const frame = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    if (last) {
      let diff = 0;
      for (let p = 1; p < frame.length; p += 4) diff += Math.abs(frame[p] - last[p]);
      changes.push(4 * diff / frame.length);
    }
    last = frame;
    progress(i);
  }
  const i = pauseIndex(changes);
  return i === null ? null : tenths(start + (i + .5) * step);
}

const marks = [['startSec','Pickup starts'], ['dropSec','Drop complete'], ['endSec','Back at start']];
const icon = paths => '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths + '</svg>';

export function mountCapture(root, onApply, initial = {}, enhance) {
  root.innerHTML = `
  <div class="pm-capture">
    <p>Film one complete move from a fixed spot outside the route. Include pickup, drop and the empty return. Use normal speed.</p>
    <div class="pm-pickers">
      <label>${icon('<rect x="2" y="5" width="14" height="14" rx="3"/><path d="m16 10 6-4v12l-6-4Z"/>')} Record video<input type="file" accept="video/*" capture="environment"></label>
      <label>${icon('<path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5"/>')} Choose video<input type="file" accept="video/*,.mov,.mp4,.m4v,.webm"></label>
    </div>
    <small>Grace checks motion on this device. Only a separate SAM + Qwen request shares sampled frames. Check every label before use.</small>
    <div data-screen></div>
    <div data-note role="status"></div>
    <section hidden>
      <div class="pm-track"><span data-clock></span><button type="button" data-suggest>Find a pause</button></div>
      <fieldset>
        <legend>Scrub to each point and tap Set here, or enter seconds.</legend>
        <div class="pm-marks">${marks.map(([key, title]) => `
          <div><label>${title}<input name="${key}" type="number" min="0" step=".1" inputmode="decimal" placeholder="Seconds" required></label>
          <button type="button" data-set="${key}" aria-label="Set ${title} here">Set here</button></div>`).join('')}
        </div>
        <div class="pm-dims">
          <label>One way (m)<input name="distanceM" type="number" min="1" max="1000" step=".1" inputmode="decimal" required></label>
          <label>Load incl. pallet (kg)<input name="loadKg" type="number" min="1" max="10000" step="1" inputmode="numeric" required></label>
        </div>
        <div data-summary aria-live="polite"></div>
        <label class="pm-review"><input type="checkbox"> I checked all three times, the measured route and the load.</label>
        <div class="pm-actions"><button type="button" data-clear>Remove clip</button><button type="button" data-apply disabled>Use this move</button></div>
      </fieldset>
    </section>
  </div>`;

  const query = selector => root.querySelector(selector);
  const screen = query('[data-screen]'), note = query('[data-note]'), panel = query('section');
  const apply = query('[data-apply]'), suggest = query('[data-suggest]'), review = query('input[type=checkbox]');
  const fields = Object.fromEntries([...root.querySelectorAll('input[type=number]')].map(field => [field.name, field]));
  const summary = query('[data-summary]'), clock = query('[data-clock]'), group = query('fieldset');
  let video, url, scan, dropMethod, durationSec;
  const labeler = enhance?.({root,screen,note,fields,values,update,review,suggest,group});

  function clear(message = '') {
    labeler?.clear();
    scan?.abort();
    scan = null;
    panel.hidden = true;
    group.disabled = false;
    suggest.textContent = 'Find a pause';
    review.checked = false;
    apply.disabled = true;
    const previous = video;
    video = null;
    if (previous) {
      previous.pause();
      previous.removeAttribute('src');
      previous.load();
      previous.remove();
    }
    if (url) URL.revokeObjectURL(url);
    url = null;
    note.textContent = message;
  }

  function values() {
    return {durationSec, dropMethod, ...Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.valueAsNumber]))};
  }

  function update(reset = true) {
    if (reset) review.checked = false;
    apply.disabled = true;
    try {
      const move = reviewMove(values());
      const annotation=labeler?.reviewed();
      if (annotation) move.evidence.annotation=annotation;
      if (Object.values(fields).some(f => !f.validity.valid)) throw new Error('Use tenths of seconds and metres, and whole kilograms.');
      summary.textContent = move.manualSec.toFixed(1) + ' s per move including return';
      apply.disabled = !review.checked || Boolean(scan) || panel.hidden;
      return move;
    } catch (error) {
      summary.textContent = error.message;
    }
  }

  function load(file) {
    if (!file) return;
    clear();
    if (!file.size || (!file.type.startsWith('video/') && !/\.(mov|mp4|m4v|webm)$/i.test(file.name))) {
      note.textContent = 'Choose a non-empty video file.';
      return;
    }
    const current = video = document.createElement('video');
    current.muted = current.playsInline = current.controls = true;
    // Read timing without preloading the whole recording. Mobile browsers may
    // defer the first decoded frame until the operator plays or seeks.
    current.preload = 'metadata';
    current.setAttribute('aria-label', 'Pallet move preview');
    screen.append(current);
    note.textContent = 'Opening on this device…';
    current.onerror = () => {
      if (video === current) clear('This video could not play. Try an H.264 MP4 or record in Most Compatible mode.');
    };
    current.onloadedmetadata = () => {
      if (video !== current || !panel.hidden) return;
      durationSec = Math.floor(current.duration * 10) / 10;
      if (!Number.isFinite(durationSec) || durationSec < 1 || !current.videoWidth)
        return clear('Choose a playable video at least one second long.');
      panel.hidden = false;
      dropMethod = 'manual';
      fields.startSec.value = '0';
      fields.dropSec.value = '';
      fields.endSec.value = durationSec;
      fields.distanceM.value = initial.distanceM ?? '';
      fields.loadKg.value = initial.loadKg ?? '';
      for (const [key] of marks) fields[key].max = durationSec;
      note.textContent = '';
      labeler?.ready(current,file,durationSec);
      current.ontimeupdate();
      update();
    };
    current.ontimeupdate = () => {
      if (video === current && !panel.hidden)
        clock.textContent = current.currentTime.toFixed(1) + ' / ' + durationSec.toFixed(1) + ' s';
    };
    url = URL.createObjectURL(file);
    current.src = url;
  }

  for (const picker of root.querySelectorAll('.pm-pickers input[type=file]')) picker.onchange = () => {
    const file = picker.files[0];
    picker.value = '';
    load(file);
  };
  for (const button of root.querySelectorAll('[data-set]')) button.onclick = () => {
    video.pause();
    const key = button.dataset.set;
    fields[key].value = Math.min(durationSec, tenths(video.currentTime));
    labeler?.change(key);
    if (key === 'dropSec') dropMethod = 'manual';
    note.textContent = '';
    update();
  };
  for (const field of Object.values(fields)) field.oninput = () => {
    labeler?.change(field.name);
    if (field === fields.dropSec) dropMethod = 'manual';
    note.textContent = '';
    update();
  };
  review.onchange = () => update(false);
  query('[data-clear]').onclick = () => clear();
  apply.onclick = () => {
    const move = update(false);
    if (move && !apply.disabled) onApply(move,labeler?.ticket());
  };
  suggest.onclick = async () => {
    if (scan) return scan.abort();
    labeler?.change('startSec');
    const {startSec, endSec} = values();
    if (!(startSec >= 0 && endSec <= durationSec && endSec - startSec >= 1 && endSec - startSec <= 3600)) {
      note.textContent = 'Set pickup and return between 1 second and 1 hour apart.';
      return;
    }
    video.pause();
    video.controls = false;
    group.disabled = true;
    labeler?.busy(true);
    suggest.textContent = 'Cancel scan';
    const job = scan = new AbortController();
    try {
      const time = await suggestPause(video, startSec, endSec, job.signal, count => {
        note.textContent = 'Checking motion on this device · ' + count + '/24';
      });
      if (job.signal.aborted) return;
      if (time === null) {
        note.textContent = 'No clear pause found. Mark the drop manually.';
      } else {
        fields.dropSec.value = time;
        dropMethod = 'motion-hint';
        video.currentTime = time;
        note.textContent = 'A pause may be a stop or a delay. Check the drop time and adjust it.';
      }
    } catch {
      if (scan === job) note.textContent = 'Could not scan this clip. Mark the drop manually.';
    } finally {
      if (scan === job) {
        if (job.signal.aborted) note.textContent = 'Scan cancelled.';
        scan = null;
        video.controls = true;
        suggest.textContent = 'Find a pause';
        group.disabled = false;
        labeler?.busy(false);
        update();
      }
    }
  };

  return () => { clear(); root.replaceChildren(); };
}
