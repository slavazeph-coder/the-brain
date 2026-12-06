import {sectionMeasurement} from './survey-geometry.mjs';
import {pixelCoordinate, projectSurveyPoint} from './survey-grid.mjs';

/** Pixel centres use the six world-file coefficients A,D,B,E,C,F. CAD insertion uses the lower left *edge*. */
export function surveySectionRaster(section) {
  const {width,height,resolutionM:r,originUV:[left,bottom],counts,colors}=section;
  const rgba=new Uint8ClampedArray(width*height*4);
  for(let cell=0;cell<counts.length;cell++) if(counts[cell]){
    rgba[cell*4]=colors[cell*3]; rgba[cell*4+1]=colors[cell*3+1]; rgba[cell*4+2]=colors[cell*3+2];
    rgba[cell*4+3]=255;
  }
  const worldFile=[r,0,0,-r,left+r/2,bottom+(height-.5)*r].join('\n')+'\n';
  return {rgba,width,height,worldFile,placement:{insertionUV:[left,bottom],widthM:width*r,heightM:height*r,
    rotationDeg:0,units:'m',axis:section.axis,offsetM:section.offsetM,uAxis:section.uAxis,vAxis:section.vAxis,
    coordinateSystem:'local-section',source:section.source}};
}

function addCoverage(section,line) {
  const {width,height,counts,resolutionM:r,originUV:[left,bottom]}=section;
  const filled=(x,y)=>x>=0 && y>=0 && x<width && y<height && counts[(height-1-y)*width+x]>0;
  // Draw only exposed cell edges, merging continuous horizontal and vertical runs.
  for(let y=0;y<=height;y++){
    let start=-1;
    for(let x=0;x<=width;x++){
      const edge=x<width && filled(x,y)!==filled(x,y-1);
      if(edge && start<0) start=x;
      if(!edge && start>=0){line('SECTION_COVERAGE',[left+start*r,bottom+y*r,0],[left+x*r,bottom+y*r,0]);start=-1;}
    }
  }
  for(let x=0;x<=width;x++){
    let start=-1;
    for(let y=0;y<=height;y++){
      const edge=y<height && filled(x,y)!==filled(x-1,y);
      if(edge && start<0) start=y;
      if(!edge && start>=0){line('SECTION_COVERAGE',[left+x*r,bottom+start*r,0],[left+x*r,bottom+y*r,0]);start=-1;}
    }
  }
}

function addSurfaceLinks(section,line) {
  // Use the actual observation closest to each pixel centre. Link only adjacent samples
  // within 1.5 pixel widths in true 3D, so a depth jump or missing cell breaks the line.
  const {sampleUVW:s,resolutionM:r,originUV:[left,bottom],width,height}=section;
  const reps=new Map();
  for(let i=0;i<s.length;i+=3){
    const x=pixelCoordinate(s[i],left,r),y=pixelCoordinate(s[i+1],bottom,r);
    const col=Math.floor(x), row=Math.floor(y), index=row*width+col;
    const dist=(x-col-.5)**2+(y-row-.5)**2,old=reps.get(index);
    if(!old || dist<old.dist) reps.set(index,{at:i,dist,col,row});
  }
  for(const [index,{at,col,row}] of reps){
    const next=[];
    if(col+1<width) next.push(index+1);
    if(row+1<height) next.push(index+width);
    for(const id of next){
      const other=reps.get(id);
      if(!other) continue;
      const j=other.at;
      if(Math.hypot(s[at]-s[j],s[at+1]-s[j+1],s[at+2]-s[j+2])<=1.5*r){
        line('SURFACE_LINKS',s.subarray(at,at+3),s.subarray(j,j+3));
      }
    }
  }
}

