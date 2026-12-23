// Record a building: the page a manager walks with to build the record that a
// private XIO Connect link serves. Everything stays in this browser until it
// is downloaded or saved to XIO Connect by the site owner.

import { FACT_STATUSES, UTILITIES, normalizeUnit, STEP_LIMITS } from '../place-record.mjs';
import { zipParts } from '../../walk/walk-zip.mjs';
import { OwnerRequired, ownerApi, ownerToken, signIn } from '../connect-owner.mjs';
import { createRecordStore, askToKeep } from './record-store.mjs';
import {
  ASSET_FACTS, ASSET_TYPES, PLATE_NEXT, RECORD_LIMITS, UNKNOWN_NEXT,
  addAsset, addEvent, addShutoff, bundleEntries, check, currentWalk, finalize, localDate, locateProblem,
  makeFact, newPlace, parseServes, parseUnits, photoEvidence, placeIdFor, relabel,
} from './record-core.mjs';

const $ = (id) => document.getElementById(id);
const store = createRecordStore();
const TABS = ['building', 'shutoffs', 'equipment', 'history', 'check'];
const STATUS_WORDS = { observed: 'Observed', estimated: 'Estimated', unknown: 'Unknown' };

/** @type {{ key: string, place: any, idTouched: boolean, photos: Map<string, Uint8Array>, urls: Map<string, string> } | null} */
let current = null;
let tab = 'building';
let saveTimer = 0;

/** h('div', { class: 'x', onclick }, child, ...) */
function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (name === 'class') node.className = value;
    else if (name === 'value') node.value = value;
    else if (name === 'checked') node.checked = Boolean(value);
    else node.setAttribute(name, value === true ? '' : String(value));
  }
  for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) node.append(child instanceof Node ? child : String(child));
  return node;
}
let fieldCount = 0;
/** A labeled field. `control` gets an id so the label points at it. */
function field(labelText, control, hint) {
  const id = control.id || `f${(fieldCount += 1)}`;
  control.id = id;
  return h('div', { class: 'field' }, h('label', { for: id }, labelText, hint ? h('small', {}, hint) : null), control);
}
function textInput(value, oninput, attrs = {}) {
  return h('input', { type: 'text', value: value ?? '', oninput: (event) => { oninput(event.target.value); changed(); }, ...attrs });
}
function textArea(value, oninput, attrs = {}) {
  return h('textarea', { oninput: (event) => { oninput(event.target.value); changed(); }, ...attrs }, value ?? '');
}
function say(id, message, kind = '') {
  const node = $(id);
  if (!node) return;
  node.textContent = message;
  node.className = `status ${kind}`;
}

// ---------------------------------------------------------------- storage

function changed() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(persist, 400);
  if (tab === 'check') renderCheck();
  updateTabCounts();
}
async function persist() {
  if (!current) return;
  try {
    await store.put({ key: current.key, place: current.place, idTouched: current.idTouched, updatedAt: Date.now() });
  } catch (error) {
    say('record-status', error.message, 'error');
  }
}
function walk() {
  return currentWalk(current.place) || { id: `walk-${localDate()}`, at: localDate(), by: '' };
}
function nextPhoto() {
  const id = walk().id;
  let max = 0;
  for (const evidence of current.photos.keys()) {
    const match = new RegExp(`^photo:${id}/(\\d+)$`).exec(evidence);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return photoEvidence(id, max + 1);
}
function photoUrl(evidence) {
  if (!current.photos.has(evidence)) return null;
  if (!current.urls.has(evidence)) current.urls.set(evidence, URL.createObjectURL(new Blob([current.photos.get(evidence)], { type: 'image/jpeg' })));
  return current.urls.get(evidence);
}
async function shrink(file) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
  const source = bitmap || await new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('That photo could not be read.'));
    image.src = URL.createObjectURL(file);
  });
  const width = source.width || source.naturalWidth;
  const height = source.height || source.naturalHeight;
  const scale = Math.min(1, RECORD_LIMITS.photoEdge / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  bitmap?.close?.();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', RECORD_LIMITS.photoQuality));
  if (!blob) throw new Error('That photo could not be saved.');
  return new Uint8Array(await blob.arrayBuffer());
}

