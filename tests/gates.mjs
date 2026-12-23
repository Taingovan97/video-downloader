// CRITICAL-01 to CRITICAL-04 through the real button, menu, service worker, host and worker in installed Chrome.
import { Lab, ensure, equal, heights, inspect, path, readdirSync, until } from './lib.mjs'

const lab = await Lab.create('gates')
const W = (w, h, tone, dur, fps = 30, codec = 'h264') => ({ w, h, tone, dur, fps, codec })
const height = p => p.page.evaluate(() => document.querySelector('video').videoHeight)
const checks = [] // downloads are verified together at the end, while the UI steps run one after another
const later = (id, title, d, want, extra) => checks.push({ id, title, d, want, extra })
try {
  await lab.chrome()
  lab.version = await lab.browser.version()

  for (const [proto, src] of [['HLS', '/media/hls/master.m3u8'], ['DASH', '/media/dash/manifest.mpd']]) {
    let p
    await lab.test('QD-01', `${proto}: four qualities at 480p playback, unchanged after switching`, async () => {
      p = await lab.open(`multi-quality?src=${src}`, '() => document.querySelector("video").videoHeight === 480 && document.querySelector("video").currentTime > 0.3')
      const a = await p.menu()
      equal(heights(a), [1080, 720, 480, 360], 'offered heights')
      ensure(!a.formats.some(f => /1440|seg|chunk/.test(f.id + f.label)), 'invented quality or segment entry')
      await p.page.evaluate(() => window.setHeight(360))
      await until('360p playback', async () => await height(p) === 360, 20_000)
      await p.click(a.refresh)
      const b = await until('refreshed menu', async () => { const m = await p.settled(); return m.formats.length && m })
      equal(b.formats.map(f => f.id), a.formats.map(f => f.id), 'format IDs')
      return { offered: a.formats.map(f => f.label), playback: [480, 360] }
    })
    await lab.test('QD-02', `${proto}: choose 1080p while a lower quality plays`, async () => {
      // HLS returns to 480p as QD-02 requires; DASH stays at 360p, which covers AC-03.
      if (proto === 'HLS') await p.page.evaluate(() => window.setHeight(480))
      const before = await until('playback quality', async () => { const h = await height(p); return h === (proto === 'HLS' ? 480 : 360) && h }, 20_000)
      let audio
      if (proto === 'DASH') audio = await p.selectAudio('vi')
      const d = await p.download(/^1080p/)
      const j = await lab.worker.job(d.jobId)
      equal(j.formatId, d.formatId, 'format ID in worker')
      if (audio) equal(j.audioFormatId, audio, 'audio ID in worker')
      equal(await height(p), before, 'playback height')
      later(proto === 'HLS' ? 'QD-02 AC-03 HL-01 HD-02 AV-02' : 'DS-01 HD-02 AV-03', `${proto} 1080p output${audio ? ' with Vietnamese sound' : ''}`, d, W(1920, 1080, audio ? 880 : 440, 102))
      return { playing: before, menuId: d.formatId, workerId: j.formatId, audio }
    })
    await lab.test(proto === 'HLS' ? 'QD-03' : 'HD-02', `${proto}: choose ${proto === 'HLS' ? 360 : 720}p`, async () => {
      await p.click((await p.nodes()).find(x => x.attrs['data-sc'] === 'open'))
      await p.menu()
      const d = await p.download(proto === 'HLS' ? /^360p/ : /^720p/)
      later(proto === 'HLS' ? 'QD-03' : 'HD-02', `${proto} ${proto === 'HLS' ? '360p' : '720p'} output`, d, proto === 'HLS' ? W(640, 360, 440, 102) : W(1280, 720, 440, 102))
      return d
    })
    await p?.page.close()
  }

  await lab.test('QD-03 AC-11', 'A 720p-only file offers only 720p; page scripts cannot operate the button', async () => {
    const p = await lab.open('progressive')
    const b = await until('button', async () => (await p.nodes()).find(x => x.attrs['data-sc'] === 'open'))
    const { object } = await p.cdp.send('DOM.resolveNode', { backendNodeId: b.id })
    await p.cdp.send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function(){this.click()}' })
    ensure(!(await p.nodes()).some(x => x.attrs.class === 'menu'), 'a synthetic click opened the menu')
    const m = await p.menu()
    equal(heights(m), [720]); equal(m.formats.length, 1)
    later('AV-01', 'Progressive MP4 with sound', await p.download(/^720p/), W(1280, 720, 440, 12))
    await p.page.close()
    return m.formats.map(f => f.label)
  })
  await lab.test('AV-01', 'Extensionless and silent files', async () => {
    const a = await lab.open('extensionless'); await a.menu()
    later('AV-01', 'Extensionless MP4', await a.download(/^720p/), W(1280, 720, 440, 12)); await a.page.close()
    const b = await lab.open('silent'), m = await b.menu()
    ensure(m.formats[0].label.includes('no sound'), 'silence not disclosed')
    later('AV-03', 'Genuinely silent source', await b.download(/^720p/), W(1280, 720, 0, 12)); await b.page.close()
    return m.formats[0].label
  })
  await lab.test('QD-04', 'Variants that share 720p are listed and chosen exactly', async () => {
    const p = await lab.open('multi-quality?src=/media/variants/master.m3u8&height=720'), m = await p.menu()
    const v = m.formats.filter(f => /^720p/.test(f.label)).map(f => f.label)
    equal(v.length, 3, 'variants')
    later('QD-04', '720p at 60 fps', await p.download(/^720p · 60 fps/), W(1280, 720, 440, 8, 60)); await p.menu(); await p.menu()
    await p.click((await p.nodes()).find(x => x.attrs['data-sc'] === 'open')).catch(() => {})
    later('QD-04', '720p VP9', await p.menu().then(() => p.download(/vp9/)), W(1280, 720, 440, 8, 30, 'vp9'))
    await p.page.close()
    return v
  })
  await lab.test('QD-04 HD-03', 'Links that expire during transfer', async () => {
    const p = await lab.open('multi-quality?src=/signed/master.m3u8&height=360')
    await p.menu()
    const d = await p.download(/^720p/)
    await p.page.close()
    later('QD-04 HD-03', 'HLS 720p with expiring links', d, W(1280, 720, 440, 102), async () => {
      const s = await lab.stats()
      const lists = s['worker /signed/v720/index.m3u8'].requests, segs = Object.entries(s).filter(([k]) => /^worker \/signed\/v720\/seg/.test(k)).reduce((n, [, v]) => n + v.requests, 0)
      ensure(lists >= 3 && segs > 102, `no refresh happened (${lists} playlist, ${segs} segment requests)`)
      return { playlistRequests: lists, segmentRequests: segs }
    })
    return d
  })
  await lab.test('AV-01', 'Audio only', async () => {
    const p = await lab.open('multi-quality')
    const m = await p.menu()
    equal(m.formats.filter(f => f.label.startsWith('Audio only')).length, 2, 'audio formats')
    later('AV-01', 'Audio-only Vietnamese', await p.download(/^Audio only · vi/), { tone: 880, dur: 102 }); await p.page.close()
  })

  await lab.test('BL-01', 'A complete Blob is saved by the browser and disclosed as such', async () => {
    const jobs = (await lab.worker.jobs()).length
    const p = await lab.open('blob'), m = await p.menu()
    equal(m.state, 'blob'); ensure(/Keep the tab open/.test(m.text), 'tab dependency not disclosed')
    await p.click((await p.mine()).find(x => x.attrs['data-sc'] === 'blob'))
    const f = await until('browser save', () => readdirSync(lab.saved).find(n => n.endsWith('.mp4')))
    await until('complete file', async () => inspect(path.join(lab.saved, f), W(1280, 720, 440, 12)), 15_000, 500)
    equal((await lab.worker.jobs()).length, jobs, 'worker jobs')
    await p.page.close()
    return { disclosure: m.text, file: f }
  })
  await lab.test('BL-03', 'Two players at once, then a replaced source', async () => {
    const p = await lab.open('multiple', '() => [a, b].every(v => v.duration > 0)')
    const one = await p.menu(0), two = await p.menu(1)
    equal(heights(one), [1080, 720, 480, 360]); equal(heights(two), [720, 720, 720])
    later('BL-03', 'Second player download', await p.download(/^720p · 60 fps/), W(1280, 720, 440, 8, 60))
    await p.page.click('#swap')
    await p.page.waitForFunction(() => a.duration < 13)
    const three = await p.menu(0)
    equal(heights(three), [720]); equal(three.formats.length, 1)
    later('BL-03', 'Replaced source download', await p.download(/^720p/), W(1280, 720, 440, 12))
    await p.page.close()
    return { one: heights(one), two: two.formats.map(f => f.label), replaced: three.formats.map(f => f.label) }
  })
  await lab.test('BL-03', 'Similar players are not guessed; the popup lists the streams', async () => {
    const p = await lab.open('ambiguous', '() => [a, b].every(v => v.duration > 0)')
    const m = await p.menu(0)
    equal(m.state, 'AMBIGUOUS_PLAYER')
    const worker = await lab.serviceWorker().worker()
    await worker.evaluate(() => chrome.action.openPopup())
    const popup = await (await lab.browser.waitForTarget(t => t.url().endsWith('/popup.html'), { timeout: 5000 })).asPage()
    const assets = await popup.waitForFunction(() => { const x = [...document.querySelectorAll('[data-asset]')].map(e => e.dataset.asset); return x.length === 2 && x }, { timeout: 10_000 }).then(h => h.jsonValue())
    await popup.close(); await p.page.close()
    return { message: m.text, popup: assets.map(a => new URL(a).pathname) }
  })
  for (const [page, want, ready] of [['blob-unresolved', 'UNRESOLVED_BLOB'], ['protected', 'PROTECTED_CONTENT', '() => document.querySelector("video").src.startsWith("blob:")']]) {
    await lab.test('BL-04 AC-08', `${page}: clear refusal without a job`, async () => {
      const jobs = (await lab.worker.jobs()).length
      const p = await lab.open(page, ready)
      const m = await p.menu()
      equal(m.state, want); equal(m.formats.length, 0); equal((await lab.worker.jobs()).length, jobs, 'worker jobs')
      await p.page.close()
      return m.text
    })
  }

  await Promise.all(checks.map(c => lab.test(c.id, `Verified file: ${c.title}`, async () => ({ ...(await lab.verify(c.d.jobId, c.want)), ...(c.extra ? await c.extra() : {}) }))))
  await lab.test('BL-02', 'Native requests contain no blob addresses; staging is empty', async () => {
    const worker = Object.keys(await lab.stats()).filter(k => k.startsWith('worker '))
    ensure(!worker.some(k => /blob/.test(k)), 'blob address requested')
    equal(readdirSync(path.join(lab.downloads, '.streamcatch')), [], 'staging')
    return { distinctWorkerPaths: worker.length }
  })
} catch (e) { lab.results.push({ id: 'SETUP', title: 'suite', result: 'FAIL', actual: e.stack }); console.log(e) } finally { await lab.finish() }
