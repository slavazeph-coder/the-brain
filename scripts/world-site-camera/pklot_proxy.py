"""Reproduce the public PUCPR single-stall proxy with the production detector and evaluator."""
import argparse
import errno
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from urllib.parse import quote
from urllib.request import urlopen
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[2]
REVISION = '17654327c54c4b6e551606ffa99a8999fea9f42b'
HUB = f'https://huggingface.co/datasets/Voxel51/PKLot/resolve/{REVISION}/'
METADATA_SHA = 'f2cef3361cb2698cadb59a920fc3a88504607d5f64c900aa549d24ba0aa6d37f'
DAYS = {'calibrate': '2012-09-12', 'score': '2012-09-13'}
IMAGE_MANIFEST_SHA = {
    '2012-09-12': 'fba53939ce6dc13375fee7a02cf8f30997af81697abc4a5ecd446b3cc87d36ae',
    '2012-09-13': 'c452655f8f72267c62e3bebda9758dfb49622797bd7f5720e81b178b5728008e',
}

def sha(path):
    with path.open('rb') as file:
        return hashlib.file_digest(file, 'sha256').hexdigest()

def write_json(path, data):
    with path.open('x') as file:
        json.dump(data, file, indent=2)

def download(url, path, limit, expected_sha=None):
    if path.is_file() and (expected_sha is None or sha(path) == expected_sha):
        return
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
        temporary = Path(file.name)
        try:
            with urlopen(url, timeout=60) as response:
                while chunk := response.read(1024 * 1024):
                    if file.tell() + len(chunk) > limit:
                        raise ValueError('Public source exceeds its file size limit.')
                    file.write(chunk)
            file.close()
            if expected_sha and sha(temporary) != expected_sha:
                raise ValueError('Downloaded source checksum differs from its pinned content.')
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)

def samples(path):
    """Iterate the pinned FiftyOne JSON sample array without holding 255 MiB of decoded objects."""
    with path.open(encoding='utf-8') as file:
        prefix = '{"samples": ['
        if file.read(len(prefix)) != prefix:
            raise ValueError('Unexpected PKLot index layout.')
        decoder, buffer = json.JSONDecoder(), ''
        while True:
            buffer = buffer.lstrip()
            if buffer.startswith(','):
                buffer = buffer[1:].lstrip()
            if buffer.startswith(']'):
                return
            try:
                item, consumed = decoder.raw_decode(buffer)
            except json.JSONDecodeError:
                chunk = file.read(256 * 1024)
                if not chunk:
                    raise ValueError('Incomplete PKLot index.') from None
                buffer += chunk
                continue
            yield item
            buffer = buffer[consumed:]

def selected_rows(metadata):
    counts, groups = Counter(), {day: [] for day in DAYS.values()}
    for item in samples(metadata):
        remote = item['filepath']
        name = Path(remote).name
        day = name[:10]
        counts[(item['source'], day)] += 1
        if item['source'] != 'pucpr' or day not in groups:
            continue
        if not re.fullmatch(r'data/data_[0-9]+/[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{2}_[0-9]{2}_[0-9]{2}\.jpg', remote):
            raise ValueError('Unexpected PKLot frame path.')
        spaces = {}
        for space in item['parking_spaces']['polylines']:
            points = [[round(x * 1280), round(y * 720)] for x, y in space['points'][0]]
            truth = {'occupied':'occupied', 'not occupied':'empty', 'unknown':'unscorable'}[space['occupancy_status']]
            spaces[str(space['space_id'])] = (truth, points)
        groups[day].append({'name': name, 'remote': remote, 'spaces': spaces})
    eligible = sorted(key for key in counts if counts[key] >= 50)
    if eligible[:2] != [('pucpr', day) for day in DAYS.values()]:
        raise ValueError('Index disagrees with the predeclared camera/date selection.')
    selected = {}
    for day, rows in groups.items():
        rows.sort(key=lambda row: row['name'])
        n = min(len(rows), 64)
        selected[day] = [rows[round(i * (len(rows) - 1) / (n - 1))] for i in range(n)]
    return selected