// ---------------------------------------------------------------- facts

/**
 * Editor for one labeled fact. `get`/`set` read and replace the fact in the
 * record; the editor redraws itself when the label changes.
 */
function factEditor(legend, get, set, { photo = true, valueHint = '' } = {}) {
  const box = h('fieldset', { class: 'fact' });
  const draw = () => {
    const fact = get();
    const name = `s${(fieldCount += 1)}`;
    const seg = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': `${legend}: label` },
      FACT_STATUSES.map((status) => h('label', { class: status },
        h('input', { type: 'radio', name, value: status, checked: fact.status === status, onchange: () => { set(relabel(get(), status, walk())); changed(); draw(); } }),
        STATUS_WORDS[status])));
    const parts = [h('legend', {}, legend), seg];
    if (fact.status === 'unknown') {
      parts.push(field('Next step', textArea(fact.next, (value) => { get().next = value; }), 'What someone should do to find it. Never a guess at where it is.'));
    } else {
      parts.push(field(fact.status === 'observed' ? 'What was seen' : 'Best estimate', textArea(fact.value, (value) => { get().value = value; }, { rows: 2 }), valueHint));
      if (fact.status === 'observed') {
        const url = fact.evidence ? photoUrl(fact.evidence) : null;
        const input = h('input', { type: 'file', accept: 'image/*', capture: 'environment', 'aria-label': `Photo for ${legend}`, onchange: async (event) => {
          const file = event.target.files?.[0];
          if (!file) return;
          try {
            if (current.photos.size >= RECORD_LIMITS.photos) throw new Error(`A record holds at most ${RECORD_LIMITS.photos} photos.`);
            const bytes = await shrink(file);
            const evidence = nextPhoto();
            await store.putPhoto(current.key, evidence, bytes);
            current.photos.set(evidence, bytes);
            get().evidence = evidence;
            changed();
            draw();
          } catch (error) {
            say('record-status', error.message, 'error');
          }
        } });
        if (photo) {
          parts.push(h('div', { class: 'photo-row' },
            url ? h('img', { src: url, alt: `Photo ${fact.evidence}` }) : null,
            h('span', { class: 'btn small file-button' }, url ? 'Retake photo' : 'Take photo', input)));
        }
        parts.push(field('Evidence', textInput(fact.evidence, (value) => { get().evidence = value; }), 'Filled in by the photo, or write what proves it: "tag on the valve", "invoice 2291".'));
      } else {
        parts.push(field('Basis', textArea(fact.basis, (value) => { get().basis = value; }, { rows: 2 }), 'Why you think so: "same floor plan as 3B", "date code on the serial".'));
      }
      parts.push(h('div', { class: 'fields' },
        field('Recorded by', textInput(fact.by, (value) => { get().by = value; })),
        field('On', h('input', { type: 'date', value: fact.at || '', oninput: (event) => { get().at = event.target.value; changed(); } }))));
    }
    box.replaceChildren(...parts);
  };
  draw();
  return box;
}

// ---------------------------------------------------------------- tabs

