#!/usr/bin/env node
// A read-only sensing exchange for a supervised encounter on a shared filesystem.
import {randomUUID} from 'node:crypto';
import {chmod, link, lstat, mkdir, open, unlink, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {parseArgs} from 'node:util';
import {validateRefillRun, evaluateRefill} from '../../brainsnn-r3f-app/public/world/robot-handshake/refill-policy.mjs';
import {createRefillRequest, applyRefillReply} from '../../brainsnn-r3f-app/public/world/robot-handshake/refill-handoff.mjs';

const limit = 256 * 1024;
const usage = 'node scripts/world-refill/peer_exchange.mjs --run run.json --source dock --sense taste --mailbox shared-directory --output updated-run.json';
const args = parseArgs({options: {
  run:{type:'string'}, source:{type:'string'}, sense:{type:'string'}, mailbox:{type:'string'},
  output:{type:'string'}, help:{type:'boolean'}
}}).values;

async function readJson(path, maxBytes = limit) {
  const file = await open(path, 'r');
  try {
    const {size} = await file.stat();
    if (size > maxBytes) throw new Error('File exceeds the exchange size limit.');
    const bytes = Buffer.alloc(size);
    let position = 0;
    while (position < size) {
      const {bytesRead} = await file.read(bytes, position, size - position, position);
      if (!bytesRead) throw new Error('File changed while reading.');
      position += bytesRead;
    }
    return JSON.parse(bytes.toString('utf8'));
  } finally {
    await file.close();
  }
}

async function publish(path, value) {
  const payload = JSON.stringify(value) + '\n';
  if (Buffer.byteLength(payload) > limit) throw new Error('Result is too large for the refill workbench.');
  const temporary = join(dirname(path), '.writing-' + randomUUID());
  await writeFile(temporary, payload, {flag:'wx',mode:0o660});
  try {
    await link(temporary, path);
  } finally {
    await unlink(temporary);
  }
}

// New directories must be writable by the configured shared group even under a
// restrictive umask. Never widen permissions on a pre-existing directory.
async function ensureMailboxDirectory(path, gid) {
  try {
    await mkdir(path, {mode:0o2770});
    await chmod(path, 0o2770);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const info = await lstat(path);
  if (!info.isDirectory() || (info.mode & 0o2070) !== 0o2070 ||
      (gid !== undefined && info.gid !== gid)) {
    throw new Error('Mailbox directories must be real setgid directories with group rwx and a shared group: ' + path);
  }
  return info;
}

async function exchange() {
  if (!args.run || !args.output || !args.mailbox || !args.source || !args.sense) throw new Error(usage);
  try {
    await lstat(args.output);
    throw new Error('Choose a new file for the updated run.');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const run = validateRefillRun(await readJson(args.run));
  const issued = Date.now();
  const needed = evaluateRefill({...run, atMs:issued}).requests;
  const index = needed.findIndex(r => r.source === args.source && r.sense === args.sense);
  if (index < 0) throw new Error('The current decision has no such follow-up request.');
  const request = await createRefillRequest(run, index, issued, randomUUID());
  const root = resolve(args.mailbox);
  const {gid} = await ensureMailboxDirectory(root);
  const roleDirectory = join(root, request.source);
  await ensureMailboxDirectory(roleDirectory, gid);
  const inbox = join(roleDirectory, 'requests');
  const outbox = join(roleDirectory, 'replies');
  await Promise.all([ensureMailboxDirectory(inbox, gid), ensureMailboxDirectory(outbox, gid)]);
  const filename = request.id + '.json';
  const requestFile = join(inbox, filename);
  const replyFile = join(outbox, filename);
  await publish(requestFile, request);
  console.log(JSON.stringify({requestFile, replyFile, expiresAtMs:request.expiresAtMs}));
  while (Date.now() <= request.expiresAtMs) {
    let reply;
    try {
      reply = await readJson(replyFile);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await pause(200);
      continue;
    }
    const updated = await applyRefillReply(run, request, reply, Date.now());
    await publish(args.output, updated);
    console.log(JSON.stringify({output:args.output, decision:evaluateRefill(updated)}));
    return;
  }
  throw new Error('The peer request expired without a fresh reply. Start a new capture.');
}

if (args.help) console.log(usage);
else exchange().catch(error => { console.error(error.message); process.exitCode = 1; });