def fetch(work):
    metadata = work / 'fiftyone-samples.json'
    download(HUB + 'samples.json', metadata, 267_000_000, METADATA_SHA)
    if sha(metadata) != METADATA_SHA:
        raise ValueError('Pinned annotation index SHA-256 mismatch.')
    selected = selected_rows(metadata)
    for day, frames in selected.items():
        directory = work / 'PUCPR' / day
        directory.mkdir(parents=True, exist_ok=True)
        def fetch_into(destination):
            def fetch_one(row):
                download(HUB + quote(row['remote']), destination / row['name'], 1_500_000)
            with ThreadPoolExecutor(max_workers=8) as pool:
                list(pool.map(fetch_one, frames))
        fetch_into(directory)
        try:
            verify_images(directory, frames)
        except ValueError:
            # Restore only corrupt files, after verifying a complete pinned replacement set.
            with tempfile.TemporaryDirectory(dir=work) as tmp:
                clean = Path(tmp)
                fetch_into(clean)
                restored = verify_images(clean, frames, day)
                for name, expected in restored.items():
                    if sha(directory / name) != expected:
                        (clean / name).replace(directory / name)
            verify_images(directory, frames)

def verify_images(directory, frames, day=None):
    manifest = [(row['name'], sha(directory / row['name'])) for row in frames]
    check = hashlib.sha256(''.join(f'{name} {digest}\n' for name, digest in manifest).encode()).hexdigest()
    if check != IMAGE_MANIFEST_SHA[day or directory.name]:
        raise ValueError('Downloaded frame names, order or JPEG content differ from the published receipt.')
    return dict(manifest)

def first_slot(rows):
    for minimum in (10, 1):
        for slot in sorted(rows[0]['spaces'], key=int):
            polygon = rows[0]['spaces'][slot][1]
            if len(polygon) != 4 or len(set(map(tuple, polygon))) != 4:
                continue
            counts = Counter(row['spaces'][slot][0] for row in rows if slot in row['spaces']
                             and sorted(row['spaces'][slot][1]) == sorted(polygon))
            if min(counts['occupied'], counts['empty']) >= minimum:
                return {'slot': slot, 'polygon': polygon}
    raise ValueError('Calibration visit has no fixed contour with both reference classes.')

def verify_registration(expected, registration, zone, frozen):
    if registration != expected:
        raise ValueError('Saved space differs from the deterministic calibration-day slot and contour.')
    normalized = [[x / 1280, y / 720] for x, y in expected['polygon']]
    if (zone.get('schema') != 'brainsnn.site-camera-zone.v1' or 'anchor' in zone
            or zone.get('zoneName') != 'PKLot PUCPR space ' + expected['slot'] or zone.get('polygon') != normalized
            or zone.get('classes') != ['LightVehicle'] or zone.get('cameraId') != 'PUCPR'
            or zone.get('viewId') != 'PUCPR-fixed' or zone.get('referenceSourceKind') != 'capture'
            or (zone.get('width'), zone.get('height')) != (1280, 720) or zone.get('threshold') != .5):
        raise ValueError('Saved zone differs from the predeclared PUCPR calibration registration.')
    if frozen.get('zone') != zone:
        raise ValueError('Frozen evaluator and annotation generator must use the same zone.')

def read_clock(name):
    local = datetime.strptime(Path(name).stem, '%Y-%m-%d_%H_%M_%S').replace(tzinfo=ZoneInfo('America/Sao_Paulo'))
    return local.astimezone(timezone.utc)

def iso(time):
    return time.isoformat(timespec='milliseconds').replace('+00:00', 'Z')

