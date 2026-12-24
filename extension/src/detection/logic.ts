import type { Asset, Job, Metadata, Player, ProtocolError, Resolution, SourceKind, VideoFormat } from '../types'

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

export function formatLabel(f: VideoFormat, sound?: VideoFormat): string {
  const fps = f.fps ? `${Math.round(f.fps)} fps` : null
  const hdr = f.dynamicRange && f.dynamicRange !== 'SDR' ? f.dynamicRange : null
  const parts = f.hasVideo
    ? [resolution(f), fps, hdr, f.videoCodec, f.hasAudio || f.requiresMerge ? 'with sound' : 'no sound', rate(f.videoBitrate), size(f, sound)]
    : ['Audio only', f.audioLanguage, f.audioCodec, rate(f.audioBitrate), size(f)]
  return parts.filter(Boolean).join(' · ')
}

const CODECS = ['h264', 'vp9', 'av1', 'hevc']
const codecRank = (f: VideoFormat) => { const i = CODECS.indexOf(f.videoCodec ?? ''); return i < 0 ? CODECS.length : i }
const isHdr = (f: VideoFormat) => f.dynamicRange !== null && f.dynamicRange !== 'SDR'

export interface FormatGroup { label: string; formats: VideoFormat[]; recommended: boolean }
/** One group per resolution, highest first, then one per sound language. The first format of a group plays most widely.
 *  The best group up to 1080p is recommended. */
export function groupFormats(formats: VideoFormat[]): FormatGroup[] {
  const groups = new Map<string, VideoFormat[]>()
  const video = formats.filter(f => f.hasVideo)
  for (const f of [...video, ...formats.filter(f => !f.hasVideo)]) {
    const label = f.hasVideo ? resolution(f) : ['Audio only', f.audioLanguage].filter(Boolean).join(' · ')
    groups.set(label, [...groups.get(label) ?? [], f])
  }
  const lines = (f: VideoFormat) => Math.min(f.width ?? Infinity, f.height ?? Infinity)
  const best = Math.max(...video.map(lines).filter(n => n <= 1080))
  return [...groups].map(([label, all]) => ({
    label,
    formats: all[0]!.hasVideo ? all.sort((a, b) => Number(isHdr(a)) - Number(isHdr(b)) || (b.fps ?? 0) - (a.fps ?? 0) || codecRank(a) - codecRank(b)) : all,
    recommended: all[0]!.hasVideo && (Number.isFinite(best) ? lines(all[0]!) === best : all.includes(video[0]!)),
  }))
}

const language = (code: string | null) => {
  if (!code) return 'unknown language'
  try { return `${new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code} (${code})` } catch { return code }
}
/** Sound tracks to choose from, default first. A provider offers each language in several encodings, which count as one
 *  track. In a manifest, tracks of one language may be different recordings, so all are kept. */
export function soundtracks(m: Metadata): { id: string; label: string }[] {
  const audio = m.formats.filter(f => !f.hasVideo)
  return audio.filter((f, i) => m.kind !== 'provider' || audio.findIndex(x => x.audioLanguage === f.audioLanguage) === i).map(f => ({ id: f.id, label: language(f.audioLanguage) }))
}
/** The audio format to combine with `f` when the user chose `track`. */
export function soundFor(m: Metadata, f: VideoFormat, track: string): string | undefined {
  if (!f.requiresMerge || !track) return undefined
  if (m.kind !== 'provider') return track
  const of = (id: string) => m.formats.find(x => x.id === id)?.audioLanguage
  return f.audioFormatIds?.find(id => of(id) === of(track)) ?? track
}

/** The label in a menu, where the default sound is known. */
export const labelIn = (m: Metadata, f: VideoFormat): string => formatLabel(f, m.formats.find(x => x.id === f.audioFormatIds?.[0]))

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