function renderBuilding() {
  const place = current.place;
  const latest = walk();
  const unitsNote = h('p', { class: 'hint', id: 'units-note' }, place.units.length ? `${place.units.length} units: ${place.units.slice(0, 12).join(', ')}${place.units.length > 12 ? ', ...' : ''}` : 'No units yet.');
  const idInput = textInput(place.id, (value) => { place.id = value.trim(); current.idTouched = true; }, { autocapitalize: 'off', spellcheck: 'false' });
  const contacts = h('div', {});
  const drawContacts = () => {
    contacts.replaceChildren(...place.contacts.map((contact, index) => h('div', { class: 'fields' },
      field('Role', textInput(contact.role, (value) => { contact.role = value; }), index === 0 ? 'Who answers: "Building manager", "On-call maintenance"' : ''),
      field('Phone', textInput(contact.phone, (value) => { contact.phone = value; }, { type: 'tel', inputmode: 'tel' })),
      field('Hours', textInput(contact.hours, (value) => { contact.hours = value; }), index === 0 ? 'Optional' : ''),
      place.contacts.length > 1 ? h('div', { class: 'field' }, h('button', { type: 'button', class: 'btn small danger', onclick: () => { place.contacts.splice(index, 1); changed(); drawContacts(); } }, 'Remove')) : null)),
    h('button', { type: 'button', class: 'btn small', onclick: () => { place.contacts.push({ role: '', phone: '', hours: '' }); changed(); drawContacts(); } }, 'Add a contact'));
  };
  drawContacts();
  return [
    h('div', { class: 'card' },
      h('h2', {}, 'The building'),
      field('Name', textInput(place.name, (value) => { place.name = value; $('editor-title').textContent = value || 'New building'; if (!current.idTouched) { place.id = placeIdFor(value); idInput.value = place.id; } }, { autocomplete: 'off' }), 'As staff and residents say it: "Elm Street 12".'),
      h('div', { class: 'fields' },
        field('Kind', textInput(place.kind, (value) => { place.kind = value; }, { list: 'kinds' })),
        field('Floors', h('input', { type: 'number', min: '0', max: '200', value: String(place.floors ?? ''), oninput: (event) => { place.floors = Number.parseInt(event.target.value, 10); changed(); } }))),
      field('Address', textInput(place.address, (value) => { place.address = value; }, { autocomplete: 'street-address' })),
      field('Units', textArea(place.units.join(', '), () => {}, { rows: 3, onchange: (event) => setUnits(event.target.value) }), 'One per line or separated by commas, as people ask about them: 1A, 1B, 2A. "Apt 4b" is stored as 4B.'),
      unitsNote,
      h('details', {}, h('summary', {}, 'Record id'), field('Id', idInput, 'Keep it the same for every version of this building. Lowercase letters, digits and dashes.'))),
    h('div', { class: 'card' }, h('h2', {}, 'Who to call'), contacts),
    h('div', { class: 'card' },
      h('h2', {}, 'Safety text'),
      h('p', { class: 'muted small' }, 'The assistant gives this text before anything else. Edit it to match the building and local emergency numbers.'),
      field('Emergencies', textArea(place.emergency, (value) => { place.emergency = value; }, { rows: 2 })),
      UTILITIES.map((utility) => field(`Before any ${utility} answer`, textArea(place.safety?.[utility] || '', (value) => { place.safety = { ...(place.safety || {}), [utility]: value }; }, { rows: 2 })))),
    h('div', { class: 'card' },
      h('h2', {}, 'This walk'),
      h('div', { class: 'fields' },
        field('Date', h('input', { type: 'date', value: latest.at, oninput: (event) => { latest.at = event.target.value; changed(); } }), 'Photos are numbered under this walk.'),
        field('Walked by', textInput(latest.by, (value) => { latest.by = value; }), 'Name or role. Filled in on every fact you record.')),
      field('Covered', textArea(latest.covered, (value) => { latest.covered = value; }, { rows: 2 }), 'Where the walk went: "basement utility room, roof, unit 3B".'),
      field('Not covered', textArea(latest.notCovered, (value) => { latest.notCovered = value; }, { rows: 2 }), 'Where it did not go. The assistant says so when asked about those places.'),
      h('p', { class: 'muted small' }, `${current.photos.size} photo${current.photos.size === 1 ? '' : 's'} attached so far.`),
      h('button', { type: 'button', class: 'btn small', onclick: startNewWalk }, 'Start another walk today or later')),
    h('datalist', { id: 'kinds' }, ['Apartment building', 'Condominium', 'Townhouse community', 'Office building', 'Mixed-use building', 'Warehouse', 'School'].map((kind) => h('option', { value: kind }))),
  ];
}

