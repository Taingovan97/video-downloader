// StreamCatch-Setup.exe as a user meets it: without and with its window, as an update, cancelled, offline, damaged, and removed through
// Windows' list of apps. It uses its own folder, host name and pipe, so an installation of the user is not touched. Needs the internet.
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import { Lab, Observer, ROOT, alive, ensure, equal, existsSync, identity, path, pwsh, run, sha, siteInfo, sleep, treeHash, until } from './lib.mjs'

const lab = Object.assign(new Lab(), { name: 'setup', started: new Date().toISOString() })
const dir = mkdtempSync(path.join(os.tmpdir(), 'StreamCatch cài đặt '))
const exe = path.join(ROOT, 'dist/package/StreamCatch-Setup.exe'), app = path.join(dir, 'Ứng dụng'), downloads = path.join(dir, 'Tải về'), temp = path.join(dir, 'tmp')
const NAME = `${identity.hostName}.test.setup`, pipe = `\\\\.\\pipe\\streamcatch-test-${randomUUID()}`, worker = new Observer(pipe)
const KEYS = { host: `HKCU:\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NAME}`, app: `HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${NAME}` }, RUN = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
const args = (to = app) => ['-InstallDir', to, '-HostName', NAME, '-Pipe', pipe, '-DataDir', path.join(dir, 'data'), '-DownloadDir', downloads]
mkdirSync(temp); mkdirSync(downloads)
const env = { ...process.env, TEMP: temp, TMP: temp }
const quiet = async (file, more = [], e = env) => { try { return { code: 0, text: (await run(file, ['-quiet', ...args(), ...more], { env: e, maxBuffer: 1 << 24 })).stdout } } catch (x) { return { code: x.code, text: `${x.stdout}${x.stderr}` } } }
const present = async () => JSON.parse(await pwsh(`ConvertTo-Json -Compress @((Test-Path -LiteralPath '${app}'), (Test-Path '${KEYS.host}'), (Test-Path '${KEYS.app}'), [bool](Get-ItemProperty '${RUN}' -Name '${NAME}' -ErrorAction SilentlyContinue))`))
const leftovers = () => readdirSync(temp).filter(f => f.startsWith('StreamCatch-Setup-'))
/** What the user's own installation consists of. It must be the same afterwards. */
const mine = () => pwsh(`$a = "$env:LOCALAPPDATA\\StreamCatch\\app"; ConvertTo-Json -Compress @((Get-ItemProperty 'HKCU:\\Software\\Google\\Chrome\\NativeMessagingHosts\\${identity.hostName}' -ErrorAction SilentlyContinue).'(default)', (Get-ItemProperty '${RUN}' -ErrorAction SilentlyContinue).'${identity.hostName}', @(Get-ChildItem $a -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object { "$($_.FullName) $($_.Length) $($_.LastWriteTimeUtc.Ticks)" }), @(Get-CimInstance Win32_Process -Filter "Name='streamcatch-worker.exe'" | Where-Object { $_.ExecutablePath -eq "$a\\streamcatch-worker.exe" } | ForEach-Object ProcessId))`)

