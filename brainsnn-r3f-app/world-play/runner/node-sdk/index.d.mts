export interface ClientOptions {
  /** Defaults to BRAINSNN_TOKEN. Only use a local service credential on the same computer. */
  token?: string
  /** Service port at 127.0.0.1. Defaults to 8765. */
  port?: number
  /** Per-request upper bound in milliseconds. Defaults to 5000. */
  timeoutMs?: number
}
export interface RequestOptions { timeoutMs?: number; signal?: AbortSignal }
export interface SubmitOptions extends RequestOptions { key: string }
export interface MissionCheck {
  sha256: string
  model: string
  goals: number
  distance_m: number
  source: 'game' | 'survey'
  stageable: boolean
  motionAuthorized: false
}
export type JobStatus = 'queued' | 'running' | 'staged' | 'cancelling' | 'completed' | 'failed' | 'cancelled'
export interface Job {
  id: string
  kind: 'replay' | 'stage'
  status: JobStatus
  sha256: string
  model: string
  goals: number
  created_at: number
  updated_at: number
  last_seq: number
  error: string | null
}
export interface JobEvent {
  event: string
  epoch: number
  seq: number
  virtual_s?: number
  goal?: number
  xy?: [number, number]
  world_xz?: [number, number]
  pose_stamp_s?: number
  remaining_m?: number
  [key: string]: unknown
}
export interface EventPage { events: JobEvent[]; next: number; truncated: boolean }
export type ErrorCode = 'HTTP' | 'PROTOCOL' | 'TIMEOUT' | 'DIGEST' | 'ABORTED' | 'NETWORK'
export class ApiError extends Error {
  constructor(message: string, code: ErrorCode, status?: number | null)
  code: ErrorCode
  status: number | null
}
export class Client {
  constructor(options?: ClientOptions)
  health(options?: RequestOptions): Promise<{ok: true; version: string; liveDispatch: false}>
  validate(input: Uint8Array, options?: RequestOptions): Promise<MissionCheck>
  replay(input: Uint8Array, options: SubmitOptions): Promise<Job>
  /** Queue an observed survey for local review. This cannot authorize robot motion. */
  stage(input: Uint8Array, options: SubmitOptions): Promise<Job>
  job(id: string, options?: RequestOptions): Promise<Job>
  cancel(id: string, options?: RequestOptions): Promise<Job>
  events(id: string, options?: RequestOptions & { after?: number }): Promise<EventPage>
  /** Returns on staged or a terminal state. Timeout only stops waiting. */
  wait(id: string, options?: RequestOptions & { pollMs?: number }): Promise<Job>
}