function setUnits(text) {
  const place = current.place;
  const before = [...place.units];
  const { units, changed: renamed, truncated } = parseUnits(text);
  const all = (shutoff) => before.length > 0 && shutoff.serves.length === before.length && before.every((unit) => shutoff.serves.includes(unit));
  for (const shutoff of place.shutoffs) {
    shutoff.serves = all(shutoff) ? [...units] : shutoff.serves.filter((unit) => units.includes(unit));
  }
  place.units = units;
  changed();
  const notes = [];
  if (renamed.length) notes.push(`Stored as: ${renamed.slice(0, 6).map((item) => `${item.from} → ${item.to}`).join(', ')}${renamed.length > 6 ? ', ...' : ''}.`);
  if (truncated) notes.push(`Only the first ${RECORD_LIMITS.units} units were kept.`);
  render();
  if (notes.length) say('record-status', notes.join(' '));
}

function startNewWalk() {
  const at = localDate();
  const taken = new Set(current.place.walks.map((item) => item.id));
  let id = `walk-${at}`;
  for (let n = 2; taken.has(id); n += 1) id = `walk-${at}-${n}`;
  current.place.walks.push({ id, at, by: walk().by, covered: '', notCovered: '', photos: 0 });
  changed();
  render();
  say('record-status', `Started ${id}. New photos are numbered under it.`, 'ok');
}

function itemHead(title, onRemove) {
  return h('div', { class: 'item-head' }, h('h3', {}, title), h('button', { type: 'button', class: 'btn small danger', onclick: () => { if (confirm('Remove this from the record?')) { onRemove(); changed(); render(); } } }, 'Remove'));
}

function renderShutoffs() {
  const place = current.place;
  const list = place.shutoffs.map((shutoff, index) => {
    const allUnits = place.units.length > 0 && shutoff.serves.length === place.units.length;
    const servesNote = h('p', { class: 'hint' });
    const servesInput = textInput(allUnits ? 'all' : shutoff.serves.join(', '), () => {}, {
      onchange: (event) => {
        const { serves, unknown } = parseServes(event.target.value, place.units);
        shutoff.serves = serves;
        servesNote.textContent = unknown.length ? `Not in the building's units, left out: ${unknown.join(', ')}.` : `${serves.length} unit${serves.length === 1 ? '' : 's'}.`;
        changed();
      },
    });
    const stepsBox = h('div', {});
    const drawSteps = () => {
      if (shutoff.location.status !== 'observed') {
        stepsBox.replaceChildren(h('p', { class: 'hint' }, 'Steps can be added once the location is observed: nobody writes instructions for a valve nobody saw.'));
        return;
      }
      const verified = shutoff.stepsVerified || { by: '', at: '' };
      stepsBox.replaceChildren(h('details', { open: Array.isArray(shutoff.steps) && shutoff.steps.length > 0 },
        h('summary', {}, 'Steps to shut it off (verified only)'),
        h('p', { class: 'hint' }, `Write only what someone did on this valve and checked. The assistant reads them out with who verified them and when. At most ${STEP_LIMITS.steps} steps.`),
        field('Steps, one per line', textArea((shutoff.steps || []).join('\n'), (value) => {
          const steps = value.split('\n').map((line) => line.trim()).filter(Boolean);
          if (steps.length) { shutoff.steps = steps; shutoff.stepsVerified = verified; } else { delete shutoff.steps; delete shutoff.stepsVerified; }
        }, { rows: 3 })),
        h('div', { class: 'fields' },
          field('Verified by', textInput(verified.by, (value) => { verified.by = value; if (shutoff.steps) shutoff.stepsVerified = verified; })),
          field('Verified on', h('input', { type: 'date', value: verified.at, oninput: (event) => { verified.at = event.target.value; if (shutoff.steps) shutoff.stepsVerified = verified; changed(); } })))));
    };
    drawSteps();
    return h('div', { class: 'card item', id: `item-${shutoff.id}` },
      itemHead(shutoff.label || 'Shutoff', () => place.shutoffs.splice(index, 1)),
      h('div', { class: 'fields' },
        field('Label', textInput(shutoff.label, (value) => { shutoff.label = value; }), 'What is painted or tagged on it: "B-stack riser valve".'),
        field('Utility', h('select', { onchange: (event) => { shutoff.utility = event.target.value; changed(); } },
          UTILITIES.map((utility) => h('option', { value: utility, selected: shutoff.utility === utility }, utility))))),
      field('Serves', servesInput, 'Type "all" or the units it cuts off: 1B, 2B, 3B, 4B.'),
      servesNote,
      factEditor('Location', () => shutoff.location, (fact) => { shutoff.location = fact; drawSteps(); }, { valueHint: 'Where it is, so a stranger can find it: room, wall, height, handle colour.' }),
      stepsBox);
  });
  return [
    h('p', { class: 'muted' }, 'Tag every valve, meter and panel you find, and the ones you looked for and did not find: an unknown with a next step is worth more than a guess.'),
    ...list,
    h('div', { class: 'row' }, UTILITIES.map((utility) => h('button', { type: 'button', class: 'btn', onclick: () => { const item = addShutoff(place, utility); changed(); render(); focusItem(item.id); } }, `Add ${utility}`))),
  ];
}

