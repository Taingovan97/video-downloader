import type { Preferences } from './types'

export const DEFAULTS: Preferences = { detect: true, quality: 1080, codec: '', container: '', language: '', confirm: false, overlay: true, position: 'right', theme: 'system' }

const ALLOWED: { [K in keyof Preferences]: (v: unknown) => boolean } = {
  detect: v => typeof v === 'boolean', confirm: v => typeof v === 'boolean', overlay: v => typeof v === 'boolean',
  quality: v => [0, 2160, 1440, 1080, 720, 480, 360].includes(v as number),
  codec: v => ['', 'h264', 'vp9', 'av1', 'hevc'].includes(v as string), container: v => ['', 'mp4', 'webm', 'mkv'].includes(v as string),
  language: v => typeof v === 'string' && /^([a-z]{2,3}(-[a-z0-9]{2,8})*)?$/i.test(v),
  position: v => v === 'left' || v === 'right', theme: v => ['system', 'light', 'dark'].includes(v as string),
}
/** Uses each stored value only if it is valid. */
export function clean(stored: unknown): Preferences {
  const s = (typeof stored === 'object' && stored ? stored : {}) as Record<string, unknown>
  return Object.fromEntries(Object.entries(DEFAULTS).map(([k, v]) => [k, ALLOWED[k as keyof Preferences](s[k]) ? s[k] : v])) as unknown as Preferences
}

const KEY = 'preferences'
export const loadPreferences = async () => clean((await chrome.storage.local.get(KEY))[KEY])
/** Runs one change of stored settings after the other, in all pages of the extension, so that none overwrites another. */
export const inTurn = async (change: () => Promise<void>): Promise<void> => { await navigator.locks.request('settings', change) }
export const savePreferences = (change: Partial<Preferences>) => inTurn(async () => { await chrome.storage.local.set({ [KEY]: { ...await loadPreferences(), ...change } }) })
export const onPreferences = (f: (p: Preferences) => void) => {
  const on = (c: Record<string, chrome.storage.StorageChange>, area: string) => { if (area === 'local' && c[KEY]) f(clean(c[KEY].newValue)) }
  chrome.storage.onChanged.addListener(on)
  return () => { chrome.storage.onChanged.removeListener(on) }
}
/** Everything is drawn with `light-dark()`, so the colour scheme of an element decides. */
export const scheme = (p: Preferences) => p.theme === 'system' ? 'light dark' : p.theme
