import { manifestKind, matchPlayer, withoutChildren } from '../detection/logic'
import { NativeClient, RequestError } from '../messaging/native'
import type { Asset, ContentRequest, Metadata, PopupRequest, ProtocolError, Resolution } from '../types'

/** Everything known about one document. Kept in session storage so a restarted service worker can continue. */
interface Doc { tabId: number; frameId: number; url: string; title: string; assets: Asset[]; offered: Record<string, string[]> }

const popups = new Set<chrome.runtime.Port>()
const client = new NativeClient(() => { for (const p of popups) p.postMessage({ type: 'VIEW', view: client.view }) })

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
const blank = (tabId: number, frameId: number): Doc => ({ tabId, frameId, url: '', title: '', assets: [], offered: {} })
async function docsOf(tabId: number): Promise<[string, Doc][]> {
  const all = await chrome.storage.session.get(null)
  return Object.entries(all).filter(([k, d]) => k.startsWith('doc:') && (d as Doc).tabId === tabId).map(([k, d]) => [k.slice(4), d as Doc])
}

chrome.webRequest.onHeadersReceived.addListener(d => {
  if (d.tabId < 0 || !d.documentId || d.statusCode >= 400) return
  const mime = d.responseHeaders?.find(h => h.name.toLowerCase() === 'content-type')?.value ?? ''
  const kind = manifestKind(d.url, mime)
  if (!kind) return
  void edit(d.documentId, doc => {
    doc ??= blank(d.tabId, d.frameId)
    if (!doc.assets.some(a => a.url === d.url)) doc.assets.push({ url: d.url, kind })
    return { doc, result: undefined }
  })
}, { urls: ['http://*/*', 'https://*/*'], types: ['xmlhttprequest', 'media', 'other'] }, ['responseHeaders'])

chrome.tabs.onRemoved.addListener(tabId => { void docsOf(tabId).then(ds => chrome.storage.session.remove(ds.map(([id]) => key(id)))) })

// --- formats ---

const asError = (e: unknown): ProtocolError => e instanceof RequestError ? e.detail : { code: 'INTERNAL_ERROR', message: 'Something went wrong in the extension.', retryable: true }

async function extract(documentId: string, url: string, kind: string, refresh = false): Promise<Metadata> {
  const doc = await edit(documentId, d => ({ result: d }))
  const e = await client.request('EXTRACT_VIDEO', { source: { url, kind, pageUrl: doc?.url ?? '', title: doc?.title ?? '' }, refresh })
  const meta = e.payload as unknown as Metadata
  await edit(documentId, d => {
    if (d) d.offered[url] = meta.formats.map(f => f.id)
    return { doc: d, result: undefined }
  })
  return meta
}

/** Examines manifests in the order they were requested. A master is examined before its children, which are then skipped. */
async function examine(documentId: string, refresh = false): Promise<Asset[]> {
  for (const seen = new Set<string>(); ;) {
    const assets = withoutChildren((await edit(documentId, d => ({ result: d?.assets ?? [] }))))
    const next = assets.find(a => !seen.has(a.url) && (refresh || !a.meta))
    if (!next) return assets
    seen.add(next.url)
    let found: Partial<Asset>
    try { found = { meta: await extract(documentId, next.url, next.kind, refresh), error: undefined } } catch (e) { found = { error: asError(e) } }
    await edit(documentId, d => {
      const a = d?.assets.find(x => x.url === next.url)
      if (a) Object.assign(a, found)
      return { doc: d, result: undefined }
    })
  }
}

async function download(documentId: string, url: string, formatId: string, audioFormatId?: string) {
  const doc = await edit(documentId, d => ({ result: d }))
  if (!doc?.offered[url]?.includes(formatId) || audioFormatId && !doc.offered[url].includes(audioFormatId)) {
    throw new RequestError({ code: 'RESELECT_REQUIRED', message: 'Open the menu again and choose a format.', retryable: false })
  }
  const e = await client.start({ idempotencyKey: crypto.randomUUID(), source: { url, kind: doc.assets.find(a => a.url === url)?.kind ?? 'unknown', pageUrl: doc.url, title: doc.title }, formatId, ...(audioFormatId ? { audioFormatId } : {}) })
  return { jobId: e.jobId }
}

