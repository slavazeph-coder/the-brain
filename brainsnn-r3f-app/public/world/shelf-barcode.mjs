// EAN symbols consist of alternating bar/space runs. Widths are expressed in modules.
const DIGITS = ['3211', '2221', '2122', '1411', '1132', '1231', '1114', '1312', '1213', '3112'];
const PARITY = [
  'LLLLLL',
  'LLGLGG',
  'LLGGLG',
  'LLGGGL',
  'LGLLGG',
  'LGGLLG',
  'LGGGLL',
  'LGLGLG',
  'LGLGGL',
  'LGGLGL'
];
const MAX_SIDE = 1600;

export function validRetailCheckDigit(value) {
  if (typeof value !== 'string' || !/^(?:[0-9]{8}|[0-9]{12,13})$/.test(value)) return false;
  let sum = 0;
  for (let offset = 0; offset < value.length; offset++) {
    sum += Number(value[value.length - 1 - offset]) * (offset % 2 ? 3 : 1);
  }
  return sum % 10 === 0;
}

const leftPatterns = DIGITS.map((text, digit) => ({ digit, encoding: 'L', runs: [...text].map(Number) }));
const mixedPatterns = [
  ...leftPatterns,
  ...leftPatterns.map((p) => ({ digit: p.digit, encoding: 'G', runs: p.runs.slice().reverse() }))
];

function readSymbol(runs, start, digits, reverse) {
  const count = digits * 4 + 11;
  if (start + count > runs.length) return null;
  const width = (i) => runs[start + (reverse ? count - 1 - i : i)].length;
  const centre = 3 + digits * 2;
  const guardWidth = (offset, n) => {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += width(offset + i);
    const unit = sum / n;
    for (let i = 0; i < n; i++) if (Math.abs(width(offset + i) / unit - 1) > 0.8) return 0;
    return unit;
  };
  const leftUnit = guardWidth(0, 3),
    rightUnit = guardWidth(count - 3, 3),
    centreUnit = guardWidth(centre, 5);
  if (
    !leftUnit ||
    !rightUnit ||
    !centreUnit ||
    Math.max(leftUnit, rightUnit, centreUnit) > 2 * Math.min(leftUnit, rightUnit, centreUnit)
  )
    return null;
  if (
    (runs[start - 1]?.length ?? 0) < (reverse ? rightUnit : leftUnit) * 2.5 ||
    (runs[start + count]?.length ?? 0) < (reverse ? leftUnit : rightUnit) * 2.5
  )
    return null;
  let value = '',
    parity = '';
  for (let i = 0; i < digits; i++) {
    const left = i < digits / 2;
    const at = 3 + i * 4 + (left ? 0 : 5);
    const measured = [width(at), width(at + 1), width(at + 2), width(at + 3)];
    const unit = measured.reduce((a, b) => a + b) / 7;
    const expected = left ? (leftUnit + centreUnit) / 2 : (rightUnit + centreUnit) / 2;
    if (unit < expected * 0.55 || unit > expected * 1.7) return null;
    // Find the closest legal digit in local module units. Independent rounding
    // drops real labels when blur shifts a bar edge by half a module.
    let best = null,
      bestError = 1.65;
    for (const pattern of left && digits === 12 ? mixedPatterns : leftPatterns) {
      let error = 0;
      for (let k = 0; k < 4; k++) {
        const diff = Math.abs(measured[k] / unit - pattern.runs[k]);
        if (diff > 0.88) {
          error = Infinity;
          break;
        }
        error += diff;
      }
      if (error < bestError) {
        best = pattern;
        bestError = error;
      }
    }
    if (!best) return null;
    if (left) parity += best.encoding;
    value += best.digit;
  }
  if (digits === 12) {
    const prefix = PARITY.indexOf(parity);
    if (prefix < 0) return null;
    value = String(prefix) + value;
  }
  return validRetailCheckDigit(value) ? value : null;
}

// Interpolate local dark/light levels across short strips. This tracks
// gradients on shiny packaging while preserving bars several pixels wide.
function localLevels(luma) {
  const step = 40,
    dark = [],
    light = [];
  for (let start = 0; start < luma.length; start += step) {
    let low = 255,
      high = 0;
    for (let i = Math.max(0, start - step / 2); i < Math.min(luma.length, start + step * 1.5); i++) {
      low = Math.min(low, luma[i]);
      high = Math.max(high, luma[i]);
    }
    dark.push(low);
    light.push(high);
  }
  const lows = new Uint8Array(luma.length),
    contrast = new Uint8Array(luma.length);
  for (let i = 0; i < luma.length; i++) {
    const x = Math.max(0, (i - step / 2) / step),
      a = Math.floor(x),
      b = Math.min(dark.length - 1, a + 1),
      t = x - a;
    const low = dark[a] + t * (dark[b] - dark[a]);
    lows[i] = low;
    contrast[i] = Math.max(0, light[a] + t * (light[b] - light[a]) - low);
  }
  return { lows, contrast };
}

