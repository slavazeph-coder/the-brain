// Separate from the fictional hotel trial. Frozen results from the public
// synthetic warehouse contact archive; reproducible with the local benchmark
// command in docs/grace-multicam-validation.md. No input data redistributed.
export const warehouseValidation=Object.freeze({
  source:'Erik Kokalj, Warehouse Digital Twin · Shift 03, v3.0.0',
  release:'https://github.com/Erol444/warehouse-digital-twin/releases/tag/v3.0.0',
  dataset:'https://huggingface.co/datasets/erik-kokalj/warehouse-fisheye-360',
  periodSeconds:120,hz:3,cameras:['F19','F35'],
  overallIdf1:0.697878392793647,idSwitches:28,positionRmseM:0.2581839098632161,
  forkliftIdf1:0.5997322623828648,otherPairIdf1:0.6089639493341994,otherPair:['F31','F15'],
  truthSamples:4161,matchedSamples:3788,cameraHandoffs:72,
  minimumIdf1:.8,maximumIdSwitches:0,status:'hold',
  archiveSha256:'e23978a4a3808e8f70da0498f90ea0a404928dcd551c3916725cd2dbb9bd2550',
  referenceSha256:'51d34be1af7be210a80b53210779d5a4e7f6702e038892b7c1179fb24fb248a8',
});
