import test from 'node:test';
import assert from 'node:assert/strict';
import { detectShelfBarcodes, scanRetailPixels } from '../../brainsnn-r3f-app/public/world/shelf-barcode.mjs';

// A separate binary-pattern encoder generates shelf labels for the pixel reader.
const L = [
  '0001101',
  '0011001',
  '0010011',
  '0111101',
  '0100011',
  '0110001',
  '0101111',
  '0111011',
  '0110111',
  '0001011'
];
const invert = (s) => [...s].map((c) => (c === '0' ? '1' : '0')).join('');
function label(left, right, parity) {
  return (
    '101' +
    [...left].map((n, i) => (parity[i] === 'G' ? [...invert(L[n])].reverse().join('') : L[n])).join('') +
    '01010' +
    [...right].map((n) => invert(L[n])).join('') +
    '101'
  );
}
function raster(symbol, vertical = false) {
  const length = symbol.length * 3 + 48;
  const width = vertical ? 100 : length,
    height = vertical ? length : 100;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let i = 0; i < symbol.length; i++)
    if (symbol[i] === '1') {
      for (let j = 0; j < 3; j++)
        for (let k = 20; k < 70; k++) {
          const line = 24 + i * 3 + j;
          const pixel = vertical ? line * width + k : k * width + line;
          data.fill(16, pixel * 4, pixel * 4 + 3);
        }
    }
  return { width, height, data };
}
test('retail frame scan reads a checksum-verified EAN-13 in either orientation', () => {
  const bars = label('006381', '333931', 'LGLLGG'); // GS1 example 4006381333931
  for (const vertical of [false, true])
    for (const stripe of [bars, [...bars].reverse().join('')]) {
      const [hit, ...others] = scanRetailPixels(raster(stripe, vertical));
      assert.equal(hit.sku, '4006381333931');
      assert.equal(others.length, 0);
      assert.ok(
        Math.abs(hit.u - (vertical ? 0.45 : 0.5)) < 0.01 && Math.abs(hit.v - (vertical ? 0.5 : 0.45)) < 0.01
      );
    }
});
test('reads an EAN-8 and UPC-A in canonical GTIN-13 form; discards damaged checksums and empty frames', () => {
  assert.equal(scanRetailPixels(raster(label('9638', '5074', 'LLLL')))[0].sku, '96385074');
  assert.equal(scanRetailPixels(raster(label('036000', '291452', 'LLLLLL')))[0].sku, '0036000291452');
  assert.deepEqual(scanRetailPixels(raster(label('9638', '5075', 'LLLL'))), []);
  assert.deepEqual(scanRetailPixels(raster('0'.repeat(120))), []);
});

test('keeps a shaded label together across an unreadable stripe and separates identical labels on adjacent shelves', () => {
  const symbol = label('006381', '333931', 'LGLLGG');
  const base = raster(symbol),
    { width } = base,
    height = 200;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 15; y < 170; y++) {
    if (y >= 81 && y < 102) continue; // visible separator between packages
    for (let x = 0; x < width; x++) {
      let bit = symbol[Math.floor((x - 24) / 3)] === '1';
      if (y >= 42 && y < 56 && x > 80 && x < 110) bit = false; // missing bars inside one label
      const exposure = 65 + (115 * x) / (width - 1);
      const shade = bit ? exposure - 37 : exposure + 37;
      const p = 4 * (y * width + x);
      data[p] = data[p + 1] = data[p + 2] = shade;
    }
  }
  const hits = scanRetailPixels({ width, height, data });
  assert.equal(hits.length, 2);
  assert.deepEqual(
    hits.map((h) => h.sku),
    ['4006381333931', '4006381333931']
  );
  assert.ok(hits[0].v > 0.2 && hits[0].v < 0.3 && hits[1].v > 0.62 && hits[1].v < 0.74);
});

test('several binarization passes on a single source row cannot confirm a label', () => {
  const frame = raster(label('006381', '333931', 'LGLLGG'));
  const { width, data } = frame;
  data.fill(255, 0, 40 * width * 4);
  data.fill(255, 41 * width * 4);
  assert.deepEqual(scanRetailPixels(frame), []);
  assert.throws(() => scanRetailPixels({ width: -1, height: 20, data }), /dimensions/);
});

test('native detector uses frozen pixels and rejects malformed length and invalid check digits', async (t) => {
  const frame = raster(label('9638', '5074', 'LLLL'));
  let didDraw = false;
  t.after(() => {
    delete globalThis.BarcodeDetector;
    delete globalThis.document;
  });
  globalThis.document = {
    createElement: () => ({
      getContext: () => ({
        drawImage: () => {
          didDraw = true;
        },
        getImageData: () => frame
      })
    })
  };
  globalThis.BarcodeDetector = class {
    static async getSupportedFormats() {
      assert.equal(didDraw, true);
      return ['ean_8', 'ean_13', 'upc_e'];
    }
    async detect() {
      const boundingBox = { x: 20, y: 20, width: 80, height: 25 };
      return [
        { rawValue: '4006381333932', format: 'ean_13', boundingBox },
        { rawValue: '1234567890', format: 'ean_13', boundingBox },
        { rawValue: '04252614', format: 'upc_e', boundingBox },
        { rawValue: '04252613', format: 'upc_e', boundingBox }
      ];
    }
  };
  const hits = await detectShelfBarcodes({ naturalWidth: frame.width, naturalHeight: frame.height });
  assert.deepEqual(
    hits.map((h) => h.sku),
    ['04252614']
  );
});
