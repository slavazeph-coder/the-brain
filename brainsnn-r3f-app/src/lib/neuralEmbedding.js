/**
 * Portable, local review of Universal Brain Model latent features.
 *
 * A receipt is an execution declaration, not device authentication or a decoded
 * mental state. These vectors deliberately do not enter the stimulus-to-parcel
 * Neural Mirror or decoded-transcript contracts.
 */
export const NEURAL_EMBEDDING_SCHEMA = 'brainsnn.neural-embedding.v1';
export const MAX_NEURAL_EMBEDDING_BYTES = 2 * 1024 * 1024;
export const UNIVERSAL_BRAIN_CODE_REVISION = '8bb91c7dfe6336eb3839436aee4568d4b9bad0ed';
export const UNIVERSAL_BRAIN_MODALITIES = Object.freeze(['eeg', 'meg', 'ieeg', 'fmri', 'fnirs']);
const WIDTHS = Object.freeze({ xtiny: 128, tiny: 192, small: 384, base: 768 });
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const REVISION = /^[a-f0-9]{40}$/;

function objectWithKeys(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new Error(`${label} must be a plain object.`);
  }
  const actual = Object.keys(value);
  if (actual.length !== keys.length || keys.some((key) => !Object.hasOwn(value, key))
      || actual.some((key) => !keys.includes(key))) {
    throw new Error(`${label} fields do not match the neural embedding schema.`);
  }
  return value;
}

function exact(value, expected, label) {
  if (value !== expected) throw new Error(`${label} must be ${String(expected)}.`);
  return expected;
}

function oneOf(value, allowed, label) {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new Error(`${label} is not supported.`);
  }
  return value;
}

function textMatch(value, pattern, label) {
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new Error(`${label} is invalid.`);
  }
  return value;
}

function number(value, min, max, label, integer = false) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max
      || (integer && !Number.isSafeInteger(value))) {
    throw new Error(`${label} must be a finite ${integer ? 'integer' : 'number'} between ${min} and ${max}.`);
  }
  return value;
}

/** Reject malformed or misleading receipts; never repair provenance or rights. */
export function normalizeNeuralEmbeddingReceipt(raw) {
  objectWithKeys(raw, ['schemaVersion', 'source', 'model', 'processing', 'usage', 'execution', 'windows'], 'Receipt');
  exact(raw.schemaVersion, NEURAL_EMBEDDING_SCHEMA, 'schemaVersion');
  const source = objectWithKeys(raw.source,
    ['recordingId', 'sha256', 'modality', 'kind', 'clockId', 'fileBytes'], 'Source');
  const model = objectWithKeys(raw.model,
    ['id', 'size', 'revision', 'codeRevision', 'configSha256', 'weightsSha256', 'codeLicense', 'weightsLicense', 'embeddingDim'], 'Model');
  const size = oneOf(model.size, Object.keys(WIDTHS), 'Model size');
  const width = exact(model.embeddingDim, WIDTHS[size], 'Model embedding dimension');
  const processing = objectWithKeys(raw.processing,
    ['pipeline', 'pooling', 'computeDevice', 'packageVersion', 'elapsedMs'], 'Processing');
  const usage = objectWithKeys(raw.usage,
    ['researchOnly', 'commercialUse', 'permittedUseConfirmed', 'dataUseConfirmed', 'controlAllowed'], 'Usage');
  const execution = objectWithKeys(raw.execution, ['backend', 'inferenceExecuted'], 'Execution');
  if (!Array.isArray(raw.windows) || raw.windows.length < 1 || raw.windows.length > 64) {
    throw new Error('Receipt must contain 1–64 recording windows.');
  }
  let previousStart = -1;
  const windows = Array.from(raw.windows, (rawWindow, index) => {
    const window = objectWithKeys(rawWindow,
      ['index', 'startS', 'durationS', 'tokenCount', 'embedding'], `Window ${index}`);
    exact(window.index, index, 'Window index');
    const startS = number(window.startS, 0, 86400, 'Window start');
    const durationS = number(window.durationS, Number.MIN_VALUE, 60, 'Window duration');
    if (startS <= previousStart || startS + durationS > 86400) {
      throw new Error('Window starts must increase and windows must end within 24 hours.');
    }
    previousStart = startS;
    const tokenCount = number(window.tokenCount, 1, 65536, 'Window token count', true);
    if (!Array.isArray(window.embedding) || window.embedding.length !== width) {
      throw new Error(`Window ${index} needs exactly ${width} embedding values.`);
    }
    return {
      index, startS, durationS, tokenCount,
      embedding: Array.from(window.embedding, (value) => number(value, -1e6, 1e6, 'Embedding value')),
    };
  });
  return {
    schemaVersion: NEURAL_EMBEDDING_SCHEMA,
    source: {
      recordingId: textMatch(source.recordingId, ID, 'Recording ID'),
      sha256: textMatch(source.sha256, SHA256, 'Recording SHA-256'),
      modality: oneOf(source.modality, UNIVERSAL_BRAIN_MODALITIES, 'Recording modality'),
      kind: oneOf(source.kind, ['recorded', 'synthetic'], 'Recording kind'),
      clockId: textMatch(source.clockId, ID, 'Recording clock ID'),
      fileBytes: number(source.fileBytes, 1, 1024 * 1024 * 1024, 'Recording byte count', true),
    },
    model: {
      id: exact(model.id, `facebook/universal-brain-${size}`, 'Model ID'),
      size,
      revision: textMatch(model.revision, REVISION, 'Checkpoint revision'),
      codeRevision: exact(model.codeRevision, UNIVERSAL_BRAIN_CODE_REVISION, 'Upstream code revision'),
      configSha256: textMatch(model.configSha256, SHA256, 'Configuration SHA-256'),
      weightsSha256: textMatch(model.weightsSha256, SHA256, 'Weights SHA-256'),
      codeLicense: exact(model.codeLicense, 'MIT', 'Code license'),
      weightsLicense: exact(model.weightsLicense, 'CC-BY-NC-4.0', 'Weights license'),
      embeddingDim: width,
    },
    processing: {
      pipeline: exact(processing.pipeline, 'universal_brain.load_processor', 'Preprocessing pipeline'),
      pooling: exact(processing.pooling, 'mean_tokens', 'Token pooling'),
      computeDevice: oneOf(processing.computeDevice, ['cpu', 'cuda'], 'Compute device'),
      packageVersion: exact(processing.packageVersion, '0.1.1', 'Upstream package version'),
      elapsedMs: number(processing.elapsedMs, 0, 604800000, 'Elapsed compute time'),
    },
    usage: {
      researchOnly: exact(usage.researchOnly, true, 'Research use restriction'),
      commercialUse: exact(usage.commercialUse, false, 'Commercial use'),
      permittedUseConfirmed: exact(usage.permittedUseConfirmed, true, 'Permitted use declaration'),
      dataUseConfirmed: exact(usage.dataUseConfirmed, true, 'Data use declaration'),
      controlAllowed: exact(usage.controlAllowed, false, 'Control permission'),
    },
    execution: {
      backend: exact(execution.backend, 'universal_brain', 'Execution backend'),
      inferenceExecuted: exact(execution.inferenceExecuted, true, 'Inference declaration'),
    },
    windows,
  };
}

