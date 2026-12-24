// Phase 7: the release package on this account as a new user would use it: extract, download the tools, install to the default
// place under the real host name, load the extension, download, update, start through the sign-in entry, uninstall.
// It changes the real installation place, so it refuses to run if StreamCatch is already installed for this account.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import os from 'node:os'
import puppeteer from 'puppeteer-core'
import { Lab, Observer, PageView, ROOT, alive, copyTree, ensure, equal, existsSync, identity, path, pwsh, run, sha, siteInfo, sleep, treeHash, until } from './lib.mjs'

const HOST = 'https://peertube.tv', ID = 'f8bb2a22-8fe3-4a36-8459-4504fd01ac2a', NAME = identity.hostName
const base = path.join(process.env.LOCALAPPDATA, 'StreamCatch'), app = path.join(base, 'app')
const key = `HKCU:\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NAME}`, RUN = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
const present = async () => JSON.parse(await pwsh(`ConvertTo-Json -Compress @((Test-Path '${base}'), (Test-Path '${key}'), [bool](Get-ItemProperty '${RUN}' -Name '${NAME}' -ErrorAction SilentlyContinue))`))
if ((await present()).some(Boolean)) { console.log('[package] BLOCKED: StreamCatch is installed for this account. Nothing was changed.'); process.exit(1) }

