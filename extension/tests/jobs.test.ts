import { beforeEach, describe, expect, it, vi } from 'vitest'
import { applyEvent, applyRemoval, displayOrder, remaining, shortList } from '../src/detection/logic'
import { NativeClient } from '../src/messaging/native'
import type { Envelope, Job } from '../src/types'

const job = (id: string, revision: number, o: Partial<Job> = {}): Job => ({ id, revision, state: 'COMPLETED', attempts: 1, bytesDone: 0, bytesTotal: 0, retryable: false,
  createdAt: `2026-12-24T10:00:${id.padStart(2, '0')}Z`, source: { title: id, pageUrl: '' }, plan: { width: 0, height: 0, audioLanguage: '' }, ...o })

describe('job list (HI-01, HI-02)', () => {
  it('counts a new job, not an update', () => {
    const s = { revision: 1, jobs: [job('1', 1)], total: 1 }
    applyEvent(s, 2, job('2', 2))
    applyEvent(s, 3, job('1', 3))
    expect(s).toMatchObject({ total: 2, revision: 3 })
    expect(s.jobs).toHaveLength(2)
  })
  it('takes a new snapshot for an older job that was not loaded', () => {
    const s = { revision: 1, jobs: [job('5', 1)], total: 9 }
    expect(applyEvent(s, 2, job('3', 2))).toBe('gap')
    expect(s.revision).toBe(1)
  })
  it('removes jobs in one revision and counts those not loaded', () => {
    const s = { revision: 4, jobs: [job('1', 1), job('2', 2)], total: 5 }
    expect(applyRemoval(s, 4, ['1'])).toBe('stale')
    expect(applyRemoval(s, 6, ['1'])).toBe('gap')
    expect(applyRemoval(s, 5, ['1', '9'])).toBe('applied')
    expect(s).toMatchObject({ revision: 5, total: 3, jobs: [{ id: '2' }] })
  })
  it('shows running, then waiting, then finished jobs, newest first', () =>
    expect(displayOrder([job('1', 1), job('2', 2), job('3', 3, { state: 'PAUSED' }), job('4', 4, { state: 'MERGING' }), job('5', 5, { state: 'QUEUED' })]).map(j => j.id)).toEqual(['4', '5', '3', '2', '1']))
  it('keeps every unfinished job in the short list of the popup', () => {
    const jobs = [...'12345678'].map(i => job(i, 1, i === '1' || i === '2' ? { state: 'PAUSED' } : {}))
    expect(shortList(jobs).map(j => j.id)).toEqual(['2', '1', '8', '7', '6'])
  })
})

describe('remaining time (PG-01)', () => {
  const at = (bytesDone: number, bytesTotal: number, speed?: number) => remaining(job('1', 1, { state: 'DOWNLOADING', bytesDone, bytesTotal, ...(speed ? { speed } : {}) }))
  it('needs size and speed', () => { expect(at(50, 0, 10)).toBeNull(); expect(at(50, 100)).toBeNull() })
  it('divides', () => expect(at(50, 100, 10)).toBe(5))
  it('never shows a negative time', () => expect(at(120, 100, 10)).toBeNull())
})

// A stand-in for the browser and the worker behind it.
class FakePort {
  sent: Envelope[] = []
  private listeners: ((m: Envelope) => void)[] = []
  private gone: (() => void)[] = []
  onMessage = { addListener: (f: (m: Envelope) => void) => { this.listeners.push(f) } }
  onDisconnect = { addListener: (f: () => void) => { this.gone.push(f) } }
  constructor(private readonly answer: (m: Envelope) => Envelope | undefined) {}
  postMessage(m: Envelope) { this.sent.push(m); const r = this.answer(m); if (r) setTimeout(() => { this.emit(r) }) }
  emit(m: Envelope) { for (const f of this.listeners) f(m) }
  disconnect() { for (const f of this.gone) f() }
}
const store = new Map<string, unknown>()
function world(answer: (m: Envelope) => Envelope | undefined) {
  const ports: FakePort[] = []
  vi.stubGlobal('__HOST_NAME__', 'x')
  vi.stubGlobal('chrome', {
    runtime: { connectNative: () => { const p = new FakePort(answer); ports.push(p); return p } },
    storage: { session: {
      get: (k: string | null) => Promise.resolve(Object.fromEntries([...store].filter(([n]) => k === null || n === k))),
      set: (o: Record<string, unknown>) => { for (const [k, v] of Object.entries(o)) store.set(k, structuredClone(v)); return Promise.resolve() },
      remove: (k: string) => { store.delete(k); return Promise.resolve() },
    } },
  })
  return ports
}
const ok = (m: Envelope, payload: Record<string, unknown>, revision = 0): Envelope => ({ v: 1, type: m.type, requestId: m.requestId, revision, payload })
beforeEach(() => { store.clear() })

