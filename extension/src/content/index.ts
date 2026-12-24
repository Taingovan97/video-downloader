import { groupFormats, labelIn, manifestKind, soundFor, soundtracks } from '../detection/logic'
import { pageKey } from '../detection/page'
import { cleanTitle, isProviderPage, providerVideo } from '../providers/youtube'
import type { ContentRequest, Player, ProtocolError, Resolution, SiteState, VideoFormat, Metadata } from '../types'

const MAX_BLOB = 512 * 1_048_576
const CSS = `
:host{all:initial}
.box{position:absolute;top:0;right:0;font:13px/1.4 system-ui,sans-serif;color:#1c2024;pointer-events:auto;text-align:right}
button{font:inherit;white-space:nowrap;cursor:pointer;border:1px solid #0003;border-radius:6px;background:#fff;color:inherit;padding:5px 10px}
button:hover{background:#eef4ff}button:focus-visible{outline:2px solid #2563eb;outline-offset:1px}
.menu{margin-top:4px;background:#fff;border:1px solid #0003;border-radius:8px;box-shadow:0 6px 20px #0004;padding:6px;text-align:left;width:300px;max-height:280px;overflow:auto;box-sizing:border-box}
.menu button{white-space:normal;display:block;width:100%;text-align:left;border:0}.menu p{margin:6px 8px}.row{display:flex;align-items:stretch}.row>button:first-child{flex:1}.row .more{width:auto;white-space:nowrap;color:#1d4ed8;font-size:12px}.variants{margin-left:12px;border-left:2px solid #8884}.variants[hidden]{display:none}.best{font-weight:600;font-size:11px;color:#166534}.foot{border-top:1px solid #8884;margin-top:4px;padding-top:4px;font-size:12px}select{font:inherit;margin:4px 8px;max-width:270px}
@media(prefers-color-scheme:dark){.box{color:#e8eaed}button,.menu{background:#202327;border-color:#fff3}button:hover{background:#2d3748}.row .more{color:#93c5fd}.best{color:#86efac}select{background:#202327;color:inherit}}`

async function send<T>(m: ContentRequest): Promise<T> {
  let r: { value?: T; error?: ProtocolError } | undefined
  // Chrome may stop the service worker before it answers. Repeating is safe: a download carries the key of its click.
  // An extension that was reloaded or removed has no ID any more.
  for (let i = 0; !r && i < 2 && (chrome.runtime as typeof chrome.runtime | undefined)?.id; i++) try { r = await chrome.runtime.sendMessage(m) } catch { /* no answer */ }
  if (!r) throw { code: 'EXTENSION_RELOADED', message: 'StreamCatch was updated. Reload this page.', retryable: false } satisfies ProtocolError
  if (r.error) throw r.error
  return r.value as T
}

const encrypted = new WeakSet<HTMLVideoElement>()
const inView = new WeakSet<HTMLVideoElement>()

/** An emptied element keeps its last address, so its network state decides. */
const sourceOf = (v: HTMLVideoElement) => v.networkState === HTMLMediaElement.NETWORK_EMPTY ? '' : v.currentSrc || v.src
const sources = new WeakMap<HTMLVideoElement, { src: string; startedAt: number; kind?: Promise<Pick<Player, 'kind' | 'blobSize'>> }>()
/** Remembers when the present source of a player was set. */
function source(v: HTMLVideoElement) {
  let s = sources.get(v)
  if (!s || s.src !== sourceOf(v)) sources.set(v, s = { src: sourceOf(v), startedAt: Date.now() })
  return s
}

async function classify(v: HTMLVideoElement, src: string): Promise<Pick<Player, 'kind' | 'blobSize'>> {
  if (/^https?:/.test(src)) return { kind: 'http' }
  if (!src.startsWith('blob:')) return { kind: v.srcObject ? 'mse' : 'none' }
  // A complete Blob can be fetched; a MediaSource URL cannot. Only the headers are read here.
  try {
    const r = await fetch(src)
    await r.body?.cancel()
    return { kind: 'blob', blobSize: Number(r.headers.get('content-length')) || undefined }
  } catch { return { kind: 'mse' } }
}

