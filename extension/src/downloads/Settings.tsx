import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ask, Button, Muted, Problem, textOf } from '../components/ui'
import { loadPreferences, onPreferences, savePreferences } from '../preferences'
import type { Preferences, WorkerSettings } from '../types'

const GRID = 'grid max-w-2xl grid-cols-[minmax(0,15rem)_minmax(0,1fr)] items-center gap-x-3 gap-y-2'
const Options = ({ of }: { of: [string | number, string][] }) => of.map(([v, t]) => <option key={v} value={v}>{t}</option>)
const KEEP: [number, string][] = [[0, 'For ever'], [7, '7 days'], [30, '30 days'], [90, '90 days'], [365, 'One year']]

/** Settings of the worker. They apply to all downloads, whether Chrome runs or not. */
export function WorkerForm({ report }: { report: (e: unknown) => void }) {
  const [saved, setSaved] = useState<WorkerSettings>(), [note, setNote] = useState('')
  useEffect(() => { ask<WorkerSettings>({ type: 'SETTINGS' }).then(setSaved).catch(report) }, [report])
  if (!saved) return <Muted>These settings appear once the download worker is running.</Muted>
  const save = (f: FormData) => {
    const n = (k: string) => Number(f.get(k))
    setNote('')
    ask<WorkerSettings>({ type: 'SETTINGS', change: { downloadDir: (f.get('downloadDir') as string).trim(), maxConcurrent: n('maxConcurrent'), maxRetries: n('maxRetries'), speedLimit: n('speedLimit') * 1024, historyDays: n('historyDays') } })
      .then(s => { setSaved(s); setNote('Saved.') }).catch((e: unknown) => { setNote(textOf(e)) })
  }
  const keep = KEEP.some(([d]) => d === saved.historyDays) ? KEEP : [...KEEP, [saved.historyDays, `${saved.historyDays} days`] as [number, string]]
  return <form key={JSON.stringify(saved)} className={GRID} onSubmit={e => { e.preventDefault(); save(new FormData(e.currentTarget)) }}>
    <label htmlFor="dir">Folder for new downloads</label><input id="dir" name="downloadDir" defaultValue={saved.downloadDir} required className="w-full" />
    <label htmlFor="n">Downloads at once</label><div><input id="n" name="maxConcurrent" type="number" min="1" max="8" defaultValue={saved.maxConcurrent} required /></div>
    <label htmlFor="r">Retries after a network problem</label><div><input id="r" name="maxRetries" type="number" min="0" max="10" defaultValue={saved.maxRetries} required /></div>
    <label htmlFor="s">Speed limit in KB/s (0 = none)</label><div><input id="s" name="speedLimit" type="number" min="0" defaultValue={Math.round(saved.speedLimit / 1024)} required /></div>
    <label htmlFor="k">Keep finished downloads in the list</label><div><select id="k" name="historyDays" defaultValue={saved.historyDays} aria-describedby="kept"><Options of={keep} /></select> <span id="kept" className="text-soft">Your files are always kept.</span></div>
    <div className="col-start-2 flex items-center gap-3"><Button main type="submit" data-sc="save">Save</Button><p role="status" data-sc="saved">{note}</p></div>
  </form>
}

/** Choices about the menus and pages. Each is saved as soon as it is changed. */
export function PreferenceForm({ value }: { value: Preferences }) {
  // A control shows its change at once. When nothing is being saved any more, the stored values count again.
  const [note, setNote] = useState(''), [mine, setMine] = useState<Preferences | null>(null), saving = useRef(0), p = mine ?? value
  const set = (change: Partial<Preferences>) => {
    setNote(''); setMine(m => ({ ...m ?? value, ...change })); saving.current++
    savePreferences(change).then(() => 'Saved.', textOf).then(async text => {
      const stored = await loadPreferences()
      if (--saving.current) return
      setNote(text); setMine(stored)
    }).catch((e: unknown) => { setNote(textOf(e)) })
  }
  useEffect(() => onPreferences(() => { if (!saving.current) setMine(null) }), [])
  const pick = (key: 'quality' | 'codec' | 'container' | 'language' | 'theme' | 'position', label: string, of: [string | number, string][], hint?: string) => <>
    <label htmlFor={`p-${key}`}>{label}</label>
    <div><select id={`p-${key}`} data-pref={key} value={p[key]} aria-describedby={hint && `h-${key}`} onChange={e => { set({ [key]: key === 'quality' ? Number(e.target.value) : e.target.value }) }}><Options of={of} /></select>{hint && <span id={`h-${key}`} className="block text-soft">{hint}</span>}</div>
  </>
  const tick = (key: 'detect' | 'overlay' | 'confirm', label: ReactNode) => <label className="col-span-2"><input type="checkbox" data-pref={key} checked={p[key]} onChange={e => { set({ [key]: e.target.checked }) }} /> {label}</label>
  const names = new Intl.DisplayNames(['en'], { type: 'language' })
  const languages = [...new Set([...p.language ? [p.language] : [], ...'ar bn cs da de el en es fa fi fr he hi hu id it ja ko ms nb nl pl pt ro ru sv th tr uk ur vi zh'.split(' ')])]
    .map(c => [c, names.of(c) ?? c] as [string, string]).sort((a, b) => a[1].localeCompare(b[1]))
  return <>
    <h2>Choosing a format</h2>
    <div className={GRID}>
      {pick('quality', 'Recommend up to', [[0, 'The highest quality'], [2160, '2160p (4K)'], [1440, '1440p'], [1080, '1080p'], [720, '720p'], [480, '480p'], [360, '360p']], 'All other qualities stay available.')}
      {pick('container', 'Preferred file type', [['', 'Automatic'], ['mp4', 'MP4'], ['mkv', 'MKV'], ['webm', 'WebM']], 'Used if picture and sound fit into it without a conversion.')}
      {pick('codec', 'Preferred video codec', [['', 'Automatic'], ['h264', 'H.264 (plays almost everywhere)'], ['vp9', 'VP9'], ['av1', 'AV1'], ['hevc', 'HEVC']])}
      {pick('language', 'Preferred sound language', [['', 'The default of the video'], ...languages])}
      {tick('confirm', 'Ask before a download starts from the button on a video')}
    </div>
    <h2>Pages and appearance</h2>
    <div className={GRID}>
      {tick('detect', 'Find videos on pages')}
      {tick('overlay', 'Show the button on videos')}
      {pick('position', 'Place of the button', [['right', 'Top right'], ['left', 'Top left']])}
      {pick('theme', 'Colours', [['system', 'Like Windows'], ['light', 'Light'], ['dark', 'Dark']])}
    </div>
    <p role="status" data-sc="preferred" className="min-h-5">{note}</p>
  </>
}

