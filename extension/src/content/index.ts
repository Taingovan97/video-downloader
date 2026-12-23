import { formatLabel } from '../detection/logic'
import type { ContentRequest, Player, ProtocolError, Resolution, VideoFormat } from '../types'

const MAX_BLOB = 512 * 1_048_576
const CSS = `
:host{all:initial}
.box{position:absolute;top:0;right:0;font:13px/1.4 system-ui,sans-serif;color:#1c2024;pointer-events:auto;text-align:right}
button{font:inherit;cursor:pointer;border:1px solid #0003;border-radius:6px;background:#fff;color:inherit;padding:5px 10px}
button:hover{background:#eef4ff}button:focus-visible{outline:2px solid #2563eb;outline-offset:1px}
.menu{margin-top:4px;background:#fff;border:1px solid #0003;border-radius:8px;box-shadow:0 6px 20px #0004;padding:6px;text-align:left;width:300px;max-height:280px;overflow:auto;box-sizing:border-box}
.menu button{display:block;width:100%;text-align:left;border:0}.menu p{margin:6px 8px}select{font:inherit;margin:4px 8px;max-width:270px}
@media(prefers-color-scheme:dark){.box{color:#e8eaed}button,.menu{background:#202327;border-color:#fff3}button:hover{background:#2d3748}select{background:#202327;color:inherit}}`

async function send<T>(m: ContentRequest): Promise<T> {
  let r: { value?: T; error?: ProtocolError } | undefined
  try { r = await chrome.runtime.sendMessage(m) } catch { /* the extension was reloaded or removed */ }
  if (!r) throw { code: 'EXTENSION_RELOADED', message: 'StreamCatch was updated. Reload this page.', retryable: false } satisfies ProtocolError
  if (r.error) throw r.error
  return r.value as T
}

const encrypted = new WeakSet<HTMLVideoElement>()

async function describe(v: HTMLVideoElement, id: string): Promise<Player> {
  const src = v.currentSrc || v.src
  const p: Player = { id, kind: 'none', src, duration: Number.isFinite(v.duration) ? v.duration : null, encrypted: encrypted.has(v) || v.mediaKeys !== null }
  if (/^https?:/.test(src)) p.kind = 'http'
  else if (src.startsWith('blob:')) {
    // A complete Blob can be fetched; a MediaSource URL cannot. Only the headers are read here.
    try {
      const r = await fetch(src)
      p.kind = 'blob'
      p.blobSize = Number(r.headers.get('content-length')) || undefined
      await r.body?.cancel()
    } catch { p.kind = 'mse' }
  } else if (v.srcObject) p.kind = 'mse'
  return p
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

  constructor(private readonly video: HTMLVideoElement, private readonly id: string) {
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
    const usable = this.video.isConnected && r.width >= 200 && r.height >= 100
    if (!usable) { this.host.remove(); this.close(); return }
    const parent = document.fullscreenElement?.contains(this.video) && document.fullscreenElement !== this.video ? document.fullscreenElement : document.documentElement
    if (this.host.parentNode !== parent) parent.append(this.host)
    this.host.style.left = `${r.right + scrollX - 8}px`
    this.host.style.top = `${r.top + scrollY + 8}px`
  }

  close() { this.generation++; this.menu?.remove(); this.menu = null }

  private text(message: string, state: string) { this.menu?.replaceChildren(el('p', message, { 'data-sc-state': state, role: 'status' })) }

  private async show(refresh = false) {
    this.close()
    const mine = this.generation
    this.menu = el('div', '', { class: 'menu' })
    this.box.append(this.menu)
    this.text('Looking for available formats…', 'loading')
    try {
      const player = await describe(this.video, this.id)
      const r = await send<Resolution>({ type: 'RESOLVE_PLAYER', player, refresh })
      if (mine !== this.generation) return // the player changed or the menu was closed meanwhile
      if (r.type === 'error') this.text(r.error.message, r.error.code)
      else if (r.type === 'blob') this.blob(player)
      else this.formats(r)
    } catch (e) {
      if (mine === this.generation) this.text((e as ProtocolError).message, (e as ProtocolError).code)
    }
  }

  private formats(r: Extract<Resolution, { type: 'asset' }>) {
    const audio = r.meta.formats.filter(f => !f.hasVideo)
    const select = el('select', '', { 'aria-label': 'Sound track', 'data-sc': 'audio' })
    if (audio.length > 1) for (const a of audio) select.append(el('option', `Sound: ${a.audioLanguage ?? 'unknown language'}`, { value: a.id }))
    const button = (f: VideoFormat) => {
      const b = el('button', formatLabel(f), { 'data-sc-format': f.id })
      this.trusted(b, () => void this.start(r.url, f, select.value))
      return b
    }
    const again = el('button', '↻ Refresh', { 'data-sc': 'refresh' })
    this.trusted(again, () => void this.show(true))
    this.menu?.replaceChildren(...(audio.length > 1 ? [select] : []), ...r.meta.formats.map(button), again)
  }

  private async start(url: string, f: VideoFormat, audio: string) {
    this.text('Starting…', 'starting')
    try {
      const { jobId } = await send<{ jobId: string }>({ type: 'DOWNLOAD', url, formatId: f.id, ...(f.requiresMerge && audio ? { audioFormatId: audio } : {}) })
      this.text('Download started. You can close this page.', 'started')
      this.menu?.setAttribute('data-sc-job', jobId)
    } catch (e) { this.text((e as ProtocolError).message, (e as ProtocolError).code) }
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
    this.menu?.replaceChildren(el('p', 'This video exists only inside this page. Keep the tab open while the browser saves it; it will not appear in StreamCatch downloads.', { 'data-sc-state': 'blob' }), b)
  }
}

const overlays = new Map<HTMLVideoElement, Overlay>()
let serial = 0
const track = (v: HTMLVideoElement) => {
  let o = overlays.get(v)
  if (!o) { overlays.set(v, o = new Overlay(v, String(++serial))); resize.observe(v) }
  return o
}
let frame = 0
const placeAll = () => { frame ||= requestAnimationFrame(() => {
  frame = 0
  for (const [v, o] of overlays) { o.place(); if (!v.isConnected) { overlays.delete(v); resize.unobserve(v) } }
}) }
const resize = new ResizeObserver(placeAll)
const scan = (n: Node) => {
  if (n instanceof HTMLVideoElement) track(n)
  else if (n instanceof Element) n.querySelectorAll('video').forEach(track)
}

scan(document.documentElement)
new MutationObserver(records => { for (const r of records) r.addedNodes.forEach(scan); if (overlays.size) placeAll() }).observe(document.documentElement, { childList: true, subtree: true })
// Media events do not bubble but can be captured, which also covers replaced sources.
document.addEventListener('emptied', e => { if (e.target instanceof HTMLVideoElement) overlays.get(e.target)?.close() }, true)
document.addEventListener('loadedmetadata', e => { if (e.target instanceof HTMLVideoElement) { track(e.target); placeAll() } }, true)
document.addEventListener('encrypted', e => { if (e.target instanceof HTMLVideoElement) encrypted.add(e.target) }, true)
for (const t of ['scroll', 'resize', 'fullscreenchange']) addEventListener(t, placeAll, { capture: true, passive: true })
void send({ type: 'DOCUMENT_READY' }).catch(() => undefined)
placeAll()
