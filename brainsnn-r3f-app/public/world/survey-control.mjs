// Rotate and translate a local horizontal plan onto a user-specified metric site grid.
// A fixed scale preserves measured distances. Both endpoint residuals are recorded.
export function placeSurveyPlan({placement, worldFile, controls, gridName, toleranceM}) {
  if (placement?.axis !== 'y' || placement.uAxis !== '+X' || placement.vAxis !== '-Z' ||
      placement.units !== 'm') throw Error('Build a horizontal Y section to place a plan on a site grid.');
  if (typeof gridName !== 'string' || !gridName.trim() || gridName.trim().length > 100)
    throw Error('Enter the name of the metre-based site grid used for both controls.');
  if (!Number.isFinite(toleranceM) || toleranceM <= 0 || toleranceM > 1)
    throw Error('Choose a positive control tolerance of at most 1 metre.');
  if (!Array.isArray(controls) || controls.length !== 2 || controls[0]?.row === controls[1]?.row)
    throw Error('Enter two different control rows from the current point cloud.');
  const positions = controls.map(control => {
    if (!control || !Number.isSafeInteger(control.row) || control.row < 0 ||
        !Array.isArray(control.xyz) || control.xyz.length !== 3 || !control.xyz.every(Number.isFinite) ||
        !Number.isFinite(control.easting) || !Number.isFinite(control.northing))
      throw Error('Each control needs a retained row and finite easting and northing in metres.');
    return [control.xyz[0], -control.xyz[2], control.easting, control.northing];
  });
  const [a,b] = positions;
  const [u,v,e,n] = b.map((value,i) => value-a[i]);
  const localSpan = Math.hypot(u,v), siteSpan = Math.hypot(e,n);
  if (Math.min(localSpan,siteSpan) < Math.max(.01,toleranceM*2))
    throw Error('Choose horizontal controls farther apart than twice the control tolerance and at least 1 cm apart.');
  const cos = (u*e+v*n)/(localSpan*siteSpan), sin = (u*n-v*e)/(localSpan*siteSpan);
  const mid = a.map((value,i) => (value+b[i])/2);
  const tx = mid[2]-cos*mid[0]+sin*mid[1], ty = mid[3]-sin*mid[0]-cos*mid[1];
  const residualsM = positions.map(([x,y,easting,northing]) => Math.hypot(cos*x-sin*y+tx-easting,sin*x+cos*y+ty-northing));
  if (!residualsM.every(residual => Number.isFinite(residual) && residual <= toleranceM+1e-9))
    throw Error(`Control fit exceeds tolerance. Largest residual ${Math.max(...residualsM).toFixed(3)} m. Check both rows, grid and units.`);
  const tokens = typeof worldFile === 'string' ? worldFile.trim().split(/\s+/) : [];
  const coefficients = tokens.map(Number);
  if (tokens.length !== 6 || !coefficients.every(Number.isFinite)) throw Error('Section pixel placement is incomplete.');
  const [A,D,B,E,C,F] = coefficients;
  const placed = [cos*A-sin*D,sin*A+cos*D,cos*B-sin*E,sin*B+cos*E,cos*C-sin*F+tx,sin*C+cos*F+ty];
  return {worldFile:placed.join('\n')+'\n', record:{schema:'brainsnn.site-grid-plan.v1',gridName:gridName.trim(),
    gridUnits:'m',method:'two-control-rigid-horizontal',source:placement.source,section:placement,
    controls:controls.map(({row,xyz,easting,northing})=>({retainedRow:row,xyz:xyz.slice(),easting,northing})),
    toleranceM,residualsM,localSpanM:localSpan,siteSpanM:siteSpan,
    localToSite:[[cos,-sin,tx],[sin,cos,ty]],pixelToSite:placed,metricVerified:false}};
}
