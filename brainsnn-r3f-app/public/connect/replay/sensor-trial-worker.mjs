import { runHotelSensorTrials } from './sensor-trial.mjs';

self.onmessage = ({data:{config,dropCrate}}) => {
  try {
    const report = runHotelSensorTrials(config,{dropCrate,progress:completed=>self.postMessage({completed})});
    self.postMessage({report});
  } catch (error) {
    self.postMessage({error:error.message});
  }
};
