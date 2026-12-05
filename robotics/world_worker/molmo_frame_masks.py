"""Request image masks from an operator's loopback Molmo3 server for registered camera frames."""
from __future__ import annotations

import argparse
import base64
from io import BytesIO
import os
from pathlib import Path

import numpy as np

from .observations import checked_text, configuration, local_completion, strict_json

MODEL = 'allenai/Molmo3-4B'
REVISION = '59552be9728184f8ed4a852100119619032ee864'
ALIAS = 'molmo3'
MAX_PIXELS = 12_000_000
MAX_RESPONSE = 2 * 1024**2
MAX_MASKS = 32


def decode_mask(rle, width, height):
    """Decode compressed COCO runs in column-major order at the exact registered raster size."""
    if not isinstance(rle, dict) or rle.get('size') != [height, width] or not all(type(n) is int for n in rle['size']):
        raise ValueError('Molmo3 mask dimensions differ from the registered image.')
    runs = rle.get('counts')
    pixels = width * height
    if min(width, height) < 1 or pixels > MAX_PIXELS or not isinstance(runs, str) or not 1 <= len(runs) <= MAX_RESPONSE:
        raise ValueError('Invalid compressed Molmo3 mask.')
    result = np.zeros(pixels, dtype=bool)
    cursor = start = number = 0
    prior = [0, 0]
    while cursor < len(runs):
        delta = 0
        for shift in range(0, 30, 5):
            if cursor >= len(runs):
                raise ValueError('Incomplete compressed Molmo3 mask.')
            digit = ord(runs[cursor]) - 48
            cursor += 1
            if not 0 <= digit < 64:
                raise ValueError('Invalid compressed mask character.')
            delta |= (digit & 31) << shift
            if not digit & 32:
                if digit & 16:
                    delta -= 1 << (shift + 5)
                break
        else:
            raise ValueError('Compressed mask integer exceeds the pixel budget.')
        length = delta + (prior[number % 2] if number > 2 else 0)
        if length < 0 or (length == 0 and number > 0) or start + length > pixels:
            raise ValueError('Invalid Molmo3 pixel run.')
        if number % 2:
            result[start:start + length] = True
        prior[number % 2] = length
        start += length
        number += 1
    if start != pixels:
        raise ValueError('Molmo3 pixel runs do not cover the registered image.')
    return result.reshape((height, width), order='F')


def masks_from_completion(raw, image_size, label):
    envelope = strict_json(raw)
    if not isinstance(envelope, dict) or envelope.get('model') != ALIAS:
        raise ValueError('Local Molmo3 server returned a different model alias.')
    choices = envelope.get('choices')
    if not isinstance(choices, list) or len(choices) != 1 or not isinstance(choices[0], dict):
        raise ValueError('Expected one Molmo3 completion.')
    message = choices[0].get('message')
    if choices[0].get('finish_reason') != 'stop' or not isinstance(message, dict) or not isinstance(message.get('content'), str):
        raise ValueError('Molmo3 grounding response was incomplete.')
    document = strict_json(message['content'])
    elements = document.get('multi_modal') if isinstance(document, dict) else None
    if not isinstance(elements, list) or len(elements) > MAX_MASKS:
        raise ValueError('Expected bounded Molmo3 grounding elements.')
    received = 0
    for element in elements:
        if not isinstance(element, dict):
            raise ValueError('Invalid Molmo3 grounding element.')
        if element.get('type') != 'segmentation':
            continue
        masks = element.get('masks')
        if not isinstance(masks, list) or received + len(masks) > MAX_MASKS:
            raise ValueError('Too many or malformed Molmo3 masks.')
        indices = element.get('mm_ids')
        if indices is not None and (not isinstance(indices, list) or len(indices) != len(masks)
                                    or any(type(i) is not int or i != 0 for i in indices)):
            raise ValueError('The Molmo3 mask belongs to another image.')
        # One requested class per image request. Preserve the model's grounding label when supplied.
        name = checked_text(element.get('label') or label, 80, 'mask label').strip()
        received += len(masks)
        for rle in masks:
            yield name, decode_mask(rle, *image_size)


def detector(labels, port=8000):
    if not labels or len(labels) > 12 or type(port) is not int or not 1 <= port <= 65535:
        raise ValueError('Choose 1–12 class labels and a local TCP port.')
    terms = [checked_text(label, 80, 'class label').strip() for label in labels]
    if len({term.casefold() for term in terms}) != len(terms):
        raise ValueError('Choose distinct class labels.')
    env = {'WORLD_VLM_ENABLED':'1', 'WORLD_VLM_MODEL':ALIAS, 'WORLD_VLM_BASE_URL':f'http://127.0.0.1:{port}/v1'}
    if os.getenv('WORLD_MOLMO_API_KEY'):
        env['WORLD_VLM_API_KEY'] = os.environ['WORLD_MOLMO_API_KEY']
    config = configuration(env)

    def detect(image):
        if image.mode != 'RGB' or image.width * image.height > MAX_PIXELS:
            raise ValueError('Use a registered RGB image of at most 12 megapixels.')
        png = BytesIO()
        image.save(png, format='PNG')
        if png.tell() > 16 * 1024**2:
            raise ValueError('Registered PNG exceeds the local request budget.')
        data = 'data:image/png;base64,' + base64.b64encode(png.getbuffer()).decode('ascii')
        count = 0
        for term in terms:
            content = [{'type':'image_url', 'image_url':{'url':data}},
                       {'type':'text', 'text':f'Segment each visible instance of {term} separately.'}]
            payload = {'model':ALIAS, 'messages':[{'role':'user', 'content':content}], 'temperature':0,
                       'max_tokens':512, 'vllm_xargs':{'grounding':'json_objects'}}
            raw = local_completion(config, payload, max_bytes=MAX_RESPONSE)
            for record in masks_from_completion(raw, image.size, term):
                count += 1
                if count > MAX_MASKS:
                    raise ValueError('More than 32 masks in one registered frame.')
                yield record
    return detect


def main():
    from .frame_mask_source import generate_manifest
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--job', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--label', action='append', required=True, help='Requested object class, repeatable.')
    parser.add_argument('--port', type=int, default=8000)
    parser.add_argument('--max-frames', type=int, default=16)
    args = parser.parse_args()
    producer = f'Operator-declared {MODEL}@{REVISION} (local alias {ALIAS})'
    generate_manifest(args.job, args.out, producer=producer, detect=detector(args.label, args.port),
                      max_frames=args.max_frames)


if __name__ == '__main__':
    main()
