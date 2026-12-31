import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight, ArrowUpRight, Box, Camera, ChevronLeft, ChevronRight, Menu,
  Play, Plus, RotateCcw, X,
} from 'lucide-react';
import { track } from '../lib/analytics.js';
import { NORTH_STAR } from '../lib/northStar.js';
import { INCEPTION } from '../lib/inception.js';
import { HotelRoute, loadHotel } from './HotelRoute.jsx';
import physical from '../assets/hotel-physical.webp';
import digital from '../assets/hotel-digital.webp';
import '../styles/front-door.css';

function Brand() {
  return <a className="fd-brand" href="/" aria-label="BrainSNN home">
    <svg width="34" height="36" viewBox="0 0 34 36" fill="none" aria-hidden="true">
      <path d="M17 1 32 9.5 17 18 2 9.5Z" fill="#4d9dff" />
      <path d="M2 12.8 15.55 20.5V35L2 27.3Z" fill="#0762dd" />
      <path d="M32 12.8 18.45 20.5V35L32 27.3Z" fill="#173f9b" />
      <path d="M2 12.8 15.55 20.5V27.1L2 19.4Z" fill="#2582fa" />
      <path d="M32 12.8 18.45 20.5V27.1L32 19.4Z" fill="#0b5cda" />
    </svg>
    BrainSNN
  </a>;
}

const transfer = '/world/capture-handoff.mjs';

function Capture() {
  const dialog = useRef(null);
  const picker = useRef(null);
  const [files, setFiles] = useState([]);
  const [previews, setPreviews] = useState([]);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const sources = files.map(file => ({ url: URL.createObjectURL(file), video: file.type.startsWith('video/') || /\.(mp4|mov|webm)$/i.test(file.name) }));
    setPreviews(sources);
    return () => sources.forEach(source => URL.revokeObjectURL(source.url));
  }, [files]);

  async function choose(event) {
    const selected = Array.from(event.target.files);
    event.target.value = '';
    if (!selected.length) return;
    setBusy(true);
    setProblem('');
    setFiles([]);
    try {
      const { validateCaptureFiles, HANDOFF_MAX_BYTES } = await import(/* @vite-ignore */ transfer);
      if (selected.reduce((n, file) => n + file.size, 0) > HANDOFF_MAX_BYTES) throw Error('Choose up to 128 MB here.');
      setFiles(validateCaptureFiles(selected));
    } catch (error) {
      setProblem(error instanceof TypeError ? 'Couldn’t load the file tools.' : error.message);
    } finally { setBusy(false); }
  }
  async function openCapture() {
    setBusy(true);
    setProblem('');
    try {
      const { stageLocalCapture, clearLocalCapture } = await import(/* @vite-ignore */ transfer);
      const id = await stageLocalCapture(files);
      try { window.location.assign('/world/index.html#handoff=' + id); }
      catch (error) { await clearLocalCapture(id); throw error; }
    } catch {
      setProblem('This browser couldn’t move your files to the workspace.');
    } finally { setBusy(false); }
  }

  // A downloaded demo has no same-origin workspace to receive private files.
  if (location.protocol === 'file:') return <a className="fd-upload" href="/world/?open=add-photos-or-a-walkthrough"><Plus size={17} />Use my space</a>;
  return <>
    <button className="fd-upload" aria-haspopup="dialog" onClick={() => dialog.current.showModal()}><Plus size={17} />Use my space</button>
    <dialog className="fd-dialog fd-capture" ref={dialog} aria-labelledby="fd-capture-title"
      onClick={e => { if (!busy && e.target === dialog.current) dialog.current.close(); }}
      onCancel={e => { if (busy) e.preventDefault(); }}
      onClose={() => { setFiles([]); setProblem(''); }}>
      <div>
        <div className="fd-dialog-head">
          <h2 id="fd-capture-title">Use my space</h2>
          <button className="fd-menu" aria-label="Close" disabled={busy} onClick={() => dialog.current.close()}><X size={22} /></button>
        </div>
        {files.length ? <>
          <div className="fd-preview">{previews.map((source, i) => source.video
            ? <video key={source.url} playsInline controls src={source.url} aria-label="Your walkthrough" />
            : <img key={source.url} src={source.url} alt={'Photo ' + (i+1)} />)}</div>
          <p>Check your footage, then open the workspace to mark a known distance and set the scale.</p>
        </> : <p>Film a slow walk through the room. Keep the floor and corners in view. Choose one short video or up to eight photos.</p>}
        <input hidden multiple type="file" ref={picker} aria-label="Select photos or video" onChange={choose}
          accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm,.mov" />
        {problem && <p role="alert">{problem} <a href="/world/?open=add-photos-or-a-walkthrough">Open the workspace directly</a>.</p>}
        {files.length > 0 && <button className="fd-action" disabled={busy} onClick={openCapture}>Open in workspace <ArrowRight size={18} /></button>}
        <button className={files.length ? 'fd-change' : 'fd-action'} disabled={busy} onClick={() => picker.current.click()}>
          {busy ? 'Preparing…' : files.length ? 'Choose again' : 'Choose photos or video'}
        </button>
        <p className="fd-local">Your files stay on this device until you choose to upload them.</p>
      </div>
    </dialog>
  </>;
}

