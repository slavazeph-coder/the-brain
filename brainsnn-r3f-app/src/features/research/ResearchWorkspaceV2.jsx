import React from 'react';
import { DecoderTranscriptPanel } from './DecoderTranscriptPanel.jsx';
import { NeuralRecordingPanel } from './NeuralRecordingPanel.jsx';
import { ResearchDrawer } from './ResearchDrawer.jsx';

export function ResearchWorkspaceV2() {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0, gap: 18 }}>
      <ResearchDrawer />
      <NeuralRecordingPanel />
      <DecoderTranscriptPanel />
    </div>
  );
}
