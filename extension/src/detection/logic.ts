import { DEFAULTS } from '../preferences'
import type { Asset, Job, Metadata, Origin, Player, Preferences, ProtocolError, Resolution, SourceKind, VideoFormat } from '../types'

const HLS = new Set(['application/vnd.apple.mpegurl', 'application/x-mpegurl', 'audio/mpegurl', 'audio/x-mpegurl'])

/** Recognizes playlists only. Segments and other media requests are never listed as videos. */
export function manifestKind(url: string, mime: string): SourceKind | null {
  const type = mime.split(';')[0]!.trim().toLowerCase()
  if (HLS.has(type)) return 'hls'
  if (type === 'application/dash+xml') return 'dash'
  let path: string
  try { path = new URL(url).pathname.toLowerCase() } catch { return null }
  if (path.endsWith('.m3u8')) return 'hls'
  if (path.endsWith('.mpd')) return 'dash'
  return null
}

const withoutQuery = (url: string) => url.split(/[?#]/, 1)[0]!

/** Parameters that only authorize a request. Anything else may identify the video. */
const SIGNATURE = /^(token|access_?token|auth_?key|sig|signature|hmac|expires?|expiry|policy|key-pair-id|hdn(ts|ea|tl)|x-(amz|goog)-.+)$/i
const identity = (url: string) => {
  try {
    const u = new URL(url)
    return JSON.stringify([u.origin, u.pathname, [...u.searchParams].filter(([k]) => !SIGNATURE.test(k)).sort()])
  } catch { return url }
}
/** Equal for the same video behind links that differ only in their signature. A token may also select the video, so the
 *  examined content has to agree as well: the exact duration, all formats and the paths of the child playlists. */
export const sameVideo = (url: string, m: Metadata | undefined): string =>
  m ? JSON.stringify([identity(url), m.duration, m.formats.map(f => f.id), m.relatedUrls.map(withoutQuery)]) : url

/** Of links to the same video, only the latest is kept, because older ones may have expired. */
function latest(assets: Asset[]): Asset[] {
  const best = new Map<string, Asset>()
  for (const a of assets) {
    const k = sameVideo(a.url, a.meta), b = best.get(k)
    if (!b || a.seenAt >= b.seenAt) best.set(k, a)
  }
  return assets.filter(a => best.get(sameVideo(a.url, a.meta)) === a)
}

/** One entry per logical asset: removes repeated URLs and playlists that belong to a known master. */
export function withoutChildren(assets: Asset[]): Asset[] {
  const children = new Set(assets.flatMap(a => a.meta?.relatedUrls ?? []))
  // Signed playlists hand out a new query on every request. The path alone identifies a child only
  // if the master uses each path once; otherwise the query carries identity and must match exactly.
  const paths = new Set(assets.flatMap(a => {
    const related = (a.meta?.relatedUrls ?? []).map(withoutQuery)
    return related.filter(p => p !== withoutQuery(a.url) && related.indexOf(p) === related.lastIndexOf(p))
  }))
  const seen = new Set<string>()
  return latest(assets.filter(a => !children.has(a.url) && !paths.has(withoutQuery(a.url)) && !seen.has(a.url) && seen.add(a.url)))
}

const fail = (code: string, message: string): Resolution => ({ type: 'error', error: { code, message, retryable: false } })
const PROTECTED = fail('PROTECTED_CONTENT', 'This video is protected and cannot be downloaded.')

/** Links a MediaSource player to a manifest only when exactly one has the player's duration. */
export function matchPlayer(p: Player, all: Asset[]): Resolution {
  if (p.kind === 'blob') return { type: 'blob', size: p.blobSize ?? null }
  if (p.encrypted) return PROTECTED
  const assets = withoutChildren(all)
  const matches = p.duration === null ? [] : assets.filter(a => a.meta?.duration != null && Math.abs(a.meta.duration - p.duration!) <= 1)
  if (matches.length === 1) return { type: 'asset', url: matches[0]!.url, meta: matches[0]!.meta! }
  if (matches.length > 1) return fail('AMBIGUOUS_PLAYER', 'Several videos on this page look alike. Open the StreamCatch menu in the toolbar to choose one.')
  const errors: ProtocolError[] = assets.flatMap(a => a.error ?? [])
  if (errors.some(e => e.code === 'PROTECTED_CONTENT')) return PROTECTED
  if (errors.length === 1 && assets.length === 1) return { type: 'error', error: errors[0]! }
  if (p.kind === 'none' || p.duration === null) return fail('NOT_READY', 'The video has not loaded yet. Start playback, then try again.')
  return fail('UNRESOLVED_BLOB', 'The source of this video could not be identified, so it cannot be downloaded.')
}

/** Whether a found playlist may be only one quality of a video whose master playlist could not be seen.
 *  `hosts` are match patterns of hosts that the page loads data from and that are out of reach. */
export function incomplete(url: string, m: Metadata, hosts: string[]): boolean {
  if (m.kind !== 'hls' || m.relatedUrls.length || !hosts.length) return false
  try { const u = new URL(url); return hosts.includes(`${u.protocol}//${u.hostname}/*`) } catch { return false }
}

/** Size of the file, including the sound that will be added. It is an estimate as soon as one part is. */
function size(f: VideoFormat, sound?: VideoFormat): string {
  const mb = (n: number) => { const v = n / 1_048_576; return `${v < 10 ? v.toFixed(1) : Math.round(v)} MB` }
  const parts = f.requiresMerge && sound ? [f, sound] : [f]
  if (!f.fileSize && !f.estimatedFileSize) return 'size unknown'
  const total = parts.reduce((n, x) => n + (x.fileSize ?? x.estimatedFileSize ?? 0), 0)
  return `${parts.every(x => x.fileSize) ? '' : 'about '}${mb(total)}`
}

const resolution = (f: VideoFormat) => f.height === null ? 'Original quality' : f.width !== null && f.width < f.height ? `${f.width}×${f.height}` : `${f.height}p`
const rate = (n: number | null) => !n ? null : n >= 1e6 ? `${(n / 1e6).toFixed(1)} Mbps` : `${Math.round(n / 1000)} kbps`

/** Type of the finished file: the preferred one if this format allows it, otherwise the usual one. */
export const fileType = (f: VideoFormat, p: Preferences): string | undefined => f.hasVideo && f.containers?.includes(p.container) ? p.container : f.containers?.[0]

export function formatLabel(f: VideoFormat, sound?: VideoFormat, type?: string): string {
  const fps = f.fps ? `${Math.round(f.fps)} fps` : null
  const hdr = f.dynamicRange && f.dynamicRange !== 'SDR' ? f.dynamicRange : null
  const parts = f.hasVideo
    ? [resolution(f), fps, hdr, f.videoCodec, type?.toUpperCase(), f.hasAudio || f.requiresMerge ? 'with sound' : 'no sound', rate(f.videoBitrate), size(f, sound), f.requiresMerge ? 'joined' : null]
    : ['Audio only', f.audioLanguage, f.audioCodec, type?.toUpperCase(), rate(f.audioBitrate), size(f)]
  return parts.filter(Boolean).join(' · ')
}

const CODECS = ['h264', 'vp9', 'av1', 'hevc']
const codecRank = (f: VideoFormat) => { const i = CODECS.indexOf(f.videoCodec ?? ''); return i < 0 ? CODECS.length : i }
const isHdr = (f: VideoFormat) => f.dynamicRange !== null && f.dynamicRange !== 'SDR'

export interface FormatGroup { label: string; formats: VideoFormat[]; recommended: boolean }
/** One group per resolution, highest first, then one per sound language. The first format of a group
 *  matches the preferences and then plays most widely. Preferences never hide a format; they decide what is recommended:
 *  the best group up to the preferred number of lines, or else the lowest one. */
export function groupFormats(formats: VideoFormat[], p: Preferences = DEFAULTS): FormatGroup[] {
  const groups = new Map<string, VideoFormat[]>()
  const video = formats.filter(f => f.hasVideo)
  for (const f of [...video, ...formats.filter(f => !f.hasVideo)]) {
    const label = f.hasVideo ? resolution(f) : ['Audio only', f.audioLanguage].filter(Boolean).join(' · ')
    groups.set(label, [...groups.get(label) ?? [], f])
  }
  const lines = (f: VideoFormat) => Math.min(f.width ?? Infinity, f.height ?? Infinity)
  const sizes = video.map(lines).filter(Number.isFinite), low = sizes.filter(n => !p.quality || n <= p.quality)
  const best = low.length ? Math.max(...low) : Math.min(...sizes)
  const suits = (f: VideoFormat) => 2 * Number(p.codec !== '' && f.videoCodec === p.codec) + Number(p.container !== '' && !!f.containers?.includes(p.container))
  return [...groups].map(([label, all]) => ({
    label,
    formats: all[0]!.hasVideo ? all.sort((a, b) => Number(isHdr(a)) - Number(isHdr(b)) || suits(b) - suits(a) || (b.fps ?? 0) - (a.fps ?? 0) || codecRank(a) - codecRank(b)) : all,
    recommended: all[0]!.hasVideo && (Number.isFinite(best) ? lines(all[0]!) === best : all.includes(video[0]!)),
  }))
}

const language = (code: string | null) => {
  if (!code) return 'unknown language'
  try { return `${new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code} (${code})` } catch { return code }
}
/** Sound tracks to choose from: the preferred language first, then the default. A provider offers each language in several encodings, which count as one
 *  track. In a manifest, tracks of one language may be different recordings, so all are kept. */
export function soundtracks(m: Metadata, preferred = ''): { id: string; label: string }[] {
  const near = (f: VideoFormat) => !preferred || !f.audioLanguage ? 0 : f.audioLanguage === preferred ? 2 : Number(f.audioLanguage.split('-')[0] === preferred.split('-')[0])
  const audio = m.formats.filter(f => !f.hasVideo).sort((a, b) => near(b) - near(a))
  const tracks = audio.filter((f, i) => m.kind !== 'provider' || audio.findIndex(x => x.audioLanguage === f.audioLanguage) === i), labels = numbered(tracks.map(f => language(f.audioLanguage)))
  return tracks.map((f, i) => ({ id: f.id, label: labels[i]! }))
}
/** The audio format to combine with `f` when the user chose `track`. */
export function soundFor(m: Metadata, f: VideoFormat, track: string): string | undefined {
  if (!f.requiresMerge || !track) return undefined
  if (m.kind !== 'provider') return !f.audioFormatIds || f.audioFormatIds.includes(track) ? track : undefined
  const of = (id: string) => m.formats.find(x => x.id === id)?.audioLanguage
  return f.audioFormatIds?.find(id => of(id) === of(track)) ?? track
}

/** The label in a menu, where the default sound is known. */
export function labelIn(m: Metadata, f: VideoFormat, p: Preferences = DEFAULTS): string {
  const label = (x: VideoFormat) => formatLabel(x, m.formats.find(a => a.id === x.audioFormatIds?.[0]), fileType(x, p))
  return numbered(m.formats.map(label))[m.formats.indexOf(f)] ?? label(f)
}
/** Some streams have formats that differ only in ways they do not state. A number tells them apart. */
const numbered = (labels: string[]) => labels.map((l, i) => labels.indexOf(l) === labels.lastIndexOf(l) ? l : `${l} · version ${labels.slice(0, i + 1).filter(x => x === l).length}`)

/** One list for the files that a page states for one player. By the HTML standard they are alternatives of one video; a file
 *  of another length is left out all the same. Of several playlists, which repeat each other, only the first counts.
 *  `origins` names the file of every format that does not belong to `url`, the address the video is listed under. */
export function joinSources(url: string, found: { url: string; meta: Metadata }[]): { meta: Metadata; origins: Record<string, Origin> } {
  const main = found[0]!.meta, origins: Record<string, Origin> = {}, formats: VideoFormat[] = []
  let playlist: Metadata | undefined
  found.forEach(({ url: from, meta }, i) => {
    if (main.duration !== null && meta.duration !== null && Math.abs(main.duration - meta.duration) > 1) return
    if (meta.kind !== 'direct') { if (playlist) return; playlist = meta }
    const name = (id: string) => i ? `${id}@${i}` : id
    for (const f of meta.formats) {
      formats.push({ ...f, id: name(f.id), ...(f.audioFormatIds ? { audioFormatIds: f.audioFormatIds.map(name) } : {}) })
      if (from !== url) origins[name(f.id)] = { url: from, formatId: f.id }
    }
  })
  const n = (x: number | null) => x ?? 0
  formats.sort((a, b) => Number(b.hasVideo) - Number(a.hasVideo) || (a.hasVideo ? n(b.height) - n(a.height) || n(b.fps) - n(a.fps) : 0))
  return { meta: { ...main, kind: playlist?.kind ?? main.kind, formats }, origins }
}

export interface JobList { revision: number; jobs: Job[]; total?: number }
/** Revisions are contiguous, so a jump means that an event was missed and a new snapshot is needed. The same holds for
 *  a job that is not loaded and older than others, because its place in the list is unknown. */
export function applyEvent(state: JobList, revision: number, job: Job): 'applied' | 'stale' | 'gap' {
  if (revision <= state.revision) return 'stale'
  if (revision > state.revision + 1) return 'gap'
  const i = state.jobs.findIndex(j => j.id === job.id), created = Date.parse(job.createdAt)
  if (i < 0 && state.jobs.some(j => Date.parse(j.createdAt) > created)) return 'gap'
  state.revision = revision
  if (i >= 0) state.jobs[i] = job
  else {
    state.jobs.unshift(job)
    if (state.total !== undefined) state.total++
  }
  return 'applied'
}
export function applyRemoval(state: JobList, revision: number, ids: string[]): 'applied' | 'stale' | 'gap' {
  if (revision <= state.revision) return 'stale'
  if (revision > state.revision + 1) return 'gap'
  state.revision = revision
  state.jobs = state.jobs.filter(j => !ids.includes(j.id))
  if (state.total !== undefined) state.total -= ids.length
  return 'applied'
}

/** 0 = running, 1 = waiting, 2 = finished. The worker lists jobs in this order as well. */
export const rank = (j: Job): number => ['COMPLETED', 'FAILED', 'CANCELLED'].includes(j.state) ? 2 : ['QUEUED', 'PAUSED', 'PENDING'].includes(j.state) ? 1 : 0
export const displayOrder = (jobs: Job[]): Job[] => [...jobs].sort((a, b) => rank(a) - rank(b) || Date.parse(b.createdAt) - Date.parse(a.createdAt))
/** Everything unfinished and the latest finished jobs. */
export const shortList = (jobs: Job[], finished = 3): Job[] => {
  const all = displayOrder(jobs)
  return [...all.filter(j => rank(j) < 2), ...all.filter(j => rank(j) === 2).slice(0, finished)]
}
/** Seconds until the transfer ends, or null if size or speed are unknown. */
export const remaining = (j: Job): number | null => j.speed && j.bytesTotal > j.bytesDone ? (j.bytesTotal - j.bytesDone) / j.speed : null