function Header() {
  const menu = useRef(null);
  return <header className="fd-header">
    <Brand />
    <div className="fd-tools">
      <a className="fd-workspace" href="/world/" onClick={() => track('front_door_opened', {door:'world'})}>Workspace <ArrowUpRight size={15} /></a>
      <Capture />
      <button className="fd-menu" aria-label="Open menu" aria-haspopup="dialog" onClick={() => menu.current.showModal()}><Menu size={22} /></button>
    </div>
    <dialog ref={menu} className="fd-dialog" aria-label="BrainSNN menu"
      onClick={event => { if (event.target === menu.current) menu.current.close(); }}>
      <div>
        <div className="fd-dialog-head"><Brand /><button className="fd-menu" aria-label="Close menu" onClick={() => menu.current.close()}><X size={22} /></button></div>
        <nav aria-label="Main navigation">
          <div>
            <h2>Workspace</h2>
            <a href="/world/">Open workspace</a>
            <a href="/world/?open=add-photos-or-a-walkthrough">Add photos or video</a>
            <a href="/world/?open=walk">Walk with your phone</a>
            <a href="/world/?area=renovation">Renovation</a>
            <a href="/world/?area=robotics">Robotics</a>
            <a href="/world/?tour=1">Guided tour</a>
            <a href="/world/?open=photo-video-studio">Photo and video studio</a>
          </div>
          <div>
            <h2>More demos</h2>
            <a href="/connect/replay/" onClick={() => track('front_door_opened', {door:'replay'})}>Try the hotel with Grace</a>
            <a href="/connect/replay/#room-101">Humanoid housekeeping</a>
            <a href="/pallet-study.html">Forklift fleets</a>
            <a href="/connect/restoration/">Water damage</a>
            <a href="/connect/">XIO Connect</a>
            <a href="/world/game.html">Robot game</a>
            <a href="/world/game.html?practice=make-room">Drop a box in the planner</a>
          </div>
          <div>
            <h2>Resources</h2>
            <a href="/companies/">For companies</a>
            <a href="/companies/#pilot">Site pilot</a>
            <a href="/world/?open=developer-platform">Developer platform</a>
            <a href="/world/api.html#waitlist">Join the API beta</a>
            <a href="/world/?open=security-and-trust">Security and trust</a>
            <a href="/world/?area=labs">Research</a>
            <a href="/world/?open=held-out-evidence">Inspect evidence</a>
          </div>
        </nav>
        <div className="fd-about"><span>{NORTH_STAR.line}</span><a href={INCEPTION.url} title={INCEPTION.sentence} target="_blank" rel="noopener">{INCEPTION.label} <ArrowUpRight size={14} /></a></div>
      </div>
    </dialog>
  </header>;
}