const PREVIEW = 'ytd-video-preview, #inline-preview-player, #video-preview'
const onProvider = isProviderPage(location.href)
/** On a provider's site only the video named in the address can be identified. Hover previews show other videos. */
const known = (v: HTMLVideoElement) => !onProvider || providerVideo(location.href) !== null && !v.closest(PREVIEW)

/** Everything except the kind is read before the first await, so the result describes the moment of the call. */
async function describe(v: HTMLVideoElement): Promise<Player> {
  const s = source(v)
  const label = v.title || v.closest('figure')?.querySelector('figcaption')?.textContent || ''
  const p: Player = { kind: 'none', src: s.src, duration: Number.isFinite(v.duration) ? v.duration : null, encrypted: encrypted.has(v) || v.mediaKeys !== null,
    startedAt: s.startedAt, visible: inView.has(v), poster: /^https?:/.test(v.poster) ? v.poster : '', label: label.trim().slice(0, 200) }
  if (onProvider) return known(v) ? { ...p, kind: 'provider', src: providerVideo(location.href)!, label: cleanTitle(document.title).slice(0, 200) } : p
  s.kind ??= classify(v, s.src)
  return Object.assign(p, await s.kind)
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', attrs: Record<string, string> = {}) => {
  const e = document.createElement(tag)
  e.textContent = text
  for (const [k, x] of Object.entries(attrs)) e.setAttribute(k, x)
  return e
}

class Overlay {
  private readonly host = document.createElement('div')
  private readonly box = el('div', '', { class: 'box' })
  private menu: HTMLElement | null = null
  private generation = 0
  /** Hidden by the user until the page changes. */
  hidden = false

  constructor(private readonly video: HTMLVideoElement) {
    this.host.style.cssText = 'position:absolute;width:0;height:0;z-index:2147483646;pointer-events:none'
    const root = this.host.attachShadow({ mode: 'closed' })
    const open = el('button', '⬇ Download this video', { 'data-sc': 'open', 'aria-haspopup': 'true' })
    this.trusted(open, () => { if (this.menu) this.close(); else void this.show() })
    this.box.append(open)
    this.box.addEventListener('keydown', e => { if (e.key === 'Escape') { this.close(); open.focus() } })
    root.append(el('style', CSS), this.box)
  }

  /** Ignores events that page scripts synthesize. */
  private trusted(b: HTMLElement, f: () => void) {
    b.addEventListener('click', e => { e.stopPropagation(); if (e.isTrusted) f() })
  }

  place() {
    const r = this.video.getBoundingClientRect()
    const usable = enabled && !this.hidden && known(this.video) && this.video.isConnected && r.width >= 200 && r.height >= 100
    if (!usable) { this.remove(); return }
    const parent = document.fullscreenElement?.contains(this.video) && document.fullscreenElement !== this.video ? document.fullscreenElement : document.documentElement
    if (this.host.parentNode !== parent) parent.append(this.host)
    this.host.style.left = `${r.right + scrollX - 8}px`
    this.host.style.top = `${r.top + scrollY + 8}px`
  }

  remove() { this.host.remove(); this.close() }

  close() { this.generation++; this.menu?.remove(); this.menu = null }

  private fill(...content: HTMLElement[]) {
    const foot = el('div', '', { class: 'foot' })
    const hide = el('button', 'Hide this button', { 'data-sc': 'hide' }), off = el('button', `Turn off on ${location.hostname || 'this site'}`, { 'data-sc': 'off' })
    this.trusted(hide, () => { this.hidden = true; this.remove() })
    this.trusted(off, () => { send({ type: 'DISABLE_SITE' }).catch((e: unknown) => { this.fail(e) }) })
    foot.append(hide, off)
    this.menu?.replaceChildren(...content, foot)
  }