const lab = Object.assign(new Lab(), { name: 'package', started: new Date().toISOString() })
const dir = mkdtempSync(path.join(os.tmpdir(), 'StreamCatch gói thử '))
const downloads = path.join(dir, 'Tải về'), unpacked = path.join(dir, 'giải nén')
mkdirSync(unpacked)
/** Runs a script and returns its exit code and text. */
const script = async (folder, name, ...args) => { try { return { code: 0, text: (await run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(folder, 'scripts', name), ...args], { maxBuffer: 1 << 24 })).stdout } } catch (e) { return { code: e.code, text: `${e.stdout}${e.stderr}`.replace(/\r?\n/g, ' ') } } }
const good = r => { equal(r.code, 0, r.text.slice(-600)); return r.text }
const list = (d, at = '') => readdirSync(path.join(d, at), { withFileTypes: true }).flatMap(e => e.isDirectory() ? list(d, `${at}${e.name}/`) : [`${at}${e.name}`])
const launch = (extension, profile) => puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: false, pipe: true, enableExtensions: [extension], userDataDir: path.join(dir, profile), defaultViewport: null, args: ['--no-first-run', '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--window-size=1100,900'] })
let root, browser, worker, jobId, page
try {
  worker = new Observer(`\\\\.\\pipe\\streamcatch-${(await pwsh('[Security.Principal.WindowsIdentity]::GetCurrent().User.Value'))}`)
  await lab.test('SETUP-03', 'The package contains what a user needs, licences, and nothing from development', async () => {
    const out = path.join(ROOT, 'dist/package'), [zip] = readdirSync(out).filter(f => f.endsWith('.zip')), file = path.join(out, zip)
    equal(readFileSync(`${file}.sha256`, 'utf8').split(' ')[0], sha(file), 'stated checksum')
    await pwsh(`Expand-Archive -LiteralPath '${file}' -DestinationPath '${unpacked}'`)
    root = path.join(unpacked, readdirSync(unpacked)[0])
    const files = list(root)
    for (const f of ['README.md', 'SECURITY.md', 'TROUBLESHOOTING.md', 'COMPATIBILITY.md', 'LICENSE', 'THIRD_PARTY_LICENSES.txt', 'scripts/install.ps1', 'scripts/doctor.ps1', 'dist/release/extension/manifest.json', 'dist/release/streamcatch-worker.exe']) ensure(files.includes(f), `${f} is missing`)
    equal(files.filter(f => /test|fixture|mediacheck|ffmpeg|yt-dlp|\.(pem|key|log|db|map|env)$/i.test(f)), [], 'files that do not belong there')
    const user = os.userInfo().username, licences = readFileSync(path.join(root, 'THIRD_PARTY_LICENSES.txt'), 'utf8')
    for (const f of files) { const b = readFileSync(path.join(root, f)); for (const s of [ROOT.replace(/\\$/, ''), ROOT.replaceAll('\\', '/').replace(/\/$/, ''), `Users\\${user}`]) ensure(!b.includes(s), `${f} names a folder of the build computer`) }
    for (const n of ['modernc.org/sqlite', 'go-winio', 'hls-m3u8', 'dash-mpd', 'react-dom', 'lucide-react', 'Go standard library']) ensure(licences.includes(n), `no licence of ${n}`)
    return { file: zip, size: statSync(file).size, files: files.length }
  })
  await lab.test('SETUP-04 AC-09', 'Installing without the tools, or with a wrong ID, changes nothing and names the remedy', async () => {
    const none = await script(root, 'install.ps1'), id = await script(root, 'install.ps1', '-ExtensionId', 'abc')
    ensure(none.code && /setup-tools\.ps1/.test(none.text), none.text)
    ensure(id.code && /Invalid extension ID 'abc'.*chrome:\/\/extensions/.test(id.text), id.text)
    equal(await present(), [false, false, false], 'traces')
    const d = await script(root, 'doctor.ps1')
    ensure(d.code === 1 && /PROBLEM\s+Installation.*install\.ps1/.test(d.text), d.text)
    return 'refused'
  })
  await lab.test('SETUP-01', 'setup-tools.ps1 downloads the tools from their publishers and checks them', async () => {
    const t = good(await script(root, 'setup-tools.ps1'))
    equal(readdirSync(path.join(root, 'tools')).sort(), ['FFMPEG-LICENSE.txt', 'ffmpeg.exe', 'ffprobe.exe', 'yt-dlp.exe'])
    return t.trim().split(/\r?\n/)
  }, 300_000)
  await lab.test('SETUP-01', 'Clean install to the default place; the extracted package can then be moved away', async () => {
    good(await script(root, 'install.ps1', '-DownloadDir', downloads, '-RegisterStartup'))
    equal(await present(), [true, true, true], 'folder, registration, sign-in entry')
    renameSync(root, `${root} away`); root = `${root} away`
    const text = good(await script(app, 'doctor.ps1'))
    ensure(!/PROBLEM/.test(text) && /answers through the helper/.test(text) && /sign-in: yes/.test(text), text)
    return text.trim().split(/\r?\n/).map(l => l.replaceAll(process.env.LOCALAPPDATA, '%LOCALAPPDATA%'))
  })
  await lab.test('AC-09', 'doctor.ps1 finds a wrong ID, a missing program and a stopped worker', async () => {
    const id = await script(app, 'doctor.ps1', '-ExtensionId', 'b'.repeat(32))
    ensure(id.code === 1 && /PROBLEM\s+Extension ID.*-ExtensionId b{32}/.test(id.text), id.text)
    good(await script(app, 'worker.ps1', '-Action', 'Stop'))
    const exe = path.join(app, 'tools/ffmpeg.exe')
    renameSync(exe, `${exe}.x`)
    const off = await script(app, 'doctor.ps1')
    ensure(off.code === 1 && /PROBLEM\s+Files.*tools\\ffmpeg\.exe/.test(off.text) && /PROBLEM\s+Worker.*Start/.test(off.text), off.text)
    renameSync(`${exe}.x`, exe)
    good(await script(app, 'worker.ps1', '-Action', 'Start'))
    good(await script(app, 'doctor.ps1'))
    // A console that uses UTF-8 must not change the messages to the helper.
    const utf8 = await pwsh(`[Console]::InputEncoding = [Text.Encoding]::UTF8; & '${path.join(app, 'scripts/doctor.ps1')}' *>&1 | Out-String`)
    ensure(/answers through the helper/.test(utf8), utf8)
    return 'found'
  })
  await lab.test('SETUP-02 AC-09', 'The installed extension, unchanged, has the expected ID and reaches every part', async () => {
    browser = await launch(path.join(app, 'extension'), 'profile 1')
    lab.version = await browser.version()
    const p = await browser.newPage()
    await p.goto(`chrome-extension://${identity.id}/downloads.html`)
    await p.waitForSelector('[data-health="true/true"]', { timeout: 15_000 })
    await p.click('[data-sc="diagnose"]')
    await p.waitForSelector('[data-part="node"]', { timeout: 60_000 })
    const parts = await p.$$eval('[data-part]', es => es.map(e => `${e.dataset.part}: ${e.dataset.ok}`))
    equal(parts, ['Helper: true', 'Worker: true', 'ffmpeg: true', 'ffprobe: true', 'yt-dlp: true', 'node: true'])
    const access = await p.$$eval('[data-access]', es => es.length)
    equal(access, 0, 'sites that a new installation may access')
    await browser.close()
    return parts
  })
  await lab.test('BL-02 QD-05', 'A video of a real page is downloaded to the chosen folder', async () => {
    const truth = await siteInfo(`${HOST}/api/v1/videos/${ID}`)
    ensure(/^CC BY [\d.]+$/.test(truth.licence?.label ?? ''), `licence is ${truth.licence?.label}`)
    // Nobody can answer Chrome's permission prompt here, so this copy has the access from the beginning.
    const copy = path.join(dir, 'extension'), file = path.join(copy, 'manifest.json')
    copyTree(path.join(app, 'extension'), copy)
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), host_permissions: [`${HOST}/*`] }))
    browser = await launch(copy, 'profile 2')
    page = await browser.newPage()
    await page.goto(`${HOST}/w/${truth.shortUUID}`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => document.querySelector('video')?.duration > 0, { timeout: 30_000 })
    const q = new PageView(page)
    await until('menu', async () => (await q.menu()).formats.length, 45_000)
    ;({ jobId } = await q.download(/^360(p|×)|^\d+×360|^480(p|×)/))
    const j = await worker.finished(jobId)
    equal([j.state, path.dirname(j.outputPath), sha(j.outputPath)], ['COMPLETED', downloads, j.outputSha256], 'result')
    await run(path.join(app, 'tools/ffmpeg.exe'), ['-v', 'error', '-xerror', '-i', j.outputPath, '-f', 'null', '-'])
    ensure(Math.abs(j.plan.expectedDuration - truth.duration) <= 1, 'length')
    return { size: j.outputSize, seconds: truth.duration, width: j.plan.width, height: j.plan.height }
  })
  await lab.test('SETUP-05', 'An update while Chrome is open replaces the programs and keeps history, settings and the sign-in entry', async () => {
    await worker.request('UPDATE_SETTINGS', { payload: { maxConcurrent: 3 } })
    const before = await worker.status()
    writeFileSync(path.join(root, 'dist/release/extension/assets/new.js'), '')
    good(await script(root, 'install.ps1', '-DownloadDir', downloads))
    ensure(existsSync(path.join(app, 'extension/assets/new.js')), 'new file is missing')
    await rm(path.join(root, 'dist/release/extension/assets/new.js'))
    good(await script(root, 'install.ps1', '-DownloadDir', downloads))
    ensure(!existsSync(path.join(app, 'extension/assets/new.js')), 'a file of the earlier version remains')
    const now = await until('worker', () => worker.status())
    ensure(now.pid !== before.pid, 'the old worker still runs')
    equal([(await worker.job(jobId)).state, (await worker.request('GET_SETTINGS')).payload.maxConcurrent, (await present())[2]], ['COMPLETED', 3, true])
    const p = await browser.newPage()
    await p.goto(`chrome-extension://${identity.id}/downloads.html`)
    await p.waitForSelector('[data-health="true/true"]', { timeout: 15_000 })
    await p.waitForSelector(`[data-job="${jobId}"][data-state="COMPLETED"]`, { timeout: 5000 })
    return 'kept'
  })
  await lab.test('SETUP-05', 'An installation of an early version, which has no list of files, is updated and renamed', async () => {
    const old = path.join(dir, 'early app'), names = [`${NAME}.early1`, `${NAME}.early2`], keys = () => pwsh(`@(Get-ChildItem 'HKCU:\\Software\\Google\\Chrome\\NativeMessagingHosts' | Where-Object PSChildName -like '${NAME}.early*' | ForEach-Object PSChildName) -join ','`)
    const args = ['-InstallDir', old, '-Pipe', '\\\\.\\pipe\\streamcatch-early', '-DataDir', path.join(dir, 'early data'), '-DownloadDir', path.join(dir, 'early files'), '-NoStart']
    mkdirSync(old)
    for (const f of ['streamcatch-host.exe', 'streamcatch-worker.exe']) writeFileSync(path.join(old, f), 'early')
    for (const f of ['host-config.json', 'worker-config.json', `${names[0]}.json`]) writeFileSync(path.join(old, f), '{}')
    writeFileSync(path.join(old, 'install.json'), JSON.stringify({ hostName: names[0] }))
    writeFileSync(path.join(old, 'mine.txt'), 'not from StreamCatch')
    await pwsh(`New-Item '${key}.early1' | Out-Null; Set-Item '${key}.early1' '${path.join(old, names[0])}.json'`)
    try {
      good(await script(root, 'install.ps1', '-HostName', names[0], ...args))
      equal(await keys(), names[0], 'registration after the update')
      good(await script(root, 'install.ps1', '-HostName', names[1], ...args))
      equal([await keys(), existsSync(path.join(old, `${names[0]}.json`))], [names[1], false], 'registration after the new name')
      good(await script(root, 'uninstall.ps1', '-InstallDir', old))
      equal([await keys(), list(old)], ['', ['mine.txt']], 'rest after uninstalling')
    } finally { await pwsh(`foreach ($k in 'early1','early2') { if (Test-Path "${key}.$k") { Remove-Item "${key}.$k" } }`) }
    return 'a file that is not from StreamCatch stays'
  })
  await lab.test('LC-09', 'The exact command of the sign-in entry starts the worker with its history', async () => {
    const command = await pwsh(`(Get-ItemProperty '${RUN}').'${NAME}'`)
    equal(command, `"${path.join(app, 'streamcatch-worker.exe')}"`)
    const { pid } = await worker.status()
    good(await script(app, 'worker.ps1', '-Action', 'Stop'))
    await until('worker gone', () => !alive(pid))
    // Windows starts such entries from its own folder and not from the one of the program.
    await pwsh(`$r = Invoke-CimMethod Win32_Process -MethodName Create -Arguments @{ CommandLine = (Get-ItemProperty '${RUN}').'${NAME}'; CurrentDirectory = 'C:\\Windows\\System32' }; if ($r.ReturnValue) { throw $r.ReturnValue }`)
    const s = await until('worker', () => worker.status())
    equal((await worker.job(jobId)).state, 'COMPLETED')
    return { newProcess: s.pid !== pid, note: 'the command was run by this test; Windows itself ran no sign-in' }
  })
} catch (e) { lab.results.push({ id: 'SETUP', title: 'suite', result: 'FAIL', actual: e.stack }); console.log(e) } finally {
  if (existsSync(path.join(app, 'install.json'))) await lab.test('SETUP-02', 'Uninstall with the installed script while Chrome is open: nothing remains except the downloads', async () => {
    const files = existsSync(downloads) ? list(downloads) : [], { pid } = await worker.status().catch(() => ({ pid: 0 }))
    good(await script(app, 'uninstall.ps1', '-RemoveHistory'))
    equal(await present(), [false, false, false], 'folder, registration, sign-in entry')
    ensure(!pid || !alive(pid), 'the worker still runs')
    const kept = list(downloads)
    equal(kept, files, 'downloads')
    return { kept: kept.length }
  })
  await browser?.close().catch(() => {})
  const versions = { node: process.version, os: `${os.version()} ${os.release()}`, chrome: lab.version, treeHash: treeHash() }
  const text = JSON.stringify({ suite: 'package', started: lab.started, finished: new Date().toISOString(), versions, results: lab.results }, null, 2)
  const hide = [[dir, '<lab>'], [process.env.LOCALAPPDATA, '%LOCALAPPDATA%']].reduce((s, [a, b]) => s.replaceAll(a.replaceAll('\\', '\\\\'), b), text)
  writeFileSync(path.join(ROOT, 'docs/evidence/e2e-package.json'), `${hide}\n`)
  const failed = lab.results.filter(r => r.result !== 'PASS').length
  console.log(`[package] ${lab.results.length - failed} passed, ${failed} failed`)
  await sleep(300)
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {})
  if (existsSync(dir)) console.log(`[package] temporary files remain in ${dir}`)
  process.exit(failed ? 1 : 0)
}
