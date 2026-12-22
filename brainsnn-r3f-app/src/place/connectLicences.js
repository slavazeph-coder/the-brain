/**
 * The licences on what XIO Connect gives away, in one place, so the pages, the
 * ontology's JSON file and the headers in the code say the same thing.
 *
 *   text   the record types, their rules and the Verified criteria text
 *   check  public/connect/verified-record.mjs, the code that applies the criteria
 *   repo   everything else in this repository, as README.md says, including the
 *          packet and place checks that verified-record.mjs builds on
 *
 * None of them covers the names. A changed copy must not call itself XIO or XIO
 * Verified, and only the registry says whether a record is verified.
 */
export const LICENCES = Object.freeze({
  text: Object.freeze({ short: 'CC BY 4.0', name: 'Creative Commons Attribution 4.0 International', spdx: 'CC-BY-4.0', url: 'https://creativecommons.org/licenses/by/4.0/' }),
  check: Object.freeze({ short: 'Apache 2.0', name: 'Apache License 2.0', spdx: 'Apache-2.0', url: 'https://www.apache.org/licenses/LICENSE-2.0' }),
  repo: Object.freeze({ short: 'MIT', name: 'MIT License', spdx: 'MIT', url: 'https://opensource.org/license/mit' }),
});

/** Who a copy credits. */
export const LICENCE_CREDIT = 'XIO AI Solutions (BrainSNN)';
