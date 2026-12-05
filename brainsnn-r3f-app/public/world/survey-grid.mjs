const AXES = {x: {normal: 0, u: 2, signU: -1, v: 1, signV: 1, uAxis: '-Z', vAxis: '+Y'},
  y: {normal: 1, u: 0, signU: 1, v: 2, signV: -1, uAxis: '+X', vAxis: '-Z'},
  z: {normal: 2, u: 0, signU: 1, v: 1, signV: 1, uAxis: '+X', vAxis: '+Y'}};
const MAX_CELLS = 1_048_576, MAX_SIDE = 4096;

export function axesFor(axis) {
  if (!Object.hasOwn(AXES, axis)) throw Error('Choose an X, Y or Z section.');
  return AXES[axis];
}
export function projectSurveyPoint(point, axis) {
  const a = axesFor(axis);
  return [point[a.u]*a.signU, point[a.v]*a.signV];
}
export function gridFor(survey, axis, resolutionM) {
  if (!Number.isFinite(resolutionM) || resolutionM < .001 || resolutionM > 100) throw Error('Pixel size must be between 0.001 and 100 metres.');
  const a = axesFor(axis), first = projectSurveyPoint(survey.bounds.min,axis), last = projectSurveyPoint(survey.bounds.max,axis);
  const originUV = first.map((value,k) => Math.min(value,last[k]));
  const size = first.map((value,k) => Math.floor(pixelCoordinate(Math.max(value,last[k]),originUV[k],resolutionM))+1);
  const [width,height] = size;
  if (width>MAX_SIDE || height>MAX_SIDE || width*height>MAX_CELLS) throw Error('Grid exceeds the raster budget. Increase the pixel size or use a smaller cloud.');
  return {axis,uAxis:a.uAxis,vAxis:a.vAxis,width,height,resolutionM,originUV,source:survey.source};
}
export function cellFor(p, g) {
  const [u,v] = projectSurveyPoint(p,g.axis);
  const x = pixelCoordinate(u,g.originUV[0],g.resolutionM), y = pixelCoordinate(v,g.originUV[1],g.resolutionM);
  const column = Math.floor(x), fromBottom = Math.floor(y);
  return {u,v,cell:(g.height-1-fromBottom)*g.width+column, subX:x-column, subY:y-fromBottom};
}

// A point mathematically on a cell edge can fall just below its integer bin after subtracting large CAD offsets.
export function pixelCoordinate(value, origin, resolution) {
  const fraction = (value-origin)/resolution, nearest = Math.round(fraction);
  const roundingError = 4*Number.EPSILON*(Math.abs(value)+Math.abs(origin)+1)/resolution;
  return Math.abs(fraction-nearest) <= roundingError ? nearest : fraction;
}
