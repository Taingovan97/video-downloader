import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { formatLabel } from '../detection/logic'
import type { Asset, Job, PopupRequest, ProtocolError, View } from '../types'
import './popup.css'

async function ask<T>(m: PopupRequest): Promise<T> {
  const r = await chrome.runtime.sendMessage<PopupRequest, { value?: T; error?: ProtocolError }>(m)
  if (r.error) throw new Error(r.error.message)
  return r.value as T
}
const mb = (n: number) => `${(n / 1_048_576).toFixed(1)} MB`
const ACTIVE = new Set(['QUEUED', 'EXTRACTING', 'DOWNLOADING', 'MERGING', 'VERIFYING'])

function JobRow({ job, act }: { job: Job; act: (a: 'CANCEL_DOWNLOAD' | 'RETRY_DOWNLOAD', id: string) => void }) {
  const active = ACTIVE.has(job.state)
  return <li data-job={job.id} data-state={job.state} data-bytes={job.bytesDone}>
    <p>{job.source.title || 'Untitled video'}</p>
    <p className="muted">{job.state.toLowerCase()} · {mb(job.bytesDone)}{job.bytesTotal ? ` of ${mb(job.bytesTotal)}` : ''}</p>
    {active && <progress aria-label="Progress" {...(job.state === 'DOWNLOADING' && job.bytesTotal ? { value: job.bytesDone, max: job.bytesTotal } : {})} />}
    {job.errorMessage && <p className="error">{job.errorMessage}</p>}
    {active && <button onClick={() => act('CANCEL_DOWNLOAD', job.id)}>Cancel</button>}
    {(job.state === 'FAILED' || job.state === 'CANCELLED') && <button onClick={() => act('RETRY_DOWNLOAD', job.id)}>Retry</button>}
  </li>
}

function App() {
  const [view, setView] = useState<View | null>(null)
  const [assets, setAssets] = useState<Asset[]>([])
  const [tab, setTab] = useState<chrome.tabs.Tab>()
  const [granted, setGranted] = useState(true)
  const [error, setError] = useState('')
  const report = (e: unknown) => { setError(e instanceof Error ? e.message : 'Something went wrong.') }
  const origin = tab?.url && /^https?:/.test(tab.url) ? `${new URL(tab.url).protocol}//${new URL(tab.url).hostname}/*` : null

  useEffect(() => {
    const port = chrome.runtime.connect({ name: 'popup' })
    port.onMessage.addListener((m: { view: View }) => { setView(m.view) })
    void (async () => {
      const [t] = await chrome.tabs.query({ active: true, currentWindow: true })
      setTab(t)
      if (t?.url && /^https?:/.test(t.url)) setGranted(await chrome.permissions.contains({ origins: [`${new URL(t.url).origin.replace(/:\d+$/, '')}/*`] }))
      const s = await ask<{ view: View; assets: Asset[] }>({ type: 'POPUP_STATE', tabId: t?.id ?? -1 })
      setView(s.view)
      setAssets(s.assets)
    })().catch(report)
    return () => { port.disconnect() }
  }, [])

  const enable = async () => {
    if (origin && await chrome.permissions.request({ origins: [origin] })) {
      await ask({ type: 'SYNC_PERMISSIONS' })
      setGranted(true)
      if (tab?.id !== undefined) await chrome.tabs.reload(tab.id)
    }
  }
  const h = view?.health
  return <main>
    <h1>StreamCatch</h1>
    <p data-health={h ? `${h.host}/${h.worker}` : 'unknown'} className={h?.error ? 'error' : 'muted'}>{h?.error?.message ?? (h?.worker ? 'Ready' : 'Connecting…')}</p>
    {error && <p className="error" role="alert">{error}</p>}
    {origin && !granted && <button onClick={() => void enable().catch(report)}>Find videos on this site</button>}
    {assets.length > 0 && <><h2>Streams on this page</h2><ul>{assets.map(a => <li key={a.url} data-asset={a.url}>
      <p>{a.meta ? `${a.kind.toUpperCase()} · ${Math.round(a.meta.duration ?? 0)} s` : a.error?.message}</p>
      {a.meta && <select aria-label="Choose a format to download" value="" onChange={e => { void ask({ type: 'POPUP_DOWNLOAD', tabId: tab!.id!, url: a.url, formatId: e.target.value }).catch(report) }}>
        <option value="" disabled>Download…</option>{a.meta.formats.map(f => <option key={f.id} value={f.id}>{formatLabel(f)}</option>)}</select>}
    </li>)}</ul></>}
    <h2>Downloads</h2>
    {view?.jobs.length ? <ul>{view.jobs.map(j => <JobRow key={j.id} job={j} act={(a, id) => void ask({ type: 'JOB_ACTION', action: a, jobId: id }).catch(report)} />)}</ul>
      : <p className="muted">No downloads yet. Use the button on a video to start one.</p>}
  </main>
}
createRoot(document.getElementById('root')!).render(<App />)
