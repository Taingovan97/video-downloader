// Checks the release build itself. The live provider is covered by live.mjs.
import { readFileSync } from 'node:fs'
import { Lab, ROOT, ensure, equal, path } from './lib.mjs'

const lab = await Lab.create('release', 'release')
const extract = url => lab.worker.request('EXTRACT_VIDEO', { payload: { source: { url, kind: 'unknown' } } })
try {
  lab.version = "not used"
  await lab.test('SEC-01', 'Release worker refuses local and private destinations', async () => {
    const before = Object.keys(await lab.stats()).length, out = {}
    for (const u of [`${lab.url}/media/progressive.mp4`, 'http://localhost/x', 'http://192.168.0.1/x', 'http://169.254.169.254/latest', 'http://[::1]/x', 'http://2130706433/x']) {
      out[u.replace(lab.url, '<fixture>')] = (await extract(u).then(() => ({ code: 'ACCEPTED' }), e => e)).code
    }
    ensure(Object.values(out).every(c => c === 'BLOCKED_DESTINATION'), JSON.stringify(out))
    equal(Object.keys(await lab.stats()).length, before, 'requests that reached the fixture server')
    return out
  })
  await lab.test('SEC-02', 'Release artifacts contain no fixture privileges', async () => {
    for (const f of ['streamcatch-worker.exe', 'streamcatch-host.exe']) for (const hook of ['STREAMCATCH_CRASH_AT', 'opened.log']) ensure(!readFileSync(path.join(ROOT, 'dist/release', f)).includes(hook), `${f} contains ${hook}`)
    ensure(readFileSync(path.join(ROOT, 'dist/test/streamcatch-worker.exe')).includes('STREAMCATCH_CRASH_AT'), 'control: the fixture build must contain the hook')
    const m = JSON.parse(readFileSync(path.join(ROOT, 'dist/release/extension/manifest.json'), 'utf8'))
    equal(m.host_permissions, undefined, 'host permissions')
    return { permissions: m.permissions, optional: m.optional_host_permissions }
  })
  await lab.test('AC-09', 'Dependency diagnostics', async () => {
    const d = (await lab.worker.request('CHECK_DEPENDENCIES')).payload.dependencies
    ensure(d.every(x => x.ok), JSON.stringify(d))
    return d
  })
} catch (e) { lab.results.push({ id: 'SETUP', title: 'suite', result: 'FAIL', actual: e.stack }); console.log(e) } finally { await lab.finish() }
