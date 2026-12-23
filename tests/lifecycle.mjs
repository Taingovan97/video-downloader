// CRITICAL-05, LC-01 to LC-05: one slow download survives every disruption in turn. Bytes are counted by the fixture server.
import { Lab, alive, ensure, equal, inspect, identity, pwsh, sha, sleep, until, ROOT, path } from './lib.mjs'

const lab = await Lab.create('lifecycle')
const RATE = 3500, FILE = `/slow/${RATE}/slow.mp4`
try {
  await lab.chrome()
  lab.version = await lab.browser.version()
  const page = await lab.open(`slow-download?rate=${RATE}`)
  await page.menu()
  const { jobId } = await page.download(/^1080p/)
  const { pid, epoch } = await lab.worker.status()
  await until('first bytes', async () => await lab.transfers(FILE) === 1 && (await lab.worker.job(jobId)).bytesDone > 0)

  /** Bytes must advance during the disruption, in the same transfer, job and worker process. */
  const advancing = async (f, observe = 1200) => {
    const at = new Date().toISOString(), before = await lab.sent(FILE)
    const extra = await f()
    const mid = await lab.sent(FILE)
    await sleep(observe)
    const after = await lab.sent(FILE), j = await lab.worker.job(jobId), s = await lab.worker.status()
    ensure(after.bytes > mid.bytes, `no progress after the disruption (${mid.bytes} -> ${after.bytes})`)
    equal([s.pid, s.epoch], [pid, epoch], 'worker process')
    equal([j.state, j.attempts], ['DOWNLOADING', 1], 'job')
    equal(await lab.transfers(FILE), 1, 'transfer count')
    return { at, workerPid: pid, serverBytes: [before.bytes, mid.bytes, after.bytes], jobBytes: j.bytesDone, attempts: j.attempts, ...extra }
  }
  const hosts = async () => JSON.parse(await pwsh(`ConvertTo-Json -Compress @(Get-CimInstance Win32_Process -Filter "Name='streamcatch-host.exe'" | Where-Object { $_.ExecutablePath -like '*${path.basename(lab.dir).replaceAll("'", "''")}*' } | ForEach-Object { [int]$_.ProcessId })`) || '[]')
  const openPopup = async () => {
    const w = await lab.serviceWorker().worker()
    await w.evaluate(() => chrome.action.openPopup())
    return (await lab.browser.waitForTarget(t => t.url().endsWith('/popup.html'), { timeout: 5000 })).asPage()
  }
  const row = async p => (await p.waitForFunction(id => { const e = document.querySelector(`[data-job="${id}"]`); return e && +e.dataset.bytes > 0 && { state: e.dataset.state, bytes: +e.dataset.bytes } }, { timeout: 8000 }, jobId)).jsonValue()

  await lab.test('LC-01', 'Close the popup during transfer', () => advancing(async () => {
    const p = await openPopup(), shown = await row(p)
    await p.close()
    await until('popup gone', () => !lab.browser.targets().some(t => t.url().endsWith('/popup.html')))
    return { popupShowed: shown }
  }))
  await lab.test('LC-02', 'Close the source tab', () => advancing(async () => {
    await lab.browser.newPage()
    await page.page.close()
    ensure(!lab.browser.targets().some(t => t.url().includes('/test/slow-download')), 'tab still open')
  }))
  await lab.test('LC-03', 'Terminate and wake the service worker', () => advancing(async () => {
    const w = await lab.serviceWorker().worker()
    await w.close()
    await until('service worker stopped', () => !lab.serviceWorker())
    const b = await lab.browser.newPage()
    await b.goto(`chrome-extension://${identity.id}/popup.html`)
    const shown = await row(b)
    ensure(lab.serviceWorker(), 'service worker did not restart')
    await b.close()
    return { restored: shown }
  }))
  await lab.test('LC-04', 'Terminate the native host, then reconnect', () => advancing(async () => {
    const old = await until('host process', async () => { const h = await hosts(); return h.length && h })
    for (const h of old) process.kill(h)
    await until('host gone', () => !old.some(alive))
    const b = await lab.browser.newPage()
    await b.goto(`chrome-extension://${identity.id}/popup.html`)
    const shown = await row(b)
    const fresh = await hosts()
    ensure(fresh.length > 0 && !fresh.some(h => old.includes(h)), 'no new host process')
    await b.close()
    return { killedHosts: old, newHosts: fresh, restored: shown }
  }))
  await lab.test('LC-05', 'Exit Chrome completely, then reopen it', async () => {
    const chromes = () => pwsh(`@(Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(lab.dir).replaceAll("'", "''")}*' }).Count`).then(Number)
    const running = await chromes()
    ensure(running > 0, 'test Chrome not found before exit')
    const r = await advancing(async () => {
      await lab.browser.close()
      await until('Chrome and host gone', async () => !alive(lab.browserPid) && await chromes() === 0 && (await hosts()).length === 0, 10_000)
      return { chromeProcessesBefore: running, chromeProcessesDuring: 0, hostProcessesDuring: 0 }
    }, 2000)
    await lab.chrome()
    const b = await lab.browser.newPage()
    await b.goto(`chrome-extension://${identity.id}/popup.html`)
    const shown = await row(b)
    const final = await lab.worker.finished(jobId)
    equal([final.state, final.attempts], ['COMPLETED', 1], 'final job')
    await b.waitForSelector(`[data-job="${jobId}"][data-state="COMPLETED"]`, { timeout: 5000 })
    equal([await lab.transfers(FILE), sha(final.outputPath)], [1, sha(path.join(ROOT, 'test-fixtures/media/slow.mp4'))], 'transfers and content')
    equal(lab.files().length, 1, 'files')
    return { ...r, shownAfterReopen: shown, media: await inspect(final.outputPath, { w: 1920, h: 1080, dur: 102, fps: 30, codec: 'h264', tone: 440 }) }
  })
  await lab.test('AC-09', 'Stopped worker gives an actionable message', async () => {
    await pwsh(`Stop-Process -Id ${pid} -Force`)
    const b = await lab.browser.newPage()
    await b.goto(`chrome-extension://${identity.id}/popup.html`)
    const text = await (await b.waitForFunction(() => { const e = document.querySelector('.error'); return e && e.textContent }, { timeout: 8000 })).jsonValue()
    equal(await b.$eval('[data-health]', e => e.dataset.health), 'true/false')
    return text
  })
} catch (e) { lab.results.push({ id: 'SETUP', title: 'suite', result: 'FAIL', actual: e.stack }); console.log(e) } finally { await lab.finish() }