# Build the labels with the same source/zone fingerprints as the UI. Calibration has no held-out argument.
NODE = """
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {parseCameraEvidence, registerCameraZone, validateCameraZone} from './brainsnn-r3f-app/public/world/site-camera-zones.mjs';
import {labelTemplate, calibrate, score} from './scripts/world-site-camera/benchmark.mjs';
const [stage, out, calibration] = process.argv.slice(2);
const read = async (dir, name) => JSON.parse(await readFile(join(dir, name), 'utf8'));
const save = (name, obj) => writeFile(join(out, name), JSON.stringify(obj, null, 2) + '\\n', {flag:'wx'});
const raw = await readFile(join(out, 'observations.json'), 'utf8');
const bundle = await parseCameraEvidence(raw), index = await read(out, 'sources.json');
const info = await read(calibration, 'space.json');
const zone = stage === 'calibrate' ? registerCameraZone(bundle, bundle.frames[0].id, {
  zoneName: 'PKLot PUCPR space ' + info.slot, polygon:info.polygon.map(([x,y])=>[x/1280,y/720]), classes:['LightVehicle'], threshold:0.5,
}) : validateCameraZone(await read(calibration, 'zone.json'), bundle);
if (stage === 'calibrate') await save('zone.json', zone);
const hash = createHash('sha256').update(raw).digest('hex'), labels = labelTemplate(bundle,hash,zone);
labels.captureKind = 'site-visit';
labels.reviewer = 'PKLot published occupancy labels, imported from the pinned Voxel51 transcription. Public parking-space proxy.';
if (index.length !== bundle.frames.length) throw Error('Video transport dropped original frames.');
labels.frames.forEach((frame,i)=>{
  if (frame.capturedAtUtc !== index[i].utc) throw Error('Video transport changed original timing.');
  Object.assign(frame,{truth:index[i].truth,reason:index[i].reason});
});
await save('labels.json',labels);
if (stage === 'calibrate') {
  const frozen=calibrate(bundle,hash,zone,labels); await save('frozen.json',frozen);
  console.log('Frozen threshold',frozen.threshold,'checksum',frozen.sha256);
} else {
  const result=score(await read(calibration, 'frozen.json'),bundle,hash,labels); await save('score.json',result);
  console.log(result.decision,'occupied recall',result.heldOut.occupiedRecall,'empty false-positive rate',result.heldOut.emptyFalsePositiveRate);
}
"""

def infer_day(output, directory, frames, times, model, camera_id='PUCPR', view_id='PUCPR-fixed'):
    """Mux original JPEG packets at recorded intervals and run the deployed detector on that stream."""
    description, video = output / 'frames.ffconcat', output / f'{camera_id}-{directory.name}.mkv'
    concat = ['ffconcat version 1.0']
    for i, row in enumerate(frames):
        relative = os.path.relpath(directory / row['name'], output)
        if '\n' in relative or '\r' in relative:
            raise ValueError('A file path contains a newline.')
        quoted = relative.replace("'", "'\\''")
        concat.append(f"file '{quoted}'")
        if i + 1 < len(times):
            concat.append(f'duration {(times[i+1]-times[i]).total_seconds():.3f}')
    description.write_text('\n'.join(concat)+'\n')
    subprocess.run(['ffmpeg','-nostdin','-hide_banner','-loglevel','error','-fflags','+bitexact','-f','concat','-safe','0',
                    '-i',str(description),'-map','0:v','-c:v','copy','-fflags','+bitexact','-map_metadata','-1',str(video)],check=True)
    description.unlink()
    subprocess.run([sys.executable,'-m','robotics.site_camera_detector','detect',str(video),'--camera-id',camera_id,
                    '--view-id',view_id,'--visit-id',camera_id+'-'+directory.name,'--capture-start',iso(times[0]),'--interval-s','1',
                    '--max-frames',str(len(frames)),'--min-score','0.05','--provider','cpu','--model',str(model),
                    '--out',str(output/'observations.json')],cwd=ROOT,check=True)

