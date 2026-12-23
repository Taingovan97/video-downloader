import { describe, expect, it } from 'vitest'
import { badgeCount, navigate, newDoc, observe, pageItems, pageKey, relevant, resolve, setPlayers, wantsDiscovery } from '../src/detection/page'
import type { Doc, Player } from '../src/types'

const player = (o: Partial<Player> = {}): Player => ({ kind: 'mse', src: 'blob:1', duration: 100, encrypted: false, startedAt: 0, visible: true, poster: '', label: '', ...o })
const direct = (src: string, o: Partial<Player> = {}) => player({ kind: 'http', src, ...o })
const M = (n: string) => `https://a/${n}.m3u8`
/** Records a manifest and, unless told otherwise, the worker's answer for it. */
const see = (d: Doc, url: string, at: number, duration: number | null = 100, relatedUrls: string[] = []) => {
  observe(d, url, 'hls', at)
  const a = d.assets.find(x => x.url === url)
  if (a && duration !== null) a.meta = { sourceId: 's', kind: 'hls', title: '', duration, formats: [], relatedUrls }
}
const urls = (d: Doc) => pageItems([['d', d]]).map(i => i.url)
const outcome = (d: Doc, p: Player) => { const r = resolve(d, p); return r.type === 'asset' ? r.url : r.type === 'error' ? r.error.code : r.type }

describe('AC-10 one entry per logical asset', () => {
  it('merges repeated requests, children and media fragments', () => {
    const d = newDoc(1, 0)
    for (const at of [1, 2, 3]) see(d, M('m'), at, 100, [M('v1'), M('v2')])
    observe(d, M('v1'), 'hls', 4)
    observe(d, M('v2'), 'hls', 5)
    observe(d, `${M('m')}#t=5`, 'hls', 6)
    d.players = [player(), player({ src: 'blob:2' })]
    expect(urls(d)).toEqual([M('m')])
    expect(badgeCount(pageItems([['d', d]]))).toBe(1)
  })
  it('merges the same file across players and frames', () => {
    const a = newDoc(1, 0), b = newDoc(1, 3)
    a.players = [direct('https://a/v.mp4'), direct('https://a/v.mp4#t=30')]
    b.players = [direct('https://a/v.mp4')]
    expect(pageItems([['a', a], ['b', b]])).toHaveLength(1)
  })
  it('keeps videos apart that differ only in a query parameter', () => {
    const d = newDoc(1, 0)
    d.players = [direct('https://a/clip?id=1'), direct('https://a/clip?id=2')]
    expect(urls(d)).toEqual(['https://a/clip?id=1', 'https://a/clip?id=2'])
  })
  it('treats a natively played playlist as the manifest, not as a second file', () => {
    const d = newDoc(1, 0)
    see(d, M('m'), 1)
    d.players = [direct(M('m'))]
    expect(pageItems([['d', d]]).map(i => i.kind)).toEqual(['hls'])
  })
  it('lists but does not count what cannot be downloaded', () => {
    const d = newDoc(1, 0)
    observe(d, M('m'), 'hls', 1)
    d.assets[0]!.error = { code: 'PROTECTED_CONTENT', message: 'm', retryable: false }
    const items = pageItems([['d', d]])
    expect(items).toHaveLength(1)
    expect(badgeCount(items)).toBe(0)
  })
  it('does not count manifests before they are examined, since they may be children', () => {
    const d = newDoc(1, 0)
    see(d, M('m'), 1, null)
    see(d, M('v1'), 2, null)
    expect(badgeCount(pageItems([['d', d]]))).toBe(0)
  })
  it('ignores inactive documents', () => {
    const d = newDoc(1, 0)
    d.players = [direct('https://a/v.mp4')]
    d.active = false
    expect(pageItems([['d', d]])).toEqual([])
  })
})

