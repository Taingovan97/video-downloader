import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Download, RefreshCw, Settings } from 'lucide-react'
import { ask, Button, clock, HealthLine, Muted, Problem, textOf, usePreferences } from '../components/ui'
import { fileType, groupFormats, labelIn, shortList, soundFor, soundtracks } from '../detection/logic'
import { JobRow } from '../downloads/JobRow'
import type { Metadata, PageItem, PageState, Preferences, View } from '../types'
import '../ui.css'

const KINDS: Record<PageItem['kind'], string> = { direct: 'File', blob: 'In-page file', provider: 'YouTube', hls: 'HLS', dash: 'DASH' }

function Item({ item, report, preferences }: { item: PageItem; report: (e: unknown) => void; preferences: Preferences }) {
  const [loaded, setLoaded] = useState<Metadata>()
  const [state, setState] = useState<'' | 'loading' | 'started'>('')
  const [track, setTrack] = useState(''), [chosen, setChosen] = useState('')
  const meta = item.meta ?? loaded, { documentId, url } = item, name = item.title || 'Untitled video'
  const load = () => {
    setState('loading')
    ask<Metadata>({ type: 'POPUP_FORMATS', documentId, url }).then(setLoaded).catch(report).finally(() => { setState('') })
  }
  const tracks = meta ? soundtracks(meta, preferences.language) : [], groups = meta ? groupFormats(meta.formats, preferences) : []
  const choice = chosen || (groups.find(g => g.recommended) ?? groups[0])?.formats[0]?.id || ''
  const start = () => {
    const mp3 = choice.startsWith('mp3:'), formatId = mp3 ? choice.slice(4) : choice, f = meta?.formats.find(x => x.id === formatId)
    if (!meta || !f) return
    const audioFormatId = soundFor(meta, f, track || (tracks[0]?.id ?? '')), container = mp3 ? 'mp3' : fileType(f, preferences)
    ask({ type: 'POPUP_DOWNLOAD', documentId, url, formatId, ...(audioFormatId ? { audioFormatId } : {}), ...(container ? { container } : {}) }).then(() => { setState('started') }).catch(report)
  }
  return <li data-asset={url} data-kind={item.kind} className="flex gap-2 border-t border-line py-2">
    {(item.poster || meta?.thumbnail) && <img src={item.poster || meta?.thumbnail} alt="" className="h-[54px] w-24 flex-none rounded object-cover" />}
    <div className="min-w-0 flex-1">
      <p className="wrap-anywhere">{name}</p>
      <Muted>{[KINDS[item.kind], item.duration ? clock(item.duration) : 'Length unknown'].join(' · ')}</Muted>
      {item.error && <Problem>{item.error.message}</Problem>}
      {item.kind === 'blob' && <Muted>Use the button on the video to save it.</Muted>}
      {meta && tracks.length > 1 && meta.formats.some(f => f.requiresMerge) && <select aria-label={`Sound track for ${name}`} data-sc="audio" className="mb-1.5 block" value={track || tracks[0]!.id} onChange={e => { setTrack(e.target.value) }}>
        {tracks.map(t => <option key={t.id} value={t.id}>Sound: {t.label}</option>)}</select>}
      {meta && <div className="flex gap-1.5"><select aria-label={`Choose a format of ${name}`} data-sc="format" className="min-w-0 flex-1" value={choice} onChange={e => { setChosen(e.target.value); setState('') }}>
        {groups.map(g => { const mp3 = g.formats.find(f => !f.hasVideo && f.containers?.includes('mp3') && f.containers[0] !== 'mp3'); return <optgroup key={g.label} label={g.recommended ? `${g.label} (recommended)` : g.label}>
          {g.formats.map(f => <option key={f.id} value={f.id}>{labelIn(meta, f, preferences)}</option>)}
          {mp3 && <option value={`mp3:${mp3.id}`}>{g.label} · MP3 (converted)</option>}</optgroup> })}</select>
        <Button main icon={Download} data-sc="start" aria-label={`Download ${name}`} onClick={start}>Download</Button></div>}
      {!meta && (item.kind === 'direct' || item.kind === 'provider') && <Button data-sc="formats" disabled={state === 'loading'} onClick={load}>{state === 'loading' ? 'Loading…' : 'Show formats'}</Button>}
      <p role="status">{state === 'started' ? 'Download started.' : ''}</p>
    </div>
  </li>
}

/** Shows the manager, reusing its tab if it is open. */
async function openManager() {
  const url = chrome.runtime.getURL('downloads.html')
  const [open] = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.TAB], documentUrls: [url] })
  if (open) { await chrome.tabs.update(open.tabId, { active: true }); await chrome.windows.update(open.windowId, { focused: true }) } else await chrome.tabs.create({ url })
  window.close()
}

function App() {
  const preferences = usePreferences()
  const [view, setView] = useState<View | null>(null)
  const [page, setPage] = useState<PageState>()
  const [tab, setTab] = useState<chrome.tabs.Tab>()
  const [granted, setGranted] = useState(true)
  const [error, setError] = useState('')
  const report = (e: unknown) => { setError(textOf(e)) }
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
  return <main className="p-3">
    <h1>StreamCatch</h1>
    <HealthLine health={h} fine="Ready" />
    {error && <Problem>{error}</Problem>}
    {web && !granted && <Button main data-sc="grant" onClick={() => { grant([`${web.protocol}//${web.hostname}/*`]).catch(report) }}>Find videos on this site</Button>}
    {web && granted && page && id !== undefined && <section data-busy={page.busy}>
      <h2>Videos on this page</h2>
      {!page.detect && <Muted data-sc="detection-off">Finding videos is turned off for all sites. You can turn it on in the settings.</Muted>}
      {page.detect && <label><input type="checkbox" data-sc="site" checked={page.enabled} onChange={e => { ask({ type: 'SET_SITE', tabId: id, enabled: e.target.checked }).then(() => load(id)).catch(report) }} /> Find videos on {page.site}</label>}
      {page.detect && page.enabled && <>
        <ul>{page.items.map(i => <Item key={i.documentId + i.url} item={i} report={report} preferences={preferences} />)}</ul>
        {page.notes.map(n => <Muted key={n} data-note="">{n}</Muted>)}
        {page.blockedFrames.map(o => <p key={o} data-blocked={o}>Embedded content from {o.split('/')[2]} may contain videos. <Button onClick={() => { grant([o]).catch(report) }}>Allow access</Button></p>)}
        {page.mediaHosts.map(o => <p key={o} data-media-host={o}>This page loads data from {o.split('/')[2]}, which StreamCatch can see only in part. If the video or some of its qualities are missing, choose <Button onClick={() => { grant([o]).catch(report) }}>Allow access</Button></p>)}
        {page.busy ? <p className="my-1 text-soft" role="status">Looking for videos…</p>
          : !page.items.length && !page.notes.length && <Muted>No videos found. If a video is playing, reload the page.</Muted>}
        <Button icon={RefreshCw} data-sc="refresh" disabled={page.busy} onClick={() => { load(id, 'all').catch(report) }}>Refresh</Button>
      </>}
    </section>}
    <h2>Downloads</h2>
    {view?.notice && <Problem>{view.notice}</Problem>}
    {view?.jobs.length ? <ul>{shortList(view.jobs).map(j => <JobRow key={j.id} job={j} report={report} />)}</ul>
      : <Muted>No downloads yet. Use the button on a video to start one.</Muted>}
    <Button icon={Settings} className="mt-2" data-sc="manager" onClick={() => { openManager().catch(report) }}>All downloads and settings</Button>
  </main>
}
createRoot(document.getElementById('root')!).render(<App />)
