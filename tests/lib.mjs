// Harness for the real-Chrome suites. Each suite gets its own install directory, pipe, host name, database and browser profile.
import { execFile, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import puppeteer from 'puppeteer-core'

export const run = promisify(execFile)
export const ROOT = fileURLToPath(new URL('..', import.meta.url))
export const sleep = ms => new Promise(r => setTimeout(r, ms))
export const identity = JSON.parse(readFileSync(path.join(ROOT, 'extension/identity.json'), 'utf8'))
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe'

export async function until(what, f, ms = 15_000, every = 100) {
  let last
  for (const end = Date.now() + ms; Date.now() < end; await sleep(every)) { try { if ((last = await f())) return last } catch (e) { last = e } }
  throw new Error(`timed out waiting for ${what}${last instanceof Error ? `: ${last.message}` : ''}`)
}
export const ps = async (script, ...args) => (await run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'scripts', script), ...args], { encoding: 'utf8' })).stdout
export const pwsh = async cmd => (await run('powershell', ['-NoProfile', '-Command', cmd], { encoding: 'utf8' })).stdout.trim()
export const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
export const sha = f => createHash('sha256').update(readFileSync(f)).digest('hex')

// fs.cpSync mangles non-ASCII destinations on Windows in Node 24.6.
export function copyTree(from, to) {
  mkdirSync(to, { recursive: true })
  for (const e of readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name)
    if (e.isDirectory()) copyTree(a, b); else writeFileSync(b, readFileSync(a))
  }
}

/** Talks to the worker directly, independently of the browser. */
export class Observer {
  constructor(pipe) { this.pipe = pipe }
  async request(type, { jobId, payload, abandon } = {}) {
    const requestId = randomUUID()
    const body = Buffer.from(JSON.stringify({ v: 1, type, requestId, ...(jobId ? { jobId } : {}), ...(payload ? { payload } : {}) }))
    const head = Buffer.alloc(4); head.writeUInt32LE(body.length)
    return new Promise((resolve, reject) => {
      const s = net.connect(this.pipe)
      let buf = Buffer.alloc(0)
      const timer = setTimeout(() => { s.destroy(); reject(new Error(`${type} timed out`)) }, 30_000)
      const done = (f, v) => { clearTimeout(timer); s.destroy(); f(v) }
      // A client can still reach the pipe of a worker that is being terminated; that connection closes without an answer.
      s.on('close', () => done(reject, new Error('the worker closed the connection')))
      s.on('error', e => done(reject, e))
      s.on('connect', () => { s.write(Buffer.concat([head, body]), () => { if (abandon) done(resolve, null) }) })
      s.on('data', d => {
        buf = Buffer.concat([buf, d])
        while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
          const n = buf.readUInt32LE(0), m = JSON.parse(buf.subarray(4, 4 + n))
          buf = buf.subarray(4 + n)
          if (m.requestId === requestId) return m.error ? done(reject, Object.assign(new Error(m.error.message), m.error)) : done(resolve, m)
        }
      })
    })
  }
  job = async id => (await this.request('GET_DOWNLOAD_DETAILS', { jobId: id })).payload.job
  jobs = async () => (await this.request('GET_DOWNLOADS', { payload: { limit: 100 } })).payload.jobs
  status = async () => (await this.request('GET_STATUS')).payload.worker
  finished = (id, ms = 90_000) => until(`job ${id}`, async () => {
    const j = await this.job(id)
    if (j.state === 'FAILED' || j.state === 'CANCELLED') return Promise.resolve(j)
    return j.state === 'COMPLETED' && j
  }, ms, 150)
}

