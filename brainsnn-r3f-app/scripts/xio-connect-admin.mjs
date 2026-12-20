#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { validatePlace } from '../src/place/placeRecord.js';
import { CONNECTOR_LIMITS, checkConnectorRecord, createPlaceConnectorStore } from '../src/server/placeConnectorStore.js';
import { connectorUrl } from '../src/server/placeLinks.js';

const help = `Manage real buildings and their private XIO Connect links.

  node scripts/xio-connect-admin.mjs check RECORD.json
  node scripts/xio-connect-admin.mjs save RECORD.json --by "NAME"
  node scripts/xio-connect-admin.mjs places
  node scripts/xio-connect-admin.mjs versions PLACE_ID
  node scripts/xio-connect-admin.mjs link PLACE_ID --label "Front desk" --by "NAME" [--days 90]
  node scripts/xio-connect-admin.mjs links PLACE_ID
  node scripts/xio-connect-admin.mjs revoke LINK_ID --by "NAME"
  node scripts/xio-connect-admin.mjs disable PLACE_ID
  node scripts/xio-connect-admin.mjs enable PLACE_ID
  node scripts/xio-connect-admin.mjs delete PLACE_ID --confirm PLACE_ID
  node scripts/xio-connect-admin.mjs usage [--days 28] [--place PLACE_ID]
  node scripts/xio-connect-admin.mjs gate [--weeks 2] [--need 3]

check   validates an xio.place.v1 record without touching a database.
save    stores it for private links; saving an unchanged record does nothing,
        and every change is kept as a numbered version.
link    prints a connector address once. Paste it into Claude (Settings,
        Connectors, Add custom connector) or ChatGPT (developer mode, Create
        connector). Anyone with the address can ask about the building, so
        hand it out like a door code, and revoke it when someone leaves.
        A revoked link stops answering within 30 seconds.
delete  removes a building for good: its record, every version, its links and
        their usage counts. Repeat the id after --confirm.
gate    the pilot gate: buildings that got at least one answered question in
        each of the last WEEKS seven-day windows; it passes at NEED buildings.

XIO_CONNECT_DATABASE_URL, WORLD_PROJECT_DATABASE_URL or DATABASE_URL must name
the database, privately. APP_URL sets the address printed by link
(default https://www.brainsnn.com). Records are at most ${CONNECTOR_LIMITS.recordBytes} bytes.
`;

const COMMANDS = {
  check: { args: 1, flags: [] },
  save: { args: 1, flags: ['by'] },
  places: { args: 0, flags: [] },
  versions: { args: 1, flags: [] },
  link: { args: 1, flags: ['label', 'by', 'days'] },
  links: { args: 1, flags: [] },
  revoke: { args: 1, flags: ['by'] },
  disable: { args: 1, flags: [] },
  enable: { args: 1, flags: [] },
  delete: { args: 1, flags: ['confirm'] },
  usage: { args: 0, flags: ['days', 'place'] },
  gate: { args: 0, flags: ['weeks', 'need'] },
};
const REQUIRED = { save: ['by'], link: ['label', 'by'], revoke: ['by'], delete: ['confirm'] };

class UsageError extends Error {}

/** @param {string[]} argv */
function parse(argv) {
  const [command, ...rest] = argv;
  const spec = COMMANDS[command];
  if (!spec) throw new UsageError('Use a command shown by --help.');
  const args = [];
  const flags = {};
  for (let index = 0; index < rest.length; index += 1) {
    const item = rest[index];
    if (item.startsWith('--')) {
      const name = item.slice(2);
      if (!spec.flags.includes(name) || index + 1 >= rest.length) throw new UsageError(`--${name} is not an option of ${command}, or has no value. See --help.`);
      flags[name] = rest[++index];
    } else {
      args.push(item);
    }
  }
  if (args.length !== spec.args) throw new UsageError(`${command} takes ${spec.args === 1 ? 'one argument' : 'no arguments'}. See --help.`);
  for (const name of REQUIRED[command] || []) if (!flags[name]) throw new UsageError(`${command} needs --${name}. See --help.`);
  return { command, args, flags };
}

/** @param {string | undefined} value @param {number | null} fallback */
function whole(value, fallback) {
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value)) throw new UsageError('Use a whole number.');
  return Number(value);
}

/** @param {string} file */
async function readRecord(file) {
  const content = await readFile(file);
  if (content.length > 4 * CONNECTOR_LIMITS.recordBytes) throw new UsageError('That file is far larger than a building record can be.');
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content));
  } catch {
    throw new UsageError('The file is not UTF-8 JSON.');
  }
}

const print = (value) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);

let store;
try {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    process.stdout.write(help);
  } else {
    const { command, args, flags } = parse(argv);
    if (command === 'check') {
      const record = await readRecord(args[0]);
      const problems = validatePlace(record);
      if (problems.length === 0) checkConnectorRecord(record);
      print({ ok: problems.length === 0, problems });
      if (problems.length > 0) process.exitCode = 1;
    } else {
      const env = process.env;
      if (!env.XIO_CONNECT_DATABASE_URL && !env.WORLD_PROJECT_DATABASE_URL && !env.DATABASE_URL) {
        throw new UsageError('Set XIO_CONNECT_DATABASE_URL (or WORLD_PROJECT_DATABASE_URL) privately.');
      }
      store = createPlaceConnectorStore({ env: { ...env, XIO_CONNECT_PRIVATE_ENABLED: '1' } });
      const site = env.APP_URL || env.PUBLIC_APP_URL || 'https://www.brainsnn.com';
      if (command === 'save') print(await store.putPlace(await readRecord(args[0]), { by: flags.by }));
      else if (command === 'places') print({ places: await store.listPlaces() });
      else if (command === 'versions') print({ versions: await store.listVersions(args[0]) });
      else if (command === 'link') {
        const { link, token } = await store.mintLink(args[0], { label: flags.label, by: flags.by, days: whole(flags.days, null) });
        print({ link, url: connectorUrl(site, token) });
        process.stderr.write('This address is shown once. Anyone with it can ask about this building.\n');
      } else if (command === 'links') print({ links: await store.listLinks(args[0]) });
      else if (command === 'revoke') print(await store.revokeLink(args[0], { by: flags.by }));
      else if (command === 'disable' || command === 'enable') print(await store.setPlaceDisabled(args[0], command === 'disable'));
      else if (command === 'delete') print(await store.deletePlace(args[0], { confirm: flags.confirm }));
      else if (command === 'usage') print(await store.usage({ days: whole(flags.days, 28), ...(flags.place ? { placeId: flags.place } : {}) }));
      else if (command === 'gate') print(await store.gate({ weeks: whole(flags.weeks, 2), need: whole(flags.need, 3) }));
    }
  }
} catch (error) {
  if (error instanceof UsageError) process.stderr.write(`${error.message}\n`);
  else if (error?.status && error?.code) {
    process.stderr.write(`${error.message}\n`);
    for (const problem of error.problems || []) process.stderr.write(`  - ${problem}\n`);
  } else if (error?.code === 'ENOENT') process.stderr.write('That file does not exist.\n');
  else process.stderr.write('XIO Connect administration failed. Check the database address and try again.\n');
  process.exitCode = 1;
} finally {
  if (store) await store.close();
}