/** The window of a process, read and used through Windows' accessibility interface, as a screen reader does. */
const ui = path.join(dir, 'ui.ps1')
writeFileSync(ui, `param([int]$Id, [string]$Press, [string]$Shot)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing
Add-Type -Namespace Test -Name Win -MemberDefinition '[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l); [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags); [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
$null = [Test.Win]::SetProcessDPIAware()
$A = [Windows.Automation.AutomationElement]; $T = [Windows.Automation.TreeScope]
$w = $A::RootElement.FindFirst($T::Children, [Windows.Automation.PropertyCondition]::new($A::ProcessIdProperty, $Id))
if (-not $w) { '{"title":null}'; exit }
$all = @($w.FindAll($T::Descendants, [Windows.Automation.Condition]::TrueCondition))
$pressed = $false
if ($Press) { foreach ($e in $all) { if (($e.Current.ClassName -match 'Button$' -or $e.Current.ControlType.ProgrammaticName -eq 'ControlType.CheckBox') -and $e.Current.Name -match $Press -and $e.Current.IsEnabled) {
  $toggle = $null
  if ($e.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern, [ref]$toggle)) { $toggle.Toggle(); $pressed = $true } else { $pressed = [Test.Win]::PostMessage([IntPtr]$e.Current.NativeWindowHandle, 0xF5, 0, 0) }
  break } } }
# The window draws itself, so nothing else on the screen is ever recorded.
if ($Shot) { $r = $w.Current.BoundingRectangle; $b = [Drawing.Bitmap]::new([int]$r.Width, [int]$r.Height); $g = [Drawing.Graphics]::FromImage($b); $dc = $g.GetHdc(); $null = [Test.Win]::PrintWindow([IntPtr]$w.Current.NativeWindowHandle, $dc, 2); $g.ReleaseHdc($dc); $b.Save($Shot) }
@{ title = $w.Current.Name; pressed = $pressed; text = @($all | ForEach-Object { $_.Current.Name }) -join "\`n"; disabled = @($all | Where-Object { -not $_.Current.IsEnabled } | ForEach-Object { $_.Current.Name }) } | ConvertTo-Json -Compress`)
writeFileSync(ui, `\ufeff${readFileSync(ui, 'utf8')}`)
const look = async (pid, press = '', shot = '') => JSON.parse((await run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ui, '-Id', String(pid), ...press ? ['-Press', press] : [], ...shot ? ['-Shot', shot] : []], { encoding: 'utf8' })).stdout)
const shows = (pid, text, ms = 20_000) => until(`window with ${text}`, async () => { const w = await look(pid); if (!text.test(w.text ?? '')) throw new Error(JSON.stringify(w)); return w }, ms, 200)
const press = (pid, name) => until(`button ${name}`, async () => (await look(pid, name)).pressed, 15_000, 200)
const shot = async (pid, name) => { if (process.env.SHOTS) await look(pid, '', path.join(process.env.SHOTS, `${name}.png`)) }
const started = []
const open = (file, a, e = env) => { const p = spawn(file, a, { env: e, stdio: 'ignore', windowsVerbatimArguments: false }); started.push(p); p.done = new Promise(r => p.once('exit', r)); return p }

