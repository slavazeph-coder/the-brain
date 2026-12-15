import {analyzeDock, registeredReplay} from './dock-analysis.mjs';
import {sha256} from './operational-twin.mjs';

self.onmessage = async ({data:{input, reviewed}}) => {
  try {
    if (reviewed === true) self.postMessage({registered:await registeredReplay(input, reviewed)});
    else {
      const report = analyzeDock(input);
      report.observationsSha256 = await sha256(JSON.stringify(input));
      self.postMessage({report});
    }
  } catch (error) { self.postMessage({error:error.message}); }
};
