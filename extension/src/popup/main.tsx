import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { groupFormats, labelIn, soundFor, soundtracks } from '../detection/logic'
import type { Job, Metadata, PageItem, PageState, PopupRequest, ProtocolError, View } from '../types'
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

const clock = (s: number) => new Date(Math.round(s) * 1000).toISOString().slice(s >= 3600 ? 11 : 14, 19)

function Item({ item, report }: { item: PageItem; report: (e: unknown) => void }) {
  const [loaded, setLoaded] = useState<Metadata>()
  const [state, setState] = useState<'' | 'loading' | 'started'>('')
  const [track, setTrack] = useState('')
  const meta = item.meta ?? loaded, { documentId, url } = item
  const load = () => {
    setState('loading')
    ask<Metadata>({ type: 'POPUP_FORMATS', documentId, url }).then(setLoaded).catch(report).finally(() => { setState('') })
  }
  const tracks = meta ? soundtracks(meta) : []
  const start = (formatId: string) => {
    const f = meta?.formats.find(x => x.id === formatId), audioFormatId = meta && f && soundFor(meta, f, track)
    ask({ type: 'POPUP_DOWNLOAD', documentId, url, formatId, ...(audioFormatId ? { audioFormatId } : {}) }).then(() => { setState('started') }).catch(report)
  }
  return <li data-asset={url} data-kind={item.kind} className="item">
    {(item.poster || meta?.thumbnail) && <img src={item.poster || meta?.thumbnail} alt="" />}
    <div>
      <p>{item.title || 'Untitled video'}</p>
      <p className="muted">{[item.kind === 'direct' ? 'File' : item.kind === 'blob' ? 'In-page file' : item.kind === 'provider' ? 'YouTube' : item.kind.toUpperCase(), item.duration ? clock(item.duration) : 'Length unknown'].join(' · ')}</p>
      {item.error && <p className="error">{item.error.message}</p>}
      {item.kind === 'blob' && <p className="muted">Use the button on the video to save it.</p>}
      {meta && tracks.length > 1 && meta.formats.some(f => f.requiresMerge) && <select aria-label="Sound track" data-sc="audio" value={track || tracks[0]!.id} onChange={e => { setTrack(e.target.value) }}>
        {tracks.map(t => <option key={t.id} value={t.id}>Sound: {t.label}</option>)}</select>}
      {meta && <select aria-label="Choose a format to download" value="" onChange={e => { start(e.target.value) }}>
        <option value="" disabled>Download…</option>{groupFormats(meta.formats).map(g => <optgroup key={g.label} label={g.recommended ? `${g.label} (recommended)` : g.label}>{g.formats.map(f => <option key={f.id} value={f.id}>{labelIn(meta, f)}</option>)}</optgroup>)}</select>}
      {!meta && (item.kind === 'direct' || item.kind === 'provider') && <button disabled={state === 'loading'} onClick={load}>{state === 'loading' ? 'Loading…' : 'Show formats'}</button>}
      {state === 'started' && <p role="status">Download started.</p>}
    </div>
  </li>
}

function App() {
  const [view, setView] = useState<View | null>(null)
  const [page, setPage] = useState<PageState>()
  const [tab, setTab] = useState<chrome.tabs.Tab>()
  const [granted, setGranted] = useState(true)
  const [error, setError] = useState('')
  const report = (e: unknown) => { setError(e instanceof Error ? e.message : 'Something went wrong.') }
  const web = tab?.url && /^https?:/.test(tab.url) ? new URL(tab.url) : null
  const load = async (tabId: number, examine?: 'missing' | 'all') => { setPage(await ask<PageState>({ type: 'POPUP_STATE', tabId, ...(examine ? { examine } : {}) })) }

  useEffect(() => {
    let tabId = -1
    const port = chrome.runtime.connect({ name: 'popup' })
    port.onMessage.addListener((m: { type: 'VIEW'; view: View } | { type: 'PAGE'; tabId: number }) => {
      if (m.type === 'VIEW') setView(m.view)
      else if (m.tabId === tabId) load(tabId).catch(report)
    })
    void (async () => {
      const [t] = await chrome.tabs.query({ active: true, currentWindow: true })
      setTab(t)
      if (t?.id === undefined) return
      tabId = t.id
      if (t.url && /^https?:/.test(t.url)) { const u = new URL(t.url); setGranted(await chrome.permissions.contains({ origins: [`${u.protocol}//${u.hostname}/*`] })) }
      await load(tabId, 'missing')
    })().catch(report)
    return () => { port.disconnect() }
  }, [])

  // A page that was open before access was granted has no content script yet.
  const grant = async (origins: string[]) => {
    if (!await chrome.permissions.request({ origins })) return
    setGranted(true)
    if (tab?.id !== undefined) await chrome.tabs.reload(tab.id)
  }
  const h = view?.health, id = tab?.id
  return <main>
    <h1>StreamCatch</h1>
    <p data-health={h ? `${h.host}/${h.worker}` : 'unknown'} className={h?.error ? 'error' : 'muted'}>{h?.error?.message ?? (h?.worker ? 'Ready' : 'Connecting…')}</p>
    {error && <p className="error" role="alert">{error}</p>}
    {web && !granted && <button onClick={() => { grant([`${web.protocol}//${web.hostname}/*`]).catch(report) }}>Find videos on this site</button>}
    {web && granted && page && id !== undefined && <section data-busy={page.busy}>
      <h2>Videos on this page</h2>
      <label><input type="checkbox" data-sc="site" checked={page.enabled} onChange={e => { ask({ type: 'SET_SITE', tabId: id, enabled: e.target.checked }).then(() => load(id)).catch(report) }} /> Find videos on {page.site}</label>
      {page.enabled && <>
        <ul>{page.items.map(i => <Item key={i.documentId + i.url} item={i} report={report} />)}</ul>
        {page.notes.map(n => <p key={n} data-note className="muted">{n}</p>)}
        {page.blockedFrames.map(o => <p key={o} data-blocked={o}>Embedded content from {o.split('/')[2]} may contain videos. <button onClick={() => { grant([o]).catch(report) }}>Allow access</button></p>)}
        {page.mediaHosts.map(o => <p key={o} data-media-host={o}>This page loads data from {o.split('/')[2]}, which StreamCatch can see only in part. If the video or some of its qualities are missing, choose <button onClick={() => { grant([o]).catch(report) }}>Allow access</button></p>)}
        {page.busy ? <p className="muted" role="status">Looking for videos…</p>
          : !page.items.length && !page.notes.length && <p className="muted">No videos found. If a video is playing, reload the page.</p>}
        <button data-sc="refresh" disabled={page.busy} onClick={() => { load(id, 'all').catch(report) }}>Refresh</button>
      </>}
    </section>}
    <h2>Downloads</h2>
    {view?.jobs.length ? <ul>{view.jobs.map(j => <JobRow key={j.id} job={j} act={(a, jobId) => void ask({ type: 'JOB_ACTION', action: a, jobId }).catch(report)} />)}</ul>
      : <p className="muted">No downloads yet. Use the button on a video to start one.</p>}
  </main>
}
createRoot(document.getElementById('root')!).render(<App />)
