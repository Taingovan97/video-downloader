import { readdirSync, readFileSync } from 'node:fs'
import Ajv from 'ajv'
import { describe, expect, it } from 'vitest'
import { applyEvent, formatLabel, manifestKind, matchPlayer, withoutChildren } from '../src/detection/logic'
import type { Asset, Job, Metadata, Player, VideoFormat } from '../src/types'

const meta = (duration: number, relatedUrls: string[] = []): Metadata => ({ sourceId: 's', kind: 'hls', title: '', duration, formats: [], relatedUrls })
const asset = (url: string, duration: number, related?: string[]): Asset => ({ url, kind: 'hls', seenAt: 0, meta: meta(duration, related) })
const mse = (duration: number | null, encrypted = false): Player => ({ kind: 'mse', src: 'blob:x', duration, encrypted, startedAt: 0, visible: true, poster: '', label: '' })
const failed = (code: string): Asset => ({ url: 'https://a/x.m3u8', kind: 'hls', seenAt: 0, error: { code, message: 'm', retryable: false } })
const codeOf = (r: ReturnType<typeof matchPlayer>) => r.type === 'error' ? r.error.code : r.type

describe('manifest classification', () => {
  it.each([
    ['https://a/master.m3u8?token=1', '', 'hls'], ['https://a/play', 'application/vnd.apple.mpegurl; charset=utf-8', 'hls'], ['https://a/x', 'application/x-mpegURL', 'hls'],
    ['https://a/m.mpd', '', 'dash'], ['https://a/x', 'application/dash+xml', 'dash'],
    ['https://a/seg1.ts', 'video/mp2t', null], ['https://a/c.m4s', 'video/iso.segment', null], ['https://a/p?u=x.m3u8', 'text/html', null], ['https://a/app.js', 'text/javascript', null],
  ])('%s %s', (url, mime, want) => expect(manifestKind(url, mime)).toBe(want))
})

describe('player association (BL-02, BL-03, BL-04)', () => {
  it('drops child playlists and repeated manifests', () => {
    const a = [asset('https://a/m', 9, ['https://a/v1', 'https://a/v2']), { url: 'https://a/v1', kind: 'hls' as const, seenAt: 0 }, asset('https://a/m', 9)]
    expect(withoutChildren(a).map(x => x.url)).toEqual(['https://a/m'])
  })
  it('recognizes child playlists whose signed query differs per request', () => {
    const a = [asset('https://a/m.m3u8', 9, ['https://a/v1.m3u8?token=1', 'https://a/v2.m3u8?token=1']), { url: 'https://a/v2.m3u8?token=7', kind: 'hls' as const, seenAt: 0 }]
    expect(withoutChildren(a)).toHaveLength(1)
  })
  it('keeps distinct videos that differ only in their query', () => {
    const a = [asset('https://a/p?id=1', 9, ['https://a/p?id=1v1', 'https://a/p?id=1v2']), asset('https://a/p?id=2', 9), asset('https://a/q?id=1', 9, ['https://a/r?id=5', 'https://a/r?id=6']), asset('https://a/r?id=9', 9)]
    expect(withoutChildren(a)).toHaveLength(4)
  })
  it('assigns the only manifest with a matching duration', () =>
    expect(matchPlayer(mse(102), [asset('https://a/1', 102.1), asset('https://a/2', 8)])).toMatchObject({ type: 'asset', url: 'https://a/1' }))
  it('refuses to guess between similar manifests', () => expect(codeOf(matchPlayer(mse(8), [asset('https://a/1', 8), asset('https://a/2', 8.2)]))).toBe('AMBIGUOUS_PLAYER'))
  it('does not assign a manifest with another duration', () => expect(codeOf(matchPlayer(mse(30), [asset('https://a/1', 102)]))).toBe('UNRESOLVED_BLOB'))
  it('reports a stream without any manifest', () => expect(codeOf(matchPlayer(mse(102), []))).toBe('UNRESOLVED_BLOB'))
  it('reports protection from the manifest or the player', () => {
    expect(codeOf(matchPlayer(mse(null), [failed('PROTECTED_CONTENT')]))).toBe('PROTECTED_CONTENT')
    expect(codeOf(matchPlayer(mse(102, true), [asset('https://a/1', 102)]))).toBe('PROTECTED_CONTENT')
  })
  it('passes on the only known failure', () => expect(codeOf(matchPlayer(mse(5), [failed('WORKER_UNAVAILABLE')]))).toBe('WORKER_UNAVAILABLE'))
  it('keeps complete blobs separate', () => expect(matchPlayer({ ...mse(5), kind: 'blob', blobSize: 7 }, [asset('https://a/1', 5)])).toEqual({ type: 'blob', size: 7 }))
})

const f = (o: Partial<VideoFormat>): VideoFormat => ({ id: 'i', sourceId: 's', width: 1280, height: 720, fps: 30, container: null, videoCodec: 'h264', audioCodec: null, videoBitrate: null, audioBitrate: null,
  audioLanguage: null, dynamicRange: null, hasVideo: true, hasAudio: false, requiresMerge: false, fileSize: null, estimatedFileSize: null, protocol: 'hls', available: true, ...o })
describe('labels', () => {
  it('never implies sound in silent video', () => expect(formatLabel(f({}))).toBe('720p · 30 fps · h264 · no sound · size unknown'))
  it('marks estimates and separate sound', () => expect(formatLabel(f({ requiresMerge: true, fps: 60, estimatedFileSize: 52_428_800 }))).toBe('720p · 60 fps · h264 · with sound · about 50 MB · joined'))
  it('states unknown resolution', () => expect(formatLabel(f({ height: null, width: null, fps: null, videoCodec: null, hasAudio: true, fileSize: 1_572_864 }))).toBe('Original quality · with sound · 1.5 MB'))
  it('keeps portrait dimensions accurate', () => expect(formatLabel(f({ width: 1080, height: 1920, hasAudio: true, fileSize: 1_048_576 }))).toBe('1080×1920 · 30 fps · h264 · with sound · 1.0 MB'))
  it('describes audio', () => expect(formatLabel(f({ hasVideo: false, hasAudio: true, audioLanguage: 'vi', audioCodec: 'aac' }))).toBe('Audio only · vi · aac · size unknown'))
})

describe('event revisions', () => {
  const job = (id: string, revision: number) => ({ id, revision }) as Job
  it('applies the next, ignores old and detects gaps', () => {
    const s = { revision: 5, jobs: [job('a', 5)] }
    expect(applyEvent(s, 5, job('a', 5))).toBe('stale')
    expect(applyEvent(s, 6, job('b', 6))).toBe('applied')
    expect(s).toMatchObject({ revision: 6, jobs: [{ id: 'b' }, { id: 'a' }] })
    expect(applyEvent(s, 8, job('a', 8))).toBe('gap')
    expect(s.revision).toBe(6)
  })
})

describe('shared protocol contract', () => {
  const dir = '../shared/protocol/'
  const validate = new Ajv({ strict: false }).compile(JSON.parse(readFileSync(dir + 'schema.json', 'utf8')))
  it.each(readdirSync(dir + 'examples'))('%s', name => expect(validate(JSON.parse(readFileSync(`${dir}examples/${name}`, 'utf8')))).toBe(name.startsWith('valid')))
})
