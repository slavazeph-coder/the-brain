import {
  addGeneratedAsset, createTimelineExample, EVIDENCE_KINDS, MAX_GENERATED_ASSET_BYTES,
  MAX_TIMELINE_BYTES, normalizeTimeline, parseTimelineTime, snapshotAt, sourceKind, timelineCheckpoints,
} from './site-timeline.mjs';

const get = (id) => document.getElementById(id);
const dateFormat = new Intl.DateTimeFormat('en-CA', {
  month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
  timeZone: 'UTC', hourCycle: 'h23', timeZoneName: 'short',
});
const dateLabel = (value) => dateFormat.format(new Date(value));
const capitalize = (value) => value[0].toUpperCase() + value.slice(1);
const PAGE_SIZE = 30;
const query = new URLSearchParams(location.search);
const filter = get('filter-kind');
if (EVIDENCE_KINDS.includes(query.get('kind'))) filter.value = query.get('kind');

let timeline;
let checkpoints;
let replayTime;
let currentSnapshot;
let timer;
let visibleRecords = PAGE_SIZE;
let historyRequest = 0;
let assetRequest = 0;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function status(message, error = false, target = 'timeline-status') {
  const node = get(target);
  node.textContent = message;
  node.classList.toggle('error', error);
}

function ageLabel(seconds) {
  if (seconds >= 86_400) return `${Math.floor(seconds / 86_400)}d ${Math.floor(seconds % 86_400 / 3600)}h`;
  if (seconds >= 3_600) return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${seconds}s`;
}

function badge(kind) {
  return element('span', `evidence ${kind}`, capitalize(kind));
}

function recordCard(record, source, heading) {
  const container = element('div', 'record');
  const title = element('div', 'record-title');
  title.append(badge(record.kind), element('strong', '', heading),
    element('span', `age ${record.stale ? 'stale' : 'fresh'}`, `${record.stale ? 'Stale' : 'Fresh'} · ${ageLabel(record.ageSeconds)}`));
  container.append(title, element('p', '', record.summary),
    element('p', 'meta', `${source.name} · Captured ${dateLabel(record.capturedAt)} · Available ${dateLabel(record.availableAt)}`));
  if (record.asset) {
    const { name, model, seed, bytes, sha256 } = record.asset;
    const receipt = element('details', 'asset-receipt');
    receipt.append(element('summary', '', 'Generated asset receipt'),
      element('p', '', `${name} · ${model}${seed === undefined ? '' : ` · Seed ${seed}`} · ${bytes.toLocaleString('en-CA')} bytes`),
      element('code', '', `SHA-256 ${sha256}`));
    container.append(receipt);
  }
  return container;
}

function renderSources() {
  const entries = timeline.sources.map((source) => {
    const entry = element('li', 'source');
    entry.append(badge(sourceKind(source)), element('strong', '', source.name),
      element('p', 'meta', `Fresh for ${ageLabel(source.freshForSeconds)}${source.reference ? ` · ${source.reference}` : ''}`));
    return entry;
  });
  get('source-list').replaceChildren(...entries);
}

function render() {
  currentSnapshot = snapshotAt(timeline, replayTime);
  const kinds = filter.value === 'all' ? EVIDENCE_KINDS : [filter.value];
  const sources = new Map(timeline.sources.map((source) => [source.id, source]));
  const zones = new Map(timeline.zones.map((zone) => [zone.id, zone]));
  const label = dateLabel(replayTime);
  const sliderIndex = checkpoints.findLastIndex((checkpoint) => checkpoint <= replayTime);
  get('replay-label').textContent = label;
  get('replay-time').value = Math.max(0, sliderIndex);
  get('replay-time').setAttribute('aria-valuetext', label);
  get('previous-time').disabled = !checkpoints.some((checkpoint) => checkpoint < replayTime);
  get('next-time').disabled = !checkpoints.some((checkpoint) => checkpoint > replayTime);
  get('play-time').disabled = checkpoints.length < 2;
  get('as-of-time').value = currentSnapshot.asOf;
  const cards = currentSnapshot.zones.map((zone) => {
    const card = element('article', 'zone');
    card.dataset.zone = zone.id;
    card.append(element('h3', '', zone.name));
    for (const kind of kinds) {
      const record = zone.evidence[kind];
      const lane = element('div', 'lane');
      lane.dataset.kind = kind;
      if (record) {
        lane.append(recordCard(record, sources.get(record.sourceId), capitalize(record.state)));
      } else {
        lane.append(badge(kind), element('p', 'meta', 'No record available.'));
      }
      card.append(lane);
    }
    return card;
  });
  get('zone-cards').replaceChildren(...cards);

  const records = currentSnapshot.records.filter((record) => kinds.includes(record.kind)).reverse();
  get('record-count').textContent = `${records.length} ${records.length === 1 ? 'record' : 'records'} available at this time.`;
  get('record-list').replaceChildren(...records.slice(0, visibleRecords).map((record) => {
    const entry = element('li');
    entry.append(recordCard(record, sources.get(record.sourceId), `${zones.get(record.zoneId).name} · ${capitalize(record.state)}`));
    return entry;
  }));
  get('show-older').hidden = records.length <= visibleRecords;
}

function stop() {
  clearInterval(timer);
  timer = undefined;
  get('play-time').textContent = 'Play';
}

function setReplayTime(time) {
  replayTime = time;
  visibleRecords = PAGE_SIZE;
  render();
}

function clearPendingAsset() {
  assetRequest += 1;
  get('generated-fields').disabled = false;
  status('', false, 'generated-status');
}

function setHistory(history, time) {
  stop();
  clearPendingAsset();
  timeline = history;
  checkpoints = timelineCheckpoints(timeline);
  get('site-name').textContent = timeline.siteName;
  get('history-mode').textContent = timeline.mode === 'example' ? 'Authored example · No live data' : 'Imported site history · Source labels supplied by the importer';
  get('replay-time').max = String(checkpoints.length - 1);
  get('replay-time').disabled = checkpoints.length < 2;
  const selectedZone = get('generated-zone').value;
  get('generated-zone').replaceChildren(...timeline.zones.map((zone) => {
    const option = element('option', '', zone.name);
    option.value = zone.id;
    option.selected = zone.id === selectedZone;
    return option;
  }));
  renderSources();
  setReplayTime(time ?? checkpoints.at(-1));
}

get('previous-time').addEventListener('click', () => {
  stop();
  const time = checkpoints.findLast((checkpoint) => checkpoint < replayTime);
  if (time !== undefined) setReplayTime(time);
});
get('next-time').addEventListener('click', () => {
  stop();
  const time = checkpoints.find((checkpoint) => checkpoint > replayTime);
  if (time !== undefined) setReplayTime(time);
});
get('replay-time').addEventListener('input', (event) => {
  stop();
  setReplayTime(checkpoints[Number(event.currentTarget.value)]);
});
get('play-time').addEventListener('click', () => {
  if (timer !== undefined) {
    stop();
    return;
  }
  if (replayTime >= checkpoints.at(-1)) setReplayTime(checkpoints[0]);
  get('play-time').textContent = 'Pause';
  timer = setInterval(() => {
    const next = checkpoints.find((checkpoint) => checkpoint > replayTime);
    if (next === undefined) {
      stop();
      return;
    }
    setReplayTime(next);
    if (next === checkpoints.at(-1)) stop();
  }, 750);
});
addEventListener('pagehide', stop);
get('as-of-form').addEventListener('submit', (event) => {
  event.preventDefault();
  stop();
  try {
    setReplayTime(parseTimelineTime(get('as-of-time').value));
    status('');
  } catch (error) {
    status(error.message, true);
  }
});
filter.addEventListener('change', () => {
  visibleRecords = PAGE_SIZE;
  render();
});
get('show-older').addEventListener('click', () => {
  visibleRecords += PAGE_SIZE;
  render();
});

get('load-example').addEventListener('click', () => {
  historyRequest += 1;
  setHistory(createTimelineExample());
  status('Loaded the authored service yard example.');
});
get('timeline-import').addEventListener('change', async (event) => {
  const input = event.currentTarget;
  const [file] = input.files;
  input.value = '';
  if (!file) return;
  const request = ++historyRequest;
  clearPendingAsset();
  status('Reading local history…');
  try {
    if (file.size < 1 || file.size > MAX_TIMELINE_BYTES) throw new Error('Choose a JSON history of up to 4 MiB.');
    const document = normalizeTimeline(JSON.parse(await file.text()));
    if (request !== historyRequest) return;
    setHistory(document);
    status(`Imported ${document.records.length} records from ${file.name}.`);
  } catch (error) {
    if (request !== historyRequest) return;
    status(error instanceof SyntaxError ? 'The file is not valid JSON.' : error.message, true);
  }
});

get('generated-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (get('generated-fields').disabled) return;
  const form = event.currentTarget;
  const fields = new FormData(form);
  const file = fields.get('asset');
  const model = fields.get('model').trim();
  const seed = fields.get('seed').trim();
  const summary = fields.get('summary').trim();
  if (!(file instanceof File) || file.size < 1 || file.size > MAX_GENERATED_ASSET_BYTES || !model || !summary) {
    status('Enter a model and description, and choose a nonempty file of up to 32 MiB.', true, 'generated-status');
    return;
  }
  const request = ++assetRequest;
  const originalHistory = timeline;
  get('generated-fields').disabled = true;
  status('Hashing the local file…', false, 'generated-status');
  try {
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    if (request !== assetRequest || originalHistory !== timeline) return;
    const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
    const capturedAt = new Date().toISOString();
    const history = addGeneratedAsset(originalHistory, {
      zoneId: fields.get('zone'), capturedAt, summary, recordId: crypto.randomUUID(),
      asset: { name: file.name, bytes: file.size, sha256, model, ...(seed && { seed }) },
    });
    get('generated-file').value = '';
    setHistory(history, parseTimelineTime(capturedAt));
    status(`Registered ${file.name} as simulated evidence.`, false, 'generated-status');
  } catch (error) {
    if (request === assetRequest) status(error.message, true, 'generated-status');
  } finally {
    if (request === assetRequest) get('generated-fields').disabled = false;
  }
});

function download(name, value) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2) + '\n'], { type: 'application/json' }));
  const link = element('a');
  link.download = name;
  link.href = url;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

get('export-history').addEventListener('click', () => download('brainsnn-site-history.json', timeline));
get('export-snapshot').addEventListener('click', () => download('brainsnn-site-snapshot.json', currentSnapshot));

let startTime;
if (query.has('asOf')) {
  try {
    startTime = parseTimelineTime(query.get('asOf'));
  } catch (error) {
    status(error.message, true);
  }
}
setHistory(createTimelineExample(), startTime);
get('main').dataset.timelineReady = '';