let before, jobId
try {
  before = await mine()
  await lab.test('SETUP-06', 'One file with a checksum, a version and all parts; no paths of the build computer', async () => {
    equal(readFileSync(`${exe}.sha256`, 'utf8').split(' ')[0], sha(exe), 'stated checksum')
    const [product, version] = JSON.parse(await pwsh(`$v = (Get-Item '${exe}').VersionInfo; ConvertTo-Json -Compress @($v.ProductName, $v.ProductVersion)`)), b = readFileSync(exe)
    equal([product, version.startsWith(JSON.parse(readFileSync(path.join(ROOT, 'dist/release/extension/manifest.json'))).version)], ['StreamCatch', true])
    for (const s of [ROOT.replace(/\\$/, ''), ROOT.replaceAll('\\', '/').replace(/\/$/, ''), `Users\\${os.userInfo().username}`]) ensure(!b.includes(s), 'names a folder of the build computer')
    const out = path.dirname(exe), zip = readFileSync(path.join(out, readdirSync(out).find(f => f.endsWith('.zip')))), program = b.length - zip.length
    ensure(b.subarray(program).equals(zip) && program < 6e6, `not one program and one package: ${b.length} bytes, package ${zip.length}`)
    return { size: b.length, program }
  })
  await lab.test('SETUP-06', 'Damaged, or without internet: says why and changes nothing', async () => {
    const half = path.join(dir, 'half.exe'); copyFileSync(exe, half); writeFileSync(half, readFileSync(half).subarray(0, -100_000))
    const a = await quiet(half)
    ensure(a.code === 1 && /installer is incomplete/.test(a.text), JSON.stringify(a))
    const b = await quiet(exe, [], { ...env, HTTPS_PROXY: 'http://127.0.0.1:9', https_proxy: 'http://127.0.0.1:9' })
    ensure(b.code === 1 && /internet connection/.test(b.text), JSON.stringify(b))
    equal([await present(), leftovers()], [[false, false, false, false], []], 'traces')
    return 'refused twice'
  })
  await lab.test('SETUP-06', 'Window: install, then cancel during the download; nothing remains', async () => {
    // A fast connection could finish before the button is pressed, so curl is slowed down through its settings file.
    const slow = path.join(dir, 'curl'); mkdirSync(slow); writeFileSync(path.join(slow, '.curlrc'), 'limit-rate = 1M\n')
    const p = open(exe, args(), { ...env, CURL_HOME: slow })
    const w = await shows(p.pid, /Install StreamCatch/)
    ensure(/sign in to Windows/.test(w.text) && /Administrator rights are not needed/.test(w.text), w.text)
    await shot(p.pid, 'setup-first')
    await press(p.pid, '^Install$')
    await shows(p.pid, /Downloading (yt-dlp|ffmpeg): \d+ MB/, 30_000); await shot(p.pid, 'setup-working')
    await press(p.pid, '^Cancel$')
    await shows(p.pid, /cancelled. Nothing was changed/)
    await press(p.pid, '^Close$')
    equal(await p.done, 1, 'exit code')
    equal([await present(), leftovers()], [[false, false, false, false], []], 'traces')
    equal(await pwsh(`@(Get-CimInstance Win32_Process -Filter "Name='curl.exe'" | Where-Object { $_.CommandLine -like '*ffmpeg.zip.part*' -or $_.CommandLine -like '*yt-dlp.exe.part*' }).Count`), '0', 'running downloads')
    return w.text.split('\n')
  })
  await lab.test('SETUP-06 AC-09', 'Window: a new installation; tools checked, everything answers, listed in Windows', async () => {
    const p = open(exe, args())
    await shows(p.pid, /Install StreamCatch/); await press(p.pid, '^Install$')
    const w = await shows(p.pid, /One step is left, in Chrome/, 200_000); await shot(p.pid, 'setup-new')
    ensure(/Developer mode/.test(w.text) && w.text.includes(path.join(app, 'extension')), w.text)
    await press(p.pid, '^Close$')
    equal(await p.done, 0, 'exit code')
    const text = readFileSync(path.join(temp, 'StreamCatch-Setup.log'), 'utf8')
    ensure(/answers through the helper/.test(text) && /yt-dlp.exe: SHA-256 verified/.test(text) && !/PROBLEM/.test(text), text)
    equal([await present(), leftovers()], [[true, true, true, true], []], 'folder, registration, app entry, sign-in entry; unpacked files')
    for (const f of ['LICENSE', 'THIRD_PARTY_LICENSES.txt']) ensure(existsSync(path.join(app, f)), `${f} is missing`)
    ensure(/^MIT License/.test(readFileSync(path.join(app, 'LICENSE'), 'utf8')), 'the licence is not the MIT licence')
    const e = JSON.parse(await pwsh(`Get-ItemProperty '${KEYS.app}' | Select-Object DisplayName, DisplayVersion, InstallLocation, UninstallString | ConvertTo-Json -Compress`))
    equal(e.InstallLocation, app)
    return { version: e.DisplayVersion }
  }, 300_000)
  await lab.test('SETUP-06 BL-02', 'The installed worker downloads a real video', async () => {
    const j = await siteInfo('https://peertube.tv/api/v1/videos/f8bb2a22-8fe3-4a36-8459-4504fd01ac2a')
    ensure(/^CC BY [\d.]+$/.test(j.licence.label), `licence is ${j.licence.label}`)
    const source = { url: j.streamingPlaylists[0].playlistUrl, kind: 'hls', title: 'Setup' }
    const f = (await worker.request('EXTRACT_VIDEO', { payload: { source } })).payload.formats.filter(x => x.hasVideo).sort((a, b) => a.height - b.height)[0]
    jobId = (await worker.request('START_DOWNLOAD', { payload: { idempotencyKey: 'setup-key-1', source, formatId: f.id } })).payload.job.id
    const d = await worker.finished(jobId, 100_000)
    equal(d.state, 'COMPLETED', `${d.errorCode} ${d.errorMessage}`)
    return { file: path.basename(d.outputPath), height: f.height }
  })
  await lab.test('SETUP-05', 'Update without a new download; history stays; start at sign-in is kept, or changed in the window', async () => {
    const reused = () => (readFileSync(path.join(temp, 'StreamCatch-Setup.log'), 'utf8').match(/taken from the installation/g) ?? []).length
    const first = await quiet(exe)
    equal([first.code, reused(), (await present())[3]], [0, 2, true], 'update without a window: exit code, reused tools, sign-in entry')
    const p = open(exe, args())
    const w = await shows(p.pid, /Update StreamCatch/)
    ensure(/history, settings and downloads stay/.test(w.text), w.text); await shot(p.pid, 'setup-update')
    equal(w.disabled, [], 'controls that cannot be used')
    await press(p.pid, 'sign in to Windows'); await press(p.pid, '^Update$')
    const end = await shows(p.pid, /StreamCatch was updated/, 90_000)
    ensure(/Open Chrome/.test(end.text) && /folder of the extension/.test(end.text), end.text)
    await press(p.pid, '^Close$')
    equal([await p.done, reused(), (await present())[3]], [0, 2, false], 'update in the window: exit code, reused tools, sign-in entry')
    const last = await quiet(exe)
    equal([last.code, (await present())[3]], [0, false], 'a later update: exit code, sign-in entry')
    equal((await worker.job(jobId)).state, 'COMPLETED', 'history')
    equal(leftovers(), [])
    return 'three updates'
  })
} catch (e) { lab.results.push({ id: 'SETUP', title: 'suite', result: 'FAIL', actual: e.stack }); console.log(e) } finally {
  if (existsSync(path.join(app, 'install.json'))) await lab.test('SETUP-06', 'Removed through the entry in Windows: asks first; only the downloads remain', async () => {
    const files = readdirSync(downloads), { pid } = await worker.status(), command = await pwsh(`(Get-ItemProperty '${KEYS.app}').UninstallString`)
    const [, file, rest] = /^"([^"]+)" (.*)$/.exec(command)
    const start = () => { const p = spawn(file, [rest], { windowsVerbatimArguments: true, stdio: 'ignore' }); started.push(p); p.done = new Promise(r => p.once('exit', r)); return p }
    const no = start(); await shows(no.pid, /Remove StreamCatch from this computer/); await press(no.pid, '^Cancel$'); await no.done
    ensure((await present())[0] && alive(pid), 'removed although cancelled')
    const p = start()
    await shows(p.pid, /Remove StreamCatch from this computer/); await press(p.pid, '^OK$')
    await shows(p.pid, /Also delete the list/); await press(p.pid, '^Yes$')
    await shows(p.pid, /StreamCatch was removed/, 40_000); await press(p.pid, '^OK$'); await p.done
    equal([await present(), existsSync(path.join(dir, 'data')), alive(pid)], [[false, false, false, false], false, false], 'folder, registration, app entry, sign-in entry; history; worker')
    equal(readdirSync(downloads), files, 'downloads')
    return { kept: files.length }
  })
  await lab.test('SETUP-06', 'An installation of the user is the same as before', async () => { equal(await mine() === before, true, 'unchanged'); return 'unchanged' })
  for (const p of started) if (p.exitCode === null) p.kill()
  const text = JSON.stringify({ suite: 'setup', started: lab.started, finished: new Date().toISOString(), versions: { node: process.version, os: `${os.version()} ${os.release()}`, treeHash: treeHash() }, results: lab.results }, null, 2)
  writeFileSync(path.join(ROOT, 'docs/evidence/e2e-setup.json'), `${text.replaceAll(dir.replaceAll('\\', '\\\\'), '<lab>')}\n`)
  const failed = lab.results.filter(r => r.result !== 'PASS').length
  console.log(`[setup] ${lab.results.length - failed} passed, ${failed} failed`)
  await sleep(300)
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {})
  if (existsSync(dir)) console.log(`[setup] temporary files remain in ${dir}`)
  process.exit(failed ? 1 : 0)
}