describe('requests that outlive the service worker (LT-02)', () => {
  const payload = { idempotencyKey: 'key-0001', formatId: 'f' }
  it('repeats a request whose service worker was stopped, with the same key', async () => {
    world(() => undefined) // no answer: the service worker is stopped while waiting
    void new NativeClient(() => undefined).start(payload)
    await vi.waitFor(() => { expect(store.size).toBe(1) })
    const ports = world(m => ok(m, { job: job('1', 1) }))
    await new NativeClient(() => undefined).repeatPending()
    expect(ports[0]!.sent.map(m => [m.type, m.payload])).toEqual([['START_DOWNLOAD', payload]])
    expect(store.size).toBe(0)
  })
  it('forgets answered and refused requests', async () => {
    world(m => ok(m, {}))
    await new NativeClient(() => undefined).start(payload)
    expect(store.size).toBe(0)
    world(m => ({ v: 1, type: m.type, requestId: m.requestId, error: { code: 'STORAGE_FULL', message: 'm', retryable: false } }))
    await expect(new NativeClient(() => undefined).start(payload)).rejects.toThrow('m')
    expect(store.size).toBe(0)
  })
  it('does not start old requests, which nobody expects any more', async () => {
    store.set('intent:key-0001', { payload, at: Date.now() - 10 * 60_000 })
    const ports = world(m => ok(m, {}))
    await new NativeClient(() => undefined).repeatPending()
    expect(ports).toHaveLength(0)
    expect(store.size).toBe(0)
  })
  it('tells the user if the repetition fails', async () => {
    store.set('intent:key-0001', { payload, at: Date.now() })
    world(m => ({ v: 1, type: m.type, requestId: m.requestId, error: { code: 'STORAGE_ERROR', message: 'No space', retryable: false } }))
    const c = new NativeClient(() => undefined)
    await c.repeatPending()
    expect(c.view.notice).toContain('No space')
  })
})

describe('snapshots of long lists (HI-02)', () => {
  const all = Array.from({ length: 130 }, (_, i) => job(String(130 - i), 1, { createdAt: new Date(1e12 - i * 1000).toISOString() }))
  const serve = (m: Envelope) => {
    const { limit, offset } = m.payload as { limit: number; offset: number }
    return ok(m, { jobs: all.slice(offset, offset + Math.min(limit, 40)), total: all.length }, 7) // the worker may send fewer than asked
  }
  it('loads pages until the wanted number is reached', async () => {
    world(serve)
    const c = new NativeClient(() => undefined)
    await c.sync()
    expect(c.view).toMatchObject({ total: 130, health: { worker: true } })
    expect(c.view.jobs).toHaveLength(50)
    await c.more()
    await c.more()
    expect(new Set(c.view.jobs.map(j => j.id)).size).toBe(130)
  })
  it('starts again if the list changed between two pages', async () => {
    let n = 0
    const ports = world(m => {
      const r = serve(m)
      if (++n === 1) setTimeout(() => setTimeout(() => { ports[0]!.emit({ v: 1, type: 'DOWNLOAD_REMOVED', requestId: '', revision: 9, payload: { jobIds: ['130'] } }) }))
      return r
    })
    const c = new NativeClient(() => undefined)
    await c.sync()
    await vi.waitFor(() => { expect(n).toBeGreaterThan(2) })
    await vi.waitFor(() => { expect(c.view.jobs).toHaveLength(50) })
  })
})
