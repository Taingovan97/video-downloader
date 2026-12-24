import { describe, expect, it, vi } from 'vitest'
import { fileType, groupFormats, joinSources, labelIn, soundFor, soundtracks } from '../src/detection/logic'
import { clean, DEFAULTS, loadPreferences, savePreferences } from '../src/preferences'
import type { Metadata, Preferences, VideoFormat } from '../src/types'

const f = (id: string, o: Partial<VideoFormat> = {}): VideoFormat => ({ id, sourceId: 's', width: 1920, height: 1080, fps: 30, container: 'mp4', videoCodec: 'h264', audioCodec: null, videoBitrate: null, audioBitrate: null,
  audioLanguage: null, dynamicRange: 'SDR', hasVideo: true, hasAudio: false, requiresMerge: true, fileSize: null, estimatedFileSize: null, protocol: 'https', available: true, audioFormatIds: ['en', 'vi'], containers: ['mp4', 'mkv'], ...o })
const size = (h: number) => ({ width: h * 16 / 9, height: h })
const sound = (id: string, o: Partial<VideoFormat> = {}) => f(id, { width: null, height: null, fps: null, videoCodec: null, audioCodec: 'aac', audioLanguage: id, hasVideo: false, hasAudio: true, requiresMerge: false, audioFormatIds: undefined, containers: ['m4a', 'mkv', 'mp3'], ...o })
const meta = (formats: VideoFormat[], o: Partial<Metadata> = {}): Metadata => ({ sourceId: 's', kind: 'hls', title: '', duration: 100, formats, relatedUrls: [], ...o })
const P = (o: Partial<Preferences>): Preferences => ({ ...DEFAULTS, ...o })
const best = (formats: VideoFormat[], p: Partial<Preferences>) => groupFormats(formats, P(p)).filter(g => g.recommended).map(g => g.label)

describe('SET-02 preferred format', () => {
  const all = [f('a', size(2160)), f('b', { ...size(1080) }), f('c', size(720)), f('d', size(360)), sound('en')]
  it('recommends up to the chosen height, and the highest without a limit', () => {
    expect(best(all, {})).toEqual(['1080p'])
    expect(best(all, { quality: 0 })).toEqual(['2160p'])
    expect(best(all, { quality: 720 })).toEqual(['720p'])
    expect(best(all, { quality: 480 })).toEqual(['360p'])
  })
  it('recommends the nearest one above if nothing is low enough, and offers everything in any case', () => {
    expect(best(all.slice(0, 3), { quality: 360 })).toEqual(['720p'])
    expect(groupFormats(all, P({ quality: 360 })).map(g => g.label)).toEqual(['2160p', '1080p', '720p', '360p', 'Audio only · en'])
  })
  it('puts the chosen codec and file type first within one resolution', () => {
    const same = [f('h', { fps: 60 }), f('v', { videoCodec: 'vp9', containers: ['webm', 'mkv'] }), f('x', { videoCodec: 'av1', containers: ['mp4', 'webm', 'mkv'] })]
    const first = (p: Partial<Preferences>) => groupFormats(same, P(p))[0]!.formats[0]!.id
    expect(first({})).toBe('h')
    expect(first({ codec: 'vp9' })).toBe('v')
    expect(first({ codec: 'av1' })).toBe('x')
    expect(first({ container: 'webm' })).toBe('v')
    expect(first({ codec: 'hevc' })).toBe('h')
  })
})

describe('SET-03 file type', () => {
  it('uses the chosen type where it works, otherwise the usual one', () => {
    expect(fileType(f('a'), P({}))).toBe('mp4')
    expect(fileType(f('a'), P({ container: 'mkv' }))).toBe('mkv')
    expect(fileType(f('a', { containers: ['webm', 'mkv'] }), P({ container: 'mp4' }))).toBe('webm')
    expect(fileType(sound('en'), P({ container: 'mkv' }))).toBe('m4a')
    expect(fileType(f('a', { containers: undefined }), P({}))).toBeUndefined()
  })
  it('is part of the label, as is joining picture and sound', () => {
    expect(labelIn(meta([]), f('a'), P({}))).toBe('1080p · 30 fps · h264 · MP4 · with sound · size unknown · joined')
    expect(labelIn(meta([]), f('a', { requiresMerge: false, hasAudio: true, containers: ['webm'] }), P({}))).toBe('1080p · 30 fps · h264 · WEBM · with sound · size unknown')
  })
})

describe('SET-04 preferred sound', () => {
  const m = meta([f('a'), sound('en'), sound('pt-BR'), sound('vi')])
  it('comes first, also if only the region differs', () => {
    expect(soundtracks(m).map(t => t.id)).toEqual(['en', 'pt-BR', 'vi'])
    expect(soundtracks(m, 'vi').map(t => t.id)).toEqual(['vi', 'en', 'pt-BR'])
    expect(soundtracks(m, 'pt').map(t => t.id)[0]).toBe('pt-BR')
    expect(soundtracks(m, 'ja').map(t => t.id)[0]).toBe('en')
  })
})

