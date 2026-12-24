import { expect, test } from 'vitest'
import { incomplete } from '../src/detection/logic'
import { newDoc, observe, pageItems, resolve, setPlayers } from '../src/detection/page'
import type { Metadata, Player, VideoFormat } from '../src/types'

const U = 'https://cdn.example/v/master.m3u8'
const meta = (duration: number, ids = ['a', 'b'], related = ['https://cdn.example/v/720.m3u8']): Metadata =>
  ({ sourceId: 's', kind: 'hls', title: '', duration, formats: ids.map(id => ({ id }) as VideoFormat), relatedUrls: related })
const player = (duration: number): Player => ({ kind: 'mse', src: 'blob:x', duration, startedAt: 5, visible: true, encrypted: false, label: '', poster: '' }) as unknown as Player
function page(...assets: [string, Metadata | undefined][]) {
  const d = newDoc(1, 0)
  assets.forEach(([url, m], i) => { observe(d, url, 'hls', 10 + i); const a = d.assets.find(x => x.url === url)!; if (m) a.meta = m })
  setPlayers(d, [player(60)], [])
  return { d, urls: pageItems([['doc', d]]).map(i => i.url), linked: resolve(d, d.players[0]!) }
}

test('a playlist that is requested again with a new signature stays one video and uses the fresh link', () => {
  const { urls, linked } = page([`${U}?token=1`, meta(60)], [`${U}?token=2`, meta(60, ['a', 'b'], ['https://cdn.example/v/720.m3u8?token=2'])])
  expect(urls).toEqual([`${U}?token=2`])
  expect(linked).toMatchObject({ type: 'asset', url: `${U}?token=2` })
})
test('common signature parameters are recognized, whatever their order', () => {
  expect(page([`${U}?q=1&Expires=5&Signature=a`, meta(60)], [`${U}?Signature=b&Expires=9&q=1`, meta(60)]).urls).toHaveLength(1)
  expect(page([`${U}?hdnts=exp=1~hmac=a`, meta(60)], [`${U}?hdnts=exp=2~hmac=b`, meta(60)]).urls).toHaveLength(1)
})
test('a link that has not been examined yet does not hide the one in use', () => {
  const { urls, linked } = page([`${U}?token=1`, meta(60)], [`${U}?token=2`, undefined])
  expect(urls).toEqual([`${U}?token=1`])
  expect(linked).toMatchObject({ type: 'asset' })
})
test('different videos are never merged', () => {
  expect(page([`${U}?id=1`, meta(60)], [`${U}?id=2`, meta(60)]).urls).toHaveLength(2)
  expect(page([`${U}?token=1`, meta(60)], [`${U}?token=2`, meta(60.4)]).urls).toHaveLength(2)
  expect(page([`${U}?token=1`, meta(60)], [`${U}?token=2`, meta(60, ['a', 'c'])]).urls).toHaveLength(2)
  expect(page([`${U}?token=1`, meta(60)], [`${U}?token=2`, meta(60, ['a', 'b'], ['https://cdn.example/w/720.m3u8'])]).urls).toHaveLength(2)
  expect(page([`${U}?token=1`, meta(60)], ['https://cdn.example/w/master.m3u8?token=1', meta(60)]).urls).toHaveLength(2)
})
test('the same video in two frames is listed once', () => {
  const a = page([`${U}?token=1`, meta(60)]).d, b = page([`${U}?token=2`, meta(60)]).d
  expect(pageItems([['x', a], ['y', b]])).toHaveLength(1)
})

test('a lone media playlist from a host out of reach is not taken for the complete set of qualities', () => {
  const lone = { ...meta(60, ['a']), relatedUrls: [] }, hosts = ['https://cdn.example/*']
  expect(incomplete(U, lone, hosts)).toBe(true)
  expect(incomplete(U, lone, [])).toBe(false) // every request was visible, so there is no master playlist
  expect(incomplete(U, lone, ['https://other.example/*'])).toBe(false)
  expect(incomplete(U, meta(60, ['a']), hosts)).toBe(false) // a master playlist with one quality
  expect(incomplete(U, { ...lone, kind: 'dash' }, hosts)).toBe(false)
})