  private text(message: string, state: string) { this.fill(el('p', message, { 'data-sc-state': state, role: 'status' })) }

  private fail(e: unknown) { this.text((e as ProtocolError).message, (e as ProtocolError).code) }

  private async show(refresh = false) {
    this.close()
    const mine = this.generation
    this.menu = el('div', '', { class: 'menu' })
    this.box.append(this.menu)
    this.text('Looking for available formats…', 'loading')
    try {
      await reported() // the service worker must know about earlier navigations first
      const player = await describe(this.video)
      const r = await send<Resolution>({ type: 'RESOLVE_PLAYER', player, refresh })
      if (mine !== this.generation) return // the player changed or the menu was closed meanwhile
      if (r.type === 'error') this.text(r.error.message, r.error.code)
      else if (r.type === 'blob') this.blob(player)
      else this.formats(r)
    } catch (e) {
      if (mine === this.generation) this.fail(e)
    }
  }

  private formats(r: Extract<Resolution, { type: 'asset' }>) {
    const tracks = soundtracks(r.meta)
    const select = el('select', '', { 'aria-label': 'Sound track', 'data-sc': 'audio' })
    for (const t of tracks) select.append(el('option', `Sound: ${t.label}`, { value: t.id }))
    const button = (f: VideoFormat) => {
      const b = el('button', labelIn(r.meta, f), { 'data-sc-format': f.id })
      this.trusted(b, () => void this.start(r.url, r.meta, f, select.value))
      return b
    }
    const rows = groupFormats(r.meta.formats).flatMap(g => {
      const [main, ...others] = g.formats.map(button), row = el('div', '', { class: 'row' })
      row.append(main!)
      if (g.recommended) main!.append(' ', el('span', 'Recommended', { class: 'best', 'data-sc': 'recommended' }))
      if (!others.length) return [row]
      const list = el('div', '', { class: 'variants' }), more = el('button', `${others.length} more`, { class: 'more', 'data-sc': 'more', 'aria-expanded': 'false', 'aria-label': `${others.length} more formats: ${g.label}` })
      list.hidden = true
      list.append(...others)
      this.trusted(more, () => { list.hidden = !list.hidden; more.setAttribute('aria-expanded', String(!list.hidden)) })
      row.append(more)
      return [row, list]
    })
    const again = el('button', '↻ Refresh', { 'data-sc': 'refresh' })
    this.trusted(again, () => void this.show(true))
    const note = el('p', 'Other qualities may exist. To see them, open StreamCatch in the toolbar and allow access to the media host.', { 'data-sc': 'incomplete' })
    this.fill(...(r.incomplete ? [note] : []), ...(tracks.length > 1 && r.meta.formats.some(f => f.requiresMerge) ? [select] : []), ...rows, again)
  }

  private async start(url: string, meta: Metadata, f: VideoFormat, track: string) {
    this.text('Starting…', 'starting')
    const audioFormatId = soundFor(meta, f, track)
    try {
      const { jobId } = await send<{ jobId: string }>({ type: 'DOWNLOAD', intent: crypto.getRandomValues(new Uint32Array(4)).join('-'), url, formatId: f.id, ...(audioFormatId ? { audioFormatId } : {}) })
      this.text('Download started. You can close this page.', 'started')
      this.menu?.setAttribute('data-sc-job', jobId)
    } catch (e) { this.fail(e) }
  }

  /** The browser saves the Blob itself. The page must stay open, and no worker job is involved. */
  private blob(p: Player) {
    if (p.blobSize && p.blobSize > MAX_BLOB) { this.text('This in-page file is too large to save from the browser.', 'BLOB_TOO_LARGE'); return }
    const b = el('button', 'Save with the browser', { 'data-sc': 'blob' })
    this.trusted(b, () => {
      const a = el('a', '', { href: p.src, download: 'video.mp4' })
      a.click()
      this.text('Saving with the browser. Keep this tab open until it finishes.', 'blob-started')
    })
    this.fill(el('p', 'This video exists only inside this page. Keep the tab open while the browser saves it; it will not appear in StreamCatch downloads.', { 'data-sc-state': 'blob' }), b)
  }
}

