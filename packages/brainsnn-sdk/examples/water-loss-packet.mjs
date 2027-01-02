// SPDX-License-Identifier: MIT
// Copyright 2026 XIO AI Solutions
import {
  ingestLooseInputs,
  listDocumentationGaps,
  generateReport,
} from '../src/index.mjs';

const result = ingestLooseInputs({
  jobTxt: `
id: demo-kitchen-leak
title: Unit 4B kitchen supply-line leak (example)
placeId: demo-maple-court
units: 4B
demo: true
disclaimer: Fictional example packet for SDK demonstration.
reported: 2027-01-01 08:15 by tenant call
reported_status: observed
reported_by: Dispatch
reported_at: 2027-01-01
reported_evidence: call-log-401.txt
source: Split braided supply line under kitchen sink
source_status: observed
source_by: Tech A
source_at: 2027-01-01
source_evidence: photo-source-01.jpg
`,
  roomsCsv: `id,unit,name,size,size_status,size_method,size_evidence,materials,affected_summary
kitchen,4B,Kitchen,140 sq ft,observed,tape,photo-tape-01.jpg,drywall;vinyl plank,Lower 18 inches of north wall wet`,
  readingsCsv: `roomId,spot,at,value,dryStandard,material,meter,scale,by,evidence,status
kitchen,North baseboard,2027-01-01T09:00Z,28,12,drywall,Protimeter,%,Tech A,m-01.jpg,observed
kitchen,North baseboard,2027-01-04T15:00Z,19,12,drywall,Protimeter,%,Tech A,m-02.jpg,observed`,
  equipmentCsv: `type,count,roomId,placed,removed,status,evidence
Air mover,2,kitchen,2027-01-01T10:00Z,,observed,eq-01.jpg
Dehumidifier,1,kitchen,2027-01-01T10:00Z,,observed,eq-02.jpg`,
});

console.log('Valid packet:', result.validation.valid);
console.log('Intake issues:', result.issues.length);

const gaps = listDocumentationGaps(result.packet, { maxGapHours: 48 });
console.log('Open documentation items:', gaps.total);
console.log('Moisture-reading gaps (>48h):', gaps.moistureReadingGaps.length);
for (const gap of gaps.moistureReadingGaps) {
  console.log('  GAP:', gap.text);
}

const report = generateReport(result.packet);
console.log('\n--- MARKDOWN REPORT EXCERPT ---\n');
console.log(report.markdown);
