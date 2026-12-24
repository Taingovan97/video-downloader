// QD-05 with the real provider: release extension, host and worker, real pages of two videos under a Creative Commons
// Attribution licence. Expected values come from separate yt-dlp and ffprobe runs, not from the software under test.
// Results depend on the network and the provider and are reported apart from local results. No address is written to the log.
import { mkdirSync, writeFileSync } from 'node:fs'
import { Lab, PageView, ROOT, ensure, equal, path, run, sleep, until } from './lib.mjs'

const lab = await Lab.create('live', 'release', { extension: 'release', sites: ['https://www.youtube.com/*', 'https://peertube.tv/*'] })
const tool = n => path.join(ROOT, 'tools', `${n}.exe`)
const ytdlp = (...a) => run(tool('yt-dlp'), ['--ignore-config', '--no-warnings', '--js-runtimes', `node:${process.execPath}`, ...a], { maxBuffer: 1 << 26 })
const watch = id => `https://www.youtube.com/watch?v=${id}`
const VIDEO = { id: 'SkVqJ1SGeL0', page: watch('SkVqJ1SGeL0'), pick: /^1080p/, w: 1920, h: 1080 } // Caminandes 3, Blender Foundation
const SHORT = { id: 'ljj8nhLYt6A', page: 'https://www.youtube.com/shorts/ljj8nhLYt6A', pick: /^1080×1920/, w: 1080, h: 1920 } // Blender Fundraiser

