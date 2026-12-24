import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { displayOrder, rank } from '../detection/logic'
import type { Job, View, WorkerSettings } from '../types'
import { ask, JobRow } from './JobRow'
import '../popup/popup.css'

const FILTERS: Record<string, (j: Job) => boolean> = { All: () => true, Active: j => rank(j) === 0, Waiting: j => rank(j) === 1, Completed: j => j.state === 'COMPLETED', Failed: j => j.state === 'FAILED', Cancelled: j => j.state === 'CANCELLED' }

function Settings({ report }: { report: (e: unknown) => void }) {
  const [saved, setSaved] = useState<WorkerSettings>()
  const [note, setNote] = useState('')
  useEffect(() => { ask<WorkerSettings>({ type: 'SETTINGS' }).then(setSaved).catch(report) }, [report])
  if (!saved) return <p className="muted">The settings appear once the download worker is running.</p>
  const save = (f: FormData) => {
    const n = (k: string) => Number(f.get(k))
    setNote('')
    ask<WorkerSettings>({ type: 'SETTINGS', change: { downloadDir: (f.get('downloadDir') as string).trim(), maxConcurrent: n('maxConcurrent'), maxRetries: n('maxRetries'), speedLimit: n('speedLimit') * 1024 } })
      .then(s => { setSaved(s); setNote('Saved.') }).catch((e: unknown) => { setNote(e instanceof Error ? e.message : 'Not saved.') })
  }
  return <form key={JSON.stringify(saved)} onSubmit={e => { e.preventDefault(); save(new FormData(e.currentTarget)) }}>
    <label htmlFor="dir">Folder for new downloads</label><input id="dir" name="downloadDir" defaultValue={saved.downloadDir} required />
    <label htmlFor="n">Downloads at once</label><input id="n" name="maxConcurrent" type="number" min="1" max="8" defaultValue={saved.maxConcurrent} required />
    <label htmlFor="r">Retries after a network problem</label><input id="r" name="maxRetries" type="number" min="0" max="10" defaultValue={saved.maxRetries} required />
    <label htmlFor="s">Speed limit in KB/s (0 = none)</label><input id="s" name="speedLimit" type="number" min="0" defaultValue={Math.round(saved.speedLimit / 1024)} required />
    <button data-sc="save">Save</button>
    <p role="status" data-sc="saved">{note}</p>
  </form>
}

function Manager() {
  const [view, setView] = useState<View>()
  const [filter, setFilter] = useState('All')
  const [error, setError] = useState('')
  const [report] = useState(() => (e: unknown) => { setError(e === undefined ? '' : e instanceof Error ? e.message : 'Something went wrong.') })
  useEffect(() => {
    // Chrome may stop the service worker, which ends the connection. A new one wakes it and brings a fresh snapshot.
    let port: chrome.runtime.Port | undefined, closed = false
    const connect = () => {
      port = chrome.runtime.connect({ name: 'downloads' })
      port.onMessage.addListener((m: { type: string; view: View }) => { if (m.type === 'VIEW') setView(m.view) })
      port.onDisconnect.addListener(() => { if (!closed) setTimeout(connect, 500) })
    }
    connect()
    return () => { closed = true; port?.disconnect() }
  }, [])
  const h = view?.health, jobs = displayOrder(view?.jobs ?? []), shown = jobs.filter(FILTERS[filter]!)
  return <main>
    <h1>StreamCatch downloads</h1>
    <p data-health={h ? `${h.host}/${h.worker}` : 'unknown'} className={h?.error ? 'error' : 'muted'}>{h?.error?.message ?? (h?.worker ? 'Downloads continue when this page or Chrome is closed.' : 'Connecting…')}</p>
    {[view?.notice, error].filter(Boolean).map(t => <p key={t} className="error" role="alert">{t}</p>)}
    <div className="bar" role="group" aria-label="Filter">{Object.keys(FILTERS).map(f => <button key={f} data-filter={f} aria-pressed={f === filter} onClick={() => { setFilter(f) }}>{f}</button>)}</div>
    {shown.length ? <ul>{shown.map(j => <JobRow key={j.id} job={j} report={report} full />)}</ul> : <p className="muted">{jobs.length ? 'Nothing here.' : 'No downloads yet. Use the button on a video to start one.'}</p>}
    {view && view.total > jobs.length && <p><button data-sc="more" onClick={() => { ask({ type: 'MORE_JOBS' }).catch(report) }}>Show older downloads ({view.total - jobs.length} more)</button></p>}
    {jobs.some(j => j.state === 'COMPLETED') && <p><button data-sc="clear" onClick={() => { ask({ type: 'CLEAR_COMPLETED' }).catch(report) }}>Clear completed from the list</button> <span className="muted">Your files are kept.</span></p>}
    <h2>Settings</h2>
    <Settings key={String(h?.worker)} report={report} />
  </main>
}
createRoot(document.getElementById('root')!).render(<Manager />)