describe('AC-06 same-document navigation', () => {
  it('removes the old asset and finds the new one', () => {
    const d = newDoc(1, 0)
    see(d, M('old'), 10)
    d.players = [player({ startedAt: 5 })]
    navigate(d, 1000, d.players)
    d.players = [player({ src: 'blob:2', startedAt: 1005, duration: 50 })]
    expect(urls(d)).toEqual([])
    see(d, M('new'), 1010, 50)
    expect(urls(d)).toEqual([M('new')])
    expect(outcome(d, d.players[0]!)).toBe(M('new'))
  })
  it('files a late answer under the page that asked for it', () => {
    const d = newDoc(1, 0)
    navigate(d, 5000, [])
    see(d, M('late'), 900) // requested before the navigation, answered after it
    d.players = [player({ startedAt: 5001 })]
    expect(urls(d)).toEqual([])
    expect(outcome(d, d.players[0]!)).toBe('UNRESOLVED_BLOB')
  })
  it('keeps the asset of a player that survives the navigation, until it is removed', () => {
    const d = newDoc(1, 0)
    see(d, M('mini'), 10)
    const mini = player({ startedAt: 5 })
    navigate(d, 1000, [mini])
    d.players = [mini, player({ src: 'blob:2', startedAt: 1001, duration: 40 })]
    see(d, M('new'), 1002, 40)
    expect(urls(d).sort()).toEqual([M('mini'), M('new')])
    navigate(d, 2000, d.players)
    navigate(d, 3000, [mini])
    d.players = [mini]
    expect(outcome(d, mini)).toBe(M('mini'))
    d.players = []
    expect(urls(d)).toEqual([])
  })
  it('accepts a manifest fetched just before the address changed', () => {
    const d = newDoc(1, 0)
    see(d, M('old'), 100, 100)
    navigate(d, 5000, [player({ startedAt: 90 })])
    d.players = [player({ src: 'blob:2', startedAt: 5001, duration: 60 })]
    see(d, M('prefetched'), 4800, 60)
    expect(outcome(d, d.players[0]!)).toBe(M('prefetched'))
    expect(urls(d)).toEqual([M('prefetched')])
  })
  it('never falls back to the previous video when durations are equal', () => {
    const d = newDoc(1, 0)
    see(d, M('old'), 4500, 100)
    navigate(d, 5000, [player({ startedAt: 4400 })])
    d.players = [player({ src: 'blob:2', startedAt: 5001 })]
    expect(outcome(d, d.players[0]!)).toBe('UNRESOLVED_BLOB')
  })
  it('recognizes a manifest that is requested again after returning', () => {
    const d = newDoc(1, 0)
    see(d, M('a'), 10)
    navigate(d, 1000, [])
    navigate(d, 2000, [])
    see(d, M('a'), 2010)
    expect(urls(d)).toEqual([M('a')])
  })
  it('ignores navigation reports that arrive out of order and forgets offered formats', () => {
    const d = newDoc(1, 0)
    d.offered = { x: ['f'] }
    navigate(d, 2000, [])
    expect(d.offered).toEqual({})
    navigate(d, 1000, [])
    expect(d.since).toBe(2000)
  })
  it('bounds what it remembers', () => {
    const d = newDoc(1, 0)
    for (let i = 0; i < 300; i++) observe(d, M(String(i)), 'hls', i)
    expect(d.assets.length).toBeLessThanOrEqual(60)
    expect(d.assets.at(-1)!.url).toBe(M('299'))
  })
})

describe('discovery is limited to what the user can see', () => {
  const doc = (p: Player) => { const d = newDoc(1, 0); observe(d, M('m'), 'hls', 1); d.players = [p]; return d }
  it('waits for a visible stream', () => {
    expect(wantsDiscovery(doc(player({ visible: false })))).toBe(false)
    expect(wantsDiscovery(doc(player()))).toBe(true)
    expect(wantsDiscovery(doc(direct('https://a/v.mp4')))).toBe(false)
  })
  it('does not repeat finished work or examine obsolete manifests', () => {
    const d = doc(player())
    d.assets[0]!.error = { code: 'X', message: '', retryable: true }
    expect(wantsDiscovery(d)).toBe(false)
    const e = doc(player({ startedAt: 9001 }))
    navigate(e, 9000, [])
    e.players = [player({ startedAt: 9001 })]
    expect(relevant(e)).toEqual([])
    expect(wantsDiscovery(e)).toBe(false)
  })
})

