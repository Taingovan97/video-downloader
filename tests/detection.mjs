// Phase 2: AC-01, AC-05, AC-06 and AC-10 through the real extension in installed Chrome.
import { Lab, ensure, equal, heights, identity, sleep, until } from './lib.mjs'

const lab = await Lab.create('detection')
const HLS = '/media/hls/master.m3u8', VARIANTS = '/media/variants/master.m3u8', UHD = '/media/uhd/master.m3u8', MP4 = '/media/progressive.mp4', SILENT = '/media/silent.mp4'
const W = (w, h, tone, dur, fps = 30, codec = 'h264') => ({ w, h, tone, dur, fps, codec })
const DURATION = d => `() => { const v = document.querySelector("#v"); return v && Math.abs(v.duration - ${d}) < 1 }`
const checks = []
const later = (id, title, d, want) => checks.push({ id, title, d, want })
const buttons = async p => (await p.nodes()).filter(x => x.attrs['data-sc'] === 'open')
const count = (p, n, ms = 6000) => until(`${n} download buttons`, async () => { const b = await buttons(p); if (b.length !== n) throw new Error(`${b.length} buttons`); return b }, ms)
const box = async (p, node) => { const q = (await p.cdp.send('DOM.getBoxModel', { backendNodeId: node.id })).model.border; return { left: q[0], top: q[1], right: q[2], bottom: q[5] } }
const go = (p, route, before = false) => p.page.evaluate((r, b) => window.go(r, b), route, before)
const plays = (p, d) => p.page.waitForFunction(`(${DURATION(d)})()`, { timeout: 10_000 })
try {
  await lab.chrome()
  lab.version = await lab.browser.version()

  await lab.test('AC-01', 'Players are found without any click and carry a button at their top right corner', async () => {
    const out = {}
    for (const page of ['progressive', 'multi-quality']) {
      const p = await lab.open(page)
      await lab.hasBadge('1')
      const [b] = await count(p, 1)
      const at = async () => {
        const v = await p.page.$eval('video', e => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom } }), r = await box(p, b)
        ensure(r.bottom - r.top < 36, `the label wraps (${r.bottom - r.top} px high)`)
        ensure(r.left > v.left && r.right <= v.right && v.right - r.right < 20 && r.top >= v.top && r.top - v.top < 20, `button ${JSON.stringify(r)} is not at the corner of ${JSON.stringify(v)}`)
        return r
      }
      await p.page.evaluate(() => { const d = document.createElement('div'); d.style.height = '3000px'; document.body.append(d) }) // scrollable from the start, so that the shift does not resize the window
      await sleep(300)
      out[page] = await at()
      // A late style or image above moves the player without a scroll, an insertion or a change of its size.
      await p.page.evaluate(() => { document.body.style.paddingTop = '300px' })
      const shifted = await until('the button after a layout shift', at, 2000)
      await p.page.evaluate(() => { scrollTo(0, 150) })
      const scrolled = await until('the button after scrolling', at, 2000)
      equal([shifted.top - out[page].top, scrolled.top - shifted.top].map(Math.round), [300, -150], 'movement')
      await p.page.close()
    }
    return out
  })
  await lab.test('AC-01', 'Players inserted later and inside open or closed shadow roots', async () => {
    const p = await lab.open('dynamic', null)
    await count(p, 2)
    await p.page.evaluate(() => window.insert())
    await count(p, 3)
    await lab.hasBadge('3')
    const m = await p.menu(1)
    equal(heights(m), [720])
    await p.page.close()
    return { buttons: 3, shadowMenu: m.formats.map(f => f.label) }
  })
  await lab.test('AC-01', 'An off-screen stream is examined only when it comes into view', async () => {
    const own = '/delay/0/hls/master.m3u8', before = (await lab.sent(own)).requests // an address no other page uses, so the worker cannot answer from its cache
    const p = await lab.open('offscreen', DURATION(102))
    await sleep(1500)
    equal((await lab.sent(own)).requests, before, 'worker requests while off-screen')
    await p.page.evaluate(() => v.scrollIntoView())
    await lab.hasBadge('1')
    const after = (await lab.sent(own)).requests
    ensure(after > before, 'the worker never examined the stream')
    await p.page.close()
    return { before, after }
  })

  await lab.test('AC-10', 'Repeated manifests, variant playlists, segments and shared files are listed once', async () => {
    const p = await lab.open('duplicates', '() => window.repeated && [a, b, c, d].every(v => v.duration > 0)')
    await lab.hasBadge('2')
    const listed = await lab.listed([HLS, MP4])
    await count(p, 4)
    await p.page.close()
    return { listed, players: 4, badge: 2 }
  })

  await lab.test('AC-05', 'Players in frames have their own menus and downloads', async () => {
    const p = await lab.open('iframe', null)
    await count(p, 2)
    await lab.hasBadge('2')
    const frames = []
    for (const b of await buttons(p)) {
      p.overlay = b.overlay
      await p.click(b)
      const m = await p.settled(), h = heights(m)
      frames.push(h)
      if (h.length === 1) later('AC-05', 'Player in a frame', await p.download(/^720p/), W(1280, 720, 440, 12))
      else later('AC-05', 'Player in an inline frame', await p.download(/^720p · 60 fps/), W(1280, 720, 440, 8, 60))
    }
    equal(frames.map(f => f.length).sort(), [1, 3], 'formats per frame')
    await lab.listed([MP4, VARIANTS])
    await p.page.evaluate(() => one.remove())
    await lab.hasBadge('1')
    await lab.listed([VARIANTS])
    await p.page.close()
    return { frames }
  })
  await lab.test('AC-05', 'A frame without permission is reported, not ignored', async () => {
    const p = await lab.open('iframe?foreign', null)
    await count(p, 2)
    const popup = await lab.popup()
    const blocked = await popup.waitForSelector('[data-blocked]', { timeout: 5000 }).then(e => e.evaluate(x => [x.dataset.blocked, x.textContent]))
    await popup.close(); await p.page.close()
    equal(blocked[0], 'http://localhost/*')
    return blocked
  })

  let p
  await lab.test('AC-06', 'Navigation without reload replaces the entry, the menu and the badge', async () => {
    p = await lab.open('spa', DURATION(102))
    const document0 = await p.page.evaluate(() => { window.marker = Math.random(); return window.marker })
    await lab.listed([HLS])
    const a = await p.menu()
    equal(heights(a), [1080, 720, 480, 360])
    // The page draws no frames in the meantime, so the menu must not wait for one.
    const stale = await p.page.evaluate(async () => { const before = document.documentElement.querySelectorAll(':scope > div').length; window.go('empty'); await Promise.resolve(); await new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0) }); return [before, document.documentElement.querySelectorAll(':scope > div').length] })
    equal(stale, [1, 0], 'overlays before and directly after the player was removed')
    await go(p, 'b'); await plays(p, 8)
    ensure(!(await p.nodes()).some(x => x.attrs['data-sc-format']), 'the old menu is still open')
    await lab.listed([VARIANTS])
    await lab.hasBadge('1')
    const b = await p.menu()
    equal(heights(b), [720, 720, 720])
    later('AC-06', 'Download after navigation', await p.download(/^720p · 60 fps/), W(1280, 720, 440, 8, 60))
    await go(p, 'c'); await plays(p, 12)
    await lab.listed([MP4])
    await go(p, 'empty')
    await count(p, 0)
    await lab.listed([]); await lab.hasBadge('')
    equal(await p.page.evaluate(() => window.marker), document0, 'document')
    return { a: heights(a), b: heights(b) }
  })
  await lab.test('AC-06', 'Consecutive videos of equal length are told apart; address changed after rendering', async () => {
    await go(p, 'b'); await plays(p, 8)
    await lab.listed([VARIANTS])
    await go(p, 'd', true); await plays(p, 8)
    await lab.listed([UHD])
    const m = await p.menu()
    equal(heights(m), [2160])
    return heights(m)
  })
  await lab.test('AC-06', 'Back and forward', async () => {
    await p.page.evaluate(() => history.back())
    await p.page.waitForFunction(() => document.title === 'Route b'); await plays(p, 8)
    await lab.listed([VARIANTS])
    await p.page.evaluate(() => history.forward())
    await p.page.waitForFunction(() => document.title === 'Route d'); await plays(p, 8)
    return lab.listed([UHD])
  })
  await lab.test('AC-06', 'A response that arrives after navigation does not appear on the new page', async () => {
    await p.page.evaluate(() => window.straggler(1500))
    await sleep(200) // requested while the old page was showing; within a millisecond of the navigation it could belong to either
    await go(p, 'b'); await plays(p, 8)
    await p.page.waitForFunction(() => window.arrived)
    await sleep(800)
    const listed = await lab.listed([VARIANTS])
    await lab.hasBadge('1')
    return listed
  })
  await lab.test('AC-06', 'A player that stays open keeps its entry across navigation', async () => {
    await p.page.evaluate(() => window.pin())
    await lab.listed([HLS, VARIANTS])
    await go(p, 'c'); await plays(p, 12)
    await lab.listed([HLS, MP4])
    await p.page.evaluate(() => document.querySelector('#mini').remove())
    return lab.listed([MP4])
  })
  await lab.test('AC-06', 'Detection continues after the service worker was terminated', async () => {
    await (await lab.serviceWorker().worker()).close()
    await until('service worker gone', () => !lab.serviceWorker())
    await go(p, 'b'); await plays(p, 8)
    await until('service worker back', () => lab.serviceWorker())
    const listed = await lab.listed([VARIANTS])
    await p.page.close()
    return listed
  })
  await lab.test('AC-06', 'Leaving and returning through the back/forward cache', async () => {
    const q = await lab.open('multi-quality', DURATION(102))
    await lab.hasBadge('1')
    await q.page.goto(`${lab.url}/test/progressive`)
    await lab.listed([MP4])
    await q.page.goBack()
    const cached = await q.page.evaluate(() => performance.getEntriesByType('navigation')[0].type)
    const listed = await lab.listed([HLS])
    await q.page.close()
    return { navigationType: cached, listed }
  })
  await lab.test('AC-06', 'A replaced source on an unchanged address removes the old entry', async () => {
    const q = await lab.open('multiple', '() => [a, b].every(v => v.duration > 0)')
    await lab.listed([HLS, VARIANTS])
    await q.page.click('#swap')
    await q.page.waitForFunction(() => a.duration < 13)
    const listed = await lab.listed([MP4, VARIANTS])
    await q.page.close()
    return listed
  })

  await lab.test('AC-05', 'The popup downloads the entry that was chosen, for files and streams', async () => {
    const q = await lab.open('duplicates', '() => window.repeated && [a, b, c, d].every(v => v.duration > 0)')
    const w = await lab.popup()
    const pick = async (suffix, match, want) => {
      const known = new Set((await lab.worker.jobs()).map(j => j.id)), item = `[data-asset$="${suffix}"]`
      await w.waitForSelector(`${item} select[aria-label^="Choose"], ${item} button`, { timeout: 8000 })
      if (!await w.$(`${item} select[aria-label^="Choose"]`)) await w.click(`${item} button`)
      await w.waitForSelector(`${item} select[aria-label^="Choose"]`, { timeout: 8000 })
      const options = await w.$$eval(`${item} select[aria-label^="Choose"] option`, os => os.map(o => [o.value, o.textContent]))
      const [id] = options.find(o => match.test(o[1]))
      await w.select(`${item} select[aria-label^="Choose"]`, id)
      await w.click(`${item} [data-sc="start"]`)
      const job = await until('job from popup', async () => (await lab.worker.jobs()).find(j => !known.has(j.id)))
      equal(job.formatId, id, 'format ID')
      later('AC-05', `Chosen in the popup: ${suffix}`, { jobId: job.id }, want)
    }
    await pick(MP4, /^720p/, W(1280, 720, 440, 12))
    await pick(HLS, /^360p/, W(640, 360, 440, 102))
    await w.close(); await q.page.close()
    return 'two jobs'
  })
  await lab.test('PERF-01', 'Finding a player in a page of 50,000 elements', async () => {
    const q = await lab.open('progressive')
    await count(q, 1)
    const ms = await q.page.evaluate(async () => {
      const f = document.createDocumentFragment()
      for (let i = 0; i < 50_000; i++) f.append(document.createElement('div'))
      const v = document.createElement('video'); v.src = '/media/silent.mp4'; v.style.cssText = 'width:640px;height:360px'; f.append(v)
      const tasks = []; const o = new PerformanceObserver(l => tasks.push(...l.getEntries().map(e => e.duration))); o.observe({ type: 'longtask' })
      await new Promise(r => setTimeout(r, 50)); document.body.prepend(f)
      await new Promise(r => setTimeout(r, 1500)); return Math.max(0, ...tasks)
    })
    await count(q, 2)
    await q.page.close()
    ensure(ms < 1000, `the page was blocked for ${ms} ms`)
    return { longestTaskMs: ms }
  })

  await lab.test('SITE-01', 'Detection can be switched off and on for a site', async () => {
    const q = await lab.open('progressive')
    await count(q, 1); await lab.hasBadge('1')
    const toggle = async () => { const w = await lab.popup(); await (await w.waitForSelector('[data-sc="site"]', { timeout: 5000 })).click(); await sleep(300); await w.close() }
    await toggle()
    await count(q, 0); await lab.hasBadge('')
    await q.page.reload(); await sleep(800)
    await count(q, 0); await lab.listed([])
    await toggle()
    await count(q, 1); await lab.hasBadge('1')
    await q.menu()
    await q.click((await q.mine()).find(x => x.attrs['data-sc'] === 'hide'))
    await count(q, 0)
    await q.page.reload(); await count(q, 1)
    await q.menu()
    await q.click((await q.mine()).find(x => x.attrs['data-sc'] === 'off'))
    await count(q, 0); await lab.hasBadge('')
    await toggle(); await count(q, 1)
    await q.page.close()
    return 'off after toggle and reload; on again; hidden once and switched off from the menu'
  })
  await lab.test('SITE-02', 'Revoking site access stops detection at once', async () => {
    const q = await lab.open('progressive')
    await count(q, 1)
    const settings = await lab.browser.newPage()
    await settings.goto('chrome://extensions')
    const access = v => settings.evaluate((id, hostAccess) => chrome.developerPrivate.updateExtensionConfiguration({ extensionId: id, hostAccess }), identity.id, v)
    await access('ON_CLICK')
    await q.page.bringToFront()
    await count(q, 0); await lab.hasBadge('')
    await access('ON_ALL_SITES')
    await count(q, 1)
    await settings.close(); await q.page.close()
    return 'removed and restored'
  })

  await Promise.all(checks.map(c => lab.test(c.id, `Verified file: ${c.title}`, () => lab.verify(c.d.jobId, c.want))))
} catch (e) { lab.results.push({ id: 'SETUP', title: 'suite', result: 'FAIL', actual: e.stack }); console.log(e) } finally { await lab.finish() }
