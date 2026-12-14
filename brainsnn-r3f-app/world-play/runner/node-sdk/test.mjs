import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createServer} from 'node:http'
import {createHash, randomBytes} from 'node:crypto'
import {inspect} from 'node:util'
import {ApiError, Client} from './index.mjs'

const token = randomBytes(32).toString('hex')
const id = 'a'.repeat(32)
const payload = Buffer.from('{ "accent": "á" }\r\n')
async function service(t, handler) {
  const server = createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  return new Client({token, port:server.address().port})
}
test('Credential stays private and rejects invalid formats', () => {
  const api = new Client({token})
  assert.equal(JSON.stringify(api), '{}')
  assert(!inspect(api).includes(token))
  for (const invalid of ['', 'x'.repeat(129), token+'\n']) assert.throws(() => new Client({token:invalid}), TypeError)
  assert.throws(() => new Client({token,port:-1}), TypeError)
})
test('Reject objects, invalid keys, job IDs and invalid cursors before network I/O', async () => {
  const c = new Client({token})
  for (const data of [{},'',Buffer.alloc(0),Buffer.alloc(2*1024*1024+1)]) await assert.rejects(c.validate(data), TypeError)
  await assert.rejects(c.replay(payload, {key:'\r\n'}), TypeError)
  await assert.rejects(c.stage(payload), TypeError)
  await assert.rejects(c.job('../'), TypeError)
  await assert.rejects(c.events(id,{after:0.1}), TypeError)
})
test('Preserve the exact byte slice, including whitespace and UTF-8', async t => {
  const api = await service(t, async (req,res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const got = Buffer.concat(chunks)
    assert.deepEqual(got, payload)
    assert.equal(req.headers.authorization === 'Bearer '+token,true)
    assert.equal(req.headers['content-length'], String(got.length))
    assert.equal(req.headers['content-type'], 'application/json')
    const sha256 = createHash('sha256').update(got).digest('hex')
    res.end(JSON.stringify({sha256,motionAuthorized:false,stageable:false,model:'unit',goals:1,distance_m:4,source:'game'}))
  })
  const bytes = Buffer.concat([Buffer.of(0),payload,Buffer.of(0)]).subarray(1,-1)
  const p = api.validate(bytes)
  bytes.fill(0)
  assert.equal((await p).motionAuthorized,false)
})
test('Never follow redirects or reveal the bearer via an HTTP error',async t => {
  let calls = 0
  const c = await service(t,(req,res) => {
    calls++
    res.writeHead(302, {Location:'/other'})
    res.end(JSON.stringify({error:token}))
  })
  await assert.rejects(c.health(), err => err instanceof ApiError && err.status===302 && !inspect(err).includes(token))
  assert.equal(calls,1)
})
test('Reject a digest mismatch',async t => {
  const c = await service(t,(_,res) => res.end(JSON.stringify({sha256:'broken'})))
  await assert.rejects(c.validate(payload),{code:'DIGEST'})
})
test('Cap responses and reject malformed states',async t => {
  const c = await service(t,(req,res) => res.end(req.url.endsWith('health')?'a'.repeat(2*1024*1024+10):'{}'))
  await assert.rejects(c.health(),{code:'PROTOCOL'})
  await assert.rejects(c.job(id),{code:'PROTOCOL'})
})
test('Stop waiting on timeout or abort without posting cancel',async t => {
  const c = await service(t,req=>assert.equal(req.method,'GET'))
  await assert.rejects(c.health({timeoutMs:100}),{code:'TIMEOUT'})
  const aborter = new AbortController()
  const wait = c.wait(id,{signal:aborter.signal})
  aborter.abort()
  await assert.rejects(wait,{code:'ABORTED'})
  await assert.rejects(c.job(id,{signal:aborter.signal}),{code:'ABORTED'})
})
test('Polling respects the overall deadline and returns a failed job', async t => {
  let status='running'
  const c = await service(t,(_,res)=>res.end(JSON.stringify({id,status,kind:'replay'})))
  await assert.rejects(c.wait(id,{timeoutMs:110,pollMs:40}),{code:'TIMEOUT'})
  status='failed'
  assert.equal((await c.wait(id)).status,'failed')
})
test('Wait recovers from a busy inbox but never retries submissions', async t => {
  let reads = 0, writes = 0
  const c = await service(t,(req,res) => {
    if (req.method === 'POST') writes++
    if (req.method === 'GET' && ++reads === 2) {
      res.end(JSON.stringify({id,status:'completed',kind:'replay'}))
      return
    }
    res.writeHead(503)
    res.end(JSON.stringify({error:'busy'}))
  })
  assert.equal((await c.wait(id,{pollMs:20})).status,'completed')
  await assert.rejects(c.replay(payload,{key:'test'}),{status:503})
  assert.equal(writes,1)
})
test('Reject a stuck event cursor and accept a reported retention gap', async t => {
  const page = {events:[{seq:42,event:'pose',epoch:1}],next:0,truncated:true}
  const c = await service(t,(_,res) => res.end(JSON.stringify(page)))
  await assert.rejects(c.events(id),{code:'PROTOCOL'})
  page.next = 42
  assert.deepEqual(await c.events(id),page)
  page.truncated = false
  await assert.rejects(c.events(id),{code:'PROTOCOL'})
})