// --- detection ---

let enabled = false
const overlays = new Map<HTMLVideoElement, Overlay>()

let frame = 0
const placeAll = () => { frame ||= requestAnimationFrame(() => {
  frame = 0
  for (const o of overlays.values()) o.place()
}) }
/** Runs at once: a button must not outlive its player while the page draws no frames. */
function dropRemoved() {
  for (const [v, o] of overlays) if (!v.isConnected) {
    o.remove()
    overlays.delete(v)
    resize.unobserve(v)
    view.unobserve(v)
    report()
  }
}
const resize = new ResizeObserver(placeAll)
const view = new IntersectionObserver(entries => {
  for (const e of entries) if (e.isIntersecting) inView.add(e.target as HTMLVideoElement); else inView.delete(e.target as HTMLVideoElement)
  report()
})

function track(v: HTMLVideoElement) {
  if (overlays.has(v)) return
  source(v)
  overlays.set(v, new Overlay(v))
  resize.observe(v)
  view.observe(v)
  report()
}

const roots = new WeakSet<Node>()
/** Watches a document or shadow root. Neither mutations nor media events cross a shadow boundary. */
function watch(root: Document | ShadowRoot) {
  if (roots.has(root)) return
  roots.add(root)
  new MutationObserver(records => {
    for (const r of records) r.addedNodes.forEach(scan)
    if (!overlays.size) return
    if (onProvider && records.some(r => r.target.nodeName === 'TITLE')) report() // the title follows the address
    dropRemoved()
    placeAll()
  }).observe(root, { childList: true, subtree: true })
  const on = (type: string, f: (v: HTMLVideoElement) => void) => { root.addEventListener(type, e => { if (e.target instanceof HTMLVideoElement) { track(e.target); f(e.target) } }, { capture: true, passive: true }) }
  // Media events do not bubble but can be captured, which also covers replaced sources.
  // Late images and styles move players without any event of their own, but they change the height of the page.
  resize.observe(root instanceof Document ? root.documentElement : root.host)
  if (root instanceof Document) resize.observe(root.body)
  on('emptied', v => { source(v); overlays.get(v)?.close(); report() })
  on('loadstart', v => { source(v); report() })
  for (const t of ['loadedmetadata', 'durationchange']) on(t, () => { placeAll(); report() })
  on('encrypted', v => { encrypted.add(v); report() })
  root.addEventListener('scroll', placeAll, { capture: true, passive: true })
  // Frames report their size only after they were laid out.
  root.addEventListener('load', e => { if (e.target instanceof HTMLIFrameElement) report() }, { capture: true, passive: true })
  root.childNodes.forEach(scan)
}

function enter(e: Element, retries: number[] = [500, 1500, 5000]) {
  const root = chrome.dom.openOrClosedShadowRoot(e as HTMLElement)
  if (root) watch(root)
  // Custom elements may receive their shadow root long after they were inserted, and nothing announces it.
  else if (e.localName.includes('-') && retries.length) setTimeout(() => { if (e.isConnected) enter(e, retries.slice(1)) }, retries[0])
}
function scan(n: Node) {
  if (!(n instanceof Element)) return
  for (const e of [n, ...n.querySelectorAll('*')]) {
    if (e instanceof HTMLVideoElement) track(e)
    else if (e instanceof HTMLIFrameElement) report()
    else if (e instanceof HTMLElement) enter(e)
  }
}

// --- reports to the service worker ---

let chain: Promise<unknown> = Promise.resolve()
/** Messages are delivered one after another, so a navigation is always known before what follows it. */
const ordered = (f: () => Promise<unknown>) => { chain = chain.then(f).catch(() => undefined); return chain }

/** Visible frames of other sites. They may be out of reach. */
const foreignFrames = () => [...document.querySelectorAll('iframe')].flatMap(f => {
  const r = f.getBoundingClientRect()
  try { const u = new URL(f.src); return r.width >= 200 && r.height >= 100 && /^https?:$/.test(u.protocol) && u.origin !== location.origin ? u.origin : [] } catch { return [] }
})

