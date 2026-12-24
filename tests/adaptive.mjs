// CRITICAL-03 and CRITICAL-04: material that real sites deliver, played by real player libraries in installed Chrome.
import { pathToFileURL } from 'node:url'
import { Lab, ensure, equal, heights, path, sleep, until } from './lib.mjs'

const lab = await Lab.create('adaptive')
const W = (w, h, tone, dur, fps = 30) => ({ w, h, tone, dur, fps, codec: 'h264' })
const checks = []
const later = (id, title, d, want) => checks.push({ id, title, d, want })
const READY = '() => document.querySelector("video")?.videoHeight > 0 && document.querySelector("video").duration > 0'
try {
  await lab.chrome()
  lab.version = await lab.browser.version()

  for (const [proto, src, segment, count] of [['HL-01', '/media/hls/master.m3u8', n => `/media/hls/v720/seg_${String(n).padStart(4, '0')}.ts`, 102], ['DS-01', '/media/dash/manifest.mpd', n => `/media/dash/seg/chunk_2_${String(n + 1).padStart(5, '0')}.m4s`, 102]]) {
    await lab.test(proto, `One asset, four qualities and no segment entries after ${count} segment requests`, async () => {
      const p = await lab.open(`multi-quality?src=${src}`, READY)
      const ok = await p.page.evaluate(async us => (await Promise.all(us.map(u => fetch(u).then(r => r.ok)))).filter(Boolean).length, Array.from({ length: count }, (_, n) => segment(n)))
      equal(ok, count, 'segments that the page requested')
      const m = await p.menu()
      equal(heights(m), [1080, 720, 480, 360])
      const listed = await lab.listed([src])
      await lab.hasBadge('1')
      await p.page.close()
      return { requested: ok, listed, offered: m.formats.map(f => f.label) }
    })
  }

  // Three sections with separate clocks and decoder settings, as they result from inserted advertisements.
  for (const [id, name, src, pick] of [
    ['HL-01 HD-02', 'HLS with discontinuities, MPEG-TS', '/media/disc/ts/master.m3u8', [[/^720p/, 'vi', W(1280, 720, 880, 12)], [/^360p/, '', W(640, 360, 440, 12)]]],
    ['HL-01 HD-02', 'HLS with discontinuities and new initialization data, fMP4', '/media/disc/mp4/master.m3u8', [[/^720p/, '', W(1280, 720, 440, 12)]]],
    ['DS-01 HD-02', 'DASH with three periods', '/media/periods/manifest.mpd', [[/^720p/, '', W(1280, 720, 440, 12)], [/^360p/, 'vi', W(640, 360, 880, 12)]]]]) {
    await lab.test(id, `${name}: one asset with both qualities`, async () => {
      const p = await lab.open(`multi-quality?src=${src}&height=360`, READY)
      const jobs = []
      for (const [match, lang, want] of pick) {
        const m = await p.menu()
        equal(heights(m), [720, 360])
        if (lang) await p.selectAudio(lang)
        const d = await p.download(match)
        later(id, `${name}, ${want.h}p${lang ? ` with sound ${lang}` : ''}`, d, want)
        jobs.push(d.formatId)
        await p.click((await p.nodes()).find(x => x.attrs['data-sc'] === 'open'))
      }
      await lab.listed([src])
      await p.page.close()
      return jobs
    })
  }

  for (const [lib, src, want] of [['videojs', '/media/hls/master.m3u8', W(854, 480, 440, 102)], ['plyr', '/media/disc/ts/master.m3u8', W(640, 360, 440, 12)], ['shaka', '/media/dash/manifest.mpd', W(640, 360, 440, 102)]]) {
    await lab.test('BL-02', `${lib}: the button finds the stream behind the player's blob address`, async () => {
      const p = await lab.open(`player?lib=${lib}&src=${src}`, READY)
      ensure(await p.page.evaluate(() => document.querySelector('video').currentSrc.startsWith('blob:')), 'the player does not use MediaSource')
      const m = await p.menu()
      const d = await p.download(new RegExp(`^${want.h}p`))
      later('BL-02', `${lib}, ${want.h}p`, d, want)
      await p.page.close()
      return m.formats.map(f => f.label)
    })
  }
  await lab.test('AC-05 BL-02', 'A player library inside a frame', async () => {
    const p = await lab.open('embedded?lib=videojs&src=/media/disc/mp4/master.m3u8', '() => document.querySelector("iframe").contentDocument.querySelector("video")?.duration > 0')
    const m = await p.menu()
    equal(heights(m), [720, 360])
    later('AC-05 BL-02', 'Player in a frame, 360p', await p.download(/^360p/), W(640, 360, 440, 12))
    await p.page.close()
    return { buttons: 1 }
  })

  await lab.test('QD-04 AC-10', 'A playlist requested again with a new signature stays one entry and uses the fresh link', async () => {
    const p = await lab.open('reissued', READY)
    await lab.hasBadge('1')
    await p.page.evaluate(() => window.reissue())
    await sleep(700)
    const m = await p.menu()
    equal(heights(m), [1080, 720, 480, 360])
    await lab.listed(['/media/hls/master.m3u8'])
    const popup = await lab.popup(), used = await popup.$eval('[data-asset]', e => new URL(e.dataset.asset).searchParams.get('token'))
    await popup.close()
    equal(used, 'second', 'signature of the listed link')
    await lab.hasBadge('1')
    const d = await p.download(/^360p/), j = await lab.worker.job(d.jobId)
    later('QD-04 AC-10', 'Re-signed playlist, 360p', d, W(640, 360, 440, 102))
    await p.page.close()
    return { formatId: j.formatId }
  })

  // Most sites keep their media on another host. The extension has access to 127.0.0.1 only.
  const media = lab.url.replace('127.0.0.1', 'localhost')
  for (const [name, src] of [['HLS', '/media/hls/master.m3u8'], ['DASH', '/media/dash/manifest.mpd']]) {
    await lab.test('BL-02 AC-01', `${name} from a media host without permission`, async () => {
      const p = await lab.open(`multi-quality?src=${media}${src}`, READY)
      const m = await p.menu()
      equal([m.state, ...heights(m)], [undefined, 1080, 720, 480, 360])
      later('BL-02', `${name} from another host, 360p`, await p.download(/^360p/), W(640, 360, 440, 102))
      await lab.listed([src])
      await p.page.close()
      return m.formats.map(f => f.label)
    })
  }
  await lab.test('BL-04 AC-08', 'The popup names the media host if its playlist cannot be recognized', async () => {
    const p = await lab.open(`multi-quality?src=${media}/stream/play`, READY)
    equal((await p.menu()).formats.length, 0) // the playlists of single qualities do not stand for the video
    const w = await lab.popup()
    const hint = await w.waitForSelector('[data-media-host]', { timeout: 5000 }).then(e => e.evaluate(x => [x.dataset.mediaHost, x.textContent]))
    await w.close(); await p.page.close()
    equal(hint[0], 'http://localhost/*')
    return hint[1]
  })

  await lab.test('QD-01 AC-08', 'A single visible quality is not presented as the complete choice', async () => {
    const p = await lab.open(`multi-quality?src=${media}/media/hls/v360/index.m3u8`, READY)
    const m = await p.menu()
    equal(heights(m), [360])
    const note = (await p.mine()).find(x => x.attrs['data-sc'] === 'incomplete')?.text
    ensure(/other qualities/i.test(note ?? ''), 'no note in the menu')
    const w = await lab.popup()
    await w.waitForSelector('[data-media-host]', { timeout: 5000 })
    await w.close(); await p.page.close()
    return note
  })

  await lab.test('BL-03 AC-05', 'An entry that belongs to no player can be downloaded from the popup', async () => {
    const p = await lab.open('ambiguous', '() => [a, b].every(v => v.duration > 0)')
    equal((await p.menu(0)).state, 'AMBIGUOUS_PLAYER')
    const known = new Set((await lab.worker.jobs()).map(j => j.id)), w = await lab.popup()
    const entry = await w.waitForSelector('[data-asset$="/media/variants/master.m3u8"]', { timeout: 5000 })
    const select = await entry.waitForSelector('select[aria-label^="Choose"]', { timeout: 5000 })
    const id = await select.evaluate(s => [...s.options].find(o => /60 fps/.test(o.textContent))?.value)
    await select.select(id)
    await (await entry.$('[data-sc="start"]')).click()
    const j = await until('job from popup', async () => (await lab.worker.jobs()).find(x => !known.has(x.id)))
    equal(j.formatId, id)
    later('BL-03 AC-05', 'Unassigned entry, 720p at 60 fps', { jobId: j.id }, W(1280, 720, 440, 8, 60))
    await w.close(); await p.page.close()
    return id
  })

  for (const [src, want] of [['/media/refused/aes.m3u8', 'UNSUPPORTED_ENCRYPTION'], ['/media/refused/live.m3u8', 'UNSUPPORTED_LIVE']]) {
    await lab.test('BL-04 AC-08', `${want}: clear refusal without a job`, async () => {
      const jobs = (await lab.worker.jobs()).length
      const p = await lab.open(`multi-quality?src=${src}`, '() => document.querySelector("video").src.startsWith("blob:")')
      const m = await p.menu()
      equal([m.state, m.formats.length], [want, 0]); equal((await lab.worker.jobs()).length, jobs, 'worker jobs')
      await p.page.close()
      return m.text
    })
  }

  await Promise.all(checks.map(c => lab.test(c.id, `Verified file: ${c.title}`, () => lab.verify(c.d.jobId, c.want))))
  await lab.test('HD-02', 'Chrome plays the joined files across every section', async () => {
    const out = {}, page = await lab.browser.newPage()
    for (const c of checks.filter(c => /discontinuities|periods/.test(c.title))) {
      await page.goto(pathToFileURL((await lab.worker.job(c.d.jobId)).outputPath).href)
      out[c.title] = await page.evaluate(async h => {
        const v = document.querySelector('video'), wait = e => new Promise((ok, no) => { v.addEventListener(e, ok, { once: true }); setTimeout(() => no(new Error(`${e} did not happen, error ${v.error?.message}`)), 8000) })
        v.muted = true
        if (v.readyState < 2) await wait('loadeddata')
        const seen = []
        for (const t of [3.6, 7.6]) { // play over both joints
          v.pause(); const s = wait('seeked'); v.currentTime = t; await s
          const before = v.getVideoPlaybackQuality().totalVideoFrames
          await v.play()
          while (v.currentTime < t + 0.9) { if (v.error) throw new Error(v.error.message); await new Promise(r => setTimeout(r, 50)) }
          seen.push(v.getVideoPlaybackQuality().totalVideoFrames - before)
        }
        if (v.videoHeight !== h || seen.some(n => n < 15)) throw new Error(`height ${v.videoHeight}, frames ${seen}`)
        return { height: v.videoHeight, duration: v.duration, framesAcrossJoints: seen }
      }, c.want.h)
    }
    await page.close()
    ensure(Object.keys(out).length === 5, 'not all files were played')
    return out
  })
  await lab.test('BL-02', 'Native requests contain no blob addresses', async () => {
    const worker = Object.keys(await lab.stats()).filter(k => k.startsWith('worker '))
    ensure(worker.length > 0 && !worker.some(k => /blob/.test(k)), 'blob address requested')
    return { distinctWorkerPaths: worker.length }
  })
} catch (e) { lab.results.push({ id: 'SETUP', title: 'suite', result: 'FAIL', actual: e.stack }); console.log(e) } finally { await lab.finish() }
