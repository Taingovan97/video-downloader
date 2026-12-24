// Phase 6: settings, diagnostics, accessibility and appearance through the real pages of the extension in installed Chrome.
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Lab, ensure, equal, heights, identity, path, ps, pwsh, sleep, until } from './lib.mjs'

const lab = await Lab.create('ui')
const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8')
const W = (w, h, tone, dur, fps = 30, codec = 'h264') => ({ w, h, tone, dur, fps, codec })
const button = async p => (await p.nodes()).filter(x => x.attrs['data-sc'] === 'open')
const buttons = (p, n) => until(`${n} buttons`, async () => { const b = await button(p); if (b.length !== n) throw new Error(`${b.length} buttons`); return b }, 6000)
const find = async (p, attr, value) => until(`${attr} ${value ?? ''}`, async () => (await p.mine()).find(x => value === undefined ? attr in x.attrs : x.attrs[attr] === value))
const page = async name => { const p = await lab.browser.newPage(); await p.goto(`chrome-extension://${identity.id}/${name}.html`); return p }
const key = `HKCU:\\Software\\Google\\Chrome\\NativeMessagingHosts\\${lab.hostName}`
const start = async () => { await ps('worker.ps1', '-Action', 'Start', '-InstallDir', lab.install); return until('worker', () => lab.worker.status()) }
const stop = () => ps('worker.ps1', '-Action', 'Stop', '-InstallDir', lab.install)
const checks = [], later = (id, title, d, want, extra) => checks.push({ id, title, d, want, extra })
let ui
const prefer = async (name, value) => {
  await ui.bringToFront()
  await ui.waitForSelector(`[data-pref="${name}"]`)
  if (typeof value === 'boolean') { if (await ui.$eval(`[data-pref="${name}"]`, e => e.checked) !== value) await ui.click(`[data-pref="${name}"]`) } else await ui.select(`[data-pref="${name}"]`, String(value))
  await ui.waitForFunction((k, v) => chrome.storage.local.get('preferences').then(s => s.preferences?.[k] === v), {}, name, value)
}
/** Rules of WCAG 2.2 A and AA. Contrast is measured on the colours that Chrome draws. */
const audit = async (p, what) => {
  await p.evaluate(axe)
  const r = await p.evaluate(async () => { const x = await globalThis.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] }); return { bad: x.violations.map(v => `${v.id}: ${v.nodes.slice(0, 3).map(n => `${n.target} ${n.any[0]?.message ?? ''}`).join(' | ')}`), passed: x.passes.length, unsure: x.incomplete.map(v => v.id) } })
  if (r.bad.length) throw new Error(`${what}: ${r.bad.join('\n')}`)
  return `${r.passed} rules passed${r.unsure.length ? `, undecided: ${r.unsure}` : ''}`
}
try {
  await lab.chrome()
  lab.version = await lab.browser.version()

  await lab.test('AC-09', 'Helper missing, registered for another extension, or without its program: each has its own remedy', async () => {
    const shown = async (want, health = 'false/false') => {
      const p = await page('popup')
      const t = await until(`message ${want}`, async () => { const x = await p.$eval('[data-health]', e => [e.dataset.health, e.textContent]); if (x[0] !== health || !want.test(x[1])) throw new Error(x.join(' ')); return x[1] })
      await p.close()
      return t
    }
    const file = path.join(lab.install, `${lab.hostName}.json`), exe = path.join(lab.install, 'streamcatch-host.exe'), good = readFileSync(file, 'utf8')
    await pwsh(`Remove-Item '${key}'`)
    const missing = await shown(/not installed.*install\.ps1/)
    await pwsh(`New-Item -Force '${key}' | Out-Null; Set-Item '${key}' '${file.replaceAll("'", "''")}'`)
    writeFileSync(file, good.replace(identity.id, 'a'.repeat(32)))
    const wrong = await shown(new RegExp(`another ID.*-ExtensionId ${identity.id}`))
    writeFileSync(file, JSON.stringify({ ...JSON.parse(good), path: exe.replace('host.exe', 'gone.exe') }))
    const gone = await shown(/install\.ps1/)
    writeFileSync(file, good)
    await shown(/Ready/, 'true/true')
    return { missing, wrong, gone }
  })

  await lab.test('AC-09', 'Diagnostics name each missing program with its purpose and remedy; the rest keeps working', async () => {
    ui = await page('downloads')
    const parts = async () => {
      await ui.bringToFront()
      await ui.click('[data-sc="diagnose"]')
      await sleep(100)
      await ui.waitForFunction(() => !document.querySelector('[data-sc="diagnose"]').disabled && document.querySelector('[data-part]'), { timeout: 30_000 })
      return ui.$$eval('[data-part]', es => Object.fromEntries(es.map(e => [e.dataset.part, [e.dataset.ok === 'true', e.textContent]])))
    }
    const states = x => Object.entries(x).map(([k, v]) => `${k}:${v[0]}`).join(' ')
    const all = await parts()
    equal(states(all), 'Helper:true Worker:true ffmpeg:true ffprobe:true yt-dlp:true node:true')
    const file = path.join(lab.install, 'worker-config.json'), good = readFileSync(file, 'utf8')
    await stop()
    const off = await parts()
    equal(states(off), 'Helper:true Worker:false')
    ensure(/worker\.ps1 -Action Start/.test(off.Worker[1]), off.Worker[1])
    writeFileSync(file, JSON.stringify({ ...JSON.parse(good), toolsDir: path.join(lab.dir, 'nothing'), node: path.join(lab.dir, 'node.exe') }))
    await start()
    const none = await parts()
    equal(states(none), 'Helper:true Worker:true ffmpeg:false ffprobe:false yt-dlp:false node:false')
    for (const n of ['ffmpeg', 'yt-dlp']) ensure(/setup-tools\.ps1/.test(none[n][1]), none[n][1])
    ensure(/nodejs\.org/.test(none.node[1]), none.node[1])
    const p = await lab.open('progressive'), m = await p.menu()
    equal(m.state, 'DEPENDENCY_MISSING')
    await p.page.close()
    await stop()
    writeFileSync(file, good)
    await start()
    equal(states(await parts()).includes('false'), false)
    return { missing: none['yt-dlp'][1], menu: m.text }
  })

  await lab.test('A11Y-02', 'Keyboard only: open the menu, choose, start, close. The page does not receive these keys', async () => {
    const p = await lab.open('progressive')
    await buttons(p, 1)
    await p.page.evaluate(() => { window.keys = []; for (const t of ['keydown', 'keyup', 'keypress']) document.addEventListener(t, e => { window.keys.push(e.key) }); document.querySelector('video').focus() })
    p.overlay = (await button(p))[0].overlay
    const active = async () => { // the closed shadow root is visible to DevTools only
      const o = (await p.nodes()).find(x => x.attrs['data-sc'] === 'open'), { object } = await p.cdp.send('DOM.resolveNode', { backendNodeId: o.id })
      const r = await p.cdp.send('Runtime.callFunctionOn', { objectId: object.objectId, returnByValue: true, functionDeclaration: 'function(){const a=this.getRootNode().activeElement;return a&&{sc:a.dataset.sc??a.className,format:a.dataset.scFormat,expanded:this.getAttribute("aria-expanded")}}' })
      return r.result.value
    }
    const tab = async (want, most = 15) => { for (let k = 0; k < most; k++) { await p.page.keyboard.press('Tab'); const a = await active(); if (a && want(a)) return a } throw new Error('not reachable with Tab') }
    await tab(a => a.sc === 'open')
    await p.page.keyboard.press('Space')
    await p.settled()
    equal(await active(), { sc: 'menu', expanded: 'true' }, 'focus after opening')
    await p.page.keyboard.press('Escape')
    equal(await active(), { sc: 'open', expanded: 'false' }, 'focus after Escape')
    equal((await p.mine()).some(x => x.attrs.class === 'menu'), false, 'menu after Escape')
    await p.page.keyboard.press('Enter')
    await p.settled()
    const f = await tab(a => a.format)
    await p.page.keyboard.press('Enter')
    const m = await until('job', async () => { const x = await p.settled(); return x.job && x })
    equal((await lab.worker.job(m.job)).formatId, f.format)
    equal(await active().then(a => a.sc), 'menu', 'focus after the choice')
    equal((await p.page.evaluate(() => window.keys)).filter(k => k !== 'Tab'), [], 'keys seen by the page')
    await p.page.close()
    later('A11Y-02', 'Chosen with the keyboard', { jobId: m.job }, W(1280, 720, 440, 12))
    return f
  })

  await lab.test('A11Y-03', 'The focus stays in place when a button disappears or a row is removed', async () => {
    const source = { url: `${lab.url}/slow/800/progressive.mp4`, kind: 'unknown', title: 'Focus' }
    const f = (await lab.worker.request('EXTRACT_VIDEO', { payload: { source } })).payload.formats[0], ids = []
    for (const n of [1, 2]) ids.push((await lab.worker.request('START_DOWNLOAD', { payload: { idempotencyKey: `focus-key-${n}`, source, formatId: f.id } })).payload.job.id)
    await ui.bringToFront()
    const press = async (id, action) => { const b = await ui.waitForSelector(`[data-job="${id}"] [data-action="${action}"]`, { timeout: 8000 }); await b.focus(); await ui.keyboard.press('Enter') }
    const focus = () => ui.evaluate(() => document.activeElement.closest('[data-job]')?.dataset.job ?? document.activeElement.tagName)
    const state = (id, s) => ui.waitForSelector(`[data-job="${id}"][data-state="${s}"]`, { timeout: 8000 })
    await state(ids[1], 'DOWNLOADING')
    await press(ids[1], 'PAUSE_DOWNLOAD'); await state(ids[1], 'PAUSED'); await sleep(100)
    equal(await focus(), ids[1], 'after Pause')
    equal(await ui.$eval('[data-sc="news"]', e => e.textContent), 'Focus: Paused', 'announcement')
    for (const id of ids) { await press(id, 'CANCEL_DOWNLOAD'); await state(id, 'CANCELLED'); await sleep(100); equal(await focus(), id, 'after Cancel') }
    const next = await ui.$eval(`[data-job="${ids[1]}"]`, e => (e.nextElementSibling ?? e.previousElementSibling).dataset.job)
    await press(ids[1], 'REMOVE_DOWNLOAD')
    await ui.waitForSelector(`[data-job="${ids[1]}"]`, { hidden: true })
    equal(await focus(), next, 'after removal')
    return 'pause, cancel, remove'
  })

  await lab.test('A11Y-01', 'Popup and manager pass the automatic WCAG 2.2 AA rules in light and dark, and fit a narrow window', async () => {
    const out = {}, source = { url: `${lab.url}/slow/300/progressive.mp4`, kind: 'unknown', title: 'Running' }
    const f = (await lab.worker.request('EXTRACT_VIDEO', { payload: { source } })).payload.formats[0]
    const run = (await lab.worker.request('START_DOWNLOAD', { payload: { idempotencyKey: 'audit-key-1', source, formatId: f.id } })).payload.job.id
    await lab.worker.request('START_DOWNLOAD', { payload: { idempotencyKey: 'audit-key-2', source: { ...source, url: `${lab.url}/media/gone.mp4`, title: 'Failing' }, formatId: 'x' } })
    await ui.waitForSelector('[data-state="FAILED"]', { timeout: 10_000 })
    for (const theme of ['light', 'dark']) {
      await prefer('theme', theme)
      // The page learns of the stored choice through an event, so it can follow a moment later.
      await until('colours', async () => equal(await ui.evaluate(() => { const c = getComputedStyle(document.body); return [document.documentElement.style.colorScheme, c.backgroundColor] }), [theme, theme === 'dark' ? 'rgb(22, 24, 29)' : 'rgb(255, 255, 255)'], 'colours'), 3000)
      out[`manager ${theme}`] = await audit(ui, `manager ${theme}`)
      if (process.env.SHOTS) await ui.screenshot({ path: path.join(process.env.SHOTS, `manager-${theme}.png`), fullPage: true })
      const p = await lab.open('multi-quality'), w = await lab.popup()
      await w.waitForSelector('[data-asset] select', { timeout: 8000 })
      out[`popup ${theme}`] = await audit(w, `popup ${theme}`)
      if (process.env.SHOTS) { await w.screenshot({ path: path.join(process.env.SHOTS, `popup-${theme}.png`), fullPage: true }).catch(() => {}) }
      equal(await w.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'popup without sideways scrolling')
      await w.close()
      if (process.env.SHOTS) { await p.menu(); await p.page.screenshot({ path: path.join(process.env.SHOTS, `menu-${theme}.png`) }) }
      await p.page.close()
    }
    await ui.setViewport({ width: 360, height: 800 })
    equal(await ui.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'manager without sideways scrolling at 360 px')
    await ui.setViewport(null)
    await prefer('theme', 'system')
    await lab.worker.request('CANCEL_DOWNLOAD', { jobId: run })
    return out
  })

  await lab.test('SET-01', 'Button hidden, placed left, detection off for all sites; choices survive a restart of the service worker', async () => {
    const p = await lab.open('progressive')
    await buttons(p, 1)
    await prefer('position', 'left')
    await p.page.bringToFront()
    const [b] = await buttons(p, 1)
    const edge = await until('button at the left', async () => {
      const q = (await p.cdp.send('DOM.getBoxModel', { backendNodeId: b.id })).model.border, v = await p.page.$eval('video', e => e.getBoundingClientRect().left)
      if (Math.abs(q[0] - v) > 20) throw new Error(`${q[0]}, player at ${v}`)
      return q[0] - v
    })
    await prefer('overlay', false)
    await p.page.bringToFront(); await buttons(p, 0); await lab.hasBadge('1')
    await prefer('overlay', true); await prefer('position', 'right')
    await prefer('detect', false)
    await p.page.bringToFront(); await buttons(p, 0); await lab.hasBadge('')
    await lab.stopServiceWorker()
    await p.page.reload(); await sleep(700); await buttons(p, 0)
    const w = await lab.popup()
    await w.waitForSelector('[data-sc="detection-off"]', { timeout: 5000 })
    await w.close()
    await prefer('detect', true)
    await p.page.bringToFront(); await buttons(p, 1); await lab.hasBadge('1')
    await p.page.close()
    return { distanceFromLeft: edge }
  })

  await lab.test('SET-02 SET-03 SET-04', 'Preferred quality, file type and sound language are preselected; the file follows them', async () => {
    for (const [k, v] of [['quality', 480], ['container', 'mkv'], ['language', 'vi']]) await prefer(k, v)
    const p = await lab.open('multi-quality'), m = await p.menu()
    equal(heights(m), [1080, 720, 480, 360], 'offered')
    const best = (await p.mine()).filter(x => x.attrs['data-sc-format'] && /Recommended/.test(x.text)).map(x => x.text.split(' ')[0])
    equal(best, ['480p'], 'recommended')
    ensure(m.audio[0].text.includes('(vi)') && m.formats[0].label.includes('MKV'), `${m.audio[0].text}, ${m.formats[0].label}`)
    const length = (await p.mine()).find(x => x.attrs['data-sc'] === 'length').text
    equal(length, '01:42')
    later('SET-02 SET-03 SET-04', '480p in MKV with Vietnamese sound', await p.download(/^480p/), W(854, 480, 880, 102), j => equal(path.extname(j.outputPath), '.mkv'))
    await p.page.close()
    const q = await lab.open('progressive') // a single complete file cannot change its type
    later('SET-03', 'A complete file keeps its type', await q.menu().then(() => q.download(/^720p.*MP4/)), W(1280, 720, 440, 12), j => equal(path.extname(j.outputPath), '.mp4'))
    await q.page.close()
    for (const [k, v] of [['quality', 1080], ['container', ''], ['language', '']]) await prefer(k, v)
    return { recommended: best, first: m.formats[0].label }
  })

  await lab.test('SET-05', 'With confirmation, a choice starts nothing until it is confirmed', async () => {
    await prefer('confirm', true)
    const p = await lab.open('multi-quality'), before = (await lab.worker.jobs()).length
    const f = (await p.menu()).formats.find(x => /^360p/.test(x.label))
    await p.click(f.node)
    const asked = (await find(p, 'data-sc-state', 'confirm')).text
    ensure(asked.startsWith('360p') && asked.includes('Sound:'), asked)
    await p.click(await find(p, 'data-sc', 'back'))
    equal(heights(await p.settled()), [1080, 720, 480, 360], 'after Back')
    equal((await lab.worker.jobs()).length, before, 'jobs before the confirmation')
    await p.click((await p.settled()).formats.find(x => /^360p/.test(x.label)).node)
    await p.click(await find(p, 'data-sc', 'confirm'))
    const m = await until('job', async () => { const x = await p.settled(); return x.job && x })
    later('SET-05', 'Confirmed download', { jobId: m.job }, W(640, 360, 440, 102))
    await p.page.close()
    await prefer('confirm', false)
    return asked
  })

  await lab.test('SET-06', 'Settings changed in the same moment are all kept, and each control shows its change at once', async () => {
    await ui.bringToFront()
    const box = k => `[data-pref="${k}"]`, cdp = await ui.createCDPSession(), rounds = 8
    await ui.waitForSelector(box('overlay'))
    const before = await ui.evaluate(async () => (await chrome.storage.local.get('preferences')).preferences ?? {})
    const bad = []
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 })
    try {
      for (let i = 0; i < rounds; i++) {
        const r = await ui.evaluate(async (a, b) => {
          const x = document.querySelector(a), y = document.querySelector(b), want = [!x.checked, !y.checked]
          x.click(); y.click()
          await new Promise(r => requestAnimationFrame(r))
          const shown = [x.checked, y.checked]
          await new Promise(r => setTimeout(r, 600))
          const { preferences: p } = await chrome.storage.local.get('preferences')
          return { want, shown, stored: [p.overlay, p.confirm], end: [x.checked, y.checked] }
        }, box('overlay'), box('confirm'))
        if (new Set(Object.values(r).map(v => JSON.stringify(v))).size !== 1) bad.push(r)
      }
    } finally { await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }) }
    await ui.evaluate(p => chrome.storage.local.set({ preferences: p }), before)
    const sites = ['one.example.org', 'two.example.org', 'three.example.org']
    const set = enabled => ui.evaluate((all, enabled) => Promise.all(all.map(host => chrome.runtime.sendMessage({ type: 'EXCLUDE', host, excluded: !enabled }))), sites, enabled)
    await set(false)
    const off = await ui.evaluate(async () => (await chrome.storage.local.get('disabledSites')).disabledSites ?? [])
    await set(true)
    await ui.evaluate(all => chrome.storage.local.get('disabledSites').then(s => chrome.storage.local.set({ disabledSites: s.disabledSites.filter(h => !all.includes(h)) })), sites)
    equal([bad.length, bad[0], sites.filter(s => !off.includes(s))], [0, undefined, []], 'rounds with a wrong result, the first of them, sites that were lost')
    return { rounds, sites: sites.length }
  })

  await lab.test('SITE-03', 'Sites can be excluded and allowed again in the settings', async () => {
    const p = await lab.open('progressive')
    await buttons(p, 1)
    await ui.bringToFront()
    await ui.type('#site', 'nonsense'); await ui.click('[data-sc="exclude"]')
    await ui.waitForFunction(() => document.body.textContent.includes('Enter the address of a site'))
    await ui.$eval('#site', e => { e.value = '' })
    await ui.type('#site', `${lab.url}/x`); await ui.click('[data-sc="exclude"]')
    await ui.waitForSelector('[data-excluded="127.0.0.1"]')
    await p.page.bringToFront(); await buttons(p, 0); await lab.hasBadge('')
    await ui.bringToFront()
    const access = await ui.$$eval('[data-access]', es => es.map(e => e.dataset.access))
    await ui.click('[data-excluded="127.0.0.1"] button')
    await ui.waitForSelector('[data-excluded]', { hidden: true })
    await p.page.bringToFront(); await buttons(p, 1)
    await p.page.close()
    ensure(await ui.$('[data-sc="allow-all"]'), 'access to all sites is not offered')
    return { access }
  })

  await lab.test('HI-03', 'The time to keep entries is a setting; files stay', async () => {
    await ui.bringToFront()
    await ui.select('[name="historyDays"]', '30')
    await ui.click('[data-sc="save"]')
    await ui.waitForFunction(() => document.querySelector('[data-sc="saved"]')?.textContent === 'Saved.', { timeout: 5000 })
    equal((await lab.worker.request('GET_SETTINGS')).payload.historyDays, 30)
    await lab.worker.request('UPDATE_SETTINGS', { payload: { historyDays: 0 } })
    return '30 days'
  })

  for (const variant of ['', '?empty']) await lab.test('QD-01', `Files stated by the page are offered together, before playback${variant && ' (player without a chosen source)'}`, async () => {
    const p = await lab.open(`sources${variant}`, null)
    await lab.hasBadge('1')
    const m = await p.menu()
    equal(m.formats.map(f => f.label.split(' · ').slice(0, 4).join(' ')), ['720p 30 fps vp9 WEBM', '360p 30 fps h264 MP4'], 'formats; the file of another length is left out')
    if (variant) {
      const w = await lab.popup()
      await (await w.waitForSelector('[data-sc="formats"]', { timeout: 5000 })).click()
      equal(await w.waitForSelector('[data-sc="format"]', { timeout: 8000 }).then(e => e.$$eval('option', o => o.length)), 2, 'formats in the popup')
      await w.close()
      later('QD-03', 'The other file of a player', await p.download(/^360p/), W(640, 360, 0, 12))
    } else later('QD-02', 'The first file of a player', await p.download(/^720p/), W(1280, 720, 440, 12, 30, 'vp9'))
    await p.page.close()
    return m.formats.map(f => f.label)
  })

  await lab.test('AV-01', 'Sound can be converted to MP3, and the menu says so', async () => {
    const p = await lab.open('multi-quality')
    await p.menu()
    const all = (await p.mine()).filter(x => 'data-sc-convert' in x.attrs)
    equal(all.map(x => x.text), ['Audio only · en · MP3 (converted)', 'Audio only · vi · MP3 (converted)'])
    await p.click(all[1])
    const m = await until('job', async () => { const x = await p.settled(); return x.job && x })
    later('AV-01 AV-03', 'MP3 with Vietnamese sound', { jobId: m.job }, { tone: 880, dur: 102 }, j => equal(path.extname(j.outputPath), '.mp3'))
    await p.page.close()
    return all.map(x => x.text)
  })

  for (const which of ['inner', 'host']) await lab.test('AC-01', `Button in fullscreen inside a shadow root (${which} element)`, async () => {
    const p = await lab.open('fullscreen', '() => document.querySelector("x-player").root.querySelector("video").videoHeight > 0')
    await buttons(p, 1)
    await p.page.bringToFront()
    await p.page.evaluate(w => window.full(w), which)
    await p.page.waitForFunction(() => document.fullscreenElement && innerWidth === screen.width, { timeout: 5000 })
    // The node that Chrome finds at the place of the button must be the button, so nothing covers it.
    const hit = await until('visible button', async () => {
      const [b] = await button(p), q = (await p.cdp.send('DOM.getBoxModel', { backendNodeId: b.id })).model.border
      const at = await p.cdp.send('DOM.getNodeForLocation', { x: Math.round((q[0] + q[4]) / 2), y: Math.round((q[1] + q[5]) / 2), includeUserAgentShadowDOM: true })
      const { object } = await p.cdp.send('DOM.resolveNode', { backendNodeId: at.backendNodeId }), r = await p.cdp.send('Runtime.callFunctionOn', { objectId: object.objectId, returnByValue: true, functionDeclaration: 'function(){return (this.nodeType===3?this.parentNode:this).dataset?.sc}' })
      if (r.result.value !== 'open') throw new Error('something else is drawn there')
      return q.slice(0, 2).map(Math.round)
    }, 5000)
    await p.page.evaluate(() => document.exitFullscreen())
    await p.page.close()
    return { buttonAt: hit }
  })

  await lab.test('AC-05', 'A player that is covered by another one has no button until it is visible again', async () => {
    const p = await lab.open('progressive')
    const [first] = await buttons(p, 1)
    await p.page.evaluate(() => {
      const d = document.createElement('dialog'), v = document.querySelector('video').cloneNode()
      d.style.cssText = 'position:fixed;inset:0 auto auto 0;margin:0;padding:0;border:0;width:900px;height:560px;z-index:9'; v.style.cssText = 'width:900px;height:560px;display:block'
      d.append(v); document.body.append(d); d.show()
    })
    const [other] = await until('one button of the player in front', async () => { const b = await button(p); if (b.length !== 1 || b[0].overlay === first.overlay) throw new Error(`${b.length} buttons`); return b }, 6000)
    await p.page.evaluate(() => document.querySelector('dialog').remove())
    await until('first button again', async () => { const b = await button(p); return b.length === 1 && b[0].overlay !== other.overlay }, 6000)
    await p.page.close()
    return 'one button at a time'
  })

  await lab.test('PERF-02', 'Work on a page that changes all the time, and in the manager with running downloads', async () => {
    const busy = async (p, ms) => { const a = await p.metrics(); await sleep(ms); const b = await p.metrics(); return Math.round((b.TaskDuration - a.TaskDuration) / (b.Timestamp - a.Timestamp) * 1000) / 10 }
    const p = await lab.open('multi-quality')
    await buttons(p, 1)
    await p.page.evaluate(() => { document.querySelector('video').pause(); const box = document.createElement('div'); document.body.append(box); const step = () => { box.replaceChildren(...Array.from({ length: 50 }, (_, i) => Object.assign(document.createElement('p'), { textContent: i }))); window.stopped || requestAnimationFrame(step) }; step() })
    await sleep(3000) // the page's own player loads and decodes at first; then it is paused, because its work varies a lot
    const rounds = [[], []]
    for (let k = 0; k < 14; k++) { // alternating, so that a slow change of the page's own work cancels out
      const detect = k % 2 === 0
      await prefer('detect', detect); await p.page.bringToFront(); await buttons(p, detect ? 1 : 0); await sleep(500)
      rounds[k % 2].push(await busy(p.page, 1200))
    }
    const median = r => [...r].sort((a, b) => a - b)[r.length >> 1], [on, off] = rounds.map(median), added = Math.round((on - off) * 10) / 10
    // Typical distance of one round from the median. If it is near the limit, the numbers do not tell anything.
    const noise = Math.round(Math.max(...rounds.map(r => median(r.map(x => Math.abs(x - median(r)))))) * 10) / 10
    await prefer('detect', true)
    await p.page.close()
    const source = { url: `${lab.url}/slow/700/slow.mp4`, kind: 'unknown', title: 'Load' }, f = (await lab.worker.request('EXTRACT_VIDEO', { payload: { source } })).payload.formats[0], ids = []
    await lab.worker.request('UPDATE_SETTINGS', { payload: { maxConcurrent: 8 } })
    for (let n = 0; n < 8; n++) ids.push((await lab.worker.request('START_DOWNLOAD', { payload: { idempotencyKey: `load-key-${n}`, source, formatId: f.id } })).payload.job.id)
    await ui.bringToFront()
    await ui.waitForFunction(() => document.querySelectorAll('[data-state="DOWNLOADING"]').length === 8, { timeout: 10_000 })
    const manager = await busy(ui, 3000)
    for (const id of ids) await lab.worker.request('CANCEL_DOWNLOAD', { jobId: id })
    // The limits were set before the first run: a twentieth of one processor core on pages, a tenth for the manager.
    ensure(noise < 2, `too much noise to judge: ${noise} %, rounds ${JSON.stringify(rounds)}`)
    ensure(added < 5, `the extension adds ${added} % to a busy page`)
    ensure(manager < 10, `the manager uses ${manager} % with 8 downloads`)
    return { busyPagePercent: { withDetection: on, without: off, added, noise }, rounds, managerPercent: manager }
  })
  await ui.close()
  await Promise.all(checks.map(c => lab.test(c.id, `Verified file: ${c.title}`, async () => { const r = await lab.verify(c.d.jobId, c.want); c.extra?.(await lab.worker.job(c.d.jobId)); return r })))
} catch (e) { lab.results.push({ id: 'SETUP', title: 'suite', result: 'FAIL', actual: e.stack }); console.log(e) } finally { await lab.finish() }
