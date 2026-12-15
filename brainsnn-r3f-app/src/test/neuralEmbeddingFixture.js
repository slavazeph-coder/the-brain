// Authored vectors exclusively for contract/UI tests. No pretrained model ran.
// The execution fields exercise an untrusted imported declaration, which the
// product must always present as unverified, even if it says inference ran.
export function makeNeuralEmbeddingTestReceipt() {
  const first = Array(128).fill(0);
  const second = Array(128).fill(0);
  first[0] = 1;
  second[1] = 1;
  return {
    schemaVersion: 'brainsnn.neural-embedding.v1',
    source: {
      recordingId: 'authored-contract-fixture', sha256: 'a'.repeat(64), modality: 'eeg',
      kind: 'synthetic', clockId: 'fixture-clock', fileBytes: 4096,
    },
    model: {
      id: 'facebook/universal-brain-xtiny', size: 'xtiny', revision: 'b'.repeat(40),
      codeRevision: '8bb91c7dfe6336eb3839436aee4568d4b9bad0ed',
      configSha256: 'c'.repeat(64), weightsSha256: 'd'.repeat(64),
      codeLicense: 'MIT', weightsLicense: 'CC-BY-NC-4.0', embeddingDim: 128,
    },
    processing: {
      pipeline: 'universal_brain.load_processor', pooling: 'mean_tokens',
      computeDevice: 'cpu', packageVersion: '0.1.1', elapsedMs: 0,
    },
    usage: {
      researchOnly: true, commercialUse: false, permittedUseConfirmed: true,
      dataUseConfirmed: true, controlAllowed: false,
    },
    execution: { backend: 'universal_brain', inferenceExecuted: true },
    windows: [
      { index: 0, startS: 0, durationS: 8, tokenCount: 16, embedding: first },
      { index: 1, startS: 8, durationS: 8, tokenCount: 16, embedding: second },
    ],
  };
}
