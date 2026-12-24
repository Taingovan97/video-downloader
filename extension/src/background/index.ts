import { incomplete, joinSources, manifestKind, matchPlayer } from '../detection/logic'
import { badgeCount, navigate, newDoc, observe, pageItems, relevant, resolve, setPlayers, wantsDiscovery, withoutAnchor } from '../detection/page'
import { NativeClient, RequestError } from '../messaging/native'
import { inTurn, loadPreferences, onPreferences } from '../preferences'
import { providerVideo } from '../providers/youtube'
import type { Asset, ContentRequest, Dependency, Diagnosis, Doc, Metadata, PageState, PopupRequest, ProtocolError, Resolution, SiteState } from '../types'

const popups = new Set<chrome.runtime.Port>()
let showing: ReturnType<typeof setTimeout> | undefined
/** Several jobs report progress at once, so open pages get at most ten updates per second. */
const client = new NativeClient(() => {
  showing ??= setTimeout(() => {
    showing = undefined
    for (const p of popups) p.postMessage({ type: 'VIEW', view: client.view })
  }, 100)
})
void client.repeatPending()

// --- document registry ---

const key = (documentId: string) => `doc:${documentId}`
let queue: Promise<unknown> = Promise.resolve()
/** Serializes read-modify-write cycles on session storage. */
function edit<T>(documentId: string, f: (d: Doc | undefined) => { doc?: Doc; result: T }): Promise<T> {
  const next = queue.then(async () => {
    const k = key(documentId)
    const { doc, result } = f((await chrome.storage.session.get(k))[k] as Doc | undefined)
    if (doc) await chrome.storage.session.set({ [k]: doc })
    return result
  })
  queue = next.catch(() => undefined)
  return next
}
const change = (documentId: string, f: (d: Doc) => void) => edit(documentId, d => { if (d) f(d); return { doc: d, result: d } })
const read = (documentId: string) => edit(documentId, d => ({ result: d }))
async function docs(tabId?: number): Promise<[string, Doc][]> {
  const all = await chrome.storage.session.get(null)
  return Object.entries(all).filter(([k, d]) => k.startsWith('doc:') && (tabId === undefined || (d as Doc).tabId === tabId)).map(([k, d]) => [k.slice(4), d as Doc])
}
/** Removal waits for pending edits, which would otherwise write the document back. */
const forget = (ids: string[]) => {
  queue = queue.then(() => chrome.storage.session.remove(ids.map(key))).catch(() => undefined)
  return queue
}

const refreshing = new Map<number, ReturnType<typeof setTimeout>>()
/** Updates the badge and any open popup after a document changed. */
function changed(tabId: number): void {
  if (refreshing.has(tabId)) return
  refreshing.set(tabId, setTimeout(() => {
    refreshing.delete(tabId)
    void (async () => {
      const n = badgeCount(pageItems(await docs(tabId)))
      await chrome.action.setBadgeText({ tabId, text: n ? String(n) : '' })
    })().catch(() => undefined) // the tab may be gone
    for (const p of popups) p.postMessage({ type: 'PAGE', tabId })
  }, 60))
}

// The time of the request decides to which page a manifest belongs. It is lost if the service worker stops
// between request and response; the time of the response is used then.
const requested = new Map<string, number>()
const FILTER: chrome.webRequest.RequestFilter = { urls: ['http://*/*', 'https://*/*'], types: ['xmlhttprequest', 'media', 'other'] }
chrome.webRequest.onBeforeRequest.addListener(d => {
  if (d.tabId < 0 || requested.has(d.requestId)) return undefined
  if (requested.size > 1000) requested.delete(requested.keys().next().value!)
  requested.set(d.requestId, d.timeStamp)
  return undefined
}, FILTER)
chrome.webRequest.onErrorOccurred.addListener(d => { requested.delete(d.requestId) }, FILTER)
chrome.webRequest.onHeadersReceived.addListener(d => {
  if (d.statusCode >= 300 && d.statusCode < 400) return undefined
  const at = requested.get(d.requestId) ?? d.timeStamp
  requested.delete(d.requestId)
  if (d.tabId < 0 || !d.documentId || d.statusCode >= 400) return undefined
  const mime = d.responseHeaders?.find(h => h.name.toLowerCase() === 'content-type')?.value ?? ''
  const kind = manifestKind(d.url, mime)
  if (!kind) return undefined
  const id = d.documentId
  void edit(id, doc => {
    if (doc && !doc.active && !doc.hiddenAt) return { result: undefined } // detection is off for this site
    doc ??= newDoc(d.tabId, d.frameId)
    observe(doc, d.url, kind, at)
    return { doc, result: undefined }
  }).then(() => discover(id))
  return undefined
}, FILTER, ['responseHeaders'])

