import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { useEffect, useState } from 'react'
import type { LucideIcon } from 'lucide-react'
import { DEFAULTS, loadPreferences, onPreferences, scheme } from '../preferences'
import type { Diagnosis, Health, PopupRequest, Preferences, ProtocolError } from '../types'

export async function ask<T>(m: PopupRequest): Promise<T> {
  const r = await chrome.runtime.sendMessage<PopupRequest, { value?: T; error?: ProtocolError }>(m)
  if (r.error) throw new Error(r.error.message)
  return r.value as T
}
export const clock = (s: number) => new Date(Math.round(s) * 1000).toISOString().slice(s >= 3600 ? 11 : 14, 19)
export const textOf = (e: unknown) => e === undefined ? '' : e instanceof Error ? e.message : 'Something went wrong.'

/** The user's choices, kept up to date. Also sets the colours of the page. */
export function usePreferences(): Preferences {
  const [p, set] = useState(DEFAULTS)
  useEffect(() => { void loadPreferences().then(set); return onPreferences(set) }, [])
  useEffect(() => { document.documentElement.style.colorScheme = scheme(p) }, [p])
  return p
}

interface Look extends ButtonHTMLAttributes<HTMLButtonElement> { icon?: LucideIcon; main?: boolean; [data: `data-${string}`]: string | undefined }
export function Button({ icon: Icon, main, children, className = '', ...rest }: Look) {
  const colours = main ? 'border-accent bg-accent text-on-accent hover:opacity-90' : 'border-line bg-raised hover:border-soft'
  return <button type="button" {...rest} className={`inline-flex min-h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-left disabled:cursor-not-allowed disabled:opacity-55 aria-pressed:border-accent aria-pressed:font-semibold ${colours} ${className}`}>
    {Icon && <Icon aria-hidden size={14} className="flex-none" />}{children}
  </button>
}
export const Muted = ({ children, ...rest }: { children: ReactNode; [data: `data-${string}`]: string }) => <p {...rest} className="my-1 text-soft">{children}</p>
export const Problem = ({ children }: { children: ReactNode }) => <p className="error my-1 text-danger" role="alert">{children}</p>

/** Whether the helper and the worker answer, with the remedy if they do not. */
export function HealthLine({ health: h, fine }: { health: Health | undefined; fine: string }) {
  return <p data-health={h ? `${h.host}/${h.worker}` : 'unknown'} role="status" className={`my-1 ${h?.error ? 'error text-danger' : 'text-soft'}`}>{h?.error?.message ?? (h?.worker ? fine : 'Connecting…')}</p>
}

const PURPOSE: Record<string, [string, string]> = {
  ffmpeg: ['joins picture and sound and checks files', 'Run scripts\\setup-tools.ps1, then scripts\\install.ps1.'],
  ffprobe: ['examines files', 'Run scripts\\setup-tools.ps1, then scripts\\install.ps1.'],
  'yt-dlp': ['lists the formats of YouTube videos', 'Run scripts\\setup-tools.ps1, then scripts\\install.ps1. Other sites work without it.'],
  node: ['is needed by yt-dlp for YouTube', 'Install Node.js 24 from nodejs.org, then restart the worker. Other sites work without it.'],
}
export function Diagnostics() {
  const [found, setFound] = useState<Diagnosis>(), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const run = () => { setBusy(true); setError(''); ask<Diagnosis>({ type: 'DIAGNOSE' }).then(setFound).catch((e: unknown) => { setError(textOf(e)) }).finally(() => { setBusy(false) }) }
  const line = (name: string, ok: boolean, text: string) => <li key={name} data-part={name} data-ok={ok} className="border-t border-line py-1.5"><span className={ok ? 'text-good' : 'text-danger'}>{ok ? '✓' : '✗'}</span> <b>{name}</b> {ok ? '' : 'is missing: '}{text}</li>
  return <section aria-labelledby="diagnostics">
    <h2 id="diagnostics">Diagnostics</h2>
    <Muted>Checks every part that StreamCatch needs. Nothing is sent anywhere.</Muted>
    <Button data-sc="diagnose" disabled={busy} onClick={run}>{busy ? 'Checking…' : 'Check now'}</Button>
    <div role="status">{error && <Problem>{error}</Problem>}
      {found && <ul className="mt-2">
        {line('Helper', found.health.host, found.health.host ? 'connects Chrome with the worker' : found.health.error?.message ?? '')}
        {found.health.host && line('Worker', found.health.worker, found.health.worker ? `version ${found.version}` : found.health.error?.message ?? '')}
        {found.dependencies.map(d => { const [purpose, remedy] = PURPOSE[d.name] ?? ['', '']; return line(d.name, d.ok, d.ok ? `${purpose} (${d.version.replace(/ Copyright.*/, '').replace(/^ff\w+ version /, '')})` : `it ${purpose}. ${remedy}`) })}
      </ul>}</div>
  </section>
}