describe('a source replaced without navigation', () => {
  const swapped = () => {
    const d = newDoc(1, 0)
    see(d, M('old'), 10)
    setPlayers(d, [player()], [])
    setPlayers(d, [direct('https://a/v.mp4', { startedAt: 500 })], [])
    return d
  }
  it('drops the manifest of the replaced player', () => {
    expect(urls(swapped())).toEqual(['https://a/v.mp4'])
  })
  it('finds it again when the player reattaches without a new request', () => {
    const d = swapped(), again = player({ src: 'blob:9', startedAt: 900 })
    setPlayers(d, [again], [])
    expect(outcome(d, again)).toBe(M('old'))
    expect(urls(d)).toEqual([M('old')])
  })
  it('prefers a current manifest over a retired one of equal length', () => {
    const d = swapped(), next = player({ src: 'blob:9', startedAt: 900 })
    see(d, M('new'), 890)
    setPlayers(d, [next], [])
    expect(outcome(d, next)).toBe(M('new'))
  })
  it('keeps a manifest that another player still uses', () => {
    const d = newDoc(1, 0)
    see(d, M('m'), 10)
    setPlayers(d, [player(), player({ src: 'blob:2' })], [])
    setPlayers(d, [player()], [])
    expect(urls(d)).toEqual([M('m')])
  })
})

describe('pageKey', () => {
  it('ignores anchors but not client-side routes', () => {
    expect(pageKey('https://a/v?id=1#comments')).toBe(pageKey('https://a/v?id=1'))
    expect(pageKey('https://a/v?id=1')).not.toBe(pageKey('https://a/v?id=2'))
    expect(pageKey('https://a/#/v/1')).not.toBe(pageKey('https://a/#/v/2'))
    expect(pageKey('https://a/#!/v/1')).not.toBe(pageKey('https://a/#!/v/2'))
  })
})

describe('AC-06 players and manifests of different pages', () => {
  it('does not link a surviving player to a stray manifest from before it existed', () => {
    const d = newDoc(1, 0)
    see(d, M('stray'), 4900) // answered late, so it was never cancelled
    navigate(d, 5000, [])
    const mini = player({ startedAt: 5100 })
    see(d, M('mini'), 5110)
    setPlayers(d, [mini], [])
    expect(outcome(d, mini)).toBe(M('mini'))
    expect(urls(d)).toEqual([M('mini')])
    navigate(d, 9000, [mini])
    expect(outcome(d, mini)).toBe(M('mini'))
    expect(urls(d)).toEqual([M('mini')])
  })
  it('keeps a prefetched manifest for its player after the next navigation', () => {
    const d = newDoc(1, 0), p = player({ startedAt: 5001 })
    see(d, M('prefetched'), 4800)
    navigate(d, 5000, [])
    navigate(d, 9000, [p])
    setPlayers(d, [p], [])
    expect(outcome(d, p)).toBe(M('prefetched'))
  })
})

describe('AC-06 requests at the very moment of navigation', () => {
  // Chrome was measured to stamp a request up to half a millisecond before the navigation that caused it.
  const next = () => {
    const d = newDoc(1, 0), old = player({ startedAt: 4000 })
    see(d, M('old'), 4990)
    setPlayers(d, [old], [])
    navigate(d, 5000, [old])
    see(d, M('new'), 4999.6)
    return d
  }
  it('links the new video even if it is as long as the previous one', () => {
    const d = next(), p = player({ src: 'blob:2', startedAt: 5000 })
    setPlayers(d, [p], [])
    expect(outcome(d, p)).toBe(M('new'))
    expect(urls(d)).toEqual([M('new')])
  })
  it('still excludes the previous video, however late it was requested', () => {
    const d = newDoc(1, 0), old = player({ startedAt: 4000 }), p = player({ src: 'blob:2', startedAt: 5000 })
    see(d, M('old'), 4999.6)
    setPlayers(d, [old], [])
    navigate(d, 5000, [old])
    setPlayers(d, [p], [])
    expect(outcome(d, p)).toBe('UNRESOLVED_BLOB')
    expect(urls(d)).toEqual([])
  })
})
