// CRITICAL-05, LC-06 to LC-08: worker crashes, duplicate requests and publication. Uses the installed worker without a browser.
import { spawn } from 'node:child_process'
import { Lab, alive, ensure, equal, existsSync, inspect, path, ps, pwsh, readdirSync, ROOT, sha, sleep, until } from './lib.mjs'

const lab = await Lab.create('recovery')
const media = f => path.join(ROOT, 'test-fixtures/media', f)
const kill = async pid => { process.kill(pid); await until('worker gone', () => !alive(pid)) }
const start = async () => { await ps('worker.ps1', '-Action', 'Start', '-InstallDir', lab.install); return until('worker', () => lab.worker.status()) }
let n = 0
const request = async (url, pick) => {
  const m = (await lab.worker.request('EXTRACT_VIDEO', { payload: { source: { url: lab.url + url, kind: 'unknown' } } })).payload
  return { idempotencyKey: `recovery-${++n}`, source: { url: lab.url + url, kind: 'unknown', title: `Case ${n}` }, formatId: m.formats.find(pick).id }
}
const submit = async payload => (await lab.worker.request('START_DOWNLOAD', { payload })).payload.job
try {
  lab.version = 'not used'
  await lab.test('LC-06', 'Kill the worker during transfer, restart, resume the verified range', async () => {
    const FILE = '/slow/15000/slow.mp4'
    const { id } = await submit(await request(FILE, f => f.hasVideo))
    await until('progress', async () => (await lab.sent(FILE)).bytes > 40e6)
    const { pid } = await lab.worker.status()
    await kill(pid)
    await sleep(300)
    const dead = await lab.sent(FILE); await sleep(700)
    equal((await lab.sent(FILE)).bytes, dead.bytes, 'bytes while the worker is dead')
    ensure(lab.files().length === 0, 'incomplete file published')
    const s = await start()
    ensure(s.pid !== pid, 'same process')
    const j = await lab.worker.finished(id), after = await lab.sent(FILE)
    equal([j.state, j.attempts], ['COMPLETED', 2])
    const resume = after.ranges.at(-1)
    ensure(/^bytes=\d{7,}-$/.test(resume), `no range resume: ${after.ranges}`)
    equal(sha(j.outputPath), sha(media('slow.mp4')), 'content')
    return { workerPids: [pid, s.pid], bytesAtKill: dead.bytes, resumedWith: resume, totalServed: after.bytes, attempts: j.attempts }
  })
  await lab.test('LC-06', 'Kill the worker during merging: no orphan writer, then recovery', async () => {
    const { id } = await submit(await request('/media/hls/master.m3u8', f => f.height === 1080))
    await until('MERGING', async () => (await lab.worker.job(id)).state === 'MERGING', 20_000, 5)
    const { pid } = await lab.worker.status()
    await kill(pid)
    await sleep(200)
    equal(await pwsh(`@(Get-CimInstance Win32_Process -Filter "Name='ffmpeg.exe'" | Where-Object { $_.CommandLine -like '*${id}*' }).Count`), '0', 'orphan ffmpeg processes')
    await start()
    return lab.verify(id, { w: 1920, h: 1080, tone: 440, dur: 102, fps: 30, codec: 'h264' })
  })
  await lab.test('LC-07', 'Simultaneous identical requests, lost acknowledgement, conflicting reuse', async () => {
    const before = (await lab.worker.jobs()).length, p = await request('/media/progressive.mp4', f => f.hasVideo)
    await lab.worker.request('START_DOWNLOAD', { payload: p, abandon: true }) // acknowledgement lost
    const ids = await Promise.all(Array.from({ length: 12 }, () => submit(p).then(j => j.id)))
    equal(new Set(ids).size, 1, 'distinct jobs')
    equal((await lab.worker.jobs()).length, before + 1, 'new jobs')
    const e = await submit({ ...p, container: 'mp4' }).then(() => null, x => x)
    equal(e?.code, 'IDEMPOTENCY_CONFLICT')
    const j = await lab.worker.finished(ids[0])
    equal(j.state, 'COMPLETED')
    return { identicalRequests: 13, jobs: 1, conflict: e.code }
  })
  for (const point of ['before-publish', 'after-publish']) await lab.test('LC-08', `Crash ${point.replace('-', ' ')}, then reconcile`, async () => {
    const p = await request('/media/progressive.mp4', f => f.hasVideo), files = lab.files().length
    await kill((await lab.worker.status()).pid)
    const w = spawn(path.join(lab.install, 'streamcatch-worker.exe'), { env: { ...process.env, STREAMCATCH_CRASH_AT: point }, stdio: 'ignore' })
    const exit = new Promise(r => w.once('exit', r))
    await until('worker', () => lab.worker.status())
    const { id } = await submit(p)
    equal(await Promise.race([exit, sleep(15_000)]), 99, 'crash exit code')
    const published = lab.files().length - files
    equal(published, point === 'after-publish' ? 1 : 0, 'files at the crash')
    await start()
    const j = await lab.worker.finished(id)
    equal([j.state, j.attempts, lab.files().length - files], ['COMPLETED', 1, 1], 'state, attempts, files')
    equal(sha(j.outputPath), sha(media('progressive.mp4')), 'content')
    ensure(!existsSync(path.join(lab.downloads, '.streamcatch', id)), 'staging left')
    return { crashedWithFiles: published, attempts: j.attempts, sameContent: true }
  })
  await lab.test('SETUP-01', 'Startup registration is reversible', async () => {
    const status = () => ps('worker.ps1', '-Action', 'Status', '-InstallDir', lab.install)
    await ps('worker.ps1', '-Action', 'Register', '-InstallDir', lab.install)
    const on = (await status()).trim()
    await ps('worker.ps1', '-Action', 'Unregister', '-InstallDir', lab.install)
    const off = (await status()).trim()
    ensure(/sign-in: True/.test(on) && /sign-in: False/.test(off), `${on} / ${off}`)
    return { on, off }
  })
  await lab.test('LC-06', 'No staging remains', async () => equal(readdirSync(path.join(lab.downloads, '.streamcatch')), []))
} catch (e) { lab.results.push({ id: 'SETUP', title: 'suite', result: 'FAIL', actual: e.stack }); console.log(e) } finally { await lab.finish() }
