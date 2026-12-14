// Local Node client. Deliberately no arbitrary URL, redirects or remote motion endpoint.
import { createHash } from 'node:crypto'
import { Agent, request } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { performance } from 'node:perf_hooks'

const MAX_BYTES = 2 * 1024 * 1024
const FINISHED = new Set(['staged', 'cancelled', 'completed', 'failed'])
const STATUS = new Set([...FINISHED, 'queued', 'running', 'cancelling'])
const badReply = () => new ApiError('Unexpected response from the local BrainSNN service', 'PROTOCOL')
const timeout = () => new ApiError('Client deadline reached. Check the job before retrying.', 'TIMEOUT')
const aborted = () => new ApiError('Client request aborted. The job may still be running.', 'ABORTED')
const integer = (n, min, max, description) => {
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new TypeError('Invalid ' + description)
  return n
}
function jobPath(id) {
  if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) throw new TypeError('Invalid job ID')
  return '/v1/jobs/' + id
}
function checkJob(data, id) {
  if (!STATUS.has(data.status) || !['stage', 'replay'].includes(data.kind) ||
      typeof data.id !== 'string' || !/^[0-9a-f]{32}$/.test(data.id) ||
      (id !== undefined && id !== data.id)) throw badReply()
  return data
}
export class ApiError extends Error {
  constructor(message, code, status = null) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
  }
}

export class Client {
  #token
  #port
  #timeoutMs
  constructor({token = process.env.BRAINSNN_TOKEN, port = 8765, timeoutMs = 5000} = {}) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(token)) {
      throw new TypeError('Set BRAINSNN_TOKEN to the local service credential')
    }
    this.#token = token
    this.#port = integer(port, 1, 65535, 'port')
    this.#timeoutMs = integer(timeoutMs, 1, 3600000, 'timeoutMs')
  }

  async #call(method, path, {bytes, key, signal, timeoutMs = this.#timeoutMs} = {}) {
    integer(timeoutMs, 1, 3600000, 'timeoutMs')
    if (signal?.aborted) throw aborted()
    const headers = {Authorization:'Bearer ' + this.#token, Accept:'application/json'}
    if (method === 'POST') headers['Content-Length'] = bytes?.length ?? 0
    if (bytes) headers['Content-Type'] = 'application/json'
    if (key) headers['Idempotency-Key'] = key
    // Use direct HTTP to loopback. Never follow a redirect or inherit a configured proxy.
    return new Promise((resolve,reject) => {
      const req = request({
        host:'127.0.0.1', port:this.#port, path, method, headers, agent:new Agent({keepAlive:false})
      })
      let done = false
      const stop = () => finish(aborted())
      const timer = setTimeout(() => finish(timeout()), timeoutMs)
      function finish(error, value) {
        if (done) return
        done = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', stop)
        if (error) { req.destroy(); reject(error) }
        else resolve(value)
      }
      signal?.addEventListener('abort', stop, {once:true})
      req.on('error', () => finish(new ApiError('Cannot reach the local BrainSNN service', 'NETWORK')))
      req.on('response', res => {
        const chunks = []
        let size = 0
        res.on('error', () => finish(badReply()))
        res.on('data', chunk => {
          size += chunk.length
          if (size > MAX_BYTES) return finish(badReply())
          chunks.push(chunk)
        })
        res.on('end', () => {
          if (done) return
          const status = res.statusCode
          const text = Buffer.concat(chunks).toString('utf8')
          let data
          try { data = JSON.parse(text) } catch { /* invalid reply */ }
          if (status < 200 || status >= 300) {
            const msg = typeof data?.error === 'string' ? data.error.replaceAll(this.#token, '[redacted]').slice(0,300) : 'Local request refused'
            return finish(new ApiError(msg, 'HTTP', status))
          }
          if (!data || typeof data !== 'object' || Array.isArray(data) || text.includes(this.#token)) return finish(badReply())
          finish(null, data)
        })
      })
      req.end(bytes)
    })
  }

  async #submit(path, input, options, kind) {
    if (!(input instanceof Uint8Array) || input.length < 1 || input.length > MAX_BYTES)
      throw new TypeError('Supply 1 byte to 2 MiB of mission JSON using readFile or Uint8Array')
    const key = kind ? options?.key : undefined
    if (kind && (typeof key !== 'string' || !/^[A-Za-z0-9._-]{1,80}$/.test(key)))
      throw new TypeError('Supply an idempotency key for this operation')
    const bytes = Buffer.from(input)
    const digest = createHash('sha256').update(bytes).digest('hex')
    const reply = await this.#call('POST', path, {timeoutMs:options?.timeoutMs, signal:options?.signal, key, bytes})
    if (reply.sha256 !== digest) throw new ApiError('Mission digest mismatch. Verify local service state.', 'DIGEST')
    if (kind) {
      if (reply.kind !== kind) throw badReply()
      return checkJob(reply)
    }
    if (reply.motionAuthorized !== false || typeof reply.stageable !== 'boolean') throw badReply()
    return reply
  }

  async health(options) {
    const check = await this.#call('GET', '/v1/health', options)
    if (check.ok !== true || check.liveDispatch !== false || typeof check.version !== 'string') throw badReply()
    return check
  }
  validate(bytes, options) { return this.#submit('/v1/missions/validate', bytes, options) }
  replay(bytes, options) { return this.#submit('/v1/replays', bytes, options, 'replay') }
  stage(bytes, options) { return this.#submit('/v1/stages', bytes, options, 'stage') }
  async job(id, options) { return checkJob(await this.#call('GET', jobPath(id), options), id) }
  async cancel(id, options) { return checkJob(await this.#call('POST', jobPath(id) + '/cancel', options), id) }
  async events(id, {after = 0, signal, timeoutMs} = {}) {
    integer(after, 0, 999999999999, 'cursor')
    const page = await this.#call('GET', jobPath(id) + '/events?after=' + after, {signal, timeoutMs})
    if (!Array.isArray(page.events) || page.events.length > 100 || typeof page.truncated !== 'boolean') throw badReply()
    let cursor = after
    for (const event of page.events) {
      if (!Number.isSafeInteger(event?.seq) || event.seq <= cursor || !Number.isFinite(event.epoch) ||
          typeof event.event !== 'string' || (event.seq !== cursor + 1 && !(page.truncated && cursor === after)))
        throw badReply()
      cursor = event.seq
    }
    if (cursor !== page.next) throw badReply()
    return page
  }
  async wait(id, {timeoutMs = 30000, pollMs = 150, signal} = {}) {
    const deadline = performance.now() + integer(timeoutMs, 1, 3600000, 'timeoutMs')
    integer(pollMs, 20, 60000, 'pollMs')
    do {
      if (signal?.aborted) throw aborted()
      const left = Math.ceil(deadline - performance.now())
      if (left <= 0) throw timeout()
      try {
        const current = await this.job(id, {signal, timeoutMs:Math.min(this.#timeoutMs, left)})
        if (FINISHED.has(current.status)) return current
      } catch (err) {
        // The inbox may be briefly busy recording telemetry. Retry reads only.
        if (!(err instanceof ApiError && err.status === 503)) throw err
      }
      try { await delay(Math.min(pollMs, Math.max(0, deadline-performance.now())), undefined, {signal}) }
      catch (err) { if (signal?.aborted) throw aborted(); throw err }
    } while (true)
  }
}
