import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {Client} from './index.mjs'

const file = process.argv[2] ?? new URL('../sample.json', import.meta.url)
const bytes = await readFile(file)
const api = new Client()
const validation = await api.validate(bytes)
console.log('Validated', validation.sha256, validation.distance_m, 'm')
const key = process.argv[3] ?? randomUUID()
console.log('Replay key', key)
const job = await api.replay(bytes, {key})
console.log('Replay job', job.id)
const result = await api.wait(job.id)
let after = 0
do {
  const page = await api.events(job.id, {after})
  if (page.truncated) console.warn('Earlier events have expired')
  for (const event of page.events) console.log(event.seq, event.event, event.xy ?? '')
  after = page.next
  if (!page.events.length) break
} while (after < result.last_seq)
console.log('Result', result.status, result.error ?? '')
if (result.status !== 'completed') process.exitCode = 1