// Chrome reports requests only for hosts that the extension may access, and most sites keep their media on another one.
// The page's own resource timing names those requests as well, though without their type.
let manifests: { url: string; at: number }[] = []
const foreign = new Map<string, number>()
function noteRequests(entries: PerformanceEntryList) {
  if (onProvider) return // videos are known by the address there
  for (const e of entries as PerformanceResourceTiming[]) {
    if (e.initiatorType !== 'xmlhttprequest' && e.initiatorType !== 'fetch' || e.responseStatus >= 400 || !/^https?:/.test(e.name)) continue
    const { origin } = new URL(e.name)
    if (origin === location.origin) continue
    foreign.set(origin, (foreign.get(origin) ?? 0) + 1)
    if (manifestKind(e.name, '')) { manifests = [...manifests, { url: e.name, at: performance.timeOrigin + e.startTime }].slice(-50); report() }
  }
}
const requests = new PerformanceObserver(l => { noteRequests(l.getEntries()) })
/** Origins that the page streams from: several requests, the busiest first. */
const mediaHosts = () => [...foreign].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([o]) => o)

let last = '', timer = 0
async function flush() {
  if (!enabled) return
  noteRequests(requests.takeRecords())
  const sent = manifests
  manifests = []
  const players = await Promise.all([...overlays.keys()].filter(v => v.isConnected).map(describe))
  const message: ContentRequest = { type: 'PLAYERS', players: players.filter(p => p.kind !== 'none'), frames: [...new Set(foreignFrames())], manifests: sent, mediaHosts: players.some(p => p.kind === 'mse') ? mediaHosts() : [] }
  const text = JSON.stringify(message)
  if (text === last) return
  last = text
  try { await send(message) } catch { last = ''; manifests = [...sent, ...manifests] }
}
function report() { if (enabled) timer ||= setTimeout(() => { timer = 0; void ordered(flush) }, 120) as unknown as number }
/** Sends what is still waiting and resolves once it was received. */
const reported = () => { clearTimeout(timer); timer = 0; return ordered(flush) }

let page = pageKey(location.href), video = providerVideo(location.href)
navigation.addEventListener('currententrychange', () => {
  const now = pageKey(location.href), at = Date.now()
  if (now === page) return
  page = now
  if (onProvider && providerVideo(location.href) !== video) {
    video = providerVideo(location.href)
    for (const o of overlays.values()) o.close() // the player may keep its element and source for a moment
  }
  const present = Promise.all([...overlays.keys()].map(describe))
  for (const o of overlays.values()) o.hidden = false
  if (!enabled) return
  void ordered(async () => send({ type: 'NAVIGATED', at, players: await present }))
  placeAll()
  report()
})

function apply(on: boolean) {
  enabled = on
  last = ''
  if (!on) { for (const o of overlays.values()) o.remove(); return }
  placeAll()
  report()
}
const start = () => ordered(async () => { apply(await send<boolean>({ type: 'DOCUMENT_READY' })) })

chrome.runtime.onMessage.addListener((m: SiteState | { type: 'PING' }, _sender, reply) => {
  if (m.type === 'SITE_STATE' && m.enabled !== enabled) { if (m.enabled) void start(); else apply(false) }
  reply(true)
})
addEventListener('pagehide', e => { void send({ type: 'DOCUMENT_HIDDEN', persisted: e.persisted }).catch(() => undefined) })
addEventListener('pageshow', e => { if (e.persisted) void start() })
for (const t of ['resize', 'fullscreenchange']) addEventListener(t, placeAll, { capture: true, passive: true })

const begin = () => { watch(document); requests.observe({ type: 'resource', buffered: true }); void start() }
if ((document as Document & { prerendering?: boolean }).prerendering) document.addEventListener('prerenderingchange', begin, { once: true })
else begin()