/** Hashes the compressed packets of one stream, which a merge without conversion must not change. */
const packets = async (file, stream) => (await run(tool('ffmpeg'), ['-v', 'error', '-i', file, '-map', `0:${stream}:0`, '-c', 'copy', '-f', 'streamhash', '-'])).stdout.trim().split('=').at(-1)
const probe = async file => JSON.parse((await run(tool('ffprobe'), ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate,duration:format=duration', '-of', 'json', file])).stdout)

async function independent(v) {
  const j = JSON.parse((await ytdlp('--print', '%(.{title,duration,license,formats})j', watch(v.id))).stdout)
  ensure(/Creative Commons/.test(j.license ?? ''), `licence is ${j.license}`)
  return { ...j, license: j.license, formats: j.formats.map(f => ({ id: f.format_id, key: `ytdlp-${f.vcodec === 'none' && f.language ? `${f.format_id.replace(/-\d+$/, '')}-${f.language}` : f.format_id}`, w: f.width, h: f.height, v: f.vcodec, a: f.acodec, abr: f.abr, dur: Number(new URL(f.url).searchParams.get('dur')) || null })) }
}

async function check(v) {
  const truth = independent(v)
  truth.catch(() => {}) // reported by the first test that awaits it
  let q, d, playing
  await lab.test('QD-05', `${v.name}: page, button and menu match an independent listing`, async () => {
    const p = await lab.browser.newPage()
    await p.goto(v.page, { waitUntil: 'domcontentloaded' })
    // A consent page may come first. Only necessary cookies are accepted, in the temporary test profile.
    const reject = await p.waitForSelector('::-p-xpath(//button[contains(@aria-label, "Reject") or .//span[contains(text(), "Reject all")]])', { timeout: 2500 }).catch(() => null)
    if (reject) await reject.click()
    q = new PageView(p)
    await p.waitForFunction(() => [...document.querySelectorAll('video')].some(x => x.videoHeight > 0), { timeout: 20_000 }).catch(() => {})
    playing = await p.evaluate(() => [...document.querySelectorAll('video')].map(x => `${x.videoWidth}x${x.videoHeight}`))
    const clicked = Date.now()
    const m = await until('menu with formats', async () => { const x = await q.menu(); return x.state !== 'loading' && x }, 45_000)
    ensure(m.formats.length, `${m.state}: ${m.text}`)
    const menuMs = Date.now() - clicked
    const t = await truth, sizes = a => [...new Set(a)].sort()
    const mine = sizes(m.formats.map(f => /^(\d+×\d+|\d+p)/.exec(f.label)?.[0]).filter(Boolean))
    equal(mine, sizes(t.formats.filter(f => f.v && f.v !== 'none' && f.h).map(f => f.w < f.h ? `${f.w}×${f.h}` : `${f.h}p`)), 'resolutions')
    // The provider sometimes leaves a format out of one answer, so an unknown ID is looked up in a second independent listing.
    const unknown = list => m.formats.filter(f => !list.some(x => x.key === f.id)).map(f => f.id)
    let missing = unknown(t.formats), listings = 1
    if (missing.length) { listings++; missing = unknown([...t.formats, ...(await independent(v)).formats]) }
    equal(missing, [], 'formats that no independent listing contains')
    if (process.env.LIVE_SHOTS) await p.screenshot({ path: path.join(process.env.LIVE_SHOTS, `${v.name}.png`) })
    return { license: t.license, menuMs, listings, playing, resolutions: mine, offered: m.formats.map(f => f.label), buttons: (await q.nodes()).filter(x => x.attrs['data-sc'] === 'open').length }
  })
  await lab.test('QD-05 QD-02', `${v.name}: choose ${v.w}x${v.h}`, async () => {
    d = await q.download(v.pick)
    const j = await lab.worker.job(d.jobId)
    equal(j.formatId, d.formatId, 'format ID in worker')
    return { playing, ...d }
  })
  await q?.page.close().catch(() => {})
  await lab.test('QD-05 AV-02', `${v.name}: file has the chosen picture and the original sound`, async () => {
    const j = await lab.worker.finished(d.jobId), t = await truth
    equal(j.state, 'COMPLETED', `${j.errorCode} ${j.errorMessage}`)
    const ref = path.join(lab.dir, `reference ${v.id}`), ids = [j.plan.videoFormatId, j.plan.audioFormatId].map(k => t.formats.find(f => f.key === k).id)
    mkdirSync(ref)
    const file = j.outputPath, dur = t.formats.find(f => f.id === ids[0]).dur
    const [info] = await Promise.all([probe(file),
      run(tool('ffmpeg'), ['-v', 'error', '-xerror', '-i', file, '-map', '0:v', '-map', '0:a', '-f', 'null', '-']),
      ytdlp('-f', ids.join(','), '--fixup', 'never', '-o', path.join(ref, '%(format_id)s.%(ext)s'), watch(v.id))])
    const s = info.streams, video = s.find(x => x.codec_type === 'video'), files = (await import('node:fs')).readdirSync(ref)
    equal([video.width, video.height, s.length], [v.w, v.h, 2], 'picture size and streams')
    ensure(Math.abs(info.format.duration - dur) <= 0.25, `duration ${info.format.duration}, want ${dur}`)
    const same = {}
    for (const [i, kind] of [[0, 'v'], [1, 'a']]) {
      const other = path.join(ref, files.find(f => f.startsWith(`${ids[i]}.`)))
      same[kind] = equal(await packets(file, kind), await packets(other, kind), `packets of stream ${kind}`)
    }
    const { stderr } = await run(tool('ffmpeg'), ['-hide_banner', '-i', file, '-map', '0:a', '-af', 'volumedetect', '-f', 'null', '-'])
    const mean = Number(/mean_volume: (-?[\d.]+)/.exec(stderr)?.[1])
    ensure(mean > -60, `sound is silent (${mean} dB)`)
    return { file: path.basename(file), formats: ids, attempts: j.attempts, streams: s, duration: info.format.duration, expectedDuration: dur, meanVolume: mean, packetHashes: same }
  })
}

async function generic({ host, id }) {
  let q, d, truth
  await lab.test('BL-02 HL-01', 'PeerTube: an unknown site with an HLS player offers exactly its qualities', async () => {
    truth = await (await fetch(`${host}/api/v1/videos/${id}`)).json()
    ensure(/^CC BY( |$)|^Attribution$/.test(truth.licence?.label ?? ''), `licence is ${truth.licence?.label}`)
    const p = await lab.browser.newPage()
    await p.goto(`${host}/w/${id}`, { waitUntil: 'domcontentloaded' })
    q = new PageView(p)
    await p.waitForFunction(() => document.querySelector('video')?.duration > 0, { timeout: 30_000 }).catch(() => {})
    const kind = await p.evaluate(() => document.querySelector('video')?.currentSrc.split(':')[0])
    equal(kind, 'blob', 'source of the player')
    const m = await until('menu with formats', async () => { const x = await q.menu(); return x.state !== 'loading' && x }, 45_000)
    ensure(m.formats.length, `${m.state}: ${m.text}`)
    const want = truth.streamingPlaylists[0].files.filter(f => f.hasVideo).map(f => f.resolution.id).sort((a, b) => b - a)
    const lines = m.formats.map(f => /^(\d+)×\d+|^(\d+)p/.exec(f.label)).filter(Boolean).map(x => Number(x[1] ?? x[2])) // the site names portrait videos by their width
    equal(lines, want, 'qualities')
    if (process.env.LIVE_SHOTS) await p.screenshot({ path: path.join(process.env.LIVE_SHOTS, 'PeerTube.png') })
    return { licence: truth.licence.label, playing: await p.evaluate(() => document.querySelector('video').videoHeight), offered: m.formats.map(f => f.label) }
  })
  await lab.test('BL-02 HD-02', 'PeerTube: the 1080p file is complete and unchanged', async () => {
    // The site also states the size of the picture and the length. The reference is a separate copy of the original file.
    const file = truth.streamingPlaylists[0].files.find(f => f.resolution.id === 1080), ref = path.join(lab.dir, 'reference.mp4')
    const reference = fetch(file.fileUrl).then(async r => { ensure(r.ok, `reference: HTTP ${r.status}`); writeFileSync(ref, Buffer.from(await r.arrayBuffer())) })
    reference.catch(() => {}) // reported below
    d = await q.download(/^1080(p|×)/)
    await q.page.close()
    const j = await lab.worker.finished(d.jobId)
    equal(j.state, 'COMPLETED', `${j.errorCode} ${j.errorMessage}`)
    const [info] = await Promise.all([probe(j.outputPath), run(tool('ffmpeg'), ['-v', 'error', '-xerror', '-i', j.outputPath, '-f', 'null', '-']), reference])
    const video = info.streams.find(s => s.codec_type === 'video')
    equal([video.width, video.height], [file.width, file.height], 'picture size')
    ensure(Math.abs(info.format.duration - truth.duration) <= 1, `duration ${info.format.duration}, want ${truth.duration}`)
    const same = {}
    for (const kind of ['v', 'a']) same[kind] = equal(await packets(j.outputPath, kind), await packets(ref, kind), `packets of stream ${kind}`)
    return { file: path.basename(j.outputPath), duration: info.format.duration, siteDuration: truth.duration, packetHashes: same }
  })
}

try {
  await lab.chrome()
  lab.version = await lab.browser.version()
  for (const v of [{ ...VIDEO, name: 'Video' }, { ...SHORT, name: 'Short' }]) { await check(v); await sleep(200) }
  // A site that StreamCatch knows nothing about: its own player loads HLS with byte ranges in fMP4 through MediaSource.
  await generic({ host: 'https://peertube.tv', id: 'f8bb2a22-8fe3-4a36-8459-4504fd01ac2a' })
  // Nothing is requested for the second Short, because its licence is unknown. Only the page's own address is compared.
  await lab.test('QD-05 AC-06', 'Moving to the next Short on the real site replaces the entry', async () => {
    const p = await lab.browser.newPage(), id = () => p.evaluate(() => /^\/shorts\/([\w-]{11})$/.exec(location.pathname)?.[1])
    await p.goto(SHORT.page, { waitUntil: 'domcontentloaded' })
    await lab.hasBadge('1', 20_000)
    const first = await id()
    const second = await until('next Short', async () => { await p.keyboard.press('ArrowDown'); await sleep(700); const x = await id(); return x && x !== first && x }, 20_000)
    const popup = await lab.popup()
    const shown = await until('popup entry of the shown Short', async () => {
      const got = await popup.$$eval('[data-asset]', es => es.map(e => e.dataset.asset)), now = await id()
      return got.length === 1 && got[0] === watch(now) && { now, titled: await popup.$eval('[data-asset] p', e => e.textContent !== 'Untitled video') }
    }, 10_000)
    await popup.close(); await p.close()
    return { changed: first !== second, titled: shown.titled }
  })
} catch (e) { lab.results.push({ id: 'SETUP', title: 'suite', result: 'FAIL', actual: e.stack }); console.log(e) } finally { await lab.finish() }