def receipt(directory, stage):
    names = ['sources.json', 'labels.json', 'observations.json', 'PUCPR-' + DAYS[stage] + '.mkv']
    names.extend(['space.json','zone.json','frozen.json'] if stage == 'calibrate' else ['score.json'])
    return {name: sha(directory / name) for name in names}

def completed(directory, stage):
    if not directory.exists():
        return False
    if json.loads((directory / 'checksums.json').read_text()) != receipt(directory,stage):
        raise ValueError(f'Modified {stage} result. Preserve the existing results and use a fresh output directory.')
    return True

def run(stage, work, model):
    day = DAYS[stage]
    calibration = work / 'calibrate'
    if stage == 'score' and not completed(calibration,'calibrate'):
        raise ValueError('First freeze the calibration on the earlier visit.')
    metadata = work / 'fiftyone-samples.json'
    if sha(metadata) != METADATA_SHA:
        raise ValueError('Source annotation index checksum mismatch. Repeat fetch.')
    selections = selected_rows(metadata)
    frames = selections[day]
    directory = work / 'PUCPR' / day
    hashes = verify_images(directory, frames)
    expected = first_slot(selections[DAYS['calibrate']])
    if stage == 'score':
        registration = json.loads((calibration / 'space.json').read_text())
        verify_registration(expected, registration, json.loads((calibration / 'zone.json').read_text()),
                            json.loads((calibration / 'frozen.json').read_text()))
    else:
        registration = expected
    target = work / stage
    if completed(target,stage):
        if stage == 'score':
            previous = json.loads((target / 'score.json').read_text())
            frozen = json.loads((calibration / 'frozen.json').read_text())
            if previous.get('calibrationSha256') != frozen.get('sha256'):
                raise ValueError('Earlier held-out score uses a different frozen calibration.')
        print(f'Reusing verified {stage} results in {target}.')
        return
    times = [read_clock(row['name']) for row in frames]
    index = []
    for i, row in enumerate(frames):
        value, polygon = row['spaces'].get(registration['slot'], ('unscorable', []))
        if sorted(polygon) != sorted(registration['polygon']):
            value = 'unscorable'
        index.append({'filename':row['name'], 'sha256':hashes[row['name']], 'utc':iso(times[i]), 'truth':value,
                      'reason':'' if value != 'unscorable' else 'Original space annotation missing, ambiguous, or changed contour.'})
    # Publish the entire verified stage together. A failure leaves prior results untouched.
    with tempfile.TemporaryDirectory(prefix='.'+stage+'-', dir=work) as tmp:
        output = Path(tmp) / stage
        output.mkdir()
        write_json(output / 'sources.json', index)
        if stage == 'calibrate':
            write_json(output / 'space.json', registration)
        infer_day(output, directory, frames, times, model)
        subprocess.run(['node','--input-type=module','-',stage,str(output),str(output if stage=='calibrate' else calibration)],
                       input=NODE,text=True,cwd=ROOT,check=True)
        write_json(output / 'checksums.json', receipt(output,stage))
        try:
            output.rename(target)
        except OSError as exc:
            if exc.errno not in (errno.ENOTEMPTY, errno.EEXIST) or not completed(target,stage):
                raise
            if receipt(output,stage) != receipt(target,stage):
                raise ValueError('Concurrent run produced different results; earlier output preserved.') from exc

if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('stage',choices=['fetch','calibrate','score'])
    parser.add_argument('--work',type=Path,required=True,help='Directory for local data and results')
    parser.add_argument('--model',type=Path,help='Local pinned WALDO 4.1-S ONNX file, required for calibrate and score')
    args=parser.parse_args()
    work=args.work.resolve()
    work.mkdir(parents=True,exist_ok=True)
    if args.stage=='fetch':
        fetch(work)
    elif args.model is None:
        parser.error('--model is required for inference')
    else:
        run(args.stage,work,args.model.resolve())