chrome.tabs.onRemoved.addListener(tabId => { void docs(tabId).then(ds => forget(ds.map(([id]) => id))) })

// --- formats ---

const asError = (e: unknown): ProtocolError => e instanceof RequestError ? e.detail : { code: 'INTERNAL_ERROR', message: 'Something went wrong in the extension.', retryable: true }

/** Bounds extraction across all tabs. */
const slots = { free: 3, waiting: [] as (() => void)[] }
async function limited<T>(f: () => Promise<T>): Promise<T> {
  if (slots.free > 0) slots.free--
  else await new Promise<void>(r => slots.waiting.push(r))
  try { return await f() } finally {
    const next = slots.waiting.shift()
    if (next) next(); else slots.free++
  }
}

const extracting = new Map<string, Promise<Metadata>>()
/** Identical requests of one document share a single extraction. */
function extract(documentId: string, url: string, kind: string, refresh = false): Promise<Metadata> {
  const k = `${documentId} ${refresh} ${url}`
  let work = extracting.get(k)
  if (!work) {
    work = limited(async () => {
      const doc = await read(documentId)
      const e = await client.request('EXTRACT_VIDEO', { source: { url, kind, pageUrl: doc?.url ?? '', title: doc?.title ?? '' }, refresh })
      const meta = e.payload as unknown as Metadata
      await change(documentId, d => { d.offered[url] = meta.formats.map(f => f.id) })
      return meta
    }).finally(() => { extracting.delete(k) })
    extracting.set(k, work)
  }
  return work
}

const MAX_SOURCES = 8
/** Examines a video together with the other files that the page states for its player. */
async function extractAll(documentId: string, url: string, kind: string, sources: string[] = [], refresh = false): Promise<Metadata> {
  const urls = [...new Set([url, ...sources.map(withoutAnchor)])].slice(0, MAX_SOURCES)
  if (urls.length === 1) return extract(documentId, url, kind, refresh)
  const results = await Promise.allSettled(urls.map(u => extract(documentId, u, 'unknown', refresh)))
  const found = results.flatMap((r, i) => r.status === 'fulfilled' ? [{ url: urls[i]!, meta: r.value }] : [])
  if (!found.length) throw (results[0] as PromiseRejectedResult).reason
  const { meta, origins } = joinSources(url, found)
  await change(documentId, d => { d.offered[url] = meta.formats.map(f => f.id); d.origins = { ...d.origins, [url]: origins } })
  return meta
}

type Mode = 'visible' | 'missing' | 'all'
const busy = new Map<string, Promise<void>>()
/** Examines manifests of the current page in the order they were requested. A master is examined before its children,
 *  which are then skipped. `visible` works ahead for players in view, `missing` also retries, `all` refreshes. */
function examine(documentId: string, mode: Mode): Promise<void> {
  const work = (busy.get(documentId) ?? Promise.resolve()).then(async () => {
    for (const seen = new Set<string>(); ;) {
      const d = await read(documentId)
      if (!d?.active || mode === 'visible' && !wantsDiscovery(d)) return
      const next = relevant(d).find(a => !seen.has(a.url) && (mode === 'all' || !a.meta && (!a.error || mode === 'missing' && a.error.retryable)))
      if (!next) return
      seen.add(next.url)
      let found: Partial<Asset>
      try { found = { meta: await extract(documentId, next.url, next.kind, mode === 'all'), error: undefined } } catch (e) { found = { error: asError(e) } }
      await change(documentId, x => { Object.assign(x.assets.find(a => a.url === next.url) ?? {}, found) })
      changed(d.tabId)
    }
  }).finally(() => { if (busy.get(documentId) === work) busy.delete(documentId) })
  busy.set(documentId, work)
  return work
}
async function discover(documentId: string): Promise<void> {
  const d = await read(documentId)
  if (d && wantsDiscovery(d) && !busy.has(documentId)) await examine(documentId, 'visible')
}

