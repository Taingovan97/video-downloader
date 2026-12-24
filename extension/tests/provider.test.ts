import { describe, expect, it } from 'vitest'
import { formatLabel, groupFormats, soundFor, soundtracks } from '../src/detection/logic'
import { badgeCount, navigate, newDoc, observe, pageItems, resolve, setPlayers, wantsDiscovery } from '../src/detection/page'
import { cleanTitle, isProviderPage, providerVideo } from '../src/providers/youtube'
import type { Metadata, Player, VideoFormat } from '../src/types'

const V = (id: string) => `https://www.youtube.com/watch?v=${id}`
const A = 'aqz-KE-bpKQ', B = 'SkVqJ1SGeL0'

describe('QD-05 identity of a YouTube video', () => {
  it.each([[V(A)], [`https://www.youtube.com/watch?list=PL1&v=${A}&t=30s`], [`https://m.youtube.com/watch?v=${A}`], [`https://www.youtube.com/shorts/${A}`], [`https://www.youtube.com/shorts/${A}?feature=share`],
    [`https://www.youtube.com/embed/${A}?autoplay=1`], [`https://www.youtube-nocookie.com/embed/${A}`], [`https://www.youtube.com/live/${A}`]])('%s', url => expect(providerVideo(url)).toBe(V(A)))
  it.each([['https://www.youtube.com/'], ['https://www.youtube.com/feed/subscriptions'], ['https://www.youtube.com/results?search_query=x'], [`https://www.youtube.com/watch?v=${A}x`], ['https://www.youtube.com/shorts/'],
    [`https://notyoutube.com/watch?v=${A}`], [`https://youtube.com.evil.example/watch?v=${A}`], [`https://example.org/?u=https://www.youtube.com/watch?v=${A}`], ['not an address']])('refuses %s', url => expect(providerVideo(url)).toBeNull())
  it('knows the site apart from the video', () => {
    expect(isProviderPage('https://www.youtube.com/')).toBe(true)
    expect(isProviderPage('https://youtube.com.evil.example/')).toBe(false)
  })
  it('removes counters and the site name from titles', () => {
    expect(cleanTitle('(12) Big Buck Bunny - YouTube')).toBe('Big Buck Bunny')
    expect(cleanTitle('(500) Days - review')).toBe('(500) Days - review')
    expect(cleanTitle('YouTube')).toBe('')
  })
})

const player = (id: string, o: Partial<Player> = {}): Player => ({ kind: 'provider', src: V(id), duration: 100, encrypted: false, startedAt: 0, visible: true, poster: '', label: 'T', ...o })
describe('QD-05 provider players on a page', () => {
  it('lists one entry per video ID, whatever the player loads', () => {
    const d = newDoc(1, 0)
    observe(d, 'https://manifest.example/other.m3u8', 'hls', 1)
    d.players = [player(A), player(A, { duration: 15 })] // the second plays an advertisement
    expect(pageItems([['d', d]]).filter(i => i.kind === 'provider')).toMatchObject([{ url: V(A), title: 'T' }])
  })
  it('counts it, but never examines it without being asked', () => {
    const d = newDoc(1, 0)
    d.players = [player(A)]
    expect(badgeCount(pageItems([['d', d]]))).toBe(1)
    expect(wantsDiscovery(d)).toBe(false)
  })
  it('never takes a manifest of the same length for the video', () => {
    const d = newDoc(1, 0)
    observe(d, 'https://a/m.m3u8', 'hls', 1)
    d.assets[0]!.meta = { sourceId: 's', kind: 'hls', title: '', duration: 100, formats: [], relatedUrls: [] }
    expect(resolve(d, player(A)).type).toBe('error')
  })
  it('replaces the entry and withdraws its formats when the address changes', () => {
    const d = newDoc(1, 0)
    setPlayers(d, [player(A)], [])
    d.offered = { [V(A)]: ['x'], [V(B)]: ['y'] }
    navigate(d, 10, [player(B)])
    expect(d.offered).toEqual({ [V(B)]: ['y'] })
    setPlayers(d, [player(B)], [])
    expect(pageItems([['d', d]]).map(i => i.url)).toEqual([V(B)])
  })
})

const f = (id: string, o: Partial<VideoFormat>): VideoFormat => ({ id, sourceId: 's', width: 1920, height: 1080, fps: 30, container: 'mp4', videoCodec: 'h264', audioCodec: null, videoBitrate: null, audioBitrate: null,
  audioLanguage: null, dynamicRange: 'SDR', hasVideo: true, hasAudio: false, requiresMerge: true, fileSize: null, estimatedFileSize: null, protocol: 'https', available: true, audioFormatIds: ['en-aac', 'en-opus', 'vi-aac'], ...o })
