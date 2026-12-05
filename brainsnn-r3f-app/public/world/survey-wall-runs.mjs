import {pixelCoordinate} from './survey-grid.mjs';

/** Conservative local plan linework. No geometry crosses a missing section-sample cell. */
export const WALL_RUN_CRITERIA = Object.freeze({maxCellM:.4, minSpanM:.6, minHeightRangeM:.6,
  minHeightSpacingM:.2, minCells:4, maxLateralErrorM:.075});

export function sectionWallRuns(survey, section) {
  if(section.axis!=='y' || section.resolutionM>WALL_RUN_CRITERIA.maxCellM) return [];
  const r=section.resolutionM, [left,bottom]=section.originUV, width=section.width, columns=new Map();
  const key=(u,v)=>Math.floor(pixelCoordinate(v,bottom,r))*width+Math.floor(pixelCoordinate(u,left,r));
  for(const i of section.pointIndices){
    const [x,,z]=survey.points[i],id=key(x,-z);
    if(!columns.has(id)) columns.set(id,{id,col:id%width,row:Math.floor(id/width),u:0,v:0,n:0,sectionRow:i,minY:Infinity,maxY:-Infinity});
    const cell=columns.get(id);cell.u+=x;cell.v-=z;cell.n++;
  }
  for(const c of columns.values()){c.u/=c.n;c.v/=c.n;}
  // Search a narrow column around the observed section returns for vertical support.
  const radius=Math.min(.1,.65*r);
  function supportingColumn([x,,z]){
    const c=columns.get(key(x,-z));
    return c && Math.hypot(x-c.u,-z-c.v)<=radius ? c : null;
  }
  for(let i=0;i<survey.points.length;i++){
    const point=survey.points[i], c=supportingColumn(point);
    if(!c) continue;
    if(point[1]<c.minY){c.minY=point[1];c.lowRow=i;}
    if(point[1]>c.maxY){c.maxY=point[1];c.highRow=i;}
  }
  for(let i=0;i<survey.points.length;i++){
    const point=survey.points[i], c=supportingColumn(point);
    if(c && c.middleRow===undefined && point[1]-c.minY>=WALL_RUN_CRITERIA.minHeightSpacingM && c.maxY-point[1]>=WALL_RUN_CRITERIA.minHeightSpacingM) c.middleRow=i;
  }
  const eligible=[...columns.values()].filter(c=>c.middleRow!==undefined && c.maxY-c.minY>=WALL_RUN_CRITERIA.minHeightRangeM && c.minY<=section.offsetM && c.maxY>=section.offsetM);
  if(eligible.length<WALL_RUN_CRITERIA.minCells) return [];

  // Binned directions find candidate chains. Fit the final direction to observations,
  // including oblique surfaces, rather than snapping the exported geometry to the grid.
  const candidates=[];
  function retain(run) {
    if(run.length<WALL_RUN_CRITERIA.minCells || Math.hypot(run.at(-1).u-run[0].u,run.at(-1).v-run[0].v)<WALL_RUN_CRITERIA.minSpanM) return;
    const centre=[0,0];
    for(const c of run){centre[0]+=c.u-run[0].u;centre[1]+=c.v-run[0].v;}
    centre[0]=run[0].u+centre[0]/run.length;centre[1]=run[0].v+centre[1]/run.length;
    let uu=0,uv=0,vv=0;
    for(const c of run){const u=c.u-centre[0],v=c.v-centre[1];uu+=u*u;uv+=u*v;vv+=v*v;}
    const theta=Math.atan2(2*uv,uu-vv)/2, du=Math.cos(theta),dv=Math.sin(theta);
    let min=Infinity,max=-Infinity,residual=0;
    for(const c of run){
      const u=c.u-centre[0],v=c.v-centre[1],t=u*du+v*dv;
      min=Math.min(min,t);max=Math.max(max,t);residual=Math.max(residual,Math.abs(-u*dv+v*du));
    }
    if(residual>Math.min(WALL_RUN_CRITERIA.maxLateralErrorM,.35*r) || max-min<WALL_RUN_CRITERIA.minSpanM) return;
    const at=t=>[centre[0]+t*du,centre[1]+t*dv];
    candidates.push({run,startUV:at(min),endUV:at(max),lengthM:max-min,maxResidualM:residual});
  }
  for(let angle=0;angle<180;angle+=15) {
    const du=Math.cos(angle*Math.PI/180), dv=Math.sin(angle*Math.PI/180);
    for(const shift of [0,.5]){
      const stripes=new Map();
      for(const c of eligible){
        const band=Math.floor((-(c.u-left)*dv+(c.v-bottom)*du)/r+shift);
        if(!stripes.has(band)) stripes.set(band,[]);
        stripes.get(band).push(c);
      }
      for(const cells of stripes.values()){
        if(cells.length<WALL_RUN_CRITERIA.minCells) continue;
        cells.sort((a,b)=>(a.u-b.u)*du+(a.v-b.v)*dv || a.id-b.id);
        let run=[];
        for(const cell of cells){
          const last=run.at(-1);
          if(last && (Math.abs(last.col-cell.col)>1 || Math.abs(last.row-cell.row)>1 || Math.hypot(last.u-cell.u,last.v-cell.v)>1.6*r)){retain(run);run=[];}
          run.push(cell);
        }
        retain(run);
      }
    }
  }
  candidates.sort((a,b)=>b.lengthM-a.lengthM || a.maxResidualM-b.maxResidualM);
  const used=new Set(), result=[];
  for(const {run,...line} of candidates){
    if(run.slice(1,-1).some(c=>used.has(c.id))) continue;
    for(const c of run) used.add(c.id);
    const pointIndices=[...new Set(run.flatMap(c=>[c.sectionRow,c.lowRow,c.middleRow,c.highRow]))];
    result.push({...line,supportCells:run.length,pointIndices,sourceIndices:pointIndices.map(i=>survey.sourceIndices[i])});
  }
  return result;
}