function renderEquipment() {
  const place = current.place;
  const list = place.assets.map((asset, index) => {
    const facts = h('div', {});
    const drawFacts = () => {
      const present = Object.keys(asset.facts || {});
      facts.replaceChildren(
        ...present.map((name) => h('div', {},
          factEditor(name.charAt(0).toUpperCase() + name.slice(1), () => asset.facts[name], (fact) => { asset.facts[name] = fact; }),
          h('button', { type: 'button', class: 'btn small danger', onclick: () => { delete asset.facts[name]; changed(); drawFacts(); } }, `Not applicable: remove ${name}`))),
        h('div', { class: 'row' }, ASSET_FACTS.filter((name) => !present.includes(name)).map((name) => h('button', { type: 'button', class: 'btn small', onclick: () => { asset.facts = asset.facts || {}; asset.facts[name] = makeFact('unknown', { next: PLATE_NEXT }); changed(); drawFacts(); } }, `Add ${name}`))));
    };
    drawFacts();
    return h('div', { class: 'card item', id: `item-${asset.id}` },
      itemHead(asset.name || 'Equipment', () => place.assets.splice(index, 1)),
      h('div', { class: 'fields' },
        field('Type', h('select', { onchange: (event) => { asset.type = event.target.value; changed(); } }, ASSET_TYPES.map((type) => h('option', { value: type, selected: asset.type === type }, type)))),
        field('Name', textInput(asset.name, (value) => { asset.name = value; }), '"Boiler", "4B water heater".'),
        field('Where it belongs', h('select', { onchange: (event) => { asset.unit = event.target.value || null; changed(); } },
          h('option', { value: '', selected: asset.unit === null }, 'Shared by the building'),
          place.units.map((unit) => h('option', { value: unit, selected: asset.unit === unit }, `Unit ${unit}`))))),
      field('Other names', textInput((asset.aliases || []).join(', '), (value) => { asset.aliases = value.split(',').map((word) => word.trim()).filter(Boolean); }), 'Words people use for it: heat, furnace, radiators.'),
      factEditor('Location', () => asset.location, (fact) => { asset.location = fact; }),
      h('details', {}, h('summary', {}, 'Make, model, serial, install date, warranty'), facts));
  });
  return [
    h('p', { class: 'muted' }, 'Photograph each rating plate: make, model and serial read from a photo are observed facts.'),
    ...list,
    h('div', { class: 'row' },
      h('select', { id: 'new-asset-type', 'aria-label': 'Equipment type' }, ASSET_TYPES.map((type) => h('option', { value: type }, type))),
      h('button', { type: 'button', class: 'btn', onclick: () => { const item = addAsset(place, $('new-asset-type').value); changed(); render(); focusItem(item.id); } }, 'Add equipment')),
  ];
}

