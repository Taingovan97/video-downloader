import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ListX } from 'lucide-react'
import { ask, Button, Diagnostics, HealthLine, Muted, Problem, textOf, usePreferences } from '../components/ui'
import { displayOrder, rank } from '../detection/logic'
import type { Job, View } from '../types'
import { JobRow, STATES } from './JobRow'
import { PreferenceForm, Sites, WorkerForm } from './Settings'
import '../ui.css'

const FILTERS: Record<string, (j: Job) => boolean> = { All: () => true, Active: j => rank(j) === 0, Waiting: j => rank(j) === 1, Completed: j => j.state === 'COMPLETED', Failed: j => j.state === 'FAILED', Cancelled: j => j.state === 'CANCELLED' }

/** Tells screen readers about ends and failures, but not about every step of the progress. */
function useAnnouncement(jobs: Job[]): string {
  const known = useRef(new Map<string, Job['state']>()), [text, setText] = useState('')
  useEffect(() => {
    const news = jobs.filter(j => known.current.has(j.id) && known.current.get(j.id) !== j.state && ['COMPLETED', 'FAILED', 'PAUSED'].includes(j.state))
    known.current = new Map(jobs.map(j => [j.id, j.state]))
    if (news.length) setText(news.map(j => `${j.source.title || 'Untitled video'}: ${STATES[j.state]}`).join('. '))
  }, [jobs])
  return text
}

function Manager() {
  const preferences = usePreferences()
  const [view, setView] = useState<View>()
  const [filter, setFilter] = useState('All')
  const [error, setError] = useState('')
  const [report] = useState(() => (e: unknown) => { setError(textOf(e)) })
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
  const h = view?.health, jobs = displayOrder(view?.jobs ?? []), shown = jobs.filter(FILTERS[filter]!), announcement = useAnnouncement(view?.jobs ?? [])
  const clear = () => { ask({ type: 'CLEAR_COMPLETED' }).then(() => { document.querySelector('h1')?.focus() }, report) }
  return <main className="mx-auto max-w-4xl p-5">
    <h1 tabIndex={-1} className="text-xl!">StreamCatch downloads</h1>
    <HealthLine health={h} fine="Downloads continue when this page or Chrome is closed." />
    <p className="sr-only" role="status" data-sc="news">{announcement}</p>
    {[view?.notice, error].filter(Boolean).map(t => <Problem key={t}>{t}</Problem>)}
    <div className="my-2.5 flex flex-wrap gap-1.5" role="group" aria-label="Filter">{Object.keys(FILTERS).map(f => <Button key={f} data-filter={f} aria-pressed={f === filter} onClick={() => { setFilter(f) }}>{f}</Button>)}</div>
    {shown.length ? <ul aria-label="Downloads">{shown.map(j => <JobRow key={j.id} job={j} report={report} full />)}</ul> : <Muted>{jobs.length ? 'Nothing here.' : 'No downloads yet. Use the button on a video to start one.'}</Muted>}
    <div className="mt-2 flex flex-wrap items-center gap-2">
      {view && view.total > jobs.length && <Button data-sc="more" onClick={() => { ask({ type: 'MORE_JOBS' }).catch(report) }}>Show older downloads ({view.total - jobs.length} more)</Button>}
      {jobs.some(j => j.state === 'COMPLETED') && <><Button icon={ListX} data-sc="clear" onClick={clear}>Clear completed from the list</Button> <span className="text-soft">Your files are kept.</span></>}
    </div>
    <section aria-label="Settings" id="settings">
      <h2 className="mt-8 text-lg!">Settings</h2>
      <h2>Downloads</h2>
      <WorkerForm key={String(h?.worker)} report={report} />
      <PreferenceForm value={preferences} />
      <Sites />
    </section>
    <Diagnostics />
  </main>
}
createRoot(document.getElementById('root')!).render(<Manager />)
