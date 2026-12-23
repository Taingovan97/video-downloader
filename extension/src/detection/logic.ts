import type { Asset, Job, Player, ProtocolError, Resolution, SourceKind, VideoFormat } from '../types'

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
  return assets.filter(a => !children.has(a.url) && !paths.has(withoutQuery(a.url)) && !seen.has(a.url) && seen.add(a.url))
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

function size(f: VideoFormat): string {
  const mb = (n: number) => { const v = n / 1_048_576; return `${v < 10 ? v.toFixed(1) : Math.round(v)} MB` }
  return f.fileSize ? mb(f.fileSize) : f.estimatedFileSize ? `about ${mb(f.estimatedFileSize)}` : 'size unknown'
}

export function formatLabel(f: VideoFormat): string {
  const fps = f.fps ? `${Math.round(f.fps)} fps` : null
  const hdr = f.dynamicRange && f.dynamicRange !== 'SDR' ? f.dynamicRange : null
  const parts = f.hasVideo
    ? [f.height === null ? 'Original quality' : f.width !== null && f.width < f.height ? `${f.width}×${f.height}` : `${f.height}p`, fps, hdr, f.videoCodec, f.hasAudio || f.requiresMerge ? 'with sound' : 'no sound', size(f)]
    : ['Audio only', f.audioLanguage, f.audioCodec, size(f)]
  return parts.filter(Boolean).join(' · ')
}

/** Revisions are contiguous, so a jump means that an event was missed and a new snapshot is needed. */
export function applyEvent(state: { revision: number; jobs: Job[] }, revision: number, job: Job): 'applied' | 'stale' | 'gap' {
  if (revision <= state.revision) return 'stale'
  if (revision > state.revision + 1) return 'gap'
  state.revision = revision
  const i = state.jobs.findIndex(j => j.id === job.id)
  if (i >= 0) state.jobs[i] = job
  else state.jobs.unshift(job)
  return 'applied'
}
