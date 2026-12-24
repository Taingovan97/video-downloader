export type SourceKind = 'unknown' | 'direct' | 'hls' | 'dash' | 'provider'
export interface VideoFormat {
  id: string; sourceId: string; width: number | null; height: number | null; fps: number | null; container: string | null
  videoCodec: string | null; audioCodec: string | null; videoBitrate: number | null; audioBitrate: number | null; audioLanguage: string | null
  dynamicRange: string | null; hasVideo: boolean; hasAudio: boolean; requiresMerge: boolean; fileSize: number | null; estimatedFileSize: number | null
  protocol: string; available: boolean; audioFormatIds?: string[]
  /** File types that work with every sound this format can have, the usual one first. `mp3` means a conversion. */
  containers?: string[]
}
export interface Metadata { sourceId: string; kind: SourceKind; title: string; duration: number | null; formats: VideoFormat[]; relatedUrls: string[]; thumbnail?: string }
export interface ProtocolError { code: string; message: string; retryable: boolean }
export interface Envelope { v: 1; type: string; requestId: string; jobId?: string; revision?: number; payload?: Record<string, unknown>; error?: ProtocolError }
export type JobState = 'PENDING' | 'EXTRACTING' | 'QUEUED' | 'DOWNLOADING' | 'PAUSED' | 'MERGING' | 'VERIFYING' | 'COMPLETED' | 'FAILED' | 'CANCELLED'
export interface Job {
  id: string; state: JobState; attempts: number; bytesDone: number; bytesTotal: number; errorCode?: string; errorMessage?: string; retryable: boolean
  /** While downloading: the part being fetched and bytes per second. */
  stage?: 'video' | 'audio'; speed?: number
  /** The server cannot continue a partial file. */
  pauseBlocked?: boolean
  outputPath?: string; revision: number; createdAt: string; source: { title: string; pageUrl: string; thumbnail?: string }; plan: { width: number; height: number; audioLanguage: string; requiresMerge?: boolean }
}

/** What a content script can say about one player. `mse` means a MediaSource object URL, `blob` a complete readable Blob,
 *  `provider` a video known by its ID, with its canonical address in `src`. */
export interface Player {
  kind: 'http' | 'blob' | 'mse' | 'provider' | 'none'; src: string; duration: number | null; encrypted: boolean; blobSize?: number
  /** Wall-clock time at which this source was set. Compared with navigations and manifest requests. */
  startedAt: number
  visible: boolean; poster: string; label: string
  /** Further files that the page states for the same player (`<source>` elements). */
  sources?: string[]
}
/** A manifest requested by a document. `meta` or `error` is filled once the worker has examined it. */
export interface Asset { url: string; kind: SourceKind; seenAt: number; /** Its player is gone. Listed again only if a player matches it. */ retired?: boolean; meta?: Metadata; error?: ProtocolError }
/** Everything known about one document. `since` is the time of its latest same-document navigation, or 0.
 *  `navigations` keeps recent ones with the lengths and manifests of the videos shown before them, since players can outlive a page. */
export interface Doc {
  tabId: number; frameId: number; origin?: string; url: string; title: string; since: number; active: boolean; hiddenAt?: number
  assets: Asset[]; players: Player[]; blockedFrames: string[]; mediaHosts?: string[]; navigations: { at: number; durations: number[]; used: string[] }[]; offered: Record<string, string[]>
  /** Per listed video: formats that belong to another file stated for the same player. */
  origins?: Record<string, Record<string, Origin>>
}
export interface Origin { url: string; formatId: string }
/** One logical video on a page. */
export interface PageItem { documentId: string; url: string; kind: 'direct' | 'hls' | 'dash' | 'blob' | 'provider'; title: string; duration: number | null; poster: string; meta?: Metadata; error?: ProtocolError }
export type Resolution = { type: 'asset'; url: string; meta: Metadata; incomplete?: boolean } | { type: 'blob'; size: number | null } | { type: 'error'; error: ProtocolError }

export type ContentRequest =
  | { type: 'DOCUMENT_READY' }
  | { type: 'DOCUMENT_HIDDEN'; persisted: boolean }
  | { type: 'NAVIGATED'; at: number; players: Player[] }
  | { type: 'PLAYERS'; players: Player[]; frames: string[]; manifests: { url: string; at: number }[]; mediaHosts: string[] }
  | { type: 'RESOLVE_PLAYER'; player: Player; refresh?: boolean }
  | { type: 'DOWNLOAD'; /** Identifies the click, so a repeated message cannot start a second download. */ intent: string; url: string; formatId: string; audioFormatId?: string; container?: string }
  | { type: 'DISABLE_SITE' }
/** Sent to content scripts. */
export interface SiteState { type: 'SITE_STATE'; enabled: boolean }
export type PopupRequest =
  | { type: 'POPUP_STATE'; tabId: number; /** Without it the known state is returned and nothing is examined. */ examine?: 'missing' | 'all' }
  | { type: 'POPUP_FORMATS'; documentId: string; url: string }
  | { type: 'POPUP_DOWNLOAD'; documentId: string; url: string; formatId: string; audioFormatId?: string; container?: string }
  | { type: 'EXCLUDE'; host: string; excluded: boolean }
  | { type: 'DIAGNOSE' }
  | { type: 'SET_SITE'; tabId: number; enabled: boolean }
  | { type: 'JOB_ACTION'; action: JobAction; jobId: string }
  | { type: 'CLEAR_COMPLETED' }
  | { type: 'MORE_JOBS' }
  | { type: 'SETTINGS'; /** Without it the settings are only read. */ change?: Partial<WorkerSettings> }
export type JobAction = 'PAUSE_DOWNLOAD' | 'RESUME_DOWNLOAD' | 'CANCEL_DOWNLOAD' | 'RETRY_DOWNLOAD' | 'REMOVE_DOWNLOAD' | 'OPEN_FILE' | 'OPEN_FOLDER'
/** Owned by the worker. `speedLimit` is in bytes per second, 0 = unlimited. */
export interface WorkerSettings { downloadDir: string; maxConcurrent: number; maxRetries: number; speedLimit: number; /** 0 = keep finished entries for ever. */ historyDays: number }
/** Choices that only affect what is shown and preselected. Kept in the browser. */
export interface Preferences {
  /** Find videos at all. */ detect: boolean
  /** Highest number of lines to recommend, 0 = no limit. */ quality: number
  codec: string; container: string; /** Language code of the preferred sound. */ language: string
  confirm: boolean; overlay: boolean; position: 'right' | 'left'; theme: 'system' | 'light' | 'dark'
}
export interface Dependency { name: string; ok: boolean; version: string }
export interface Diagnosis { health: Health; version?: string; dependencies: Dependency[] }
export interface PageState { enabled: boolean; /** Off in the settings, for all sites. */ detect: boolean; site: string; busy: boolean; items: PageItem[]; notes: string[]; blockedFrames: string[]; mediaHosts: string[] }
export interface Health { host: boolean; worker: boolean; error?: ProtocolError }
export interface View { health: Health; jobs: Job[]; total: number; /** A problem that no open page has reported. */ notice?: string }
