// A fixed-camera 12 s fixture. Orange load stays at the dock after the truck backs away.
// Pickup 0–2, loaded 2–4, wait 4–5, loaded 5–7, drop 7–9, return 9–12.
import {execFileSync} from 'node:child_process';

export function palletFixture(path, variant=0) {
  const shade=['d37916','d38014','dc8214','dc7f16'][variant];
  const travel = '46*clip(t-2,0,2) + 46*clip(t-5,0,2)';
  const codec = /\.webm$/i.test(path) ? ['-c:v','libvpx'] : ['-c:v','libx264','-profile:v','baseline','-movflags','+faststart'];
  execFileSync('ffmpeg', ['-y','-v','error',
    '-f','lavfi','-i','color=c=0xdce5e9:size=240x144:rate=10:duration=12',
    '-f','lavfi','-i','color=c=0x123453:size=28x18:r=10:d=12,drawbox=x=0:y=0:w=10:h=7:c=0x158d85:t=fill',
    '-f','lavfi','-i','color=c=0x'+shade+':size=20x12:r=10:d=12',
    '-filter_complex',"[0:v][1:v]overlay=x='16+"+travel+"-184/3*clip(t-9,0,3)':y=70[truck];"+
      "[truck][2:v]overlay=x='20+"+travel+"':y=58",
    '-threads','1','-g','10',...codec,path]);
  return path;
}
