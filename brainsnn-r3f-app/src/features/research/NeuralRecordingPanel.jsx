import React, { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui/Button.jsx';
import {
  MAX_NEURAL_EMBEDDING_BYTES,
  compareNeuralEmbeddingWindows,
  normalizeNeuralEmbeddingReceipt,
  summarizeNeuralEmbeddingReceipt,
} from '../../lib/neuralEmbedding.js';
import './neural-recording.css';

const UPSTREAM = 'https://github.com/facebookresearch/universal-brain';
const seconds = (value) => `${value.toFixed(3)} s`;

function Detail({ label, children }) {
  return <div><dt>{label}</dt><dd>{children}</dd></div>;
}

export function NeuralRecordingPanel() {
  const generation = useRef(0);
  const downloadUrls = useRef(new Set());
  const [receipt, setReceipt] = useState(null);
  const [summary, setSummary] = useState(null);
  const [status, setStatus] = useState('Choose a local embedding receipt to review.');
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const [first, setFirst] = useState('0');
  const [second, setSecond] = useState('1');
  const [comparison, setComparison] = useState(null);

  useEffect(() => () => {
    generation.current += 1;
    for (const url of downloadUrls.current) URL.revokeObjectURL(url);
    downloadUrls.current.clear();
  }, []);

  function resetReview() {
    setReceipt(null);
    setSummary(null);
    setComparison(null);
    setError('');
    setFirst('0');
    setSecond('1');
  }

  async function openReceipt(event) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    const current = ++generation.current;
    resetReview();
    setReading(true);
    setStatus('Checking the local receipt…');
    try {
      if (file.size > MAX_NEURAL_EMBEDDING_BYTES) {
        throw new Error('Choose a JSON receipt of at most 2 MiB.');
      }
      const text = await file.text();
      if (current !== generation.current) return;
      const checked = normalizeNeuralEmbeddingReceipt(JSON.parse(text));
      const details = summarizeNeuralEmbeddingReceipt(checked);
      setReceipt(checked);
      setSummary(details);
      setSecond(details.windowCount > 1 ? '1' : '0');
      setStatus(`Opened ${details.windowCount} window${details.windowCount === 1 ? '' : 's'}. Receipt structure checked; model execution remains unverified.`);
    } catch (cause) {
      if (current !== generation.current) return;
      setError(cause instanceof SyntaxError ? 'This file does not contain valid JSON.' : cause.message || 'The embedding receipt could not be opened.');
      setStatus('No recording result is open.');
    } finally {
      if (current === generation.current) setReading(false);
    }
  }

  function clearReceipt() {
    generation.current += 1;
    resetReview();
    setReading(false);
    setStatus('Cleared. Choose a local embedding receipt to review.');
  }

  function compareWindows() {
    setComparison(null);
    setError('');
    if (!receipt || first === second) return;
    try {
      setComparison(compareNeuralEmbeddingWindows(receipt, Number(first), Number(second)));
    } catch (cause) {
      setError(cause.message || 'These embedding windows could not be compared.');
    }
  }

  function downloadReceipt() {
    if (!receipt) return;
    const blob = new Blob([`${JSON.stringify(receipt, null, 2)}\n`], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    downloadUrls.current.add(url);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'brainsnn-neural-embedding.json';
    document.body.append(link);
    link.click();
    link.remove();
    // Keep the URL alive through the browser's download event.
    setTimeout(() => {
      URL.revokeObjectURL(url);
      downloadUrls.current.delete(url);
    }, 1000);
  }

  const synthetic = summary?.sourceKind === 'synthetic';
  const options = receipt?.windows.map((window, index) => (
    <option key={window.index} value={String(index)}>
      Window {index + 1} · {seconds(window.startS)}
    </option>
  ));

  return (
    <section className="research-panel neural-recording-panel" aria-labelledby="neural-recording-heading" data-testid="neural-recording-panel">
      <div className="bsn-section-head">
        <div>
          <p className="bsn-eyebrow">Universal Brain Model · research</p>
          <h2 id="neural-recording-heading">Neural recordings</h2>
          <p className="bsn-note">Review embeddings produced by BrainSNN's local UBM runner. This importer checks and compares saved features; it does not run the model.</p>
        </div>
        <span className="neural-recording-badge">Local file review</span>
      </div>

      <p className="bsn-note">Meta's released UBM checkpoints are for noncommercial research. Use the local runner with recordings and weights you are permitted to use. <a href={UPSTREAM} target="_blank" rel="noopener noreferrer">Model source and licenses</a></p>
      <p className="bsn-note"><a href="https://github.com/slavazeph-coder/the-brain/blob/main/docs/neural-recording-embeddings.md" target="_blank" rel="noopener noreferrer">Recording setup and review guide</a></p>

      <div className="neural-recording-actions">
        <label className="neural-recording-file">
          <span>Open embedding receipt</span>
          <input type="file" accept=".json,application/json" onChange={openReceipt} aria-describedby="neural-recording-file-help" />
        </label>
        <Button onClick={clearReceipt} disabled={!receipt && !reading && !error}>Clear</Button>
      </div>
      <p id="neural-recording-file-help" className="bsn-note">JSON up to 2 MiB. The receipt stays in this page's memory. No recording or receipt is uploaded or saved automatically.</p>
      <p role="status" aria-live="polite" aria-busy={reading}>{status}</p>
      {error ? <p role="alert" className="neural-recording-error">{error}</p> : null}

      {receipt && summary ? (
        <div className="neural-recording-result">
          <div className="neural-recording-status">
            <strong>{synthetic ? 'Synthetic source · no biological recording' : 'Recorded source · identity declared by the receipt'}</strong>
            <p>Imported result · execution unverified. A valid receipt does not independently prove that its source recording, checkpoint or model run is authentic.</p>
          </div>

          <dl className="neural-recording-details">
            <Detail label="Signal type">{summary.modality}</Detail>
            <Detail label="Recording">{summary.recordingId}</Detail>
            <Detail label="Clock">{summary.clockId}</Detail>
            <Detail label="Time range">{seconds(summary.startS)} – {seconds(summary.endS)}</Detail>
            <Detail label="Model">{summary.modelId}</Detail>
            <Detail label="Embedding size">{summary.embeddingDim} values per window</Detail>
            <Detail label="Windows">{summary.windowCount}</Detail>
            <Detail label="Runner-reported duration">{Number.isFinite(summary.elapsedMs) ? `${summary.elapsedMs.toFixed(1)} ms` : 'Not reported'}</Detail>
          </dl>

          <details className="neural-recording-provenance">
            <summary>Source and model provenance</summary>
            <dl className="neural-recording-details">
              <Detail label="Source SHA-256"><code>{receipt.source.sha256}</code></Detail>
              <Detail label="Checkpoint revision"><code>{summary.checkpointRevision}</code></Detail>
              <Detail label="Model code revision"><code>{receipt.model.codeRevision}</code></Detail>
              <Detail label="Weights SHA-256"><code>{receipt.model.weightsSha256}</code></Detail>
              <Detail label="Configuration SHA-256"><code>{receipt.model.configSha256}</code></Detail>
            </dl>
            <p className="bsn-note">These identifiers come from the imported receipt. The source recording and checkpoint files are not opened or verified by this page.</p>
          </details>

          <div className="neural-recording-table" role="region" aria-label="Embedding windows" tabIndex={0}>
            <table>
              <caption>Imported windows on the recording clock</caption>
              <thead><tr><th scope="col">Window</th><th scope="col">Start</th><th scope="col">End</th><th scope="col">Tokens</th><th scope="col">Values</th></tr></thead>
              <tbody>{receipt.windows.map((window, index) => (
                <tr key={window.index}><th scope="row">{index + 1}</th><td>{seconds(window.startS)}</td><td>{seconds(window.startS + window.durationS)}</td><td>{window.tokenCount}</td><td>{window.embedding.length}</td></tr>
              ))}</tbody>
            </table>
          </div>

          {summary.windowCount > 1 ? (
            <div className="neural-recording-comparison">
              <h3>Compare two windows</h3>
              <p className="bsn-note">Compare latent features within this receipt. Similarity does not establish shared intent, meaning or a diagnosis.</p>
              <div className="neural-recording-actions">
                <label>First window<select value={first} onChange={(event) => { setFirst(event.target.value); setComparison(null); }}>{options}</select></label>
                <label>Second window<select value={second} onChange={(event) => { setSecond(event.target.value); setComparison(null); }}>{options}</select></label>
                <Button onClick={compareWindows} disabled={first === second}>Compare features</Button>
              </div>
              {comparison ? (
                <dl className="neural-recording-details" aria-live="polite">
                  <Detail label="Cosine similarity">{Number.isFinite(comparison.cosineSimilarity) ? comparison.cosineSimilarity.toFixed(6) : 'Undefined for a zero vector'}</Detail>
                  <Detail label="Euclidean distance">{comparison.l2Distance.toFixed(6)}</Detail>
                </dl>
              ) : null}
            </div>
          ) : null}

          <div className="neural-recording-limits">
            <h3>Review limits</h3>
            <ul>{summary.limitations.map((limitation, index) => <li key={index}>{limitation}</li>)}</ul>
            <p className="bsn-note">Research only. This receipt authorizes no robot movement or neural stimulation and does not enter BrainSNN's commercial analysis route.</p>
          </div>
          <div className="neural-recording-actions">
            <Button onClick={downloadReceipt}>Download checked receipt</Button>
            <span className="bsn-note">Includes the normalized embeddings and their declared provenance.</span>
          </div>
        </div>
      ) : null}
    </section>
  );
}