export class Lab {
  results = []
  /** `extension` picks the extension build, `tools` the folder of external programs. `sites` are granted in the lab's copy of the
   *  manifest, because nobody can answer Chrome's permission prompt here. */
  static async create(name, variant = 'test', { extension = 'test', tools, sites = [] } = {}) {
    const l = new Lab()
    l.name = name
    l.started = new Date().toISOString()
    l.dir = mkdtempSync(path.join(os.tmpdir(), `StreamCatch thử ${name} `)) // spaces and non-ASCII on purpose
    l.install = path.join(l.dir, 'app'); l.downloads = path.join(l.dir, 'Tải về'); l.data = path.join(l.dir, 'data'); l.profile = path.join(l.dir, 'profile'); l.saved = path.join(l.dir, 'browser saves')
    mkdirSync(l.saved)
    l.pipe = `\\\\.\\pipe\\streamcatch-test-${randomUUID()}`
    l.hostName = `${identity.hostName}.test.${name}`
    l.extension = path.join(l.dir, 'extension')
    copyTree(path.join(process.env.STREAMCATCH_DIST ?? path.join(ROOT, 'dist'), extension, 'extension'), l.extension)
    if (sites.length) {
      const f = path.join(l.extension, 'manifest.json'), m = JSON.parse(readFileSync(f, 'utf8'))
      writeFileSync(f, JSON.stringify({ ...m, host_permissions: [...m.host_permissions ?? [], ...sites] }))
    }
    const built = identity.hostName + (extension === 'test' ? '.test' : '')
    const bg = path.join(l.extension, 'background.js'), code = readFileSync(bg, 'utf8')
    if (!code.includes(built)) throw new Error('fixture host name not found; rebuild the test extension')
    writeFileSync(bg, code.replaceAll(built, l.hostName))
    l.server = spawn(path.join(ROOT, 'dist/test/fixture-server.exe'), ['-root', ROOT])
    l.url = (await new Promise((res, rej) => { l.server.stdout.once('data', d => res(String(d).trim())); l.server.once('exit', c => rej(new Error(`fixture server exited ${c}`))) }))
    await ps('install.ps1', '-Variant', variant, '-InstallDir', l.install, '-HostName', l.hostName, '-Pipe', l.pipe, '-DataDir', l.data, '-DownloadDir', l.downloads, '-ToolsDir', tools ?? path.join(ROOT, 'tools'))
    l.worker = new Observer(l.pipe)
    await until('worker', () => l.worker.status())
    return l
  }
  async chrome() {
    this.browser = await puppeteer.launch({ executablePath: CHROME, headless: false, pipe: true, enableExtensions: [this.extension], userDataDir: this.profile, defaultViewport: null, downloadBehavior: { policy: 'allow', downloadPath: this.saved },
      args: ['--no-first-run', '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--window-size=1100,900', '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion'] })
    this.browserPid = this.browser.process().pid
    const t = await this.browser.waitForTarget(x => x.type() === 'service_worker' && x.url().includes(identity.id), { timeout: 10_000 })
    const w = await t.worker()
    await until('content script registration', () => w.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).length))
    return this.browser
  }
  serviceWorker = () => this.browser.targets().findLast(x => x.type() === 'service_worker' && x.url().includes(identity.id))
  /** Stops the extension's service worker. If it starts again at once, the answer to this command can get lost, so the wait is
   *  limited. `restarted` proves the stop: a value in the memory of the old service worker is gone. */
  async stopServiceWorker() {
    const w = await this.serviceWorker().worker()
    await w.evaluate(() => { globalThis.stoppedByTest = true })
    await Promise.race([w.close(), sleep(3000)])
  }
  restarted = () => until('new service worker', async () => {
    // The list can still hold the old one, which never answers again, so every entry is asked.
    const all = this.browser.targets().filter(x => x.type() === 'service_worker' && x.url().includes(identity.id)), said = []
    for (const t of all) { try { if (await (await t.worker()).evaluate(() => globalThis.stoppedByTest === undefined)) return true; said.push('old') } catch (e) { said.push(e.message) } }
    throw new Error(`${all.length} listed: ${said.join('; ')}`)
  })
  stats = async () => (await fetch(`${this.url}/ctl/stats`)).json()
  sent = async file => (await this.stats())[`worker ${file}`] ?? { requests: 0, bytes: 0, ranges: [] }
  /** Whole-file transfers by the worker. Its format inspection asks for the first 2 MiB only and is not counted. */
  transfers = async file => { const s = await this.sent(file); return s.ranges.filter(r => r !== 'bytes=0-2097151').length }
  async open(page, ready = '() => document.querySelector("video")?.videoHeight > 0') {
    const p = await this.browser.newPage()
    await p.goto(`${this.url}/test/${page}`)
    if (ready) await p.waitForFunction(`(${ready})()`, { timeout: 15_000 })
    return new PageView(p)
  }
  background = async f => (await this.serviceWorker().worker()).evaluate(f)
  /** Badge of the active tab. An empty badge means zero assets. */
  badge = () => this.background(async () => { const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }); return chrome.action.getBadgeText({ tabId: t.id }) })
  hasBadge = (want, ms = 8000) => until(`badge "${want}"`, async () => { const b = await this.badge(); if (b !== want) throw new Error(`badge is "${b}"`); return true }, ms)
  /** Opens the real toolbar popup over the active tab. */
  async popup() {
    // Chrome opens a popup only in a focused window, and the window of a suite running alongside can take the focus.
    return until('popup', async () => {
      const w = await this.serviceWorker().worker()
      try { await w.evaluate(() => chrome.action.openPopup()) } catch (e) {
        if (!/active browser window/.test(e.message)) throw e
        await w.evaluate(async () => { const [t] = await chrome.tabs.query({ active: true }); await chrome.windows.update(t.windowId, { focused: true }) })
        throw e
      }
      // Chrome closes a popup as soon as another window takes the focus, possibly before it can be found.
      const t = await this.browser.waitForTarget(x => x.url().endsWith('/popup.html'), { timeout: 2000 }).catch(() => { console.log(`[${this.name}] note: the popup closed before it was found`); throw new Error('popup closed') })
      return t.asPage()
    }, 12_000)
  }
  /** Waits until the popup lists exactly these addresses (paths, order ignored), then closes it. */
  async listed(want, ms = 8000) {
    const p = await this.popup()
    try {
      return await until(`popup entries ${want}`, async () => {
        const got = (await p.$$eval('[data-asset]', es => es.map(e => new URL(e.dataset.asset).pathname))).sort()
        if (JSON.stringify(got) !== JSON.stringify([...want].sort()) || await p.$('[data-busy="true"]')) throw new Error(`popup lists ${JSON.stringify(got)}`)
        return got
      }, ms)
    } finally { await p.close() }
  }
  async test(id, title, f, most = 120_000) {
    const t = Date.now()
    this.step = '' // set by long tests, so that a missing answer can be located
    let r
    // Without a limit, a browser that stops answering would block the suite and leave its processes running.
    const limit = sleep(most).then(() => { throw new Error(`no result after ${most / 1000} s${this.step ? `, at step: ${this.step}` : ''}`) })
    limit.catch(() => {})
    try { r = { id, title, result: 'PASS', actual: await Promise.race([f(), limit]) } } catch (e) { r = { id, title, result: 'FAIL', actual: e.stack ?? String(e) } }
    r.ms = Date.now() - t
    this.results.push(r)
    console.log(`${r.result} [${this.name}] ${id} ${title} (${r.ms} ms)${r.result === 'FAIL' ? `\n${r.actual}` : ''}`)
  }
  /** Compares a finished job's file with independent expectations. */
  async verify(id, want) {
    const j = await this.worker.finished(id)
    if (j.state !== 'COMPLETED') throw new Error(`job ${j.state}: ${j.errorCode} ${j.errorMessage}`)
    return { job: { id, state: j.state, attempts: j.attempts, formatId: j.formatId, audioFormatId: j.audioFormatId, file: path.basename(j.outputPath) }, media: await inspect(j.outputPath, want) }
  }
  files = () => readdirSync(this.downloads, { withFileTypes: true }).filter(e => e.isFile()).map(e => e.name)
  async finish() {
    if (this.browser?.connected) await Promise.race([this.browser.close().catch(() => {}), sleep(10_000).then(() => this.browser.process()?.kill())])
    await this.test('SETUP-02', 'Uninstall removes the program and registration and keeps downloads', async () => {
      const files = this.files()
      await ps('uninstall.ps1', '-InstallDir', this.install, '-RemoveHistory')
      const key = await pwsh(`Test-Path 'HKCU:\\Software\\Google\\Chrome\\NativeMessagingHosts\\${this.hostName}'`)
      equal([existsSync(this.install), key, this.files()], [false, 'False', files], 'install folder, registration, downloads')
      return { downloadsKept: files.length }
    })
    this.server.kill()
    const versions = { node: process.version, os: os.version() + ' ' + os.release(), chrome: this.version, ffmpeg: 'gyan.dev 9.1 essentials', treeHash: treeHash() }
    mkdirSync(path.join(ROOT, 'docs/evidence'), { recursive: true })
    const out = JSON.stringify({ suite: this.name, started: this.started, finished: new Date().toISOString(), versions, results: this.results }, null, 2)
    writeFileSync(path.join(ROOT, `docs/evidence/e2e-${this.name}.json`), out.replaceAll(this.dir.replaceAll('\\', '\\\\'), '<lab>') + '\n')
    const failed = this.results.filter(r => r.result !== 'PASS').length
    console.log(`[${this.name}] ${this.results.length - failed} passed, ${failed} failed`)
    await sleep(300)
    // The synchronous fs.rmSync silently skips non-ASCII paths on Windows in Node 24.6.
    await rm(this.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {})
    if (existsSync(this.dir)) console.log(`[${this.name}] temporary files remain in ${this.dir}`)
    process.exit(failed ? 1 : 0) // a test that ran out of time may still hold connections
  }
}

