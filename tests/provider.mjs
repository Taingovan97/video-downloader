// Provider pages without the provider: a page like YouTube's is served under youtube.com addresses, every other request is
// blocked, and a stand-in for yt-dlp returns addresses of local fixtures. Extension, host and worker are the real ones.
import { readFileSync } from 'node:fs'
import { Lab, PageView, ROOT, ensure, equal, heights, path, sleep, until } from './lib.mjs'

const lab = await Lab.create('provider', 'test', { tools: path.join(ROOT, 'dist/test/tools'), sites: ['https://www.youtube.com/*'] })
const W = (w, h, tone, dur, codec = 'h264') => ({ w, h, tone, dur, fps: 30, codec })
const port = new URL(lab.url).port.padStart(5, '0'), id = kind => `${kind}_${port}_`
const html = readFileSync(path.join(ROOT, 'test-fixtures/pages/provider.html'))
const checks = [], blocked = [], outside = []
const later = (test, title, d, want, name) => checks.push({ test, title, d, want, name })

async function open(address, ready = '() => document.querySelector("#v").videoHeight > 0') {
  const p = await lab.browser.newPage()
  await p.setRequestInterception(true)
  p.on('request', r => {
    const u = new URL(r.url())
    if (u.protocol === 'blob:' || u.protocol === 'data:') return r.continue()
    if (u.pathname.startsWith('/fixture/')) return r.respond({ contentType: 'video/mp4', body: readFileSync(path.join(ROOT, 'test-fixtures/media/dash/seg', path.basename(u.pathname))) })
    if (u.pathname === '/host') return r.respond({ contentType: 'text/html', body: `<body style="margin:0"><iframe style="border:0" width=700 height=420 src="https://www.youtube.com/embed/${id('tall')}?rel=0"></iframe>` })
    if (r.resourceType() === 'document') return r.respond({ contentType: 'text/html; charset=utf-8', body: html })
    blocked.push(u.host + u.pathname)
    return r.abort()
  })
  p.on('requestfinished', r => { const a = r.response()?.remoteAddress().ip; if (a && a !== '127.0.0.1') outside.push(new URL(r.url()).host) })
  await p.goto(address.startsWith('http') ? address : `https://www.youtube.com${address}`)
  if (ready) await p.waitForFunction(`(${ready})()`, { timeout: 15_000 })
  return new PageView(p)
}
const buttons = async p => (await p.nodes()).filter(x => x.attrs['data-sc'] === 'open').length
const entries = p => p.$$eval('[data-asset]', es => es.map(e => ({ url: e.dataset.asset, kind: e.dataset.kind, title: e.querySelector('p').textContent })))

