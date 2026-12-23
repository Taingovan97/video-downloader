import type { Envelope, Health, Job, ProtocolError, View } from '../types'
import { applyEvent } from '../detection/logic'

declare const __HOST_NAME__: string

export class RequestError extends Error {
  constructor(readonly detail: ProtocolError) { super(detail.message) }
}
const hostMissing = (reason: string): ProtocolError => ({ code: 'HOST_UNAVAILABLE', retryable: true,
  message: /not found|forbidden/i.test(reason) ? 'The StreamCatch helper is not installed for this extension. Run scripts\\install.ps1.' : 'The connection to the StreamCatch helper ended.' })

/** One native messaging connection. All job state is a disposable copy of the worker's. */
export class NativeClient {
  private port: chrome.runtime.Port | null = null
  private pending = new Map<string, { resolve: (e: Envelope) => void; reject: (e: RequestError) => void; timer: ReturnType<typeof setTimeout> }>()
  private state = { revision: -1, jobs: [] as Job[] }
  private total = 0
  private syncing: Promise<void> | null = null
  health: Health = { host: false, worker: false }

  constructor(private readonly changed: () => void) {}

  get view(): View { return { health: this.health, jobs: this.state.jobs, total: this.total } }

  private connect(): chrome.runtime.Port {
    if (this.port) return this.port
    const port = chrome.runtime.connectNative(__HOST_NAME__)
    this.port = port
    this.health = { host: true, worker: false }
    port.onMessage.addListener((m: Envelope) => this.receive(m))
    port.onDisconnect.addListener(() => {
      const error = hostMissing(chrome.runtime.lastError?.message ?? '')
      this.port = null
      this.health = { host: false, worker: false, error }
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new RequestError(error)) }
      this.pending.clear()
      this.changed()
    })
    return port
  }

  request(type: string, payload?: Record<string, unknown>, jobId?: string, timeout = 100_000): Promise<Envelope> {
    return new Promise((resolve, reject) => {
      const port = this.connect()
      const requestId = crypto.randomUUID()
      const timer = setTimeout(() => {
        this.pending.delete(requestId)
        reject(new RequestError({ code: 'TIMEOUT', message: 'The download worker did not answer in time.', retryable: true }))
      }, timeout)
      this.pending.set(requestId, { resolve, reject, timer })
      port.postMessage({ v: 1, type, requestId, ...(jobId ? { jobId } : {}), ...(payload ? { payload } : {}) } satisfies Envelope)
    })
  }

  /** Repeats a request whose acknowledgement was lost. Safe because the payload carries its idempotency key. */
  async start(payload: Record<string, unknown>): Promise<Envelope> {
    for (let attempt = 0; ; attempt++) {
      try { return await this.request('START_DOWNLOAD', payload, undefined, 15_000) } catch (e) {
        const code = e instanceof RequestError ? e.detail.code : ''
        if (attempt >= 3 || !['TIMEOUT', 'WORKER_UNAVAILABLE', 'HOST_UNAVAILABLE'].includes(code)) throw e
        await new Promise(r => setTimeout(r, 500 * 2 ** attempt))
      }
    }
  }

  sync(): Promise<void> {
    this.syncing ??= this.request('GET_DOWNLOADS', { limit: 50 }, undefined, 10_000).then(e => {
      this.health = { host: true, worker: true }
      const p = e.payload as { jobs: Job[]; total: number }
      this.state = { revision: e.revision ?? 0, jobs: p.jobs }
      this.total = p.total
    }).catch((e: unknown) => {
      if (e instanceof RequestError) this.health = { host: this.port !== null, worker: false, error: e.detail }
    }).finally(() => { this.syncing = null; this.changed() })
    return this.syncing
  }

  private receive(m: Envelope): void {
    const waiting = this.pending.get(m.requestId)
    if (waiting) {
      this.pending.delete(m.requestId)
      clearTimeout(waiting.timer)
      if (m.error) waiting.reject(new RequestError(m.error))
      else waiting.resolve(m)
      return
    }
    if (m.type === 'WORKER_CONNECTION_CHANGED') {
      if (m.payload?.connected) void this.sync()
      else {
        this.health = { host: true, worker: false, error: { code: 'WORKER_UNAVAILABLE', message: 'The download worker is not running.', retryable: true } }
        this.changed()
      }
    } else if (m.revision !== undefined && m.payload?.job) {
      const result = applyEvent(this.state, m.revision, m.payload.job as Job)
      if (result === 'applied') this.changed()
      if (result === 'gap') void this.sync()
    }
  }
}
