// Extended provider checks (phase 6): real pages that StreamCatch has no special rules for, with the release build. Only works
// under a Creative Commons Attribution licence are downloaded, and the licence is read from its publisher first. Expected
// values come from the site's own description and from separate copies made by ffmpeg, not from the software under test.
import { writeFileSync } from 'node:fs'
import { Lab, PageView, ROOT, ensure, equal, path, run, until } from './lib.mjs'

const lab = await Lab.create('coverage', 'release', { extension: 'release', sites: ['https://commons.wikimedia.org/*', 'https://upload.wikimedia.org/*', 'https://reference.dashif.org/*', 'https://dash.akamaized.net/*', 'https://media.axprod.net/*', 'https://vimeo.com/*', 'https://*.vimeo.com/*', 'https://*.vimeocdn.com/*', 'https://*.akamaized.net/*'] })
/** A failed command names its arguments, and an address can carry a signature. */
const quiet = async (...a) => { try { return await run(...a) } catch (e) { throw new Error(String(e.message).replace(/(https?:\/\/[^/\s]+)\S*/g, '$1/…')) } }
const tool = n => path.join(ROOT, 'tools', `${n}.exe`)
const UA = 'media-licence-check/1.0'
const text = url => until('answer of the site', async () => { const r = await fetch(url, { headers: { 'user-agent': UA } }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.text() }, 30_000, 1000)
const probe = async (file, entries) => JSON.parse((await quiet(tool('ffprobe'), ['-v', 'error', '-show_entries', entries, '-of', 'json', file], { maxBuffer: 1 << 26 })).stdout)
/** Hash of the compressed packets of some streams, which a download without conversion must not change. */
const packets = async (file, maps) => (await quiet(tool('ffmpeg'), ['-v', 'error', '-i', file, ...maps.flatMap(m => ['-map', `0:${m}`]), '-c', 'copy', '-f', 'streamhash', '-'])).stdout.split(/\r?\n/).filter(l => l && !l.startsWith('#')).map(l => {
  const hash = l.split(/[,=]\s*/).at(-1) // the output also has header lines, which are the same for every file
  ensure(/^[0-9a-f]{64}$/.test(hash), `not a hash: ${l}`)
  return hash
})
const creative = async (url, needle) => { const t = (await text(url)).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '); const m = needle.exec(t); ensure(m, `no Creative Commons Attribution licence on ${url}`); return m[0] }
const dashif = mpd => `https://reference.dashif.org/dash.js/latest/samples/dash-if-reference-player/index.html?mpd=${encodeURIComponent(mpd)}&autoLoad=true&muted=true`

const attr = (tag, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1]
/** A DASH playlist with numbered files, read from its text. ffprobe would open every track, which takes half a minute, and some
 *  servers refuse it. `copy` puts together two tracks from these files, because ffmpeg copies at three times playing speed only. */
const numbered = (mpd, height, language = '', bandwidth = undefined) => async () => {
  const x = await text(mpd), [, h, m, s] = /mediaPresentationDuration="PT(?:(\d+)H)?(?:(\d+)M)?([\d.]+)S"/.exec(x), duration = (h ?? 0) * 3600 + (m ?? 0) * 60 + +s
  const tracks = x.match(/<AdaptationSet[\s\S]*?<\/AdaptationSet>/g).flatMap(set => [...set.matchAll(/<Representation[^>]*>/g)].map(({ 0: r, index }) => {
    const own = set.indexOf('<SegmentTemplate') < set.indexOf('<Representation') ? 0 : index, at = set.indexOf('<SegmentTemplate', own), end = set.indexOf('</SegmentTemplate>', at), next = set.indexOf('<Representation', at)
    const template = /<SegmentTemplate[^>]*>/.exec(set.slice(at))[0], line = end >= 0 && (next < 0 || end < next || !own) ? set.slice(at, end) : ''
    const count = [...line.matchAll(/<S [^>]*>/g)].reduce((n, e) => n + 1 + +(attr(e[0], 'r') ?? 0), 0) || Math.ceil(duration / (attr(template, 'duration') / attr(template, 'timescale')))
    return { id: attr(r, 'id'), bandwidth: +attr(r, 'bandwidth'), type: (attr(r, 'mimeType') ?? attr(set.slice(0, set.indexOf('>') + 1), 'mimeType')).split('/')[0], codec_name: { avc1: 'h264', hev1: 'hevc', hvc1: 'hevc', vp09: 'vp9' }[attr(r, 'codecs').split('.')[0]], width: +attr(r, 'width'), height: +attr(r, 'height'), language: attr(set.slice(0, 400), 'lang') ?? '', template, count }
  })).map(t => ({ ...t, codec_type: t.type }))
  const fetchAll = async t => {
    const name = (n, i) => new URL(attr(t.template, n).replaceAll('$RepresentationID$', t.id).replace(/\$Number(?:%0(\d)d)?\$/, (_, w) => String(i).padStart(+(w ?? 0), '0')), mpd).href
    const urls = [name('initialization'), ...Array.from({ length: t.count }, (_, i) => name('media', i + 1))], parts = [], file = path.join(lab.dir, `reference ${t.id}.mp4`)
    let next = 0
    await Promise.all(Array.from({ length: 5 }, async () => { for (let i; (i = next++) < urls.length;) parts[i] = await until('part of the separate copy', async () => { const r = await fetch(urls[i], { headers: { 'user-agent': UA } }); if (r.status === 404 && i === t.count) return Buffer.alloc(1); if (!r.ok) throw new Error(`HTTP ${r.status}`); return Buffer.from(await r.arrayBuffer()) }, 30_000, 1000) }))
    if (parts.at(-1).length === 1) parts.pop()
    writeFileSync(file, Buffer.concat(parts))
    return packets(file, [t.type === 'video' ? 'v:0' : 'a:0'])
  }
  const copy = async () => (await Promise.all([tracks.find(t => t.height === height && t.codec_type === 'video' && (!bandwidth || t.bandwidth === bandwidth)), ...tracks.filter(t => t.type === 'audio' && t.language.startsWith(language))].map(fetchAll))).flat()
  return { streams: tracks, duration, sizes: [...new Set(tracks.filter(t => t.type === 'video').map(v => `${v.height}p`))].sort(), copy }
}
const BBB = 'https://dash.akamaized.net/akamai/bbb_30fps/bbb_30fps.mpd', TOS = 'https://media.axprod.net/TestVectors/v7-Clear/Manifest_1080p.mpd'
/** The playlist that the running page uses. Its address can be signed, so it is never written down. */
const playing = async (p, seen) => {
  const file = await until('playlist of the page', () => seen.find(u => /\.m3u8(\?|$)/.test(u)), 30_000)
  const s = (await probe(file, 'stream=index,codec_type,codec_name,width,height')).streams
  return { file, streams: s, duration: await p.evaluate(() => [...document.querySelectorAll('video')].find(v => v.duration > 0).duration), sizes: [...new Set(s.filter(v => v.codec_type === 'video').map(v => `${v.height}p`))].sort() }
}
const SOURCES = [
  { name: 'Wikimedia Commons, several files', page: 'https://commons.wikimedia.org/wiki/File:Caminandes_3_-_Llamigos_-_Blender_Animated_Short.webm', play: true, height: 240, // The server allows about one request in two seconds, so the separate copy was made once, on 2026-12-24 with curl, and its
    // packet hashes (picture, sound) are kept here. If the site encodes the film again, make a new copy.
    recorded: ['aef95e6ddb0b559a19b73c80c1a8a62307b9121ae12b0db7b5d91743e8482ac5', 'bb2c9089ffcf9cfa435dd2ddf914aaf9e7de1efd4eceed8d429597cf3a008781'],
    licence: async () => {
      const j = JSON.parse(await text('https://commons.wikimedia.org/w/api.php?action=query&format=json&prop=imageinfo&iiprop=extmetadata&titles=File:Caminandes_3_-_Llamigos_-_Blender_Animated_Short.webm'))
      const l = Object.values(j.query.pages)[0].imageinfo[0].extmetadata.LicenseShortName.value
      ensure(/^CC BY [\d.]+$/.test(l), `licence is ${l}`)
      return l
    },
    truth: async (_, seen) => numbered(await until('playlist of the page', () => seen.find(u => /\.mpd(\?|$)/.test(u)), 30_000), 240)() },
  { name: 'Vimeo, Sintel', page: 'https://vimeo.com/19934655', wait: true,
    licence: async p => equal(await p.$eval('link[rel="license"]', e => e.href), 'https://creativecommons.org/licenses/by/3.0/', 'licence stated by the page'),
    truth: playing },
  { name: 'DASH, Big Buck Bunny', page: dashif(BBB), // Two tracks have 180 lines. The one that is not offered first is chosen, and the menu must name it by its bit rate.
    pick: /^180p.* 254 kbps/, height: 180, licence: () => creative('https://peach.blender.org/about/', /Creative Commons Attribution 3\.0/i), truth: numbered(BBB, 180, '', 254320) },
  { name: 'DASH, Tears of Steel, several languages', page: dashif(TOS), pick: /^288p.*h264/, height: 288, codec: 'h264', sound: '(et', licence: () => creative('https://mango.blender.org/sharing/', /Creative Commons Attribution 3\.0/i), truth: numbered(TOS, 288, 'et') },
]
try {
  await lab.chrome()
  lab.version = await lab.browser.version()
  const later = []
  for (const s of SOURCES) {
    let d, facts
    await lab.test('BL-02 QD-05', `${s.name}: found on the real page, all qualities listed`, async () => {
      const p = await lab.browser.newPage(), seen = []
      p.on('request', r => seen.push(r.url()))
      await p.goto(s.page, { waitUntil: 'domcontentloaded' })
      if (s.wait) await p.waitForFunction(() => document.querySelector('video')?.duration > 0, { timeout: 30_000 })
      const licence = await s.licence(p)
      facts = s.truth(p, seen)
      facts.catch(() => {}) // reported below
      if (s.play) { // this site creates its player only for playback
        await (await p.waitForSelector('.mw-tmh-play-icon', { visible: true, timeout: 15_000 })).click()
        await p.waitForFunction(() => [...document.querySelectorAll('video')].some(v => v.videoHeight > 0), { timeout: 20_000 })
      }
      const t = await facts
      const q = new PageView(p)
      const m = await until('menu with formats', async () => { const x = await q.menu(); if (!x.formats.length) { await q.click((await q.mine()).find(n => n.attrs['data-sc'] === 'open')); throw new Error(`${x.state}: ${x.text}`) } return x }, 45_000, 1000)
      const mine = [...new Set(m.formats.map(f => /^\d+p/.exec(f.label)?.[0]).filter(Boolean))].sort()
      equal(mine, t.sizes, 'resolutions')
      const audio = s.sound && await q.selectAudio(s.sound)
      s.height ??= Math.min(...t.sizes.map(parseFloat)) // the smallest quality, to transfer little
      d = await q.download(s.pick ?? new RegExp(`^${s.height}p`))
      // The separate copy is made at the same time as the download.
      const v = t.streams.find(x => x.codec_type === 'video' && x.height === s.height && (!s.codec || x.codec_name === s.codec))
      s.expected = { v, copy: s.recorded ? Promise.resolve(s.recorded) : t.copy ? t.copy() : packets(t.file, [v.index, ...t.streams.filter(x => x.codec_type === 'audio').map(a => a.index)]) }
      s.expected.copy.catch(() => {}) // reported below
      if (process.env.LIVE_SHOTS) await p.screenshot({ path: path.join(process.env.LIVE_SHOTS, `coverage-${s.height}.png`) })
      await p.close()
      return { licence, resolutions: mine, sounds: m.audio.map(a => a.text), audio, formats: m.formats.length }
    })
    if (d) later.push([s, facts, d])
  }
  await Promise.all(later.map(([s, facts, d]) => lab.test('BL-02 HD-02 AV-03', `${s.name}: the file is complete and unchanged`, async () => {
    const t = await facts, { v } = s.expected, j = await lab.worker.finished(d.jobId, 480_000)
    equal(j.state, 'COMPLETED', `${j.errorCode} ${j.errorMessage}`)
    const got = await probe(j.outputPath, 'stream=codec_type,codec_name,width,height:stream_tags=language:format=duration'), pic = got.streams.find(x => x.codec_type === 'video')
    equal([pic.width, pic.height, pic.codec_name], [v.width, v.height, v.codec_name], 'picture')
    ensure(Math.abs(got.format.duration - t.duration) <= 1, `duration ${got.format.duration}, want ${t.duration}`)
    const [mine, theirs] = await Promise.all([packets(j.outputPath, ['v:0', 'a:0']), s.expected.copy, quiet(tool('ffmpeg'), ['-v', 'error', '-xerror', '-i', j.outputPath, '-f', 'null', '-'])])
    equal(mine[0], theirs[0], 'packets of the picture')
    ensure(theirs.slice(1).includes(mine[1]), `packets of the sound: ${mine[1]} is not among ${theirs.slice(1)}`)
    ensure(mine.length === 2 && mine[0] !== mine[1] && theirs.length >= 2, 'picture and sound were not hashed separately')
    return { hashes: mine, compared: 'packets equal a separate copy', file: path.basename(j.outputPath), size: j.outputSize, duration: got.format.duration, stated: t.duration, codecs: got.streams.map(x => x.codec_name), language: got.streams.find(x => x.codec_type === 'audio')?.tags?.language }
  }, 520_000)))
} catch (e) { lab.results.push({ id: 'SETUP', title: 'suite', result: 'FAIL', actual: e.stack }); console.log(e) } finally { await lab.finish() }
