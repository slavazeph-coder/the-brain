// Isolated test. Never uses the operator's token, inbox or running service.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createHash, randomBytes} from 'node:crypto'
import {mkdtemp, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline'
import {Client} from './index.mjs'

const root = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL('../', import.meta.url))
const data = await readFile(process.argv[3] ?? join(root, 'sample.json'))
const token = randomBytes(32).toString('hex')
const state = await mkdtemp(join(tmpdir(), 'brainsnn-test-'))
const service = spawn('python3', ['-B',join(root,'edge_api.py'),'--port','0'], {
  stdio:['ignore','pipe','inherit'],
  env:{...process.env, BRAINSNN_STATE:state, BRAINSNN_TOKEN:token}
})
const closed = new Promise(resolve => service.once('close', resolve))
try {
  const port = await new Promise((resolve,reject) => {
    const lines = createInterface({input:service.stdout})
    const timer = setTimeout(() => reject(new Error('Edge service startup timed out')), 5000)
    lines.on('line', line => {
      const match = line.match(/^BrainSNN Edge on http:\/\/127\.0\.0\.1:(\d+)$/)
      if (match) { clearTimeout(timer); resolve(Number(match[1])) }
    })
    service.once('error', reject)
    closed.then(() => { clearTimeout(timer); reject(new Error('Edge service exited before startup')) })
  })
  const api = new Client({token,port})
  assert.equal((await api.health()).liveDispatch,false)
  await assert.rejects(new Client({token:randomBytes(32).toString('hex'),port}).health(),{status:401})
  const check = await api.validate(data)
  assert.equal(check.sha256,createHash('sha256').update(data).digest('hex'))
  assert.equal(check.source,'game')
  assert.equal(check.stageable,false)
  assert.equal(check.motionAuthorized,false)
  await assert.rejects(api.stage(data,{key:'game'}),{status:422})
  const replay = await api.replay(data,{key:'test'})
  const result = await api.wait(replay.id)
  assert.equal(result.status,'completed',result.error ?? 'Expected a completed replay')
  assert.equal((await api.replay(data,{key:'test'})).id,replay.id)
  await assert.rejects(api.replay(Buffer.concat([data,Buffer.of(10)]),{key:'test'}),{status:409})
  let after = 0, arrivals = 0
  while (after < result.last_seq) {
    const page = await api.events(replay.id,{after})
    assert.equal(page.truncated,false)
    for (const entry of page.events) {
      assert.equal(entry.seq,++after)
      if (entry.event === 'arrived') arrivals++
    }
    assert(page.events.length)
    assert.equal(page.next,after)
  }
  assert.equal(arrivals,check.goals)
  assert.deepEqual((await api.events(replay.id,{after})).events,[])

  // Synthetic fixture only in this disposable inbox. No dispatch process runs.
  const fixture = Buffer.from(JSON.stringify({
    schema:'brainsnn.mission.v1',source:'survey',motionAuthorized:false,
    world:{schema:'brainsnn.world.v1',name:'Test fixture',provenance:'observed',mapReviewed:true,
           scaleReviewed:true,width:5,depth:5,start:{x:2,z:2},objects:[]},
    robot:{id:'test',width:0.78,depth:0.86,margin:0.1,speed:0.65},
    goals:[{x:2,z:3}],route:[{x:2,z:2},{x:2,z:3}]
  }))
  const stage = await api.stage(fixture,{key:'fixture'})
  assert.equal((await api.wait(stage.id)).status,'staged')
  assert.equal((await api.cancel(stage.id)).status,'cancelled')
  assert.equal((await api.job(stage.id)).status,'cancelled')
  console.log('PASS · local Python API ·',arrivals,'goals ·',after,'events · staging and cancellation')
} finally {
  service.kill()
  await closed
  await rm(state,{recursive:true,force:true})
}