function scanLine(luma, levels, bias = 0.5, sharpen = 0) {
  const runs = [];
  for (let i = 0; i < luma.length; i++) {
    const sharpened = luma[i] + sharpen * (2 * luma[i] - (luma[i - 1] ?? luma[i]) - (luma[i + 1] ?? luma[i]));
    const black = sharpened < levels.lows[i] + levels.contrast[i] * bias;
    if (runs.at(-1)?.black === black) runs.at(-1).length++;
    else runs.push({ start: i, length: 1, black });
  }
  const found = [];
  for (let start = 1; start + 43 <= runs.length; start++) {
    if (!runs[start].black || runs[start - 1].length < 3) continue;
    for (const digits of [12, 8]) {
      const value = readSymbol(runs, start, digits, false) ?? readSymbol(runs, start, digits, true);
      if (!value) continue;
      const last = runs[start + digits * 4 + 10];
      found.push({
        sku: value,
        span: last.start + last.length - runs[start].start,
        centre: (runs[start].start + last.start + last.length) / 2
      });
      break;
    }
  }
  return found;
}

// A wrinkle or reflection can interrupt decoding halfway down one label.
// Connect the two sets of rows only when bar-like transitions persist in the gap.
// A blank separator keeps adjacent copies of the same product distinct.
function continuesAcrossGap(data, width, vertical, previous, row, centre, span, stride) {
  const gap = row - previous;
  if (gap <= stride * 2) return true;
  if (gap > span * 0.65) return false;
  const length = vertical ? data.length / (4 * width) : width;
  const start = Math.max(0, Math.floor(centre - span * 0.4)),
    end = Math.min(length, Math.ceil(centre + span * 0.4));
  const steps = Math.min(20, Math.ceil(gap / stride));
  for (let step = 1; step < steps; step++) {
    const cross = Math.round(previous + (gap * step) / steps);
    let darkest = 255,
      brightest = 0,
      turns = 0,
      direction = 0,
      peak = 0;
    for (let i = start; i < end; i++) {
      const p = 4 * (vertical ? i * width + cross : cross * width + i);
      const y = (77 * data[p] + 150 * data[p + 1] + 29 * data[p + 2]) >>> 8;
      darkest = Math.min(darkest, y);
      brightest = Math.max(brightest, y);
      if (i === start) {
        peak = y;
        continue;
      }
      if ((direction >= 0 && y > peak) || (direction < 0 && y < peak)) peak = y;
      else if (Math.abs(y - peak) > 12) {
        direction = y > peak ? 1 : -1;
        peak = y;
        turns++;
      }
    }
    if (brightest - darkest < 20 || turns < 13) return false;
  }
  return true;
}

/** Local fallback for legible horizontal or vertical UPC/EAN labels, returned as review suggestions. */
function* scanRetailRows({ width, height, data }) {
  if (
    !(
      Number.isInteger(width) &&
      Number.isInteger(height) &&
      width > 0 &&
      height > 0 &&
      width <= MAX_SIDE &&
      height <= MAX_SIDE &&
      data?.length === width * height * 4
    )
  )
    throw Error('Invalid barcode frame dimensions.');
  const hits = [];
  for (const vertical of [false, true]) {
    const length = vertical ? height : width,
      across = vertical ? width : height;
    const stride = Math.max(1, Math.floor(across / 180));
    const line = new Uint8Array(length);
    for (let row = 0; row < across; row += stride) {
      for (let i = 0; i < length; i++) {
        const p = 4 * (vertical ? i * width + row : row * width + i);
        line[i] = (77 * data[p] + 150 * data[p + 1] + 29 * data[p + 2]) >>> 8;
      }
      const levels = localLevels(line);
      const found = [
        ...scanLine(line, levels, 0.5),
        ...scanLine(line, levels, 0.33, 1),
        ...scanLine(line, levels, 0.65, 1),
        ...scanLine(line, levels, 0.5, 1)
      ];
      for (const { sku, centre, span } of found) {
        // Keep neighboring scanlines together and distinguish repeated labels on one shelf.
        let hit = hits.find(
          (h) =>
            h.sku === sku &&
            h.vertical === vertical &&
            Math.abs(centre - h.centre) < Math.max(4, span * 0.12) &&
            continuesAcrossGap(data, width, vertical, h.last, row, centre, span, stride)
        );
        if (hit?.last === row) continue;
        if (!hit) {
          if (hits.length >= 200) continue;
          hit = { sku, vertical, first: row, last: row, centre, count: 0 };
          hits.push(hit);
        }
        hit.centre += (centre - hit.centre) / ++hit.count;
        hit.last = row;
      }
      yield;
    }
  }
  return hits
    .filter((h) => h.count >= 3)
    .map((h) => {
      const mid = (h.first + h.last + 1) / 2;
      return {
        sku: h.sku,
        format: h.sku.length === 8 ? 'ean_8' : 'ean_13',
        u: (h.vertical ? mid : h.centre) / width,
        v: (h.vertical ? h.centre : mid) / height
      };
    });
}