async function resolvePlayer(documentId: string, m: Extract<ContentRequest, { type: 'RESOLVE_PLAYER' }>): Promise<Resolution> {
  const p = m.player
  if (p.kind === 'http' && !p.encrypted) return { type: 'asset', url: p.src, meta: await extract(documentId, p.src, 'unknown', m.refresh) }
  return matchPlayer(p, p.kind === 'mse' && !p.encrypted ? await examine(documentId, m.refresh) : [])
}

// --- messages ---

async function fromContent(m: ContentRequest, s: chrome.runtime.MessageSender & { documentId: string; tab: chrome.tabs.Tab }): Promise<unknown> {
  switch (m.type) {
    case 'DOCUMENT_READY': {
      const old = (await docsOf(s.tab.id!)).filter(([id, d]) => id !== s.documentId && (s.frameId === 0 || d.frameId === s.frameId))
      await chrome.storage.session.remove(old.map(([id]) => key(id)))
      return edit(s.documentId, d => ({ doc: { ...(d ?? blank(s.tab.id!, s.frameId ?? 0)), url: s.tab.url ?? '', title: s.tab.title ?? '' }, result: true }))
    }
    case 'RESOLVE_PLAYER':
      await edit(s.documentId, d => ({ doc: { ...(d ?? blank(s.tab.id!, s.frameId ?? 0)), url: s.tab.url ?? '', title: s.tab.title ?? '' }, result: undefined }))
      return resolvePlayer(s.documentId, m)
    case 'DOWNLOAD':
      return download(s.documentId, m.url, m.formatId, m.audioFormatId)
  }
}

async function fromPopup(m: PopupRequest): Promise<unknown> {
  switch (m.type) {
    case 'POPUP_STATE': {
      await client.sync()
      const docs = await docsOf(m.tabId)
      return { view: client.view, assets: (await Promise.all(docs.map(([id]) => examine(id)))).flat() }
    }
    case 'POPUP_DOWNLOAD': {
      const owner = (await docsOf(m.tabId)).find(([, d]) => d.offered[m.url]?.includes(m.formatId))
      return download(owner?.[0] ?? '', m.url, m.formatId, m.audioFormatId)
    }
    case 'JOB_ACTION':
      return (await client.request(m.action, undefined, m.jobId)).payload
    case 'SYNC_PERMISSIONS':
      return syncContentScripts()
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
  if (port.name !== 'popup' || !port.sender?.url?.startsWith(chrome.runtime.getURL(''))) return port.disconnect()
  popups.add(port)
  port.onDisconnect.addListener(() => popups.delete(port))
  port.postMessage({ type: 'VIEW', view: client.view })
})

// --- site access ---

/** Content scripts run only where the user has granted access. */
async function syncContentScripts(): Promise<void> {
  const matches = (await chrome.permissions.getAll()).origins ?? []
  const [current] = await chrome.scripting.getRegisteredContentScripts({ ids: ['detector'] })
  if (!matches.length) { if (current) await chrome.scripting.unregisterContentScripts({ ids: ['detector'] }); return }
  const script: chrome.scripting.RegisteredContentScript = { id: 'detector', matches, js: ['content.js'], allFrames: true, runAt: 'document_idle' }
  await (current ? chrome.scripting.updateContentScripts([script]) : chrome.scripting.registerContentScripts([script]))
}
const syncQuietly = () => { syncContentScripts().catch((e: unknown) => { console.warn('content script registration failed', e) }) }
chrome.runtime.onInstalled.addListener(syncQuietly)
chrome.runtime.onStartup.addListener(syncQuietly)
chrome.permissions.onAdded.addListener(syncQuietly)
chrome.permissions.onRemoved.addListener(syncQuietly)
