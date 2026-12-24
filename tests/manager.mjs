// Phase 5: queue, pause and resume, settings, history and recovery through the real manager page. Bytes are counted by the
// fixture server, independently of the worker.
import { readFileSync } from 'node:fs'
import { Lab, alive, ensure, equal, existsSync, identity, path, ps, pwsh, ROOT, sha, sleep, until } from './lib.mjs'

const lab = await Lab.create('manager')
const media = f => path.join(ROOT, 'test-fixtures/media', f)
const start = async () => { await ps('worker.ps1', '-Action', 'Start', '-InstallDir', lab.install); return until('worker', () => lab.worker.status()) }
const kill = async () => { const { pid } = await lab.worker.status(); process.kill(pid); await until('worker gone', () => !alive(pid)); return pid }
let n = 0, ui
/** A failed test must not leave jobs or settings behind that disturb the next one. */
const test = async (id, title, f) => {
  await lab.test(id, title, f)
  if (lab.results.at(-1).result === 'PASS') return
  await fetch(`${lab.url}/ctl/broken/false`)
  if (!await lab.worker.status().catch(() => null)) await start()
  await lab.worker.request('UPDATE_SETTINGS', { payload: { maxConcurrent: 2, maxRetries: 4, speedLimit: 0 } })
  for (const j of await lab.worker.jobs()) await lab.worker.request('CANCEL_DOWNLOAD', { jobId: j.id }).catch(() => {})
}
const submit = async (url, title = `Case ${++n}`) => {
  const source = { url: lab.url + url, kind: 'unknown', title, pageUrl: `${lab.url}/test/progressive` }
  const f = (await lab.worker.request('EXTRACT_VIDEO', { payload: { source } })).payload.formats.find(x => x.hasVideo)
  return (await lab.worker.request('START_DOWNLOAD', { payload: { idempotencyKey: `manager-${n}-${title}`, source, formatId: f.id } })).payload.job.id
}
const row = id => `[data-job="${id}"]`
const shows = (id, state, ms = 10_000) => ui.waitForSelector(`${row(id)}[data-state="${state}"]`, { timeout: ms })
const button = (id, action) => `${row(id)} [data-action="${action}"]`
const click = async s => { await ui.bringToFront(); await (await ui.waitForSelector(s, { timeout: 8000 })).click() }
const text = async s => (await ui.$eval(s, e => e.textContent)).trim()
const moving = async (file, ms = 700) => { const a = (await lab.sent(file)).bytes; await sleep(ms); return (await lab.sent(file)).bytes - a }
const set = async values => {
  await ui.bringToFront()
  for (const [k, v] of Object.entries(values)) await ui.$eval(`[name="${k}"]`, (e, x) => { e.value = x }, String(v))
  await click('[data-sc="save"]')
  return (await ui.waitForFunction(() => document.querySelector('[data-sc="saved"]')?.textContent, { timeout: 5000 })).jsonValue()
}
try {
  await lab.chrome()
  lab.version = await lab.browser.version()

  await test('PG-01', 'Popup opens the manager, which shows stage, size, speed and remaining time', async () => {
    const page = await lab.open('slow-download?rate=3000')
    await page.menu()
    const { jobId } = await page.download(/^1080p/)
    let step = ''
    ui = await until('manager', async () => {
      try {
        const popup = await lab.popup()
        step = 'job in the popup'; await popup.waitForSelector(row(jobId), { timeout: 2000 })
        step = 'button in the popup'; await (await popup.waitForSelector('[data-sc="manager"]', { timeout: 2000 })).click()
        step = 'manager tab'; return await (await lab.browser.waitForTarget(t => t.url().endsWith('/downloads.html'), { timeout: 3000 })).page()
      } catch (e) { console.log(`[manager] note: ${step}: ${e.message}`); throw e }
    }, 20_000)
    const status = await until('speed and remaining time', async () => { const t = await text(`${row(jobId)} [data-status]`); return /MB\/s · \d\d:\d\d left/.test(t) && t })
    ensure(/^Downloading · 1080p · [\d.]+ MB of 118\.1 MB/.test(status), status)
    const speed = Number(/([\d.]+) MB\/s/.exec(status)[1])
    ensure(speed > 1.5 && speed < 4.5, `speed ${speed}, the server sends 2.9 MB/s`)
    if (process.env.SHOTS) await ui.screenshot({ path: path.join(process.env.SHOTS, 'manager.png'), fullPage: true })
    await page.page.close()
    await click(button(jobId, 'CANCEL_DOWNLOAD'))
    await shows(jobId, 'CANCELLED')
    return { status }
  })

  await test('PR-01', 'Pause stops the transfer; Resume continues it, also after a crash of the worker and an exit of Chrome', async () => {
    const FILE = '/slow/20000/slow.mp4', id = await submit(FILE)
    await until('progress', async () => (await lab.sent(FILE)).bytes > 10e6)
    await click(button(id, 'PAUSE_DOWNLOAD'))
    await shows(id, 'PAUSED')
    await sleep(300)
    equal(await moving(FILE), 0, 'bytes while paused')
    const at = (await lab.worker.job(id)).bytesDone
    ensure(at > 5e6, `only ${at} bytes shown`)
    const pid = await kill()
    const now = await start()
    ensure(now.pid !== pid, 'same worker process')
    equal([(await lab.worker.job(id)).state, await moving(FILE)], ['PAUSED', 0], 'after the crash')
    await until('manager is connected again', async () => await ui.$eval('[data-health]', e => e.dataset.health) === 'true/true')
    await lab.browser.close()
    await lab.chrome()
    ui = await lab.browser.newPage()
    await ui.goto(`chrome-extension://${identity.id}/downloads.html`)
    await shows(id, 'PAUSED')
    await click(button(id, 'RESUME_DOWNLOAD'))
    await shows(id, 'COMPLETED', 30_000)
    const j = await lab.worker.job(id), s = await lab.sent(FILE), resumed = s.ranges.at(-1)
    ensure(/^bytes=\d{7,}-$/.test(resumed), `not continued: ${s.ranges}`)
    equal(sha(j.outputPath), sha(media('slow.mp4')), 'content')
    return { pausedAt: at, continuedWith: resumed, served: s.bytes, size: j.outputSize }
  })

  await test('PR-03', 'Pause is disabled with a reason if the server cannot continue a file', async () => {
    const id = await submit('/norange/2000/progressive.mp4')
    await shows(id, 'DOWNLOADING')
    const b = await ui.waitForSelector(`${button(id, 'PAUSE_DOWNLOAD')}:disabled`, { timeout: 5000 })
    const reason = await b.evaluate(e => e.title)
    ensure((await text(row(id))).includes(reason), 'the reason is not visible')
    equal((await lab.worker.finished(id)).state, 'COMPLETED')
    return { reason }
  })

  await test('QU-01', 'Queue: two at once by default, more after a change, oldest first', async () => {
    const files = [1, 2, 3, 4, 5].map(k => `/slow/${500 + k}/progressive.mp4`), ids = []
    for (const f of files) ids.push(await submit(f))
    const states = async () => { const j = await Promise.all(ids.map(i => lab.worker.job(i))); return j.map(x => x.state[0]).join('') }
    await until('two transfers', async () => await states() === 'DDQQQ')
    await sleep(500)
    const first = equal(await states(), 'DDQQQ', 'queue')
    equal(await set({ maxConcurrent: 4 }), 'Saved.')
    await until('four transfers', async () => await states() === 'DDDDQ')
    for (const f of files.slice(0, 4)) ensure(await moving(f, 250) > 0, `${f} does not advance`)
    await set({ maxConcurrent: 2 })
    equal(await states(), 'DDDDQ', 'a lower number does not interrupt transfers')
    await click(button(ids[0], 'PAUSE_DOWNLOAD'))
    await sleep(600)
    equal(await states(), 'PDDDQ', 'three are still more than two')
    for (const i of ids) { await click(button(i, 'CANCEL_DOWNLOAD')); await shows(i, 'CANCELLED') }
    return { before: first, raisedTo4: 'DDDDQ' }
  })

  await test('QU-03', 'Speed limit applies to a running transfer, for all together', async () => {
    const files = ['/slow/9001/slow.mp4', '/slow/9002/slow.mp4'], ids = []
    for (const f of files) ids.push(await submit(f))
    await until('both run', async () => (await Promise.all(files.map(lab.sent))).every(s => s.bytes > 5e6))
    equal(await set({ speedLimit: 1000 }), 'Saved.')
    await sleep(2500) // data that is already on its way
    const [a, b] = [await Promise.all(ids.map(lab.worker.job)), Date.now()]
    await sleep(4000)
    const c = await Promise.all(ids.map(lab.worker.job)), seconds = (Date.now() - b) / 1000
    const rate = (c[0].bytesDone + c[1].bytesDone - a[0].bytesDone - a[1].bytesDone) / 1024 / seconds
    ensure(rate > 650 && rate < 1350, `${rate} KB/s instead of 1000`)
    await set({ speedLimit: 0 })
    await until('full speed again', async () => (await moving(files[0], 400)) > 1.5e6)
    for (const i of ids) { await click(button(i, 'CANCEL_DOWNLOAD')); await shows(i, 'CANCELLED') }
    const refused = await set({ downloadDir: '\\\\server\\share' })
    ensure(/full path/.test(refused), refused)
    return { measuredKBs: Math.round(rate), refused }
  })

  await test('AC-12', 'Exhausted retries show the reason and Retry, which continues the same job', async () => {
    await ui.reload()
    await ui.waitForSelector('[name="maxRetries"]')
    await set({ maxRetries: 1 })
    const FILE = '/slow/20001/slow.mp4', id = await submit(FILE)
    await until('progress', async () => (await lab.sent(FILE)).bytes > 10e6)
    await fetch(`${lab.url}/ctl/broken/true`)
    await shows(id, 'FAILED', 20_000)
    const shown = await text(row(id)), failed = await lab.worker.job(id)
    ensure(failed.bytesDone > 5e6, `only ${failed.bytesDone} bytes shown`)
    ensure(failed.errorMessage && shown.includes(failed.errorMessage) && shown.includes('Retry continues'), shown)
    if (process.env.SHOTS) await ui.screenshot({ path: path.join(process.env.SHOTS, 'failed.png'), fullPage: true })
    await fetch(`${lab.url}/ctl/broken/false`)
    await click(button(id, 'RETRY_DOWNLOAD'))
    await shows(id, 'COMPLETED', 30_000)
    const j = await lab.worker.job(id), range = (await lab.sent(FILE)).ranges.at(-1)
    equal([j.attempts, sha(j.outputPath)], [2, sha(media('slow.mp4'))], 'attempts and content')
    ensure(/^bytes=\d{7,}-$/.test(range), `not continued: ${range}`)
    return { error: `${failed.errorCode} ${failed.errorMessage}`, continuedWith: range }
  })

  await test('OP-01', 'Open and Show in folder use the file of the job', async () => {
    const id = await submit('/media/progressive.mp4')
    await shows(id, 'COMPLETED')
    await click(button(id, 'OPEN_FILE')); await click(button(id, 'OPEN_FOLDER'))
    const log = path.join(lab.data, 'opened.log'), file = (await lab.worker.job(id)).outputPath
    await until('both actions', () => existsSync(log) && readFileSync(log, 'utf8') === `open ${file}\nreveal ${file}\n`)
    return 'recorded by the fixture build, which starts no programs'
  })

  await test('HI-01', 'Removing entries keeps the files', async () => {
    const files = lab.files().sort(), done = (await lab.worker.jobs()).filter(j => j.state === 'COMPLETED')
    ensure(done.length >= 3, `${done.length} completed`)
    await click(button(done[0].id, 'REMOVE_DOWNLOAD'))
    await ui.waitForSelector(row(done[0].id), { hidden: true, timeout: 5000 })
    await click('[data-sc="clear"]')
    for (const j of done) await ui.waitForSelector(row(j.id), { hidden: true, timeout: 5000 })
    equal((await lab.worker.jobs()).filter(j => j.state === 'COMPLETED'), [], 'completed jobs')
    equal(lab.files().sort(), files, 'files')
    return { removed: done.length, filesKept: files.length }
  })

  await test('HI-02', 'A long history loads in parts; an old unfinished job stays visible', async () => {
    await set({ maxConcurrent: 1 })
    const old = await submit('/slow/100/slow.mp4', 'Oldest'), before = (await lab.worker.request('GET_DOWNLOADS', { payload: { limit: 1 } })).payload.total
    for (let k = 0; k < 60; k++) { const id = await submit('/media/progressive.mp4', `Bulk ${k}`); await lab.worker.request('CANCEL_DOWNLOAD', { jobId: id }) }
    await ui.reload()
    await shows(old, 'DOWNLOADING')
    const count = () => ui.$$eval('[data-job]', e => e.length)
    await until('first part', async () => await count() === 50)
    await click('[data-sc="more"]')
    await until('all jobs', async () => await count() === before + 60)
    equal(await ui.$('[data-sc="more"]'), null, 'button for more')
    const popup = await lab.popup()
    const inPopup = await until('short list', async () => { const x = await popup.$$eval('[data-job]', e => e.map(j => j.dataset.job)); if (x.length !== 4) throw new Error(`popup shows ${x.length} jobs`); return x }, 6000).finally(() => popup.close())
    equal(inPopup[0], old, 'first entry of the popup')
    await lab.worker.request('CANCEL_DOWNLOAD', { jobId: old })
    await set({ maxConcurrent: 2 })
    return { total: before + 60 }
  })

  await test('LT-02', 'A click survives the end of the service worker while the download worker is away: one job', async () => {
    lab.step = 'open page'
    const page = await lab.open('progressive')
    lab.step = 'open menu'
    await page.menu()
    const format = (await page.settled()).formats.find(f => /^720p/.test(f.label)), before = (await lab.worker.jobs()).map(j => j.id)
    lab.step = 'close manager'
    await ui.close()
    lab.step = 'show page'
    await page.page.bringToFront()
    await kill()
    lab.step = 'click'
    await page.click(format.node)
    await sleep(250)
    lab.step = 'stop service worker'
    await lab.stopServiceWorker()
    lab.step = 'start worker'
    await start()
    lab.step = 'acceptance'
    const m = await until('acceptance', async () => { const x = await page.settled(); return x.job && x }, 15_000)
    lab.step = 'check restart'
    await lab.restarted()
    await sleep(1500)
    const fresh = (await lab.worker.jobs()).filter(j => !before.includes(j.id))
    equal(fresh.map(j => j.id), [m.job], 'new jobs')
    equal((await lab.worker.finished(m.job)).state, 'COMPLETED')
    return { newJobs: fresh.length }
  })
  await test('LC-06', 'No unfinished data remains', async () => equal(await until('empty staging', async () => { const x = await pwsh(`@(Get-ChildItem -LiteralPath '${path.join(lab.downloads, '.streamcatch').replaceAll("'", "''")}').Count`); return x === '0' && x }), '0'))
} catch (e) { lab.results.push({ id: 'SETUP', title: 'suite', result: 'FAIL', actual: e.stack }); console.log(e) } finally { await lab.finish() }
