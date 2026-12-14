import {decomposeScan} from '../../public/world/object-decompose.mjs';
import {runDynamics} from './object-dynamics.js';

// Each operation owns one short-lived worker. Closing an import, editing the
// source or switching rooms can terminate it without mutating the open scene.
self.onmessage = async ({data}) => {
  try {
    if (data.action === 'trial') {
      self.postMessage({value: runDynamics(data.scene, data.options)});
    } else if (data.action === 'scan') {
      let report;
      const scene = await decomposeScan(data.file, {...data.options, onReport: summary => { report = summary; }});
      self.postMessage({value: {scene, report}});
    } else throw Error('Unknown studio operation.');
  } catch (error) {
    self.postMessage({error: error.message});
  }
};
