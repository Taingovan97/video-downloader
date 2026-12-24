import type { Asset, Doc, PageItem, Player, Resolution, SourceKind } from '../types'
import { matchPlayer, sameVideo, withoutChildren } from './logic'

const MAX_ASSETS = 60
/** Sites may fetch the next manifest shortly before they change the address. */
const PREFETCH_MS = 2000
/** Chrome may stamp a request slightly before the navigation in the same script. */
const SAME_INSTANT_MS = 50

export const withoutAnchor = (url: string) => url.split('#', 1)[0]!
/** Players whose video is known by its address alone, without a manifest. */
const addressed = (p: Player) => p.kind === 'http' || p.kind === 'provider'
const near = (a: number | null | undefined, b: number | null | undefined) => a != null && b != null && Math.abs(a - b) <= 1

export const newDoc = (tabId: number, frameId: number): Doc =>
  ({ tabId, frameId, url: '', title: '', since: 0, active: true, assets: [], players: [], blockedFrames: [], navigations: [], offered: {} })

/** Identifies the page within a document. Anchors do not change it, client-side routes do. */
export function pageKey(url: string): string {
  const hash = url.indexOf('#')
  return hash < 0 || /^#!?\//.test(url.slice(hash)) ? url : url.slice(0, hash)
}

/** Records a manifest request. `at` is the time of the request, not of its response. */
export function observe(d: Doc, address: string, kind: SourceKind, at: number): void {
  const url = withoutAnchor(address), known = d.assets.find(a => a.url === url)
  if (known) {
    known.seenAt = Math.max(known.seenAt, at)
    delete known.retired
  } else d.assets.push({ url, kind, seenAt: at })
  if (d.assets.length > MAX_ASSETS) d.assets.splice(0, d.assets.length - MAX_ASSETS)
}

/** Starts a new page in the same document. `players` are those present at that moment. */
export function navigate(d: Doc, at: number, players: Player[]): void {
  if (at <= d.since) return
  const present = [...d.players, ...players]
  const kept = new Set(players.flatMap(p => { const r = resolve(d, p); return addressed(p) ? withoutAnchor(p.src) : r.type === 'asset' ? r.url : [] }))
  const durations = new Set([...d.navigations.at(-1)?.durations ?? [], ...present.flatMap(p => p.duration ?? [])])
  d.navigations = [...d.navigations, { at, durations: [...durations].slice(-20), used: [...usedBy(d, present)] }].slice(-20)
  d.offered = Object.fromEntries(Object.entries(d.offered).filter(([url]) => kept.has(withoutAnchor(url))))
  d.since = at
}

/** Replaces the players of a document and retires manifests that only a removed player used. */
export function setPlayers(d: Doc, players: Player[], blockedFrames: string[]): void {
  const used = (list: Player[]) => new Set(list.flatMap(p => { const r = resolve(d, p); return r.type === 'asset' ? r.url : [] }))
  const before = used(d.players.filter(p => !players.some(q => q.src === p.src))), after = used(players)
  for (const a of d.assets) if (before.has(a.url) && !after.has(a.url)) a.retired = true
  d.players = players
  d.blockedFrames = blockedFrames
}

/** Whether a player may be linked to a manifest, judged by time only: it must have been requested during the page on
 *  which the player got its source, or as `prefetched` shortly before it. */
function possible(d: Doc, p: Player, a: Asset, prefetched = true): boolean {
  if (p.kind !== 'mse') return p.kind === 'http' && withoutAnchor(p.src) === a.url
  const from = d.navigations.findLast(n => n.at <= p.startedAt)
  if (!from || a.seenAt >= from.at || a.seenAt >= from.at - SAME_INSTANT_MS && !from.used.includes(a.url)) return true
  return prefetched && a.seenAt >= from.at - PREFETCH_MS && !from.used.includes(a.url) && !from.durations.some(x => near(x, a.meta?.duration))
}

/** The manifests to compare a player with. Older candidates count only if none of its own page fits. */
function candidates(d: Doc, p: Player): Asset[] {
  const all = withoutChildren(d.assets).filter(a => possible(d, p, a))
  const own = all.filter(a => !a.retired && possible(d, p, a, false))
  return own.some(a => near(p.duration, a.meta?.duration)) || !all.some(a => near(p.duration, a.meta?.duration)) ? own : all
}

const usedBy = (d: Doc, players: Player[]) =>
  new Set(players.flatMap(p => candidates(d, p).filter(a => p.kind === 'http' || near(p.duration, a.meta?.duration)).map(a => a.url)))

/** Assets of the current page: requested since the last navigation, used by a player, or not yet compared with one. */
export function relevant(d: Doc): Asset[] {
  const used = usedBy(d, d.players)
  return withoutChildren(d.assets).filter(a => !a.retired && a.seenAt >= d.since || used.has(a.url)
    || !a.meta && !a.error && !a.retired && d.players.some(p => possible(d, p, a)))
}

export const resolve = (d: Doc, p: Player): Resolution => matchPlayer(p, candidates(d, p))

/** The videos of a tab, one entry per logical asset across all its frames. */
export function pageItems(docs: [string, Doc][]): PageItem[] {
  const items = new Map<string, PageItem>()
  const add = (i: PageItem) => { const k = sameVideo(i.url, i.meta); if (!items.has(k)) items.set(k, i) }
  for (const [documentId, d] of docs) {
    if (!d.active) continue
    for (const a of relevant(d)) {
      if (!a.meta && !a.error) continue
      const p = d.players.find(q => { const r = resolve(d, q); return r.type === 'asset' && r.url === a.url })
      add({ documentId, url: a.url, kind: a.kind === 'dash' ? 'dash' : 'hls', title: p?.label || d.title || a.meta?.title || '', duration: a.meta?.duration ?? null, poster: p?.poster ?? '',
        ...(a.meta ? { meta: a.meta } : {}), ...(a.error ? { error: a.error } : {}) })
    }
    for (const p of d.players) {
      const url = withoutAnchor(p.src)
      if (p.encrypted || !addressed(p) && p.kind !== 'blob' || d.assets.some(a => a.url === url)) continue
      add({ documentId, url, kind: p.kind === 'http' ? 'direct' : p.kind as 'blob' | 'provider', title: p.label || d.title, duration: p.duration, poster: p.poster })
    }
  }
  return [...items.values()]
}

/** Counts what can be downloaded. */
export const badgeCount = (items: PageItem[]): number => items.filter(i => !i.error).length

/** Manifests are examined without being asked only for a player that the user can see. */
export function wantsDiscovery(d: Doc): boolean {
  const open = relevant(d).filter(a => !a.meta && !a.error)
  return d.active && open.some(a => d.players.some(p => p.visible && !p.encrypted && possible(d, p, a)))
}