function renderHistory() {
  const place = current.place;
  const list = place.history.map((event, index) => {
    const proof = h('div', {});
    const drawProof = () => {
      const name = `e${(fieldCount += 1)}`;
      proof.replaceChildren(
        h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Label' },
          ['observed', 'estimated'].map((status) => h('label', { class: status },
            h('input', { type: 'radio', name, value: status, checked: event.status === status, onchange: () => {
              event.status = status;
              if (status === 'observed') { delete event.basis; event.evidence = event.evidence || ''; } else { delete event.evidence; event.basis = event.basis || 'Reported; no paperwork attached yet.'; }
              changed(); drawProof();
            } }), status === 'observed' ? 'Paperwork on file' : 'Reported only'))),
        event.status === 'observed'
          ? field('Evidence', textInput(event.evidence, (value) => { event.evidence = value; }), 'Invoice number, report or photo that proves it.')
          : field('Basis', textInput(event.basis, (value) => { event.basis = value; }), 'Who said so, when.'));
    };
    drawProof();
    return h('div', { class: 'card item', id: `item-${event.id}` },
      itemHead(event.what || 'Service visit', () => place.history.splice(index, 1)),
      h('div', { class: 'fields' },
        field('Date', h('input', { type: 'date', value: event.at, oninput: (input) => { event.at = input.target.value; changed(); } })),
        field('What was done', textInput(event.what, (value) => { event.what = value; })),
        field('By', textInput(event.by, (value) => { event.by = value; }), 'Company or person.'),
        field('Cost', textInput(event.cost, (value) => { event.cost = value; }), 'Optional, as written: "$180".'),
        field('Equipment', h('select', { onchange: (input) => { event.assetId = input.target.value || undefined; changed(); } },
          h('option', { value: '', selected: !event.assetId }, 'None'),
          place.assets.map((asset) => h('option', { value: asset.id, selected: event.assetId === asset.id }, asset.name)))),
        field('Unit', h('select', { onchange: (input) => { event.unit = input.target.value || undefined; changed(); } },
          h('option', { value: '', selected: !event.unit }, 'None'),
          place.units.map((unit) => h('option', { value: unit, selected: event.unit === unit }, `Unit ${unit}`))))),
      proof);
  });
  return [
    h('p', { class: 'muted' }, 'Add the visits you have paperwork for, and the ones people remember. The label tells the two apart.'),
    ...list,
    h('button', { type: 'button', class: 'btn', onclick: () => { const item = addEvent(place); changed(); render(); focusItem(item.id); } }, 'Add a service visit'),
  ];
}

function exportable() {
  return finalize(current.place, { photoCount: [...current.photos.keys()].filter((evidence) => evidence.startsWith(`photo:${walk().id}/`)).length });
}

