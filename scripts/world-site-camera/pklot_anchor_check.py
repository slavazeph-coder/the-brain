"""Confirm two image-space anchors on two new PKLot dates at the frozen 0.15 LightVehicle threshold."""
import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
import errno
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile

import pklot_proxy as proxy

# SHA-256 of [original filename, JPEG digest, space 1 truth, integer contour] in sampled order.
# Verified against the original PKLot archive, SHA-256 e89bbc1dc735298c478688d50c7a682fb3b0076a87b6634923132709f2d2fa9b.
DAYS = {
    '2012-09-12': '615d31a48121af0ed73f46a5e768adef9a45c6ffe85f1187a49508cdc078eb01',
    '2012-09-13': '81f6ea72a202b77eebb292245e41f9f496dd68e82ad1b124c3d497fc78200dfd',
    '2012-09-14': '8d254d1d30e49da62eb5dcdd1091b570e10d874e649327ee17a0e0ab68ab408f',
    '2012-09-15': '43de207183118e605e3b64c072920edbf01dcd52c590f6ac13867d5f825ce00d',
}
POLYGON = [[278, 230], [290, 186], [324, 185], [308, 230]]


def selected_frames(metadata):
    names, data = defaultdict(set), defaultdict(dict)
    for sample in proxy.samples(metadata):
        if sample['source'] != 'pucpr':
            continue
        remote = sample['filepath']
        name = Path(remote).name
        day = name[:10]
        names[day].add(name)
        if day not in DAYS:
            continue
        if name in data[day] or not re.fullmatch(r'data/data_\d+/\d{4}-\d\d-\d\d_\d\d_\d\d_\d\d\.jpg', remote):
            raise ValueError('Unexpected or duplicate capture name in the pinned camera index.')
        space = next(p for p in sample['parking_spaces']['polylines'] if p['space_id'] == 1)
        polygon = [[round(1280*x), round(720*y)] for x, y in space['points'][0]]
        truth = {'occupied': 'occupied', 'not occupied': 'empty'}.get(space['occupancy_status'], 'unscorable')
        data[day][name] = {'name': name, 'remote': remote, 'truth': truth if polygon == POLYGON else 'unscorable',
                           'polygon': polygon}
    if sorted(day for day in names if len(names[day]) >= 50)[:4] != list(DAYS):
        raise ValueError('The fixed four eligible dates do not match the pinned source.')
    chosen = {}
    for day in DAYS:
        ordered = sorted(names[day])
        n = min(64, len(ordered))
        chosen[day] = [data[day][ordered[round(i*(len(ordered)-1)/(n-1))]] for i in range(n)]
    return chosen


def fetch_and_verify(work, chosen):
    seen = set()
    for day, rows in chosen.items():
        directory = work/'PUCPR'/day
        directory.mkdir(parents=True, exist_ok=True)
        def fetch(row):
            proxy.download(proxy.HUB + row['remote'], directory/row['name'], 1_500_000)
            return proxy.sha(directory/row['name'])
        with ThreadPoolExecutor(max_workers=8) as pool:
            hashes = list(pool.map(fetch, rows))
        if set(hashes) & seen or len(set(hashes)) != len(rows):
            raise ValueError('Duplicate JPEG within or across previous and confirmation dates.')
        seen.update(hashes)
        manifest = [[row['name'], h, row['truth'], row['polygon']] for row, h in zip(rows, hashes)]
        digest = hashlib.sha256(json.dumps(manifest, separators=(',', ':')).encode()).hexdigest()
        if digest != DAYS[day]:
            raise ValueError(f'{day}: image bytes or labels differ from original archive.')


def receipt(result):
    files = [result/'comparison.json']
    for day in list(DAYS)[2:]:
        files.extend(result/day/name for name in ('observations.json', 'truth.json', f'PUCPR-{day}.mkv'))
    return {str(f.relative_to(result)): proxy.sha(f) for f in files}


def complete(result):
    if not result.exists():
        return False
    if json.loads((result/'checksums.json').read_text()) != receipt(result):
        raise ValueError('Existing anchor comparison differs from its recorded files.')
    return True


def run(work, model):
    work.mkdir(parents=True, exist_ok=True)
    metadata = work/'fiftyone-samples.json'
    proxy.download(proxy.HUB+'samples.json', metadata, 267_000_000)
    if proxy.sha(metadata) != proxy.METADATA_SHA:
        raise ValueError('Annotation index SHA-256 mismatch.')
    chosen = selected_frames(metadata)
    fetch_and_verify(work, chosen)
    target = work/'anchor-check'
    if complete(target):
        print((target/'comparison.json').read_text())
        return
    with tempfile.TemporaryDirectory(dir=work, prefix='.anchor-check-') as staging:
        result = Path(staging)
        for day in list(DAYS)[2:]:
            output = result/day
            output.mkdir()
            rows = chosen[day]
            times = [proxy.read_clock(r['name']) for r in rows]
            proxy.infer_day(output, work/'PUCPR'/day, rows, times, model)
            proxy.write_json(output/'truth.json', [{'truth': row['truth'], 'utc': proxy.iso(t)}
                                                   for row, t in zip(rows, times)])
        subprocess.run(['node', str(Path(__file__).with_name('pklot_anchor_score.mjs')),
                        str(result), *list(DAYS)[2:]], check=True)
        proxy.write_json(result/'checksums.json', receipt(result))
        try:
            result.rename(target)
        except OSError as exc:
            if exc.errno not in (errno.ENOTEMPTY, errno.EEXIST) or not complete(target):
                raise
            if receipt(result) != receipt(target):
                raise ValueError('Concurrent confirmations disagree; the first results are preserved.') from exc


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work', required=True, type=Path, help='Can reuse the original PKLot proxy download cache.')
    parser.add_argument('--model', required=True, type=Path, help='Path to pinned WALDO 4.1-S ONNX.')
    args = parser.parse_args()
    run(args.work.resolve(), args.model.resolve())