const ALL = ['http://*/*', 'https://*/*']
/** Where StreamCatch may look for videos. */
export function Sites() {
  const [off, setOff] = useState<string[]>([]), [may, setMay] = useState<string[]>([]), [error, setError] = useState('')
  useEffect(() => {
    const load = () => {
      void chrome.storage.local.get('disabledSites').then(s => { setOff([...(s.disabledSites ?? []) as string[]].sort()) })
      void chrome.permissions.getAll().then(a => { setMay([...a.origins ?? []].sort()) })
    }
    load()
    chrome.storage.onChanged.addListener(load); chrome.permissions.onAdded.addListener(load); chrome.permissions.onRemoved.addListener(load)
    return () => { chrome.storage.onChanged.removeListener(load); chrome.permissions.onAdded.removeListener(load); chrome.permissions.onRemoved.removeListener(load) }
  }, [])
  const exclude = (text: string) => {
    let host = ''
    try { host = new URL(/^https?:\/\//.test(text) ? text : `https://${text}`).hostname } catch { /* reported below */ }
    if (!host.includes('.') && host !== 'localhost') { setError('Enter the address of a site, for example www.example.org'); return false }
    setError('')
    void ask({ type: 'EXCLUDE', host, excluded: true })
    return true
  }
  const all = ALL.every(o => may.includes(o)) || may.includes('<all_urls>')
  return <>
    <h2>Sites without StreamCatch</h2>
    <form className="flex flex-wrap items-center gap-2" onSubmit={e => { e.preventDefault(); const f = e.currentTarget, i = f.elements.namedItem('site') as HTMLInputElement; if (exclude(i.value.trim())) f.reset() }}>
      <label htmlFor="site">Do not look for videos on</label><input id="site" name="site" placeholder="www.example.org" required /><Button type="submit" data-sc="exclude">Add</Button>
    </form>
    {error && <Problem>{error}</Problem>}
    <ul>{off.map(h => <li key={h} data-excluded={h} className="my-1 flex items-center gap-2"><span className="wrap-anywhere">{h}</span><Button aria-label={`Allow ${h} again`} onClick={() => { void ask({ type: 'EXCLUDE', host: h, excluded: false }) }}>Remove</Button></li>)}</ul>
    <h2>Access to sites</h2>
    <Muted>StreamCatch sees only sites that you allowed. Allow a single site from the StreamCatch button in the toolbar.</Muted>
    {all ? <Muted data-sc="all">All sites are allowed.</Muted> : <Button data-sc="allow-all" onClick={() => { chrome.permissions.request({ origins: ALL }).catch((e: unknown) => { setError(textOf(e)) }) }}>Allow on all sites…</Button>}
    <ul>{may.map(o => <li key={o} data-access={o} className="my-1 flex items-center gap-2"><span className="wrap-anywhere">{ALL.includes(o) ? `All sites (${o.split(':')[0]})` : o.replace(/\/\*$/, '')}</span>
      <Button aria-label={`Withdraw access to ${o}`} onClick={() => { chrome.permissions.remove({ origins: [o] }).then(ok => { setError(ok ? '' : 'Chrome keeps this access. Change it on chrome://extensions.') }, (e: unknown) => { setError(textOf(e)) }) }}>Withdraw</Button></li>)}</ul>
  </>
}