function renderCheck() {
  const panel = $('panel-check');
  if (!panel || !current) return;
  const record = exportable();
  const { problems, bytes, coverage } = check(record);
  const ready = problems.length === 0;
  panel.replaceChildren(
    h('div', { class: 'card' },
      h('h2', {}, ready ? 'Ready for a private link' : `${problems.length} thing${problems.length === 1 ? '' : 's'} to fix`),
      h('div', { class: 'coverage' },
        h('span', {}, h('span', { class: 'label observed' }, 'observed'), ` ${coverage.observed}`),
        h('span', {}, h('span', { class: 'label estimated' }, 'estimated'), ` ${coverage.estimated}`),
        h('span', {}, h('span', { class: 'label unknown' }, 'unknown'), ` ${coverage.unknown}`),
        h('span', { class: 'muted' }, `${Math.ceil(bytes / 1024)} KB of ${RECORD_LIMITS.recordBytes / 1024} KB`)),
      ready ? h('p', { class: 'muted' }, `Record id ${record.id}. Every fact keeps its label; nothing was filled in for you.`)
        : h('ol', { class: 'problems' }, problems.slice(0, 40).map((problem) => {
          const where = locateProblem(problem);
          return h('li', {}, h('a', { href: `#${where.id ? `item-${where.id}` : `panel-${where.tab}`}`, onclick: (event) => { event.preventDefault(); show(where.tab); if (where.id) focusItem(where.id); } }, problem));
        }))),
    h('div', { class: 'card' },
      h('h2', {}, 'Keep it'),
      h('p', { class: 'muted' }, 'Download the record, or the record with its photos. Photos stay with you; the record names each one.'),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn', onclick: downloadJson }, 'Download record (.json)'),
        h('button', { type: 'button', class: 'btn', onclick: downloadZip }, 'Download with photos (.zip)'))),
    h('div', { class: 'card' },
      h('h2', {}, 'Answer from it in Claude or ChatGPT'),
      h('p', { class: 'muted' }, 'The site owner saves the record and makes private links for it. Each save keeps the earlier versions.'),
      ownerToken() ? null : h('div', { class: 'fields' }, field('Owner passcode', h('input', { type: 'password', id: 'owner-passcode', autocomplete: 'current-password' }))),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn primary', disabled: !ready, onclick: saveToConnect }, 'Save it online'),
        h('a', { class: 'btn', href: '/connect/admin/' }, 'Owner console')),
      h('p', { id: 'save-status', class: 'status', role: 'status', 'aria-live': 'polite' })));
}

async function saveToConnect() {
  const record = exportable();
  try {
    if (!ownerToken()) {
      const passcode = $('owner-passcode')?.value || '';
      if (!passcode) throw new Error('Enter the owner passcode.');
      say('save-status', 'Signing in...');
      await signIn(passcode);
    }
    say('save-status', 'Saving...');
    const result = await ownerApi('PUT', `/places/${encodeURIComponent(record.id)}`, record);
    current.idTouched = true;
    if (current.place.id !== record.id) current.place.id = record.id;
    await persist();
    renderCheck();
    say('save-status', result.changed ? `Saved as version ${result.version}. Make a link for it in the owner console.` : `No change: version ${result.version} already holds this record.`, 'ok');
  } catch (error) {
    if (error instanceof OwnerRequired) renderCheck();
    const extra = error.problems?.length ? ` ${error.problems.slice(0, 3).join('; ')}` : '';
    say('save-status', `${error.message}${extra}`, 'error');
  }
}

