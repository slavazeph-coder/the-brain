import React, { useEffect, useRef } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { NAV_ITEMS, OVERFLOW_ITEMS } from './navigation.js';
import { INCEPTION } from '../lib/inception.js';
import { NORTH_STAR } from '../lib/northStar.js';
import { GRACE } from '../lib/oneProduct.js';

const LINKS = NAV_ITEMS.filter((item) => !item.cta);
const CTA = NAV_ITEMS.find((item) => item.cta);
const [BEFORE_GRACE, AFTER_GRACE] = GRACE.line.split(GRACE.name);
import '../styles/behaviour-home.css';
import '../styles/public-navigation.css';

export function PublicNav({ active }) {
  const overflow = useRef(null);
  useEffect(() => {
    const closeOutside = (event) => { if (overflow.current && !overflow.current.contains(event.target)) overflow.current.open = false; };
    const escape = (event) => { if (event.key === 'Escape' && overflow.current?.open) { overflow.current.open = false; overflow.current.querySelector('summary')?.focus(); } };
    document.addEventListener('pointerdown', closeOutside); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', closeOutside); document.removeEventListener('keydown', escape); };
  }, []);
  return <header className="bh-nav public-nav">
    <a className="bh-brand" href="/" aria-label="BrainSNN home"><span className="bh-mark" aria-hidden="true">B</span><strong>BrainSNN</strong></a>
    <nav aria-label="Main navigation">
      {LINKS.map((item) => <a key={item.id} href={item.href} aria-current={active === item.id ? 'page' : undefined}>{item.mobileLabel && item.mobileLabel !== item.label
        ? <><span className="nav-label-full">{item.label}</span><span className="nav-label-short">{item.mobileLabel}</span></> : item.label}</a>)}
      <details className="public-overflow" ref={overflow}><summary aria-label="More navigation">More</summary><div>{OVERFLOW_ITEMS.map((item) => <a key={item.id} href={item.href} aria-current={active === item.id ? 'page' : undefined}>{item.label}</a>)}</div></details>
    </nav>
    <a className="world-nav-cta" href={CTA.href} aria-current={active === CTA.id ? 'page' : undefined}><CTA.icon size={16} aria-hidden="true" />{CTA.ctaLabel} <ArrowUpRight size={15} aria-hidden="true" /></a>
  </header>;
}
export function PublicFooter() {
  return <footer className="bh-footer world-footer"><div><a href="/" className="world-footer-brand">BrainSNN</a><span>{NORTH_STAR.line}</span><span>{BEFORE_GRACE}<a href={GRACE.url} target="_blank" rel="noopener">{GRACE.name}</a>{AFTER_GRACE}</span><a className="inception-badge" href={INCEPTION.url} target="_blank" rel="noopener" title={INCEPTION.sentence}>{INCEPTION.label}</a></div><nav aria-label="Footer navigation"><a href="/world/">Workspace</a><a href="/world/?area=renovation">Renovation</a><a href="/world/?area=robotics">Robotics</a><a href="/world/?open=walk">Walk</a><a href="/world/game.html">Play</a><a href="/world/play/index.html?demo=projects">Robot projects</a><a href="/companies/">For companies</a><a href="/connect/">Ask a building</a><a href="/world/?open=developer-platform">Developers</a><a href="/world/?open=read-the-processing-api-guide">API guide</a><a href="/world/?open=security-and-trust">Security and trust</a><a href="/world/?area=labs">Research</a></nav></footer>;
}
