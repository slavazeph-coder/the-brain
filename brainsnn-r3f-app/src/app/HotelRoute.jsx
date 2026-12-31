import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Map as MapIcon, Pause, Play, RotateCcw } from 'lucide-react';

// Same planner and playback clock as the full hotel and robot tools. Keep their
// public module graph out of the landing bundle. The example never reads a
// visitor's own project or consumes a pending Site Rehearsal handoff.
const planner = '/connect/replay/grace.mjs';
const motion = '/world/game-motion.mjs';
export async function loadHotel() {
  const [{ runGrace }, { createRoutePlayback }] = await Promise.all([
    import(/* @vite-ignore */ planner), import(/* @vite-ignore */ motion),
  ]);
  const { site, baseline, current, strategy, blocked } = runGrace();
  if (blocked || strategy !== 'detour' || [baseline, current].some(p => p.status !== 'planned')) {
    throw new Error('The sample route needs review.');
  }
  const route = plan => ({ ...plan, clock: createRoutePlayback(plan.route) });
  return { site, direct: route(baseline), detour: route(current) };
}

// Orthographic cutaway of the exact hotel footprints. Exaggerate the markers,
// cut walls low and draw the route last so the hall stays legible on phones.
// SVG keeps the same model available on devices without WebGL.
const labels = { laundry: 'Laundry', dining: 'Pantry', staff: 'Staff room',
  office: 'Office', stock: 'Stock', east: 'Lifts' };

function camera(world, overhead) {
  const { width, depth } = world;
  const turn = overhead ? 0 : -.14;
  const cos = Math.cos(turn), sin = Math.sin(turn);
  const tilt = overhead ? 1 : .57;
  const rise = Math.sqrt(1 - tilt * tilt);
  function project(x, z, y = 0) {
    const u = x - width / 2, v = z - depth / 2;
    return [cos * u - sin * v, tilt * (sin * u + cos * v) - rise * y];
  }
  const w = width * cos + depth * Math.abs(sin) + 1.9;
  const h = tilt * (depth * cos + width * Math.abs(sin)) + 2.15;
  const viewBox = [-w/2, -h/2 - rise * .23, w, h].join(' ');
  return { project, viewBox, tilt };
}

function Block({ box, project, height = .82, kind = 'room' }) {
  const { x, z, w, d } = box;
  const top = Math.min(box.h ?? height, height);
  const a = project(x, z, top), b = project(x + w, z, top);
  const c = project(x + w, z + d, top), e = project(x, z + d, top);
  const front = project(x + w, z + d);
  const [cx, cy] = project(x + w/2, z + d/2, top);
  return <g className={'fd-block fd-' + kind}>
    <polygon points={[b, c, front, project(x + w, z)].join(' ')} fill="var(--side)" />
    <polygon points={[e, c, front, project(x, z + d)].join(' ')} fill="var(--front)" />
    <polygon points={[a, b, c, e].join(' ')} fill="var(--top)" />
    {labels[box.id] && <text x={cx} y={cy + .15}>{labels[box.id]}</text>}
  </g>;
}

function MapFloor({ site, active, detour, project, viewBox, tilt }) {
  const { world, goal, additions } = site;
  const floor = { x: 0, z: 0, w: world.width, d: world.depth };
  const path = ({route}) => route.map(({x,z}) => project(x,z).join(',')).join(' ');
  const cart = additions[0];
  const [x, y] = project(cart.x + cart.w/2, cart.z + cart.d/2, .35);
  const pin = ({x,z}, label) => {
    const [u,v] = project(x,z);
    return <g transform={`translate(${u} ${v})`}>
      <ellipse rx=".43" ry={.43 * tilt} fill="white" stroke="#0767df" strokeWidth=".13" />
      <text y="1.05" className="fd-pin">{label}</text>
    </g>;
  };
  return <svg viewBox={viewBox} className="fd-floor" aria-hidden="true">
    <defs>
      <linearGradient id="fd-roof" x2=".4" y2="1">
        <stop stopColor="#fff" /><stop offset="1" stopColor="#e9f2ff" />
      </linearGradient>
      <pattern id="fd-hatch" width=".28" height=".28" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
        <rect width=".28" height=".28" fill="#e2ecf9" /><path d="M0 0V.28" stroke="#97aeca" strokeWidth=".08" />
      </pattern>
    </defs>
    <g transform={`translate(0 ${(1 - tilt) * .47})`}>
      <Block box={floor} project={project} height={.24} kind="base" />
    </g>
    {world.objects.map(box => <Block key={box.id} box={box} project={project}
      kind={box.kind === 'unknown' ? 'unknown' : labels[box.id] ? 'room' : 'fixture'} />)}
    {detour && <>
      <polyline points={path(active.direct)} fill="none" stroke="#c5621a" strokeDasharray=".2 .22" strokeWidth=".09" />
      <Block box={cart} project={project} height={.35} kind="cart" />
      <text x={x} y={y+.15} className="fd-pin">Cart</text>
    </>}
    <polyline points={path(detour ? active.detour : active.direct)} fill="none" stroke="white" strokeWidth=".34" strokeLinejoin="round" />
    <polyline points={path(detour ? active.detour : active.direct)} fill="none" stroke="#0767df" strokeWidth=".16" strokeLinejoin="round" />
    {pin(world.start, 'Pickup')}
    {pin(goal, 'Drop-off')}
  </svg>;
}

