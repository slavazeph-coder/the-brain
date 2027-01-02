// SPDX-License-Identifier: MIT
// Copyright 2026 XIO AI Solutions
import fs from 'node:fs';
import path from 'node:path';
import { ingestLooseInputs } from './ingest.mjs';

export * from './index.mjs';

/**
 * Ingest a directory of loose restoration files (any subset of job.txt,
 * rooms.csv, readings.csv, equipment.csv) into a validated xio.packet.v0 packet.
 */
export function ingestDirectory(dirPath) {
  const readIfExists = (name) => {
    const full = path.join(dirPath, name);
    return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : undefined;
  };
  return ingestLooseInputs({
    jobTxt: readIfExists('job.txt'),
    roomsCsv: readIfExists('rooms.csv'),
    readingsCsv: readIfExists('readings.csv'),
    equipmentCsv: readIfExists('equipment.csv'),
  });
}