function addMeasurements(section,measurements,line) {
  const normal={x:0,y:1,z:2}[section.axis];
  if(!Array.isArray(measurements) || measurements.length>256) throw Error('Export at most 256 measurements.');
  for(const submitted of measurements){
    const m = sectionMeasurement(section, submitted);
    const vertices=m.points.map(point=>[...projectSurveyPoint(point,section.axis),point[normal]-section.offsetM]);
    const layer=m.kind==='area' ? 'PICKED_AREA' : 'PICKED_LENGTH';
    const count=m.kind==='area' ? vertices.length : 1;
    for(let i=0;i<count;i++) line(layer,vertices[i],vertices[(i+1)%vertices.length]);
  }
}

/** Self-contained drawing in a local CAD frame (U,V,normal offset from the section). */
export function surveySectionDXF(section,measurements=[]) {
  const layers=[['0',7],['SECTION_COVERAGE',9],['SURFACE_LINKS',4],['WALL_CANDIDATES',6],['PICKED_LENGTH',2],['PICKED_AREA',3]];
  const entries=[];
  let handle=0x30;
  const next=()=>(handle++).toString(16).toUpperCase();
  const line=(layer,a,b)=>{
    if(entries.length>=180000) throw Error('Too many CAD segments. Increase the pixel size or narrow the section.');
    entries.push([0,'LINE',5,next(),330,'11',100,'AcDbEntity',8,layer,100,'AcDbLine',10,a[0],20,a[1],30,a[2],11,b[0],21,b[1],31,b[2]].join('\n'));
  };
  addCoverage(section,line); addSurfaceLinks(section,line);
  for(const wall of section.wallCandidates) line('WALL_CANDIDATES',[...wall.startUV,0],[...wall.endUV,0]);
  addMeasurements(section,measurements,line);
  const groups=[];
  function tags(...values){groups.push(values.join('\n'));}
  tags(0,'SECTION',2,'HEADER',9,'$ACADVER',1,'AC1015',9,'$INSUNITS',70,6,9,'$MEASUREMENT',70,1,9,'$HANDSEED',5,(handle+16).toString(16).toUpperCase(),0,'ENDSEC');
  tags(0,'SECTION',2,'TABLES',0,'TABLE',2,'LTYPE',5,'1',330,'0',100,'AcDbSymbolTable',70,1);
  tags(0,'LTYPE',5,'2',330,'1',100,'AcDbSymbolTableRecord',100,'AcDbLinetypeTableRecord',2,'CONTINUOUS',70,0,3,'Solid line',72,65,73,0,40,0,0,'ENDTAB');
  tags(0,'TABLE',2,'LAYER',5,'3',330,'0',100,'AcDbSymbolTable',70,layers.length);
  for(const [i,[name,color]] of layers.entries()) tags(0,'LAYER',5,(i+4).toString(16),330,'3',100,'AcDbSymbolTableRecord',100,'AcDbLayerTableRecord',2,name,70,0,62,color,6,'CONTINUOUS');
  tags(0,'ENDTAB',0,'TABLE',2,'BLOCK_RECORD',5,'10',330,'0',100,'AcDbSymbolTable',70,2);
  const spaces=[['*Model_Space','11','13','14'],['*Paper_Space','12','15','16']];
  for(const [name,record] of spaces) tags(0,'BLOCK_RECORD',5,record,330,'10',100,'AcDbSymbolTableRecord',100,'AcDbBlockTableRecord',2,name);
  tags(0,'ENDTAB',0,'ENDSEC',0,'SECTION',2,'BLOCKS');
  for(const [name,record,begin,end] of spaces){
    tags(0,'BLOCK',5,begin,330,record,100,'AcDbEntity',8,'0',100,'AcDbBlockBegin',2,name,70,0,10,0,20,0,30,0,3,name,1,'');
    tags(0,'ENDBLK',5,end,330,record,100,'AcDbEntity',8,'0',100,'AcDbBlockEnd');
  }
  tags(0,'ENDSEC',0,'SECTION',2,'ENTITIES',999,'BrainSNN local metric section '+section.axis+' at '+section.offsetM+' m; source '+section.source.sourceSha256);
  return [...groups,...entries,'0\nENDSEC\n0\nEOF\n'].join('\n');
}