export function summarizeNeuralEmbeddingReceipt(value) {
  const receipt = normalizeNeuralEmbeddingReceipt(value);
  return {
    modality: receipt.source.modality,
    windowCount: receipt.windows.length,
    embeddingDim: receipt.model.embeddingDim,
    sourceKind: receipt.source.kind,
    recordingId: receipt.source.recordingId,
    clockId: receipt.source.clockId,
    startS: receipt.windows[0].startS,
    endS: Math.max(...receipt.windows.map((window) => window.startS + window.durationS)),
    modelId: receipt.model.id,
    checkpointRevision: receipt.model.revision,
    elapsedMs: receipt.processing.elapsedMs,
    inferenceClaim: 'imported-unverified',
    limitations: [
      'Imported execution and source declarations have not been independently authenticated.',
      'Embedding similarity does not decode language, intent, mental state or a clinical finding.',
      'These results cannot authorize robot movement or neural stimulation.',
      'Research labeling does not grant permission to use noncommercial model weights.',
      'Window times use the recording clock; stimulus and robot clocks require separate alignment.',
      ...(receipt.source.kind === 'synthetic'
        ? ['The source is synthetic; it provides no evidence of performance on human recordings.'] : []),
    ],
  };
}

/** Compare only windows of the same checked receipt and encoder. */
export function compareNeuralEmbeddingWindows(value, firstIndex, secondIndex) {
  const receipt = normalizeNeuralEmbeddingReceipt(value);
  number(firstIndex, 0, receipt.windows.length - 1, 'First window index', true);
  number(secondIndex, 0, receipt.windows.length - 1, 'Second window index', true);
  const first = receipt.windows[firstIndex].embedding;
  const second = receipt.windows[secondIndex].embedding;
  // Independent scaling keeps cosine defined for tiny but nonzero vectors.
  const firstScale = Math.max(...first.map(Math.abs));
  const secondScale = Math.max(...second.map(Math.abs));
  let dot = 0;
  let firstNormSquared = 0;
  let secondNormSquared = 0;
  const differences = [];
  for (let index = 0; index < first.length; index += 1) {
    const a = firstScale > 0 ? first[index] / firstScale : 0;
    const b = secondScale > 0 ? second[index] / secondScale : 0;
    dot += a * b;
    firstNormSquared += a ** 2;
    secondNormSquared += b ** 2;
    differences.push(first[index] - second[index]);
  }
  const denominator = Math.sqrt(firstNormSquared) * Math.sqrt(secondNormSquared);
  return {
    compatible: true,
    cosineSimilarity: denominator > 0 ? Math.max(-1, Math.min(1, dot / denominator)) : null,
    l2Distance: Math.hypot(...differences),
  };
}