try {
  await lab.chrome()
  lab.version = await lab.browser.version()
  let p
  await lab.test('QD-05 QD-01', 'Watch page: real qualities at 480p playback; one button although a preview is present', async () => {
    p = await open(`/watch?v=${id('wide')}&list=PL1`)
    await lab.hasBadge('1')
    equal(await buttons(p), 1, 'buttons')
    const m = await p.menu()
    equal(heights(m), [1080, 720, 480, 360], 'offered heights')
    equal(await p.page.evaluate(() => v.videoHeight), 480, 'playback')
    equal(m.audio.map(a => a.text), ['Sound: English (en)', 'Sound: Vietnamese (vi)'], 'sound choices')
    const best = (await p.mine()).filter(x => x.attrs['data-sc-format'] && /Recommended/.test(x.text)).map(x => x.text)
    ensure(best.length === 1 && best[0].startsWith('1080p'), `recommended: ${best}`)
    return m.formats.map(f => f.label)
  })
  await lab.test('QD-05 QD-02 AV-03', 'Choose 1080p with Vietnamese sound', async () => {
    const audio = await p.selectAudio('(vi)'), d = await p.download(/^1080p/), j = await lab.worker.job(d.jobId)
    equal([j.formatId, j.audioFormatId], [d.formatId, audio], 'IDs in worker')
    equal([d.formatId, audio], ['ytdlp-137', 'ytdlp-140-vi'], 'provider IDs')
    later('QD-02 AV-02 AV-03', '1080p with Vietnamese sound', d, W(1920, 1080, 880, 102), 'Fixture wide [1080p vi].mp4')
    return { ...d, audio }
  })
  await lab.test('QD-05 AC-06', 'Moving to a Short without reload closes the menu and replaces the entry', async () => {
    await p.click((await p.nodes()).find(x => x.attrs['data-sc'] === 'open')); await p.menu()
    await p.page.evaluate(a => { void go(a, 'Second title - YouTube') }, `/shorts/${id('tall')}`)
    await until('closed menu', async () => !(await p.nodes()).some(x => x.attrs.class === 'menu'), 390, 20) // before the player changes
    const early = await p.menu() // the element still shows the previous video
    equal(early.formats.filter(f => !/^Audio/.test(f.label)).map(f => f.label.split(' ')[0]), ['1080×1920', '360×640'], 'portrait sizes')
    await p.page.waitForFunction(() => document.title.startsWith('Second'))
    const popup = await lab.popup()
    const got = await until('popup entry', async () => { const e = await entries(popup); return e.length === 1 && e[0].title === 'Second title' && e })
    await popup.close()
    equal(got[0].url, `https://www.youtube.com/watch?v=${id('tall')}`)
    await p.menu().catch(() => {})
    const d = await p.download(/^1080×1920/)
    later('QD-05 QD-02', 'Short at 1080x1920', d, W(1080, 1920, 440, 12), 'Fixture tall [1080x1920 en].mp4')
    return { entry: got[0], ...d }
  })
  await lab.test('QD-05', 'Start page: previews get no button and no entry', async () => {
    await p.page.close()
    const h = await open('/', '() => document.querySelector("#p").videoHeight > 0')
    await sleep(700)
    equal(await buttons(h), 0, 'buttons'); equal(await lab.badge(), '', 'badge')
    await h.page.close()
  })
  await lab.test('QD-04', 'Variants of one height share a row and can be expanded', async () => {
    const q = await open(`/watch?v=${id('vars')}`), m = await q.menu()
    const rows = (await q.mine()).filter(x => x.attrs.class === 'row')
    equal(m.formats.filter(f => f.label.startsWith('720p')).length, 3, 'variants'); equal(rows.length, 2, 'rows')
    const d = await q.download(/vp9/)
    equal(d.formatId, 'ytdlp-247')
    later('QD-04', '720p VP9 variant', d, W(1280, 720, 440, 8, 'vp9'))
    await q.page.close()
    return m.formats.map(f => f.label)
  })
  await lab.test('QD-05 AC-05', 'Popup: show formats, choose sound and quality', async () => {
    const q = await open(`/watch?v=${id('wide')}`)
    const before = new Set((await lab.worker.jobs()).map(j => j.id))
    const popup = await lab.popup()
    await (await popup.waitForSelector('[data-asset] button')).click()
    await (await popup.waitForSelector('[data-sc="audio"]')).select('ytdlp-140-vi')
    const groups = await popup.$$eval('optgroup', es => es.map(e => e.label))
    await (await popup.$('select[aria-label^="Choose"]')).select('ytdlp-134')
    await popup.click('[data-sc="start"]')
    const j = await until('job', async () => (await lab.worker.jobs()).find(x => !before.has(x.id)))
    equal([j.formatId, j.audioFormatId], ['ytdlp-134', 'ytdlp-140-vi'], 'IDs in worker')
    await popup.close(); await q.page.close()
    later('QD-03 AV-03', '360p with Vietnamese sound from the popup', { jobId: j.id }, W(640, 360, 880, 102))
    return groups
  })
  await lab.test('QD-05 AC-05', 'Embedded player in a page of another site', async () => {
    const q = await open(`${lab.url}/host`, null)
    const frame = await until('frame', () => q.page.frames().find(f => f.url().includes('/embed/')))
    ensure(frame.client !== q.page.mainFrame().client, 'the frame must be isolated for this check')
    q.cdp = frame.client
    const m = await q.menu()
    equal(m.formats[0].label.split(' ')[0], '1080×1920')
    const d = await q.download(/^360×640/)
    later('QD-03', 'Embedded video at 360x640', d, W(360, 640, 440, 12))
    await q.page.close()
    return d
  })
  for (const [kind, want] of [['priv', 'PROVIDER_SIGN_IN'], ['live', 'UNSUPPORTED_LIVE'], ['drm_', 'PROTECTED_CONTENT']]) await lab.test('AC-08', `Refused video (${want}): clear message, no job`, async () => {
    const jobs = (await lab.worker.jobs()).length, q = await open(`/watch?v=${id(kind)}`), m = await q.menu()
    equal(m.state, want); equal((await lab.worker.jobs()).length, jobs, 'worker jobs')
    await q.page.close()
    return m.text
  })
  await Promise.all(checks.map(c => lab.test(c.test, `Verified file: ${c.title}`, async () => {
    const r = await lab.verify(c.d.jobId, c.want)
    if (c.name) equal(r.job.file, c.name, 'file name')
    return r
  })))
  await lab.test('SETUP-03', 'No test page connected to another computer', async () => { equal(outside, [], 'connections'); return { blocked: [...new Set(blocked)] } })
} catch (e) { lab.results.push({ id: 'SETUP', title: 'suite', result: 'FAIL', actual: e.stack }); console.log(e) } finally { await lab.finish() }
