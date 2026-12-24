// CRITICAL-05 with the release build of extension, host and worker, installed and registered as for a user. Release builds refuse
// local servers, so the source is a real site: a PeerTube video under a Creative Commons licence, which is checked first.
// The speed limit makes the transfer long enough. Progress is read from the size of the partial file on disk, independently
// of the worker's own numbers. LC-08 needs crash points, which release builds do not contain; see recovery.mjs.
import { randomUUID } from 'node:crypto'
import { Lab, PageView, ROOT, alive, ensure, equal, existsSync, identity, path, ps, pwsh, readdirSync, run, sha, siteInfo, sleep, statSync, until } from './lib.mjs'

const HOST = 'https://peertube.tv', ID = 'f8bb2a22-8fe3-4a36-8459-4504fd01ac2a'
const lab = await Lab.create('installed', 'release', { extension: 'release', sites: [`${HOST}/*`] })
const like = path.basename(lab.dir).replaceAll("'", "''")
const pids = async (name, by) => JSON.parse(await pwsh(`ConvertTo-Json -Compress @(Get-CimInstance Win32_Process -Filter "Name='${name}'" | Where-Object { $_.${by} -like '*${like}*' } | ForEach-Object { [int]$_.ProcessId })`) || '[]')
const hosts = () => pids('streamcatch-host.exe', 'ExecutablePath'), chromes = () => pids('chrome.exe', 'CommandLine')
const settings = change => lab.worker.request('UPDATE_SETTINGS', { payload: change })
const manager = async () => { const p = await lab.browser.newPage(); await p.goto(`chrome-extension://${identity.id}/downloads.html`); return p }
let jobId, pid
const onDisk = () => { const d = path.join(lab.downloads, '.streamcatch', jobId); return existsSync(d) ? readdirSync(d).filter(f => f.endsWith('.part')).reduce((n, f) => n + statSync(path.join(d, f)).size, 0) : 0 }
const shows = async (p, state) => (await p.waitForFunction((id, s) => { const e = document.querySelector(`[data-job="${id}"]`); return e?.dataset.state === s && +e.dataset.bytes > 0 && +e.dataset.bytes }, { timeout: 10_000 }, jobId, state)).jsonValue()

