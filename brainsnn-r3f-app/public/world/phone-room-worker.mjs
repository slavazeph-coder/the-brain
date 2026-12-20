import { solvePhoneRoom } from './phone-room.mjs';
import { exportPhoneRoomScene } from './phone-room-studio.mjs';
import { trackPhonePoints, detectPhoneTile } from './phone-room-tracks.mjs';
self.onmessage=({data})=>{
  try{
    let result;
    if(data.action==='track')result=trackPhonePoints(data.from,data.to,data.points);
    else if(data.action==='detect')result=detectPhoneTile(data.image);
    else if(data.action==='solve'){
      const report=solvePhoneRoom(data.input);
      result={report,studio:exportPhoneRoomScene(report)};
    }else throw Error('Unknown room task.');
    self.postMessage({result});
  }catch(error){self.postMessage({error:error.message});}
};
