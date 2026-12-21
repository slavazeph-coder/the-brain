/** Deterministic authored shift logs. No observed site, robot or physical control. */
export function fleetExample(floor = 'L1') {
  if (!['L1', 'L2'].includes(floor)) throw Error('Choose L1 or L2 for the warehouse example.');
  const samples = [];
  const layouts = ['before', 'after'].map(id => ({
    id,
    zones: [
      {id:'Inbound', x:0, z:0, w:4, d:14},
      {id:'Aisle-A', x:4, z:0, w:16, d:4},
      {id:'Aisle-B', x:4, z:5, w:16, d:4},
      {id:'Aisle-C', x:4, z:10, w:16, d:4},
      {id:'Dispatch', polygon:[[20,0],[24,0],[24,14],[20,14]]}
    ],
    chargers: [{id:'West',x:1,z:7},{id:'East',x:23,z:7},{id:'South',x:14,z:13.5}]
  }));
  // Two Mondays and a quieter Tuesday per layout. The comparison has the same
  // number of robots and trips. Only the paths and dwell times are different.
  for (const [week, layout] of ['before','after'].entries()) {
    for (const day of [0, 7, 8]) {
      const monday = day !== 8;
      const shift = Date.UTC(2026, 10, 2 + week * 14 + day, monday ? 14 : 15);
      for (let trip = 0; trip < (floor === 'L1' ? 9 : 6); trip++) {
        const robot = 'R' + String(trip + 1).padStart(2, '0');
        const congested = floor === 'L1' ? 1 : 2;
        const aisle = trip < 4 && monday ? congested : trip % 3;
        let x = 1.5, z = 1.5 + 5 * aisle + trip % 3 * .5;
        let tick = 3 * trip;
        function log(state) {
          samples.push({robot,layout,time:new Date(shift + tick++ * 1000).toISOString(),x,z,state});
        }
        function travel(axis, target) {
          while ((axis === 'x' ? x : z) !== target) {
            log('moving');
            if (axis === 'x') x += Math.sign(target - x) * Math.min(.5, Math.abs(target - x));
            else z += Math.sign(target - z) * Math.min(.5, Math.abs(target - z));
          }
        }
        function dwell(seconds, state) {
          for (let i = 0; i < seconds; i++) log(state);
        }
        dwell(3, 'working');
        travel('x', 6.5);
        const lane = z;
        if (layout === 'before') travel('z', 3.5 + 5 * aisle);
        travel('x', 10.5 + trip % 4);
        const delay = aisle === congested && monday ? 14 + 2 * trip : 2;
        dwell(layout === 'before' ? delay : Math.ceil(delay / 3), 'waiting');
        travel('x', 17.5);
        travel('z', lane);
        travel('x', 21.5);
        dwell(4, 'working');
        if (trip % 2 === 0) dwell(2,'needs-charge');
        log('idle');
      }
    }
  }
  return {schema:'brainsnn.fleet-history.v1',source:'authored',sourceId:'warehouse-demo-'+floor,
    units:'m',site:'North-Warehouse',floor,timeZone:'America/Toronto',cellM:1,maxGapS:5,layouts,samples};
}