/** Identifies the tested sources, because the project may not be under version control. */
export function treeHash() {
  const h = createHash('sha256')
  const walk = d => { for (const e of readdirSync(path.join(ROOT, d), { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
    if (['node_modules', 'media', 'dist'].includes(e.name)) continue
    const p = `${d}/${e.name}`
    if (e.isDirectory()) walk(p); else { h.update(p); h.update(readFileSync(path.join(ROOT, p))) }
  } }
  for (const d of ['native', 'extension', 'scripts', 'shared', 'tests', 'test-fixtures']) walk(d)
  return h.digest('hex').slice(0, 16)
}

export async function inspect(file, w) {
  const { stdout } = await run(path.join(ROOT, 'dist/test/mediacheck.exe'), [file], { env: { ...process.env, STREAMCATCH_ROOT: ROOT } })
  const r = JSON.parse(stdout), bad = []
  const near = (a, b, t) => Math.abs(a - b) <= t
  if (r.Width !== (w.w ?? 0) || r.Height !== (w.h ?? 0)) bad.push(`size ${r.Width}x${r.Height}`)
  if (!near(r.Duration, w.dur, .25)) bad.push(`duration ${r.Duration}`)
  if (w.h && (r.StartColor !== 'red' || r.EndColor !== 'blue')) bad.push(`markers ${r.StartColor}/${r.EndColor}`)
  if (w.fps && !near(r.FPS, w.fps, .01)) bad.push(`fps ${r.FPS}`)
  if (w.codec && r.VideoCodec !== w.codec) bad.push(`codec ${r.VideoCodec}`)
  if (w.tone ? r.MidTone !== w.tone || r.StartTone !== 1000 || r.EndTone !== 2000 || r.ToneRatio < 10 : r.AudioCodec !== '') bad.push(`tones ${r.StartTone}/${r.MidTone}/${r.EndTone} x${r.ToneRatio}`)
  if (w.h && w.tone && !near(r.SyncOffset, 0, .1)) bad.push(`sync ${r.SyncOffset}`)
  if (w.h && w.tone && !near(r.EndSyncOffset, 0, .1)) bad.push(`sync at the end ${r.EndSyncOffset}`)
  if (bad.length) throw new Error(`output differs from expectation ${JSON.stringify(w)}: ${bad.join(', ')}`)
  return r
}

/** Drives the overlay with real mouse input. The closed shadow root is read through DevTools only. */
export class PageView {
  /** `cdp` addresses a frame that runs in its own process. It must sit at the top left corner of the page. */
  constructor(page, cdp) { this.page = page; this.cdp = cdp }
  async nodes() {
    this.cdp ??= await this.page.createCDPSession()
    const { root } = await this.cdp.send('DOM.getDocument', { depth: -1, pierce: true })
    const out = []
    const walk = (n, overlay) => {
      const attrs = Object.fromEntries((n.attributes ?? []).reduce((a, x, i, all) => i % 2 ? a : [...a, [x, all[i + 1]]], []))
      const text = m => m.nodeType === 3 ? m.nodeValue : (m.children ?? []).map(text).join('')
      if (overlay !== undefined && n.nodeType === 1) out.push({ id: n.backendNodeId, name: n.nodeName, attrs, text: text(n), overlay })
      for (const s of n.shadowRoots ?? []) walk(s, s.shadowRootType === 'closed' ? n.backendNodeId : overlay)
      for (const c of n.children ?? []) walk(c, overlay)
      if (n.contentDocument) walk(n.contentDocument)
    }
    walk(root)
    return out
  }
  async click(node) {
    await this.cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: node.id }).catch(() => {})
    await sleep(80)
    const { model } = await this.cdp.send('DOM.getBoxModel', { backendNodeId: node.id })
    const q = model.border
    await this.page.mouse.click((q[0] + q[4]) / 2, (q[1] + q[5]) / 2)
  }
  /** Opens the menu of the n-th player and returns its settled content. */
  async menu(n = 0) {
    await this.page.bringToFront()
    const button = await until('download button', async () => (await this.nodes()).filter(x => x.attrs['data-sc'] === 'open')[n])
    this.overlay = button.overlay
    if (!(await this.mine()).some(x => x.attrs.class === 'menu')) await this.click(button)
    return this.settled()
  }
  mine = async () => (await this.nodes()).filter(x => x.overlay === this.overlay)
  settled = () => until('menu content', async () => {
    const all = await this.mine()
    const state = all.find(x => x.attrs['data-sc-state'])
    if (state && ['loading', 'starting'].includes(state.attrs['data-sc-state'])) return false
    const formats = all.filter(x => x.attrs['data-sc-format']).map(x => ({ id: x.attrs['data-sc-format'], label: x.text, node: x }))
    return (state || formats.length) && { state: state?.attrs['data-sc-state'], text: state?.text, formats, job: all.find(x => x.attrs['data-sc-job'])?.attrs['data-sc-job'], refresh: all.find(x => x.attrs['data-sc'] === 'refresh'), audio: all.filter(x => x.name === 'OPTION').map(x => ({ id: x.attrs.value, text: x.text })) }
  })
  async selectAudio(text) {
    const m = await this.settled(), i = m.audio.findIndex(a => a.text.includes(text))
    const s = (await this.mine()).find(x => x.name === 'SELECT')
    await this.cdp.send('DOM.focus', { backendNodeId: s.id })
    for (let k = 0; k < i; k++) await this.page.keyboard.press('ArrowDown')
    return m.audio[i].id
  }
  /** Expands the group of a format that is listed under "more". */
  async reveal(f) {
    const all = await this.mine(), more = all.slice(0, all.findIndex(x => x.id === f.node.id)).findLast(x => x.attrs['data-sc'] === 'more' || x.attrs.class === 'row')
    if (more?.attrs['data-sc'] === 'more' && more.attrs['aria-expanded'] === 'false') await this.click(more)
  }
  async download(match) {
    const f = (await this.settled()).formats.find(x => match.test(x.label))
    if (!f) throw new Error(`no format matches ${match}`)
    await this.reveal(f)
    await this.click(f.node)
    const m = await until('acceptance', async () => { const x = await this.settled(); return !x.formats.length && x })
    if (!m.job) throw new Error(`download refused: ${m.state} ${m.text}`)
    return { formatId: f.id, jobId: m.job }
  }
}
export const heights = m => m.formats.map(f => /^(\d+)p/.exec(f.label)?.[1]).filter(Boolean).map(Number)
/** Asks a site for its own description of a video. One failed connection says nothing about the software under test. */
export const siteInfo = url => until('answer of the site', async () => { const r = await fetch(url); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() }, 30_000, 1000)
export const equal = (a, b, what = 'value') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); return a }
export const ensure = (ok, what) => { if (!ok) throw new Error(what) }
export { existsSync, statSync, readdirSync, path }