const advancing = async (f, observe = 1800) => {
  const at = new Date().toISOString(), before = onDisk(), extra = await f(), mid = onDisk()
  await sleep(observe)
  const after = onDisk(), j = await lab.worker.job(jobId), s = await lab.worker.status()
  ensure(after > mid && mid >= before, `the file does not grow (${before}, ${mid}, ${after})`)
  equal([s.pid, j.state, j.attempts], [pid, 'DOWNLOADING', 1], 'worker, state, attempts')
  return { at, workerPid: pid, bytesOnDisk: [before, mid, after], ...extra }
}
try {
  const truth = await siteInfo(`${HOST}/api/v1/videos/${ID}`)
  ensure(/^CC BY [\d.]+$/.test(truth.licence?.label ?? ''), `licence is ${truth.licence?.label}`)
  await lab.chrome()
  lab.version = await lab.browser.version()
  await settings({ speedLimit: 300 << 10 })
  const page = await lab.browser.newPage()
  await page.goto(`${HOST}/w/${truth.shortUUID}`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => document.querySelector('video')?.duration > 0, { timeout: 30_000 })
  const q = new PageView(page)
  await until('menu', async () => { const m = await q.menu(); return m.formats.length && m }, 45_000)
  ;({ jobId } = await q.download(/^1080(p|×)/))
  ;({ pid } = await lab.worker.status())
  await until('first bytes', () => onDisk() > 0, 20_000)

  await lab.test('LC-01', 'Close the popup during transfer', () => advancing(async () => {
    const p = await lab.popup()
    const popupShowed = await shows(p, 'DOWNLOADING')
    await p.close()
    return { popupShowed }
  }))
  await lab.test('LC-02', 'Close the source tab', () => advancing(async () => { await lab.browser.newPage(); await page.close() }))
  await lab.test('LC-03', 'Terminate and wake the service worker', () => advancing(async () => {
    await lab.stopServiceWorker()
    await until('service worker stopped', () => !lab.serviceWorker())
    const p = await manager(), restored = await shows(p, 'DOWNLOADING')
    await lab.restarted()
    return { restored }
  }))
  await lab.test('LC-04', 'Terminate the native host; the open manager reconnects by itself', () => advancing(async () => {
    const old = await until('host process', async () => { const h = await hosts(); return h.length && h })
    for (const h of old) process.kill(h)
    await until('host gone', () => !old.some(alive))
    const p = await manager(), restored = await shows(p, 'DOWNLOADING'), fresh = await hosts()
    ensure(fresh.length && !fresh.some(h => old.includes(h)), 'no new host process')
    return { killedHosts: old, newHosts: fresh, restored }
  }))
  await lab.test('LC-05', 'Exit Chrome completely, then reopen it', async () => {
    const running = (await chromes()).length
    ensure(running > 0, 'test Chrome not found before the exit')
    const r = await advancing(async () => {
      await lab.browser.close()
      await until('Chrome and host gone', async () => !alive(lab.browserPid) && !(await chromes()).length && !(await hosts()).length, 10_000)
      return { chromeProcessesBefore: running }
    }, 3000)
    equal([(await chromes()).length, (await hosts()).length], [0, 0], 'Chrome and host processes at the end of the observation')
    await lab.chrome()
    return { ...r, shownAfterReopen: await shows(await manager(), 'DOWNLOADING') }
  })
  await lab.test('PR-01', 'Pause and resume in the manager', async () => {
    const p = (await lab.browser.pages()).find(x => x.url().endsWith('/downloads.html'))
    await p.bringToFront()
    await (await p.waitForSelector(`[data-job="${jobId}"] [data-action="PAUSE_DOWNLOAD"]`)).click()
    await shows(p, 'PAUSED')
    await sleep(500)
    const at = onDisk()
    await sleep(1500)
    equal(onDisk(), at, 'size while paused')
    await (await p.waitForSelector(`[data-job="${jobId}"] [data-action="RESUME_DOWNLOAD"]`)).click()
    await until('growth', () => onDisk() > at, 20_000)
    return { pausedAt: at }
  })
  await lab.test('LC-06', 'Kill the worker, restart it: the job continues and the file is correct', async () => {
    const before = onDisk()
    ensure(before > 1e6, `only ${before} bytes`)
    process.kill(pid)
    await until('worker gone', () => !alive(pid))
    const dead = onDisk()
    await sleep(700)
    equal([onDisk(), lab.files().length], [dead, 0], 'while the worker is dead')
    await ps('worker.ps1', '-Action', 'Start', '-InstallDir', lab.install)
    const s = await until('worker', () => lab.worker.status())
    ensure(s.pid !== pid, 'same process')
    await until('continued', () => onDisk() > dead, 20_000)
    const least = onDisk()
    await settings({ speedLimit: 0 })
    const j = await lab.worker.finished(jobId)
    equal(j.state, 'COMPLETED', `${j.errorCode} ${j.errorMessage}`)
    const ffmpeg = path.join(ROOT, 'tools/ffmpeg.exe')
    await run(ffmpeg, ['-v', 'error', '-xerror', '-i', j.outputPath, '-f', 'null', '-'])
    equal([lab.files().length, sha(j.outputPath)], [1, j.outputSha256], 'files, checksum')
    equal(Math.abs(j.plan.expectedDuration - truth.duration) <= 1, true, 'length stated by the site')
    return { workerPids: [pid, s.pid], bytesAtKill: dead, afterRestart: least, attempts: j.attempts, size: j.outputSize }
  })
  await lab.test('LC-07', 'Identical simultaneous requests give one job; a different one with the same key is refused', async () => {
    await settings({ speedLimit: 32 << 10 })
    const m = truth.streamingPlaylists[0].playlistUrl, before = (await lab.worker.jobs()).length
    const f = (await lab.worker.request('EXTRACT_VIDEO', { payload: { source: { url: m, kind: 'hls' } } })).payload.formats.find(x => x.hasVideo)
    const payload = { idempotencyKey: randomUUID(), source: { url: m, kind: 'hls', title: 'Same' }, formatId: f.id }
    await lab.worker.request('START_DOWNLOAD', { payload, abandon: true })
    const ids = await Promise.all(Array.from({ length: 10 }, () => lab.worker.request('START_DOWNLOAD', { payload }).then(r => r.jobId)))
    equal([new Set(ids).size, (await lab.worker.jobs()).length], [1, before + 1], 'jobs')
    const e = await lab.worker.request('START_DOWNLOAD', { payload: { ...payload, container: 'mkv' } }).then(() => null, x => x)
    equal(e?.code, 'IDEMPOTENCY_CONFLICT')
    await lab.worker.request('CANCEL_DOWNLOAD', { jobId: ids[0] })
    return { requests: 11, jobs: 1 }
  })
} catch (e) { lab.results.push({ id: 'SETUP', title: 'suite', result: 'FAIL', actual: e.stack }); console.log(e) } finally { await lab.finish() }