// Both views are illustrations of the sample. Only the planner supplies
// distances. No photo analysis or access to a camera is needed to run it.
function Hallway() {
  const [split, setSplit] = useState(50);
  const [failed, setFailed] = useState(false);
  if (failed) return <div className="fd-unavailable">Hallway preview unavailable. You can still run the route.</div>;
  return <div className="fd-compare" style={{ '--split': split + '%' }}>
    <img src={digital} alt="Illustration of a hotel hallway as a blue wireframe." draggable="false" fetchPriority="high" onError={() => setFailed(true)} />
    <img className="fd-photo" src={physical} alt="The same hall with a linen cart in the way." draggable="false" fetchPriority="high" onError={() => setFailed(true)} />
    <span className="fd-label fd-left" hidden={split < 23}><Camera size={16} />Physical</span>
    <span className="fd-label fd-right" hidden={split > 77}><Box size={16} />Digital</span>
    <input type="range" min="0" max="100" value={split} aria-label="Compare physical and digital views"
      aria-valuetext={split + '% physical, ' + (100 - split) + '% digital'}
      onChange={event => setSplit(Number(event.target.value))} />
    <span className="fd-divider" aria-hidden="true"><span><ChevronLeft size={17} /><ChevronRight size={17} /></span></span>
  </div>;
}

function Result({ hotel, detour }) {
  const { direct, detour: alternate } = hotel;
  const saved = (alternate.distance - direct.distance).toFixed(1);
  return <div className="fd-readout">
    <h2>{detour ? 'Grace found a detour.' : 'The hall is clear.'}</h2>
    <p>{detour ? <>The cart blocks the hall. The robot goes <strong>{alternate.distance.toFixed(1)} m</strong> around the office.</>
      : <>The direct route is <strong>{direct.distance.toFixed(1)} m</strong>. That saves <strong>{saved} m</strong> per trip.</>}</p>
  </div>;
}

export function FrontDoor() {
  const [hotel, setHotel] = useState(null);
  const [stage, setStage] = useState('compare');
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const action = useRef(null);
  const compare = stage === 'compare';
  const detour = stage === 'detour';
  useEffect(() => {
    document.title = 'BrainSNN | Ask the building. Get an answer you can check.';
    const theme = document.querySelector('meta[name="theme-color"]');
    const previous = theme?.content;
    if (theme) theme.content = '#fff';
    track('front_door_viewed');
    return () => { if (theme) theme.content = previous; };
  }, []);

  async function advance() {
    if (loading) return;
    if (compare) {
      setFailed(false);
      if (!hotel) {
        setLoading(true);
        try { setHotel(await loadHotel()); }
        catch { setFailed(true); return; }
        finally { setLoading(false); }
      }
      track('front_door_opened', {door:'hotel-demo'});
    }
    setStage(detour ? 'direct' : 'detour');
  }
  function back() {
    setStage('compare');
    action.current.focus({preventScroll:true});
  }

  return <div className="front-door">
    <a className="fd-skip" href="#front-door-main">Skip to demo</a>
    <Header />
    <main id="front-door-main">
      <section className="fd-intro" aria-labelledby="fd-title">
        <h1 id="fd-title">From physical to <span>digital.</span></h1>
        <p>Turn a phone video into a 3D model. Test a robot’s route before it arrives.</p>
      </section>
      <section className="fd-demo" aria-label="Hotel demo">
        <div className="fd-stage">
          {compare ? <Hallway /> : <HotelRoute key={stage} hotel={hotel} detour={detour} back={back} />}
        </div>
        <div className="fd-bar">
          <div role="status" aria-atomic="true">
            {failed ? <div className="fd-readout"><h2>Couldn’t load the route.</h2><p>Check your connection and try again, or <a href="/connect/replay/">open the full demo</a>.</p></div>
              : compare ? <div className="fd-readout">
                <h2>Can the robot get past the cart?</h2>
                <p>Drag to compare the views, then test the route.</p>
              </div> : <Result hotel={hotel} detour={detour} />}
          </div>
          <button ref={action} className="fd-action" aria-disabled={loading} onClick={advance}>
            {loading ? 'Planning…' : failed ? <><RotateCcw size={17} />Try again</>
              : compare ? <><Play size={16} fill="currentColor" />Run demo</>
              : <>{detour ? 'Move the cart' : 'Put the cart back'}<ArrowRight size={18} /></>}
          </button>
        </div>
      </section>
      <div className="fd-note">
        <span>{compare ? 'Illustrated hotel example' : 'Hotel simulation with Grace by XIO'}</span>
        {!compare && <a href="/connect/replay/">Explore the full simulation <ArrowUpRight size={14} /></a>}
      </div>
    </main>
  </div>;
}
