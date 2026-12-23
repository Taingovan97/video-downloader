export type SourceKind = 'unknown' | 'direct' | 'hls' | 'dash' | 'provider'
export interface VideoFormat {
  id: string; sourceId: string; width: number | null; height: number | null; fps: number | null; container: string | null
  videoCodec: string | null; audioCodec: string | null; videoBitrate: number | null; audioBitrate: number | null; audioLanguage: string | null
  dynamicRange: string | null; hasVideo: boolean; hasAudio: boolean; requiresMerge: boolean; fileSize: number | null; estimatedFileSize: number | null
  protocol: string; available: boolean; audioFormatIds?: string[]
}
export interface Metadata { sourceId: string; kind: SourceKind; title: string; duration: number | null; formats: VideoFormat[]; relatedUrls: string[] }
export interface ProtocolError { code: string; message: string; retryable: boolean }
export interface Envelope { v: 1; type: string; requestId: string; jobId?: string; revision?: number; payload?: Record<string, unknown>; error?: ProtocolError }
export type JobState = 'PENDING' | 'EXTRACTING' | 'QUEUED' | 'DOWNLOADING' | 'PAUSED' | 'MERGING' | 'VERIFYING' | 'COMPLETED' | 'FAILED' | 'CANCELLED'
export interface Job {
  id: string; state: JobState; attempts: number; bytesDone: number; bytesTotal: number; errorCode?: string; errorMessage?: string; retryable: boolean
  outputPath?: string; revision: number; createdAt: string; source: { title: string; pageUrl: string }; plan: { width: number; height: number; audioLanguage: string }
}

/** What a content script can say about one player. `mse` means a MediaSource object URL, `blob` a complete readable Blob. */
export interface Player { id: string; kind: 'http' | 'blob' | 'mse' | 'none'; src: string; duration: number | null; encrypted: boolean; blobSize?: number }
/** A manifest seen in a document. `meta` or `error` is filled once the worker has examined it. */
export interface Asset { url: string; kind: SourceKind; meta?: Metadata; error?: ProtocolError }
export type Resolution = { type: 'asset'; url: string; meta: Metadata } | { type: 'blob'; size: number | null } | { type: 'error'; error: ProtocolError }

export type ContentRequest =
  | { type: 'DOCUMENT_READY' }
  | { type: 'RESOLVE_PLAYER'; player: Player; refresh?: boolean }
  | { type: 'DOWNLOAD'; url: string; formatId: string; audioFormatId?: string }
export type PopupRequest =
  | { type: 'POPUP_STATE'; tabId: number }
  | { type: 'POPUP_DOWNLOAD'; tabId: number; url: string; formatId: string; audioFormatId?: string }
  | { type: 'JOB_ACTION'; action: 'CANCEL_DOWNLOAD' | 'RETRY_DOWNLOAD'; jobId: string }
  | { type: 'SYNC_PERMISSIONS' }
export interface Health { host: boolean; worker: boolean; error?: ProtocolError }
export interface View { health: Health; jobs: Job[]; total: number }