export function scanRetailPixels(pixels) {
  const rows = scanRetailRows(pixels);
  let result;
  do {
    result = rows.next();
  } while (!result.done);
  return result.value;
}

async function scanFrozenPixels(pixels) {
  const rows = scanRetailRows(pixels);
  let deadline = performance.now() + 15;
  for (;;) {
    const result = rows.next();
    if (result.done) return result.value;
    if (performance.now() >= deadline) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      deadline = performance.now() + 15;
    }
  }
}

// UPC-E shares the printed UPC-A check digit despite suppressing zeros.
function expandUPCE(value) {
  const [system, a, b, c, d, e, mode, check] = value;
  if (mode <= '2') return system + a + b + mode + '0000' + c + d + e + check;
  if (mode === '3') return system + a + b + c + '00000' + d + e + check;
  if (mode === '4') return system + a + b + c + d + '00000' + e + check;
  return system + a + b + c + d + e + '0000' + mode + check;
}

function validNativeCode(value, format) {
  if (typeof value !== 'string') return false;
  if (format === 'upc_e') return /^[01][0-9]{7}$/.test(value) && validRetailCheckDigit(expandUPCE(value));
  const lengths = { ean_8: 8, ean_13: 13, upc_a: 12 };
  return lengths[format] === value.length && validRetailCheckDigit(value);
}

export function supportsBarcodeDetection() {
  return typeof document !== 'undefined' && !!document.createElement('canvas').getContext('2d');
}

function snapshot(media, x, y, width, height) {
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw Error('This browser could not read the image pixels.');
  ctx.drawImage(media, x, y, width, height, 0, 0, canvas.width, canvas.height);
  return { canvas, ctx, x, y, width, height };
}

async function decodeSnapshot({ canvas, ctx }) {
  if (typeof globalThis.BarcodeDetector === 'function') {
    try {
      const supported = await BarcodeDetector.getSupportedFormats();
      const formats = ['ean_8', 'ean_13', 'upc_a', 'upc_e'].filter((f) => supported.includes(f));
      if (formats.length) {
        const hits = await new BarcodeDetector({ formats }).detect(canvas);
        const rows = hits.flatMap(({ rawValue, format, boundingBox: b }) => {
          if (!b || !validNativeCode(rawValue, format)) return [];
          const u = (b.x + b.width / 2) / canvas.width,
            v = (b.y + b.height / 2) / canvas.height;
          return u >= 0 && u <= 1 && v >= 0 && v <= 1
            ? [
                {
                  sku: format === 'upc_a' && rawValue.length === 12 ? '0' + rawValue : rawValue,
                  format,
                  u,
                  v
                }
              ]
            : [];
        });
        if (rows.length) return rows;
      }
    } catch {
      /* Native readers differ by device. Use the same frozen frame for the local reader. */
    }
  }
  return scanFrozenPixels(ctx.getImageData(0, 0, canvas.width, canvas.height));
}

/** Freeze pixels before asynchronous recognition so a video suggestion belongs to the displayed frame. */
export async function detectShelfBarcodes(media, point) {
  const width = media.videoWidth || media.naturalWidth,
    height = media.videoHeight || media.naturalHeight;
  if (!(width && height)) throw Error('Load a photo or pause on a decoded video frame first.');
  const frames = [];
  if (
    point &&
    Number.isFinite(point.u) &&
    point.u >= 0 &&
    point.u <= 1 &&
    Number.isFinite(point.v) &&
    point.v >= 0 &&
    point.v <= 1 &&
    Math.max(width, height) > MAX_SIDE
  ) {
    const w = Math.min(width, MAX_SIDE),
      h = Math.min(height, MAX_SIDE);
    const x = Math.min(width - w, Math.max(0, Math.round(point.u * width - w / 2)));
    const y = Math.min(height - h, Math.max(0, Math.round(point.v * height - h / 2)));
    frames.push(snapshot(media, x, y, w, h));
  }
  frames.push(snapshot(media, 0, 0, width, height));
  for (const frame of frames) {
    const hits = await decodeSnapshot(frame);
    if (hits.length)
      return hits.map((hit) => ({
        ...hit,
        u: (frame.x + hit.u * frame.width) / width,
        v: (frame.y + hit.v * frame.height) / height
      }));
  }
  return [];
}
