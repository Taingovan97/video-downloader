import { useState } from 'react'
import { rank, remaining } from '../detection/logic'
import type { Job, JobAction, PopupRequest, ProtocolError } from '../types'

export async function ask<T>(m: PopupRequest): Promise<T> {
  const r = await chrome.runtime.sendMessage<PopupRequest, { value?: T; error?: ProtocolError }>(m)
  if (r.error) throw new Error(r.error.message)
  return r.value as T
}
export const clock = (s: number) => new Date(Math.round(s) * 1000).toISOString().slice(s >= 3600 ? 11 : 14, 19)
const mb = (n: number) => `${(n / 1_048_576).toFixed(1)} MB`

const STATES: Record<Job['state'], string> = { PENDING: 'Waiting', QUEUED: 'Waiting for a free place', EXTRACTING: 'Preparing', DOWNLOADING: 'Downloading', PAUSED: 'Paused',
  MERGING: 'Joining picture and sound', VERIFYING: 'Checking the file', COMPLETED: 'Completed', FAILED: 'Failed', CANCELLED: 'Cancelled' }

function describe(j: Job): string {
  const { width, height, audioLanguage } = j.plan, eta = remaining(j)
  const stage = j.state === 'DOWNLOADING' && j.plan.requiresMerge ? { video: ' picture', audio: ' sound' }[j.stage ?? 'video'] : ''
  return [STATES[j.state] + stage, height ? width < height ? `${width}×${height}` : `${height}p` : '', audioLanguage,
    j.bytesDone || j.bytesTotal ? mb(j.bytesDone) + (j.bytesTotal > j.bytesDone ? ` of ${mb(j.bytesTotal)}` : '') : '',
    j.state === 'DOWNLOADING' && j.speed ? `${mb(j.speed)}/s` : '', eta === null ? '' : `${clock(eta)} left`].filter(Boolean).join(' · ')
}

/** One download with the actions its state allows. `full` adds picture, source and removal for the manager. */
export function JobRow({ job, report, full }: { job: Job; report: (e: unknown) => void; full?: boolean }) {
  const [broken, setBroken] = useState(false)
  const act = (action: JobAction, label: string, blocked?: string) =>
    <button data-action={action} disabled={!!blocked} title={blocked} onClick={() => { ask({ type: 'JOB_ACTION', action, jobId: job.id }).then(() => { report(undefined) }, report) }}>{label}</button>
  const { state } = job, running = rank(job) === 0, page = /^https?:/.test(job.source.pageUrl) ? new URL(job.source.pageUrl) : null
  const file = job.state === 'COMPLETED' ? job.outputPath?.split('\\').pop() : undefined
  const blocked = job.pauseBlocked ? 'This server cannot continue a partial file, so the download cannot be paused.' : undefined
  return <li className="job" data-job={job.id} data-state={state} data-bytes={job.bytesDone}>
    {full && job.source.thumbnail && !broken && <img src={job.source.thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => { setBroken(true) }} />}
    <div>
      <p>{file ?? (job.source.title || 'Untitled video')}</p>
      <p className="muted" data-status>{describe(job)}</p>
      {running && <progress aria-label="Progress" {...(state === 'DOWNLOADING' && job.bytesTotal ? { value: job.bytesDone, max: job.bytesTotal } : {})} />}
      {job.errorMessage && <p className="error">{job.errorMessage}</p>}
      {state === 'FAILED' && <p className="muted">{job.retryable ? 'Retry continues with the data that is already here, if possible.' : page ? 'If Retry does not help, open the page and choose a format again.' : ''}</p>}
      {state === 'DOWNLOADING' && blocked && <p className="muted">{blocked}</p>}
      {['QUEUED', 'EXTRACTING', 'DOWNLOADING'].includes(state) && act('PAUSE_DOWNLOAD', 'Pause', state === 'DOWNLOADING' ? blocked : undefined)}
      {['MERGING', 'VERIFYING'].includes(state) && act('PAUSE_DOWNLOAD', 'Pause', 'The transfer is complete. This step cannot be paused.')}
      {state === 'PAUSED' && act('RESUME_DOWNLOAD', 'Resume')}
      {rank(job) < 2 && act('CANCEL_DOWNLOAD', 'Cancel')}
      {(state === 'FAILED' || state === 'CANCELLED') && act('RETRY_DOWNLOAD', 'Retry')}
      {state === 'COMPLETED' && <>{act('OPEN_FILE', 'Open')}{act('OPEN_FOLDER', 'Show in folder')}</>}
      {full && page && <button onClick={() => { chrome.tabs.create({ url: page.href }).catch(report) }}>Open page ({page.hostname})</button>}
      {full && rank(job) === 2 && act('REMOVE_DOWNLOAD', 'Remove from list')}
    </div>
  </li>
}