async function download(documentId: string, address: string, choice: { formatId: string; audioFormatId?: string; container?: string }, intent: string = crypto.randomUUID()) {
  const { formatId, audioFormatId, container } = choice
  const url = withoutAnchor(address), doc = await read(documentId)
  if (!doc?.offered[url]?.includes(formatId) || audioFormatId && !doc.offered[url].includes(audioFormatId)) {
    throw new RequestError({ code: 'RESELECT_REQUIRED', message: 'Open the menu again and choose a format.', retryable: false })
  }
  const item = pageItems([[documentId, doc]]).find(i => i.url === url)
  const title = (item?.title || doc.title).slice(0, 500), picture = item?.poster || item?.meta?.thumbnail || ''
  const pageUrl = doc.url.length > 2000 ? doc.url.split(/[?#]/)[0]!.slice(0, 2000) : doc.url
  const thumbnail = /^https?:/.test(picture) && picture.length <= 2048 ? { thumbnail: picture } : {}
  const file = doc.origins?.[url]?.[formatId], sound = audioFormatId && (doc.origins?.[url]?.[audioFormatId]?.formatId ?? audioFormatId)
  const type = container && ['mp4', 'webm', 'mkv', 'm4a', 'mp3'].includes(container) ? { container } : {}
  const e = await client.start({ idempotencyKey: intent, source: { url: file?.url ?? url, kind: file ? 'unknown' : providerVideo(url) ? 'provider' : doc.assets.find(a => a.url === url)?.kind ?? 'unknown', pageUrl, title, ...thumbnail },
    formatId: file?.formatId ?? formatId, ...(sound ? { audioFormatId: sound } : {}), ...type })
  return { jobId: e.jobId }
}

async function resolvePlayer(documentId: string, m: Extract<ContentRequest, { type: 'RESOLVE_PLAYER' }>): Promise<Resolution> {
  const p = m.player
  if ((p.kind === 'http' || p.kind === 'provider') && !p.encrypted) {
    const url = withoutAnchor(p.src)
    return { type: 'asset', url, meta: await extractAll(documentId, url, p.kind === 'provider' ? 'provider' : 'unknown', p.sources, m.refresh) }
  }
  if (p.kind !== 'mse' || p.encrypted) return matchPlayer(p, [])
  await examine(documentId, m.refresh ? 'all' : 'missing')
  const d = await read(documentId)
  if (!d) return matchPlayer(p, [])
  const r = resolve(d, p)
  return r.type === 'asset' && incomplete(r.url, r.meta, d.mediaHosts ?? []) ? { ...r, incomplete: true } : r
}

// --- site access ---

const hostOf = (url: string) => { try { return new URL(url).hostname } catch { return '' } }
const patternOf = (origin: string) => { try { const u = new URL(origin); return `${u.protocol}//${u.hostname}/*` } catch { return '' } }
const mayAccess = async (origin: string) => { const p = patternOf(origin); return /^https?:/.test(p) && chrome.permissions.contains({ origins: [p] }) }
const disabledSites = async () => ((await chrome.storage.local.get('disabledSites')).disabledSites ?? []) as string[]
/** Detection must be on, needs access to the frame, and the site shown in the address bar must not be excluded. */
const allowed = async (origin: string, pageUrl: string) => (await loadPreferences()).detect && await mayAccess(origin) && !(await disabledSites()).includes(hostOf(pageUrl))

/** Tells open pages about a changed permission or exclusion. */
async function applyAccess(): Promise<void> {
  for (const [id, d] of await docs()) {
    if (!d.origin) continue
    const enabled = await allowed(d.origin, d.url)
    if (!enabled && d.active) { await change(id, x => { x.active = false }); changed(d.tabId) }
    chrome.tabs.sendMessage(d.tabId, { type: 'SITE_STATE', enabled } satisfies SiteState, { documentId: id }).catch(() => undefined)
  }
}
onPreferences(() => { void applyAccess() })
async function setSite(host: string, enabled: boolean): Promise<void> {
  if (!host) return
  await inTurn(async () => {
    const others = (await disabledSites()).filter(h => h !== host)
    await chrome.storage.local.set({ disabledSites: enabled ? others : [...others, host] })
  })
  await applyAccess()
}

/** Removes documents that ended without telling, for example in a crash. Cached pages cannot answer and are kept. */
async function sweep(tabId: number, current: string): Promise<void> {
  for (const [id, d] of await docs(tabId)) {
    if (id === current || d.hiddenAt || !d.origin) continue
    await chrome.tabs.sendMessage(tabId, { type: 'PING' }, { documentId: id }).catch(() => forget([id]))
  }
}

async function pageState(m: Extract<PopupRequest, { type: 'POPUP_STATE' }>): Promise<PageState> {
  const tab = await chrome.tabs.get(m.tabId).catch(() => undefined)
  const active = (await docs(m.tabId)).filter(([, d]) => d.active)
  if (m.examine) for (const [id] of active) void examine(id, m.examine).then(() => { changed(m.tabId) })
  const site = hostOf(tab?.url ?? '')
  const working = active.some(([id]) => busy.has(id))
  const resolved = working ? [] : active.flatMap(([, d]) => d.players.filter(p => p.kind === 'mse').map(p => ({ d, r: resolve(d, p) })))
  const problems = resolved.map(x => x.r)
  const hidden = resolved.filter(({ d, r }) => r.type === 'error' ? ['UNRESOLVED_BLOB', 'AMBIGUOUS_PLAYER'].includes(r.error.code) : r.type === 'asset' && incomplete(r.url, r.meta, d.mediaHosts ?? []))
  const listed = new Set(['AMBIGUOUS_PLAYER', 'NOT_READY'])
  const items = pageItems(active.map(([id, d]) => [id, { ...d, title: tab?.title || d.title }]))
  return { enabled: !(await disabledSites()).includes(site), detect: (await loadPreferences()).detect, site, busy: working, items,
    notes: [...new Set(problems.flatMap(r => r.type === 'error' && !listed.has(r.error.code) && !items.some(i => i.error) ? r.error.message : []))],
    blockedFrames: [...new Set(active.flatMap(([, d]) => d.blockedFrames))],
    mediaHosts: [...new Set(hidden.flatMap(({ d }) => d.mediaHosts ?? []))] }
}

// --- messages ---

type PageSender = chrome.runtime.MessageSender & { documentId: string; tab: chrome.tabs.Tab & { id: number } }
async function fromContent(m: ContentRequest, s: PageSender): Promise<unknown> {
  const id = s.documentId, tabId = s.tab.id
  const describe = (d: Doc) => { d.url = s.tab.url ?? d.url; d.title = s.tab.title ?? d.title }
  if (m.type === 'DOCUMENT_READY') {
    const origin = s.origin ?? ''
    const enabled = await allowed(origin, s.tab.url ?? '')
    await edit(id, old => {
      const d = old ?? newDoc(tabId, s.frameId ?? 0)
      describe(d)
      Object.assign(d, { origin, active: enabled, hiddenAt: undefined })
      if (!enabled) Object.assign(d, { assets: [], players: [], offered: {} })
      return { doc: d, result: undefined }
    })
    if (s.frameId === 0) await sweep(tabId, id)
    changed(tabId)
    return enabled
  }
  if (m.type === 'DOCUMENT_HIDDEN') {
    if (m.persisted) {
      await change(id, d => { d.active = false; d.hiddenAt = Date.now() })
      const hidden = (await docs(tabId)).filter(([, d]) => d.hiddenAt).sort(([, a], [, b]) => b.hiddenAt! - a.hiddenAt!)
      await forget(hidden.slice(10).map(([k]) => k))
    } else await forget([id])
    changed(tabId)
    return
  }
  if (!(await read(id))?.active) throw new RequestError({ code: 'SITE_DISABLED', message: 'StreamCatch is turned off for this site.', retryable: false })
  switch (m.type) {
    case 'NAVIGATED':
      await change(id, d => { describe(d); navigate(d, m.at, m.players) })
      changed(tabId)
      return
    case 'PLAYERS': {
      const blocked: string[] = []
      for (const f of m.frames) if (!await mayAccess(f)) blocked.push(patternOf(f))
      // Requests to hosts within reach are observed directly, with their type and status.
      const unseen: typeof m.manifests = [], hosts: string[] = []
      for (const x of m.manifests) if (!await mayAccess(x.url)) unseen.push(x)
      for (const o of m.mediaHosts) if (!await mayAccess(o)) hosts.push(patternOf(o))
      await change(id, d => {
        describe(d)
        for (const x of unseen) { const kind = manifestKind(x.url, ''); if (kind) observe(d, x.url, kind, x.at) }
        d.mediaHosts = [...new Set(hosts)]
        setPlayers(d, m.players, [...new Set(blocked)])
      })
      changed(tabId)
      void discover(id)
      return
    }
    case 'RESOLVE_PLAYER':
      await change(id, describe)
      return resolvePlayer(id, m)
    case 'DOWNLOAD':
      await change(id, describe)
      return download(id, m.url, m, m.intent)
    case 'DISABLE_SITE':
      return setSite(hostOf(s.tab.url ?? ''), false)
  }
}

/** States what works and what is missing, each part on its own. */
async function diagnose(): Promise<Diagnosis> {
  await client.sync()
  const { health } = client
  if (!health.worker) return { health, dependencies: [] }
  const [status, tools] = await Promise.all([client.request('GET_STATUS'), client.request('CHECK_DEPENDENCIES')])
  return { health, version: (status.payload?.worker as { version?: string } | undefined)?.version ?? '', dependencies: (tools.payload?.dependencies ?? []) as Dependency[] }
}

async function fromPopup(m: PopupRequest): Promise<unknown> {
  switch (m.type) {
    case 'POPUP_STATE':
      return pageState(m)
    case 'POPUP_FORMATS':
      return extractAll(m.documentId, m.url, 'unknown', (await read(m.documentId))?.players.find(p => withoutAnchor(p.src) === m.url)?.sources)
    case 'POPUP_DOWNLOAD':
      return download(m.documentId, m.url, m)
    case 'EXCLUDE':
      return setSite(m.host, !m.excluded)
    case 'DIAGNOSE':
      return diagnose()
    case 'SET_SITE':
      return setSite(hostOf((await chrome.tabs.get(m.tabId)).url ?? ''), m.enabled)
    case 'JOB_ACTION':
      return (await client.request(m.action, undefined, m.jobId)).payload
    case 'CLEAR_COMPLETED':
      return (await client.request(m.type)).payload
    case 'MORE_JOBS':
      return client.more()
    case 'SETTINGS':
      return (await (m.change ? client.request('UPDATE_SETTINGS', m.change) : client.request('GET_SETTINGS'))).payload
  }
}

chrome.runtime.onMessage.addListener((m: ContentRequest | PopupRequest, s, reply) => {
  const inside = s.url?.startsWith(chrome.runtime.getURL('')) ?? false
  let work: Promise<unknown>
  if (s.id !== chrome.runtime.id) return false
  if (inside) work = fromPopup(m as PopupRequest)
  else if (s.tab?.id !== undefined && s.documentId) work = fromContent(m as ContentRequest, s as Parameters<typeof fromContent>[1])
  else return false
  work.then(value => reply({ value }), (e: unknown) => reply({ error: asError(e) }))
  return true
})

chrome.runtime.onConnect.addListener(port => {
  if (!['popup', 'downloads'].includes(port.name) || !port.sender?.url?.startsWith(chrome.runtime.getURL(''))) return port.disconnect()
  popups.add(port)
  void client.sync()
  port.onDisconnect.addListener(() => popups.delete(port))
  port.postMessage({ type: 'VIEW', view: client.view })
})

// --- content script registration ---

/** Content scripts run only where the user has granted access. */
async function syncContentScripts(): Promise<void> {
  const matches = (await chrome.permissions.getAll()).origins ?? []
  const [current] = await chrome.scripting.getRegisteredContentScripts({ ids: ['detector'] })
  if (!matches.length) { if (current) await chrome.scripting.unregisterContentScripts({ ids: ['detector'] }) } else {
    const script: chrome.scripting.RegisteredContentScript = { id: 'detector', matches, js: ['content.js'], allFrames: true, matchOriginAsFallback: true, runAt: 'document_idle' }
    await (current ? chrome.scripting.updateContentScripts([script]) : chrome.scripting.registerContentScripts([script]))
  }
  await applyAccess()
}
let syncing: Promise<void> = Promise.resolve()
const syncQuietly = () => { syncing = syncing.then(syncContentScripts).catch((e: unknown) => { console.warn('content script registration failed', e) }) }
chrome.runtime.onInstalled.addListener(syncQuietly)
chrome.runtime.onStartup.addListener(syncQuietly)
chrome.permissions.onAdded.addListener(syncQuietly)
chrome.permissions.onRemoved.addListener(syncQuietly)
