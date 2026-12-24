// Builds dist/<release|test>/extension. Usage: node build.mjs [--fixture]
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { manifest } from './manifest.mjs'

const fixture = process.argv.includes('--fixture')
const root = fileURLToPath(new URL('.', import.meta.url))
const outDir = fileURLToPath(new URL(`../dist/${fixture ? 'test' : 'release'}/extension`, import.meta.url))
const { hostName } = JSON.parse(readFileSync(new URL('./identity.json', import.meta.url), 'utf8'))
const define = { __HOST_NAME__: JSON.stringify(fixture ? hostName + '.test' : hostName), 'process.env.NODE_ENV': '"production"' }
const common = { root, configFile: false, logLevel: 'warn', define }

await build({ ...common, base: './', plugins: [react(), tailwind()], build: { target: 'chrome127', outDir, emptyOutDir: true, rollupOptions: { input: [root + 'popup.html', root + 'downloads.html'] } } })
await Promise.all(['background', 'content'].map(name => build({ ...common, publicDir: false,
  build: { target: 'chrome127', outDir, emptyOutDir: false, lib: { entry: `${root}src/${name}/index.ts`, formats: ['iife'], name: 'streamcatch', fileName: () => `${name}.js` } } })))
writeFileSync(outDir + '/manifest.json', JSON.stringify(manifest(fixture), null, 2))
