import { useEffect, useRef, useState } from 'react'
import { ExternalLink, FileVideo, FolderOpen, Pause, Play, RotateCcw, Trash2, X, type LucideIcon } from 'lucide-react'
import { ask, Button, clock, Muted } from '../components/ui'
import { rank, remaining } from '../detection/logic'
import type { Job, JobAction } from '../types'

const mb = (n: number) => `${(n / 1_048_576).toFixed(1)} MB`

export const STATES: Record<Job['state'], string> = { PENDING: 'Waiting', QUEUED: 'Waiting for a free place', EXTRACTING: 'Preparing', DOWNLOADING: 'Downloading', PAUSED: 'Paused',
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
  const row = useRef<HTMLLIElement>(null), acted = useRef(false)
  // The button that was used may disappear with the state it belonged to. The focus then stays in its row.
  useEffect(() => {
    if (acted.current && document.activeElement === document.body) row.current?.focus()
    acted.current = false
  }, [job.state])
  const act = (action: JobAction, label: string, icon: LucideIcon, blocked?: string) =>
    <Button key={action} icon={icon} data-action={action} disabled={!!blocked} title={blocked} onClick={() => {
      acted.current = true
      const next = row.current?.nextElementSibling ?? row.current?.previousElementSibling ?? document.querySelector('h1')
      ask({ type: 'JOB_ACTION', action, jobId: job.id }).then(() => { report(undefined); if (action === 'REMOVE_DOWNLOAD') (next as HTMLElement | null)?.focus() }, report)
    }}>{label}</Button>
  const { state } = job, running = rank(job) === 0, page = /^https?:/.test(job.source.pageUrl) ? new URL(job.source.pageUrl) : null
  const file = job.state === 'COMPLETED' ? job.outputPath?.split('\\').pop() : undefined, name = file ?? (job.source.title || 'Untitled video')
  const blocked = job.pauseBlocked ? 'This server cannot continue a partial file, so the download cannot be paused.' : undefined
  return <li ref={row} tabIndex={-1} aria-label={name} className="flex gap-2.5 border-t border-line py-2" data-job={job.id} data-state={state} data-bytes={job.bytesDone}>
    {full && job.source.thumbnail && !broken && <img src={job.source.thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-[54px] w-24 flex-none rounded object-cover" onError={() => { setBroken(true) }} />}
    <div className="min-w-0 flex-1">
      <p className="wrap-anywhere">{name}</p>
      <Muted data-status="">{describe(job)}</Muted>
      {running && <progress aria-label="Progress" {...(state === 'DOWNLOADING' && job.bytesTotal ? { value: job.bytesDone, max: job.bytesTotal } : {})} />}
      {job.errorMessage && <p className="error my-1 text-danger">{job.errorMessage}</p>}
      {state === 'FAILED' && <Muted>{job.retryable ? 'Retry continues with the data that is already here, if possible.' : page ? 'If Retry does not help, open the page and choose a format again.' : ''}</Muted>}
      {state === 'DOWNLOADING' && blocked && <Muted>{blocked}</Muted>}
      <div className="mt-1 flex flex-wrap gap-1.5">
        {['QUEUED', 'EXTRACTING', 'DOWNLOADING'].includes(state) && act('PAUSE_DOWNLOAD', 'Pause', Pause, state === 'DOWNLOADING' ? blocked : undefined)}
        {['MERGING', 'VERIFYING'].includes(state) && act('PAUSE_DOWNLOAD', 'Pause', Pause, 'The transfer is complete. This step cannot be paused.')}
        {state === 'PAUSED' && act('RESUME_DOWNLOAD', 'Resume', Play)}
        {rank(job) < 2 && act('CANCEL_DOWNLOAD', 'Cancel', X)}
        {(state === 'FAILED' || state === 'CANCELLED') && act('RETRY_DOWNLOAD', 'Retry', RotateCcw)}
        {state === 'COMPLETED' && <>{act('OPEN_FILE', 'Open', FileVideo)}{act('OPEN_FOLDER', 'Show in folder', FolderOpen)}</>}
        {full && page && <Button icon={ExternalLink} onClick={() => { chrome.tabs.create({ url: page.href }).catch(report) }}>Open page ({page.hostname})</Button>}
        {full && rank(job) === 2 && act('REMOVE_DOWNLOAD', 'Remove from list', Trash2)}
      </div>
    </div>
  </li>
}