describe('SET-01 stored preferences', () => {
  it('fall back to the defaults field by field', () => {
    expect(clean(undefined)).toEqual(DEFAULTS)
    expect(clean({ quality: 720, theme: 'neon', confirm: 'yes', language: 'vi', codec: 5, extra: 1 })).toEqual({ ...DEFAULTS, quality: 720, language: 'vi' })
    expect(clean({ language: '<img>' }).language).toBe('')
  })
})

describe('QD-01 several files stated for one player', () => {
  const direct = (h: number, o: Partial<VideoFormat> = {}) => meta([f(`direct-${h}`, { ...size(h), requiresMerge: false, hasAudio: true, audioFormatIds: undefined, containers: ['webm'], ...o })], { kind: 'direct' })
  const U = 'https://a/480.webm', V = 'https://a/1080.webm', M = 'https://a/m.mpd'
  it('gives one list, highest first, and remembers the file of each format', () => {
    const { meta: m, origins } = joinSources(U, [{ url: U, meta: direct(480) }, { url: V, meta: direct(1080) }])
    expect(m.formats.map(x => x.height)).toEqual([1080, 480])
    const other = m.formats[0]!.id
    expect(origins).toEqual({ [other]: { url: V, formatId: 'direct-1080' } })
  })
  it('keeps equal IDs of different files apart', () => {
    const { meta: m, origins } = joinSources(U, [{ url: U, meta: direct(480) }, { url: V, meta: direct(480) }])
    expect(new Set(m.formats.map(x => x.id)).size).toBe(2)
    expect(Object.values(origins)).toEqual([{ url: V, formatId: 'direct-480' }])
  })
  it('leaves out files of another length and a second playlist', () => {
    const { meta: m } = joinSources(U, [{ url: U, meta: direct(480) }, { url: V, meta: { ...direct(1080), duration: 30 } }, { url: M, meta: meta([f('d', size(720)), sound('en')], { kind: 'dash' }) }, { url: M + '2', meta: meta([f('h', size(720)), sound('en')]) }])
    expect(m.formats.filter(x => x.hasVideo).map(x => x.height)).toEqual([720, 480])
    expect(soundtracks(m)).toHaveLength(1)
    const v = m.formats[0]!, a = m.formats.find(x => !x.hasVideo)!
    expect(v.audioFormatIds).toContain(a.id)
    expect(soundFor(m, v, a.id)).toBe(a.id)
  })
  it('names the file even if the first one could not be read', () =>
    expect(joinSources(U, [{ url: V, meta: direct(1080) }]).origins).toEqual({ 'direct-1080': { url: V, formatId: 'direct-1080' } }))
})

describe('formats that look the same', () => { // seen on Vimeo: two sound groups without a stated bitrate
  const sound = (id: string, language: string | null = null) => ({ id, sourceId: 's', width: null, height: null, fps: null, container: 'mp4', videoCodec: null, audioCodec: 'aac', videoBitrate: null, audioBitrate: null,
    audioLanguage: language, dynamicRange: null, hasVideo: false, hasAudio: true, requiresMerge: false, fileSize: null, estimatedFileSize: null, protocol: 'hls', available: true, containers: ['m4a'] })
  const meta = { sourceId: 's', kind: 'hls' as const, title: '', duration: 10, relatedUrls: [], formats: [sound('a'), sound('b'), sound('c', 'en')] }
  it('are numbered in the menu and in the list of sounds', () => {
    expect(meta.formats.map(f => labelIn(meta, f))).toEqual(['Audio only · aac · M4A · size unknown · version 1', 'Audio only · aac · M4A · size unknown · version 2', 'Audio only · en · aac · M4A · size unknown'])
    const labels = soundtracks(meta).map(t => t.label)
    expect(new Set(labels).size).toBe(3)
    expect(labels[2]).toBe('English (en)')
  })
})

describe('SET-06 changes at the same moment', () => {
  it('keeps all of them', async () => {
    const stored: Record<string, unknown> = {}, later = () => new Promise(r => setTimeout(r, 5))
    vi.stubGlobal('chrome', { storage: { local: {
      get: async (k: string) => { await later(); return structuredClone({ [k]: stored[k] }) },
      set: async (x: object) => { await later(); Object.assign(stored, structuredClone(x)) },
    } } })
    await Promise.all([savePreferences({ detect: false }), savePreferences({ confirm: true }), savePreferences({ quality: 720 })])
    expect(await loadPreferences()).toEqual({ ...DEFAULTS, detect: false, confirm: true, quality: 720 })
    vi.unstubAllGlobals()
  })
})