const audio = (id: string, language: string | null, codec: string) => f(id, { width: null, height: null, fps: null, videoCodec: null, audioCodec: codec, audioLanguage: language, hasVideo: false, hasAudio: true, requiresMerge: false, audioFormatIds: undefined })
const all = [f('2160-vp9', { width: 3840, height: 2160, videoCodec: 'vp9' }), f('1080-hdr', { dynamicRange: 'HDR10', fps: 60, videoCodec: 'vp9' }), f('1080-av1', { fps: 60, videoCodec: 'av1' }), f('1080-60', { fps: 60 }), f('1080-30', {}),
  f('360', { width: 640, height: 360 }), audio('en-aac', 'en', 'aac'), audio('en-opus', 'en', 'opus'), audio('vi-aac', 'vi', 'aac')]
const meta = (kind: Metadata['kind'], formats = all): Metadata => ({ sourceId: 's', kind, title: '', duration: 1, formats, relatedUrls: [] })

describe('format groups', () => {
  it('has one group per resolution, highest first, and one per sound language', () =>
    expect(groupFormats(all).map(g => [g.label, g.formats.map(x => x.id)])).toEqual([['2160p', ['2160-vp9']], ['1080p', ['1080-60', '1080-av1', '1080-30', '1080-hdr']], ['360p', ['360']], ['Audio only · en', ['en-aac', 'en-opus']], ['Audio only · vi', ['vi-aac']]]))
  it('loses no format', () => expect(groupFormats(all).flatMap(g => g.formats)).toHaveLength(all.length))
  it('recommends the best widely playable choice', () => {
    expect(groupFormats(all).filter(g => g.recommended).map(g => g.label)).toEqual(['1080p'])
    expect(groupFormats([f('a', { width: 1080, height: 1920 }), f('b', { width: 360, height: 640 })]).map(g => [g.label, g.recommended])).toEqual([['1080×1920', true], ['360×640', false]])
    expect(groupFormats([f('a', { width: 3840, height: 2160 })])[0]!.recommended).toBe(true)
  })
  it('includes the sound that will be added in the size', () => {
    const v = f('x', { fileSize: 1_048_576 }), a = { ...audio('a', 'en', 'aac'), fileSize: 2_097_152 }
    expect(formatLabel(v, a)).toContain('with sound · 3.0 MB')
    expect(formatLabel({ ...v, fileSize: null, estimatedFileSize: 1_048_576 }, a)).toContain('about 3.0 MB')
    expect(formatLabel(v, audio('a', 'en', 'aac'))).toContain('about 1.0 MB') // the sound's size is unknown
    expect(formatLabel({ ...v, requiresMerge: false }, a)).toContain('· 1.0 MB')
  })
  it('shows bitrates when they are known', () => {
    expect(formatLabel(f('x', { videoBitrate: 3_557_822, fileSize: 10_485_760 }))).toBe('1080p · 30 fps · h264 · with sound · 3.6 Mbps · 10 MB · joined')
    expect(formatLabel({ ...audio('x', 'en', 'aac'), audioBitrate: 129_481 })).toBe('Audio only · en · aac · 129 kbps · size unknown')
  })
})

describe('AV-03 sound choice', () => {
  it('offers each language of a provider once', () => expect(soundtracks(meta('provider'))).toEqual([{ id: 'en-aac', label: 'English (en)' }, { id: 'vi-aac', label: 'Vietnamese (vi)' }]))
  it('keeps every track of a manifest, because equal languages may be different recordings', () => expect(soundtracks(meta('hls'))).toHaveLength(3))
  it('uses the track of the chosen language that suits the picture', () => {
    const webm = f('w', { audioFormatIds: ['en-opus', 'en-aac', 'vi-aac'] })
    expect(soundFor(meta('provider'), webm, 'en-aac')).toBe('en-opus')
    expect(soundFor(meta('provider'), webm, 'vi-aac')).toBe('vi-aac')
    expect(soundFor(meta('hls'), webm, 'en-aac')).toBe('en-aac')
  })
  it('sends no sound choice for complete files or audio', () => {
    expect(soundFor(meta('provider'), f('p', { hasAudio: true, requiresMerge: false, audioFormatIds: undefined }), 'vi-aac')).toBeUndefined()
    expect(soundFor(meta('provider'), all.at(-1)!, 'en-aac')).toBeUndefined()
  })
})
