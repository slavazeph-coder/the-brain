import React from 'react';
import { Command, Download } from 'lucide-react';
import { Button } from '../components/ui/Button.jsx';
import { analyzerItem } from '../features/analyzer/analyzerNavigation.js';

export function AppHeader({ active, onOpenCommand, onExport, hasResult }) {
  const item = analyzerItem(active);
  return (
    <header className="app-header app-header-compact">
      <div>
        {/* Phones hide the sidebar; the mark and product name keep the top bar from being empty. */}
        <a className="app-mobile-brand" href="/" aria-label="BrainSNN home"><span className="bh-mark" aria-hidden="true">B</span><strong>Creative Engine</strong></a>
        <p className="bsn-kicker">{item.label}</p>
      </div>
      <div className="header-actions">
        <Button variant="ghost" onClick={onOpenCommand}><Command size={16} aria-hidden="true" /> Command</Button>
        <span title={hasResult ? undefined : 'Run a scan first to export it'}>
          <Button variant="primary" onClick={onExport} disabled={!hasResult}><Download size={16} aria-hidden="true" /> Export</Button>
        </span>
      </div>
    </header>
  );
}