function Robot({ plan, camera, replay, playing, finish }) {
  const robot = useRef(null);
  const elapsed = useRef(0);
  const { project, viewBox } = camera;
  useEffect(() => {
    elapsed.current = 0;
  }, [plan, replay]);
  useEffect(() => {
    let id, previous;
    const draw = t => {
      if (previous !== undefined) elapsed.current += Math.min(80, t - previous);
      previous = t;
      const fraction = Math.min(1, elapsed.current / (plan.distance * 160));
      const {x,z} = plan.clock.sample(fraction);
      const [u,v] = project(x,z);
      robot.current.setAttribute('transform', `translate(${u} ${v})`);
      if (!playing) return;
      if (fraction < 1) id = requestAnimationFrame(draw);
      else finish('done');
    };
    draw(performance.now());
    return () => cancelAnimationFrame(id);
  }, [plan, project, replay, playing, finish]);
  return <svg aria-hidden="true" viewBox={viewBox} className="fd-robot">
    <g ref={robot}>
      <ellipse cy=".08" rx=".63" ry=".37" fill="#0054ae" opacity=".17" />
      <rect x="-.44" y="-.82" width=".88" height="1" rx=".31" fill="white" stroke="#0051b1" strokeWidth=".07" />
      <rect x="-.4" y="-.62" width=".8" height=".36" rx=".18" fill="#002d65" />
      <circle cx="-.14" cy="-.44" r=".065" fill="#78faff" /><circle cx=".14" cy="-.44" r=".065" fill="#78faff" />
      <path stroke="#146bea" strokeWidth=".08" d="M-.32 0H.32" />
    </g>
  </svg>;
}

export function HotelRoute({ hotel, detour, back }) {
  const [overhead, setOverhead] = useState(false);
  const [state, setState] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches ? 'paused' : 'playing');
  const [replay, setReplay] = useState(0);
  const view = useMemo(() => camera(hotel.site.world, overhead), [hotel, overhead]);
  const playing = state === 'playing';
  const Icon = playing ? Pause : state === 'done' ? RotateCcw : Play;
  function playback() {
    if (state === 'done') setReplay(count => count + 1);
    setState(playing ? 'paused' : 'playing');
  }
  return <div className="fd-sim">
    <div className="fd-map" role="img" aria-label={detour
      ? 'The cart blocks the hall. The blue route goes around the office from pickup to drop-off.'
      : 'The cart is gone. The blue route runs straight from pickup to drop-off.'}>
      <MapFloor site={hotel.site} active={hotel} detour={detour} {...view} />
      <Robot plan={detour ? hotel.detour : hotel.direct} camera={view} replay={replay} playing={playing} finish={setState} />
    </div>
    <button className="fd-overlay fd-back" onClick={back}><RotateCcw size={15} /> Start over</button>
    <button className="fd-overlay fd-view" onClick={() => setOverhead(v => !v)}>
      {overhead ? <Box size={16} /> : <MapIcon size={16} />}{overhead ? '3D view' : 'Top view'}
    </button>
    <button className="fd-overlay fd-play" onClick={playback} aria-label={playing ? 'Pause route' : state === 'done' ? 'Replay route' : 'Play route'}>
      <Icon size={18} />
    </button>
  </div>;
}
