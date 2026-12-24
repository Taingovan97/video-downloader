import type { Envelope, Health, Job, ProtocolError, View } from '../types'
import { applyEvent, applyRemoval, rank, type JobList } from '../detection/logic'

declare const __HOST_NAME__: string

export class RequestError extends Error {
  constructor(readonly detail: ProtocolError) { super(detail.message) }
}
/** Chrome names the cause only in this text. Each cause needs another remedy. */
export function hostProblem(reason: string, extensionId: string): ProtocolError {
  if (/not found/i.test(reason)) return { code: 'HOST_NOT_INSTALLED', retryable: false, message: 'The StreamCatch helper is not installed. Run scripts\\install.ps1.' }
  if (/forbidden/i.test(reason)) return { code: 'HOST_WRONG_EXTENSION', retryable: false, message: `The StreamCatch helper belongs to an extension with another ID. Run scripts\\install.ps1 -ExtensionId ${extensionId}` }
  if (/failed to start/i.test(reason)) return { code: 'HOST_NOT_STARTED', retryable: false, message: 'Windows could not start the StreamCatch helper. Its program file may be missing. Run scripts\\install.ps1 again.' }
  return { code: 'HOST_UNAVAILABLE', retryable: true, message: 'The connection to the StreamCatch helper ended.' }
}

const INTENT = 'intent:', INTENT_LIFE = 5 * 60_000, PAGE = 50
/** A download the user asked for and the worker has not confirmed yet. */
interface Intent { payload: Record<string, unknown>; at: number }

/** One native messaging connection. All job state is a disposable copy of the worker's. */
export class NativeClient {
  private port: chrome.runtime.Port | null = null
  private pending = new Map<string, { resolve: (e: Envelope) => void; reject: (e: RequestError) => void; timer: ReturnType<typeof setTimeout> }>()
  private state: JobList & { total: number } = { revision: -1, jobs: [], total: 0 }
  private wanted = PAGE
  /** Jobs changed their places since the current snapshot began. */
  private moved = false
  private syncing: Promise<void> | null = null
  private notice: string | undefined
  health: Health = { host: false, worker: false }

  constructor(private readonly changed: () => void) {}

  get view(): View { return { health: this.health, jobs: this.state.jobs, total: this.state.total, ...(this.notice ? { notice: this.notice } : {}) } }

  private connect(): chrome.runtime.Port {
    if (this.port) return this.port
    const port = chrome.runtime.connectNative(__HOST_NAME__)
    this.port = port
    this.health = { host: true, worker: false }
    port.onMessage.addListener((m: Envelope) => this.receive(m))
    port.onDisconnect.addListener(() => {
      const error = hostProblem(chrome.runtime.lastError?.message ?? '', chrome.runtime.id)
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

  /** Starts a download exactly once. The request is noted first, because Chrome may stop the service worker before the answer. */
  async start(payload: Record<string, unknown>): Promise<Envelope> {
    const k = INTENT + String(payload.idempotencyKey)
    this.notice = undefined
    await chrome.storage.session.set({ [k]: { payload, at: Date.now() } satisfies Intent })
    try { return await this.send(payload) } finally { await chrome.storage.session.remove(k) }
  }
  /** Repeats requests that an earlier service worker left unanswered. */
  async repeatPending(): Promise<void> {
    for (const [k, v] of Object.entries(await chrome.storage.session.get(null))) {
      if (!k.startsWith(INTENT)) continue
      const { payload, at } = v as Intent
      try { if (Date.now() - at < INTENT_LIFE) await this.send(payload) } catch (e) {
        this.notice = `A download could not be started: ${e instanceof Error ? e.message : 'unknown error'}`
        this.changed()
      }
      await chrome.storage.session.remove(k)
    }
  }

  /** Repeats a request whose acknowledgement was lost. Safe because the payload carries its idempotency key. */
  private async send(payload: Record<string, unknown>): Promise<Envelope> {
    for (let attempt = 0; ; attempt++) {
      try { return await this.request('START_DOWNLOAD', payload, undefined, 15_000) } catch (e) {
        const code = e instanceof RequestError ? e.detail.code : ''
        if (attempt >= 3 || !['TIMEOUT', 'WORKER_UNAVAILABLE', 'HOST_UNAVAILABLE'].includes(code)) throw e
        await new Promise(r => setTimeout(r, 500 * 2 ** attempt))
      }
    }
  }

  sync(): Promise<void> {
    this.syncing ??= this.load().catch((e: unknown) => {
      if (e instanceof RequestError) this.health = { host: this.port !== null, worker: false, error: e.detail }
    }).finally(() => { this.syncing = null; this.changed() })
    return this.syncing
  }

  /** Loads the next part of the history. */
  more(): Promise<void> {
    this.wanted += PAGE
    return this.sync()
  }

  /** The first page subscribes to events, so later pages always describe the state that the events have led to. */
  private async load(): Promise<void> {
    const page = async (offset: number) => {
      const e = await this.request('GET_DOWNLOADS', { limit: Math.min(this.wanted - offset, 100), offset }, undefined, 10_000)
      return { revision: e.revision ?? 0, ...(e.payload as { jobs: Job[]; total: number }) }
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      const { revision, jobs, total } = await page(0)
      this.moved = false
      this.health = { host: true, worker: true }
      this.state = { revision, jobs, total }
      while (!this.moved && this.state.jobs.length < Math.min(this.wanted, this.state.total)) {
        const next = await page(this.state.jobs.length)
        const known = new Set(this.state.jobs.map(j => j.id))
        const fresh = next.jobs.filter(j => !known.has(j.id))
        if (!fresh.length) break
        this.state.jobs.push(...fresh)
      }
      if (!this.moved) return
    }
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
        this.health = { host: true, worker: false, error: { code: 'WORKER_UNAVAILABLE', message: 'The download worker is not running. Start it with scripts\\worker.ps1 -Action Start', retryable: true } }
        this.changed()
      }
    } else if (m.revision !== undefined && m.payload) {
      const job = m.payload.job as Job | undefined, old = this.state.jobs.find(j => j.id === job?.id)
      const result = job ? applyEvent(this.state, m.revision, job) : applyRemoval(this.state, m.revision, (m.payload.jobIds ?? []) as string[])
      if (result === 'gap' || result === 'applied' && !(job && old && rank(job) === rank(old))) this.moved = true
      if (result === 'applied') this.changed()
      if (result === 'gap') void this.sync()
    }
  }
}