function download(name, parts, type) {
  const url = URL.createObjectURL(new Blob(parts, { type }));
  const link = h('a', { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function downloadJson() {
  const record = exportable();
  download(`${record.id || 'building'}.xio.place.json`, [`${JSON.stringify(record, null, 2)}\n`], 'application/json');
}
function downloadZip() {
  const record = exportable();
  download(`${record.id || 'building'}.xio.place.zip`, zipParts(bundleEntries(record, current.photos)), 'application/zip');
}

// ---------------------------------------------------------------- page

function updateTabCounts() {
  if (!current) return;
  const counts = { shutoffs: current.place.shutoffs.length, equipment: current.place.assets.length, history: current.place.history.length };
  for (const [name, count] of Object.entries(counts)) {
    const node = document.querySelector(`[data-tab="${name}"] .count`);
    if (node) node.textContent = ` ${count}`;
  }
  const problems = check(exportable()).problems.length;
  const node = document.querySelector('[data-tab="check"] .count');
  if (node) node.textContent = problems ? ` ${problems}` : ' ✓';
}

function render() {
  if (!current) return;
  $('editor-title').textContent = current.place.name || 'New building';
  for (const name of TABS) {
    const panel = $(`panel-${name}`);
    const button = document.querySelector(`[data-tab="${name}"]`);
    panel.hidden = name !== tab;
    button.setAttribute('aria-selected', String(name === tab));
  }
  const panel = $(`panel-${tab}`);
  if (tab === 'check') renderCheck();
  else panel.replaceChildren(...(tab === 'building' ? renderBuilding() : tab === 'shutoffs' ? renderShutoffs() : tab === 'equipment' ? renderEquipment() : renderHistory()));
  updateTabCounts();
}

function show(name) {
  tab = TABS.includes(name) ? name : 'building';
  render();
}

function focusItem(id) {
  requestAnimationFrame(() => {
    const node = document.getElementById(`item-${id}`);
    if (!node) return;
    node.scrollIntoView({ behavior: 'smooth', block: 'start' });
    node.querySelector('input, select, textarea')?.focus({ preventScroll: true });
  });
}

async function open(key) {
  const entry = await store.get(key);
  if (!entry) return;
  for (const url of current?.urls.values() || []) URL.revokeObjectURL(url);
  current = { key: entry.key, place: entry.place, idTouched: Boolean(entry.idTouched), photos: await store.photos(entry.key), urls: new Map() };
  tab = 'building';
  document.body.dataset.screen = 'editor';
  $('screen-list').hidden = true;
  $('screen-editor').hidden = false;
  render();
  $('editor-title').focus();
}

async function create(place, idTouched = false) {
  const key = `rec_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  await store.put({ key, place, idTouched, updatedAt: Date.now() });
  askToKeep();
  await open(key);
}

async function showList() {
  clearTimeout(saveTimer);
  await persist();
  document.body.dataset.screen = 'list';
  $('screen-editor').hidden = true;
  $('screen-list').hidden = false;
  const list = $('record-list');
  try {
    const entries = await store.list();
    $('list-empty').hidden = entries.length > 0;
    list.replaceChildren(...entries.map((entry) => {
      const problems = check(finalize(entry.place)).problems.length;
      return h('li', {},
        h('div', {}, h('strong', {}, entry.place.name || 'Unnamed building'),
          h('div', { class: 'muted small' }, `${entry.place.units.length} units · ${entry.place.shutoffs.length} shutoffs · ${entry.place.assets.length} equipment · ${problems ? `${problems} to fix` : 'ready'} · ${new Date(entry.updatedAt).toLocaleString()}`)),
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn small', onclick: () => open(entry.key) }, 'Open'),
          h('button', { type: 'button', class: 'btn small danger', onclick: async () => {
            if (!confirm(`Delete ${entry.place.name || 'this building'} and its photos from this device? Download it first if you need it.`)) return;
            await store.remove(entry.key);
            showList();
          } }, 'Delete')));
    }));
  } catch (error) {
    say('list-status', error.message, 'error');
  }
}

async function importFile(file) {
  try {
    if (file.size > 4 * RECORD_LIMITS.recordBytes) throw new Error('That file is too large to be a building record.');
    const place = JSON.parse(await file.text());
    if (place?.schema !== 'xio.place.v1') throw new Error('That is not an xio.place.v1 record.');
    if (place.demo === true) throw new Error('That is the fictional demo building. Start a new building instead.');
    for (const field of ['units', 'contacts', 'walks', 'shutoffs', 'assets', 'history']) if (!Array.isArray(place[field])) place[field] = [];
    if (!place.walks.length) place.walks.push(newPlace().walks[0]);
    place.units = place.units.map((unit) => normalizeUnit(unit));
    await create(place, true);
    say('record-status', 'Opened. Photos named in the record are not in a .json file; they stay wherever they were exported.', 'ok');
  } catch (error) {
    say('list-status', error instanceof SyntaxError ? 'That file is not JSON.' : error.message, 'error');
  }
}

document.querySelectorAll('[data-tab]').forEach((button) => button.addEventListener('click', () => show(button.dataset.tab)));
$('new-record').addEventListener('click', () => create(newPlace()));
$('open-record').addEventListener('change', (event) => { const file = event.target.files?.[0]; if (file) importFile(file); event.target.value = ''; });
$('back').addEventListener('click', showList);
window.addEventListener('pagehide', () => { clearTimeout(saveTimer); persist(); });
showList();
